// Rubik's Cube solver for make.fun rubiks-cube-solver-01-run-20261129.
// Two-phase (Kociemba-style) solver, written from scratch:
//   - phase 1: bring the cube into subgroup H (oriented corners/edges, slice
//     edges in the middle layer) using combined pruning tables
//     (twist x flip, twist x slice, flip x slice)
//   - phase 2: solve inside H with combined pruning tables
//     (corner perm x slice, edge perm x slice), IDA* optimal per endpoint
//   - multi-axis: the search is repeated with three different choices of the
//     "vertical" axis (U/D, R/L, F/B) via whole-cube conjugation, and with
//     many phase-1 endpoints per axis; the shortest verified total wins.
//   - deterministic: every search limit is a NODE count, never wall-clock.
//   - Node 22, TypeScript with erasable syntax only, no dependencies,
//     only node built-ins (fs, path).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cube model (cubie form). Faces U R F D L B = 0..5.
// Corners URF UFL ULB UBR DFR DLF DBL DRB = 0..7.
// Edges   UR UF UL UB DR DF DL DB FR FL BL BR = 0..11.
// A move number is face*3 + power (0 = quarter turn, 1 = half, 2 = counter).
// ---------------------------------------------------------------------------

const FACES = 'URFDLB';

// The six face quarter-turns as cubie permutations / orientation deltas.
// cp[to] = cubie now at position `to`; co[to] = orientation added there.
// (Standard Kociemba tables.)
const BASIC_CP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const BASIC_CO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const BASIC_EP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const BASIC_EO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

const fidx = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET: number[][] = [
  [fidx('U', 9), fidx('R', 1), fidx('F', 3)],
  [fidx('U', 7), fidx('F', 1), fidx('L', 3)],
  [fidx('U', 1), fidx('L', 1), fidx('B', 3)],
  [fidx('U', 3), fidx('B', 1), fidx('R', 3)],
  [fidx('D', 3), fidx('F', 9), fidx('R', 7)],
  [fidx('D', 1), fidx('L', 9), fidx('F', 7)],
  [fidx('D', 7), fidx('B', 9), fidx('L', 7)],
  [fidx('D', 9), fidx('R', 9), fidx('B', 7)],
];
const EDGE_FACELET: number[][] = [
  [fidx('U', 6), fidx('R', 2)],
  [fidx('U', 8), fidx('F', 2)],
  [fidx('U', 4), fidx('L', 2)],
  [fidx('U', 2), fidx('B', 2)],
  [fidx('D', 6), fidx('R', 8)],
  [fidx('D', 2), fidx('F', 8)],
  [fidx('D', 4), fidx('L', 8)],
  [fidx('D', 8), fidx('B', 8)],
  [fidx('F', 6), fidx('R', 4)],
  [fidx('F', 4), fidx('L', 6)],
  [fidx('B', 6), fidx('L', 4)],
  [fidx('B', 4), fidx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

type Cubie = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

function solvedCubie(): Cubie {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function cloneCubie(c: Cubie): Cubie {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

// this = this * m  (apply m after this), the cubejs multiply convention.
function multiplyInto(a: Cubie, m: Cubie): Cubie {
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let to = 0; to < 8; to++) {
    const from = m.cp[to];
    cp[to] = a.cp[from];
    co[to] = (a.co[from] + m.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = m.ep[to];
    ep[to] = a.ep[from];
    eo[to] = (a.eo[from] + m.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

function invertCubie(c: Cubie): Cubie {
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let i = 0; i < 8; i++) {
    cp[c.cp[i]] = i;
    co[c.cp[i]] = (3 - c.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[c.ep[i]] = i;
    eo[c.ep[i]] = c.eo[i];
  }
  return { cp, co, ep, eo };
}

function applyFaceTurn(c: Cubie, face: number): void {
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  const mcp = BASIC_CP[face];
  const mco = BASIC_CO[face];
  const mep = BASIC_EP[face];
  const meo = BASIC_EO[face];
  for (let to = 0; to < 8; to++) {
    const from = mcp[to];
    cp[to] = c.cp[from];
    co[to] = (c.co[from] + mco[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = mep[to];
    ep[to] = c.ep[from];
    eo[to] = (c.eo[from] + meo[to]) % 2;
  }
  c.cp = cp;
  c.co = co;
  c.ep = ep;
  c.eo = eo;
}

// Apply a move number (face*3+power) in place.
function applyMove(c: Cubie, m: number): void {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyFaceTurn(c, face);
}

function applyMoves(c: Cubie, moves: number[]): void {
  for (const m of moves) applyMove(c, m);
}

function isSolved(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

function toFacelets(c: Cubie): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++)
    for (let n = 0; n < 3; n++)
      out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++)
    for (let n = 0; n < 2; n++)
      out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

// Parse a 54-letter facelet string into cubie form. Unlike the kit checker,
// centres are NOT required to be the standard letters: a string whose
// centres are permuted (a rotated cube) still parses, with cubies identified
// by their colour sets. Returns null when the string names no cube.
function fromFacelets(s: string): Cubie | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  const c = solvedCubie();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const want = s[CORNER_FACELET[i][ori]] + col1 + col2;
    const j = CORNER_COLOR.indexOf(want);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.indexOf(a + b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.indexOf(b + a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  // Round-trip check, ignoring the six centres: toFacelets always writes
  // the standard centres, while a rotated string carries permuted ones.
  const tf = toFacelets(c);
  for (let i = 0; i < 54; i++) {
    if (i % 9 === 4) continue;
    if (tf[i] !== s[i]) return null;
  }
  return c;
}

const MOVE_NAME = (m: number): string =>
  FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

function movesToString(moves: number[]): string {
  return moves.map(MOVE_NAME).join(' ');
}

// Merge consecutive moves on the same face (R R2 -> R', R R' -> nothing).
// The phase-1 tail and the phase-2 head can share a face, so a solution
// built from two halves can always carry one such redundancy.
function shortenMoves(moves: number[]): number[] {
  const out: number[] = [];
  for (const m of moves) {
    const top = out[out.length - 1];
    if (top !== undefined && (top / 3 | 0) === (m / 3 | 0)) {
      const sum = (top % 3) + (m % 3) + 2; // powers add: quarter=1 each
      out.pop();
      const p = sum % 4;
      if (p === 1) out.push(((m / 3) | 0) * 3 + 0);
      else if (p === 2) out.push(((m / 3) | 0) * 3 + 1);
      else if (p === 3) out.push(((m / 3) | 0) * 3 + 2);
    } else {
      out.push(m);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Coordinates, move tables and pruning tables.
// Phase 1 coords: twist (0..2186), flip (0..2047), slice (0..494).
// Phase 2 coords: corner perm (0..40319), UD-edge perm (0..40319),
//   slice perm (0..23). Phase-2 moves: U U2 U' D D2 D' R2 L2 F2 B2.
// ---------------------------------------------------------------------------

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM: number[][] = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push([]);
  for (let k = 0; k <= 4; k++) {
    if (k < 0 || k > n) BINOM[n][k] = 0;
    else if (k === 0 || k === n) BINOM[n][k] = 1;
    else BINOM[n][k] = BINOM[n - 1][k - 1] + BINOM[n - 1][k];
  }
}

// --- encode / decode -------------------------------------------------------

function twistEncode(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = 3 * t + co[i];
  return t;
}
function twistDecode(t: number, co: number[]): void {
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = t % 3;
    t = (t / 3) | 0;
    sum += co[i];
  }
  co[7] = (3 - (sum % 3)) % 3;
}
function flipEncode(eo: number[]): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = 2 * f + eo[i];
  return f;
}
function flipDecode(f: number, eo: number[]): void {
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = f % 2;
    f = (f / 2) | 0;
    sum += eo[i];
  }
  eo[11] = sum % 2;
}
// Rank of the 4-subset of slice-edge positions (edges 8..11) among 0..11:
// rank = C(p0,1)+C(p1,2)+C(p2,3)+C(p3,4), p0<p1<p2<p3 sorted.
function sliceEncode(ep: number[]): number {
  let r = 0;
  let k = 1;
  for (let i = 0; i < 12; i++) {
    if (ep[i] >= 8) {
      r += BINOM[i][k];
      k++;
    }
  }
  return r;
}
function sliceDecode(s: number, isSlice: boolean[]): void {
  for (let i = 0; i < 12; i++) isSlice[i] = false;
  for (let j = 3; j >= 0; j--) {
    let p = j;
    while (p + 1 <= 11 && BINOM[p + 1][j + 1] <= s) p++;
    isSlice[p] = true;
    s -= BINOM[p][j + 1];
  }
}
function permRank(p: number[]): number {
  let r = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let cnt = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) cnt++;
    r += cnt * FACT[n - 1 - i];
  }
  return r;
}
function permUnrank(r: number, n: number, p: number[]): void {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const idx = (r / f) | 0;
    r -= idx * f;
    p[i] = avail[idx];
    avail.splice(idx, 1);
  }
}

// --- move tables -----------------------------------------------------------
// Indexing: twistMove[m*2187+t], flipMove[m*2048+f], sliceMove[m*495+s],
// cpMove2[k*40320+c], epMove2[k*40320+e], spMove2[k*24+s].
// Phase-2 move k uses 18-move index P2_MOVES[k].
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

const twistMove = new Uint16Array(18 * 2187);
const flipMove = new Uint16Array(18 * 2048);
const sliceMove = new Uint16Array(18 * 495);
const cpMove2 = new Uint16Array(10 * 40320);
const epMove2 = new Uint16Array(10 * 40320);
const spMove2 = new Uint8Array(10 * 24);

function buildMoveTables(): void {
  const co = new Array<number>(8);
  const nco = new Array<number>(8);
  const eo = new Array<number>(12);
  const neo = new Array<number>(12);
  const isSlice = new Array<boolean>(12);
  const nisSlice = new Array<boolean>(12);
  const perm = new Array<number>(8);
  const nperm = new Array<number>(8);
  const eperm = new Array<number>(8);
  const eperm12 = new Array<number>(12);
  const neperm12 = new Array<number>(12);
  const sperm = new Array<number>(4);
  const ep12 = new Array<number>(12);

  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    const times = (m % 3) + 1;
    for (let t = 0; t < 2187; t++) {
      twistDecode(t, co);
      for (let i = 0; i < 8; i++) nco[i] = co[i];
      for (let k = 0; k < times; k++) {
        const tmp = nco.slice();
        for (let to = 0; to < 8; to++)
          nco[to] = (tmp[BASIC_CP[face][to]] + BASIC_CO[face][to]) % 3;
      }
      twistMove[m * 2187 + t] = twistEncode(nco);
    }
    for (let f = 0; f < 2048; f++) {
      flipDecode(f, eo);
      for (let i = 0; i < 12; i++) neo[i] = eo[i];
      for (let k = 0; k < times; k++) {
        const tmp = neo.slice();
        for (let to = 0; to < 12; to++)
          neo[to] = (tmp[BASIC_EP[face][to]] + BASIC_EO[face][to]) % 2;
      }
      flipMove[m * 2048 + f] = flipEncode(neo);
    }
    for (let s = 0; s < 495; s++) {
      sliceDecode(s, isSlice);
      for (let i = 0; i < 12; i++) nisSlice[i] = isSlice[i];
      for (let k = 0; k < times; k++) {
        const tmp = nisSlice.slice();
        for (let to = 0; to < 12; to++) nisSlice[to] = tmp[BASIC_EP[face][to]];
      }
      for (let i = 0; i < 12; i++) ep12[i] = nisSlice[i] ? 8 : 0;
      sliceMove[m * 495 + s] = sliceEncode(ep12);
    }
  }

  for (let k = 0; k < 10; k++) {
    const m = P2_MOVES[k];
    const face = (m / 3) | 0;
    const times = (m % 3) + 1;
    for (let c = 0; c < 40320; c++) {
      permUnrank(c, 8, perm);
      for (let i = 0; i < 8; i++) nperm[i] = perm[i];
      for (let t = 0; t < times; t++) {
        const tmp = nperm.slice();
        for (let to = 0; to < 8; to++) nperm[to] = tmp[BASIC_CP[face][to]];
      }
      cpMove2[k * 40320 + c] = permRank(nperm);
    }
    // Edge tables must be built on the full 12-edge permutation: a single
    // quarter turn of R/L/F/B (inside an R2/L2/F2/B2) moves UD edges into
    // slice positions and back, so an 8-element UD-only array cannot hold
    // the intermediate state. Only the finished move preserves the split.
    for (let e = 0; e < 40320; e++) {
      permUnrank(e, 8, eperm);
      for (let i = 0; i < 8; i++) eperm12[i] = eperm[i];
      for (let i = 8; i < 12; i++) eperm12[i] = i;
      for (let i = 0; i < 12; i++) neperm12[i] = eperm12[i];
      for (let t = 0; t < times; t++) {
        const tmp = neperm12.slice();
        for (let to = 0; to < 12; to++) neperm12[to] = tmp[BASIC_EP[face][to]];
      }
      epMove2[k * 40320 + e] = permRank(neperm12.slice(0, 8));
    }
    for (let s = 0; s < 24; s++) {
      permUnrank(s, 4, sperm);
      for (let i = 0; i < 8; i++) eperm12[i] = i;
      for (let i = 0; i < 4; i++) eperm12[8 + i] = 8 + sperm[i];
      for (let i = 0; i < 12; i++) neperm12[i] = eperm12[i];
      for (let t = 0; t < times; t++) {
        const tmp = neperm12.slice();
        for (let to = 0; to < 12; to++) neperm12[to] = tmp[BASIC_EP[face][to]];
      }
      spMove2[k * 24 + s] = permRank(neperm12.slice(8, 12).map((x) => x - 8));
    }
  }
}

// --- pruning tables (BFS distances from solved) ----------------------------
// TF: twist x flip (2187*2048), TS: twist x slice, FS: flip x slice,
// CPS: corner perm x slice, EPS: edge perm x slice. Int8, -1 = unvisited.
let TF: Int8Array;
let TS: Int8Array;
let FS: Int8Array;
let CPS: Int8Array;
let EPS: Int8Array;
let USE_TF = true;

function bfs2(
  nA: number,
  nB: number,
  moveA: Uint16Array | Uint8Array,
  sizeA: number,
  moveB: Uint16Array | Uint8Array,
  sizeB: number,
  start: number,
): Int8Array {
  const total = nA * nB;
  const dist = new Int8Array(total);
  dist.fill(-1);
  const queue = new Int32Array(total);
  let qh = 0;
  let qt = 0;
  dist[start] = 0;
  queue[qt++] = start;
  const nMoves = moveA.length / sizeA;
  while (qh < qt) {
    const s = queue[qh++];
    const a = (s / nB) | 0;
    const b = s - a * nB;
    const d = dist[s];
    const nd = d + 1;
    for (let m = 0; m < nMoves; m++) {
      const na = moveA[m * sizeA + a];
      const nb = moveB[m * sizeB + b];
      const ns = na * nB + nb;
      if (dist[ns] === -1) {
        dist[ns] = nd;
        queue[qt++] = ns;
      }
    }
  }
  return dist;
}

// Slice coordinate of the solved cube (slice edges at positions 8..11):
// C(8,1)+C(9,2)+C(10,3)+C(11,4) = 494. The twist/flip/corner/edge
// coordinates of the solved cube are all 0; the slice one is not, so the
// BFS of a table that involves slice must start there.
const SOLVED_SLICE = 494;

function buildPruningTables(): void {
  TS = bfs2(2187, 495, twistMove, 2187, sliceMove, 495, SOLVED_SLICE);
  FS = bfs2(2048, 495, flipMove, 2048, sliceMove, 495, SOLVED_SLICE);
  if (USE_TF) TF = bfs2(2187, 2048, twistMove, 2187, flipMove, 2048, 0);
  CPS = bfs2(40320, 24, cpMove2, 40320, spMove2, 24, 0);
  EPS = bfs2(40320, 24, epMove2, 40320, spMove2, 24, 0);
}

function h1(tw: number, fl: number, sl: number): number {
  let h = TS[tw * 495 + sl];
  const hfs = FS[fl * 495 + sl];
  if (hfs > h) h = hfs;
  if (USE_TF) {
    const htf = TF[tw * 2048 + fl];
    if (htf > h) h = htf;
  }
  return h;
}
function h2(cp: number, ep: number, sp: number): number {
  const a = CPS[cp * 24 + sp];
  const b = EPS[ep * 24 + sp];
  return a > b ? a : b;
}

// Cube -> coordinates.
function coordsOf(c: Cubie): { tw: number; fl: number; sl: number } {
  return { tw: twistEncode(c.co), fl: flipEncode(c.eo), sl: sliceEncode(c.ep) };
}
function phase2CoordsOf(c: Cubie): { cp: number; ep: number; sp: number } {
  const cp = permRank(c.cp);
  const ep8 = permRank(c.ep.slice(0, 8));
  const sp = permRank(c.ep.slice(8, 12).map((x) => x - 8));
  return { cp, ep: ep8, sp };
}

// ---------------------------------------------------------------------------
// Search.
// ---------------------------------------------------------------------------

const OPP = [3, 4, 5, 0, 1, 2]; // opposite face

type Ctx = {
  nodes: number;
  nodeLimit: number;
  aborted: boolean;
  best: number;
  bestMoves: number[] | null;
  orig: Cubie;
};

type Endpoint = {
  d1: number;
  path: number[];
  cp: number;
  ep: number;
  sp: number;
  h2v: number;
};

// Enumerate phase-1 endpoints (states in H) up to depth D, by DFS with the
// h1 pruning tables. Endpoints are deduplicated by their H-state (the
// phase-2 problem depends only on that state) and capped per first move so
// the list stays diverse. Paths that pass through H are recorded and the
// search continues deeper, so longer phase-1 routes are found too.
function enumeratePhase1(
  ctx: Ctx,
  start: Cubie,
  D: number,
  capPerFirst: number,
  capTotal: number,
  stopAtFirst: boolean,
  enumNodeCap: number,
  seen: Set<number>,
): Endpoint[] {
  const out: Endpoint[] = [];
  const firstCount = new Array<number>(18).fill(0);
  const firstDone = new Array<boolean>(18).fill(false);
  const path = new Array<number>(D);
  const startCoords = coordsOf(start);
  let stopped = false;

  function record(depth: number): void {
    const c = cloneCubie(start);
    applyMoves(c, path.slice(0, depth));
    const p2 = phase2CoordsOf(c);
    const key = (p2.cp * 40320 + p2.ep) * 24 + p2.sp;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ d1: depth, path: path.slice(0, depth), cp: p2.cp, ep: p2.ep, sp: p2.sp, h2v: h2(p2.cp, p2.ep, p2.sp) });
    const fm = path[0];
    firstCount[fm]++;
    if (firstCount[fm] >= capPerFirst) firstDone[fm] = true;
    if (stopAtFirst) stopped = true;
  }

  function dfs(depth: number, tw: number, fl: number, sl: number, lastFace: number): void {
    if (stopped || ctx.aborted) return;
    if (depth >= 1 && firstDone[path[0]]) return;
    if (ctx.nodes > enumNodeCap) {
      stopped = true;
      return;
    }
    ctx.nodes++;
    if ((ctx.nodes & 1023) === 0 && ctx.nodes > ctx.nodeLimit) {
      ctx.aborted = true;
      return;
    }
    const h = h1(tw, fl, sl);
    if (depth + h > D) return;
    if (depth + h >= ctx.best) return;
    // In H iff twist = 0, flip = 0 and the slice edges are in the middle
    // layer, i.e. slice coordinate 494 (the solved slice coordinate).
    if (depth > 0 && tw === 0 && fl === 0 && sl === SOLVED_SLICE) record(depth);
    if (stopped || ctx.aborted) return;
    if (depth === D) return;
    if (out.length >= capTotal) return;
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (face === lastFace) continue;
      if (lastFace >= 0 && face === OPP[lastFace] && face < lastFace) continue;
      if (depth === 0 && firstDone[m]) continue;
      path[depth] = m;
      dfs(
        depth + 1,
        twistMove[m * 2187 + tw],
        flipMove[m * 2048 + fl],
        sliceMove[m * 495 + sl],
        face,
      );
      if (stopped || ctx.aborted) return;
      if (depth >= 1 && firstDone[path[0]]) return;
      if (out.length >= capTotal) return;
    }
  }

  dfs(0, startCoords.tw, startCoords.fl, startCoords.sl, -1);
  return out;
}

// Minimal phase-1 depth (IDA* with h1, first endpoint only).
function minPhase1Depth(ctx: Ctx, c: Cubie): number {
  const s = coordsOf(c);
  for (let D = h1(s.tw, s.fl, s.sl); D <= 12; D++) {
    const eps = enumeratePhase1(ctx, c, D, 1, 1, true, ctx.nodeLimit, new Set<number>());
    if (eps.length > 0) return D;
    if (ctx.aborted) return 12;
  }
  return 12;
}

// Phase-2 IDA*: optimal solution inside H for one endpoint, up to maxDepth.
// nodeCap bounds this one search (a single endpoint whose true distance is
// far above its heuristic could otherwise eat the whole cube budget).
// Returns the move list (phase-2 move numbers) or null.
function searchPhase2(ctx: Ctx, cp0: number, ep0: number, sp0: number, maxDepth: number, nodeCap: number): number[] | null {
  if (maxDepth > 18) maxDepth = 18;
  const path = new Array<number>(18);
  let foundLen = -1;
  let overCap = false;

  // Candidate moves with their resulting h2, for ordering.
  const candH = new Array<number>(10);
  const candK = new Array<number>(10);

  function dfs(depth: number, maxD: number, cp: number, ep: number, sp: number, lastFace: number): boolean {
    if (ctx.aborted || overCap) return false;
    if (ctx.nodes > nodeCap) {
      overCap = true;
      return false;
    }
    ctx.nodes++;
    if ((ctx.nodes & 1023) === 0 && ctx.nodes > ctx.nodeLimit) {
      ctx.aborted = true;
      return false;
    }
    if (cp === 0 && ep === 0 && sp === 0) {
      foundLen = depth;
      return true;
    }
    if (depth === maxD) return false;
    const h = h2(cp, ep, sp);
    if (depth + h > maxD) return false;
    // Order the candidate moves by resulting h2 (most promising first).
    let n = 0;
    for (let k = 0; k < 10; k++) {
      const m = P2_MOVES[k];
      const face = (m / 3) | 0;
      if (face === lastFace) continue;
      if (lastFace >= 0 && face === OPP[lastFace] && face < lastFace) continue;
      const ncp = cpMove2[k * 40320 + cp];
      const nep = epMove2[k * 40320 + ep];
      const nsp = spMove2[k * 24 + sp];
      candH[n] = h2(ncp, nep, nsp);
      candK[n] = k;
      n++;
    }
    // Insertion sort by candH ascending (n <= 10).
    for (let i = 1; i < n; i++) {
      const hk = candH[i];
      const kk = candK[i];
      let j = i - 1;
      while (j >= 0 && candH[j] > hk) {
        candH[j + 1] = candH[j];
        candK[j + 1] = candK[j];
        j--;
      }
      candH[j + 1] = hk;
      candK[j + 1] = kk;
    }
    for (let i = 0; i < n; i++) {
      const k = candK[i];
      const m = P2_MOVES[k];
      path[depth] = m;
      if (
        dfs(
          depth + 1,
          maxD,
          cpMove2[k * 40320 + cp],
          epMove2[k * 40320 + ep],
          spMove2[k * 24 + sp],
          (m / 3) | 0,
        )
      )
        return true;
      if (ctx.aborted) return false;
    }
    return false;
  }

  const h0 = h2(cp0, ep0, sp0);
  for (let d = h0; d <= maxDepth; d++) {
    foundLen = -1;
    if (dfs(0, d, cp0, ep0, sp0, -1)) return path.slice(0, foundLen);
    if (ctx.aborted || overCap) return null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Whole-cube rotations (multi-axis). A rotation is a signed permutation of
// the 3D coordinates; conjugating the cube by it swaps which face pair is
// the "vertical" axis of the two-phase search.
// ---------------------------------------------------------------------------

type Vec3 = [number, number, number];
const FACE_NORMALS: Vec3[] = [
  [0, 1, 0],
  [1, 0, 0],
  [0, 0, 1],
  [0, -1, 0],
  [-1, 0, 0],
  [0, 0, -1],
];

function slotGeometry(): { pos: Vec3[]; nor: Vec3[] } {
  const pos: Vec3[] = new Array<Vec3>(54);
  const nor: Vec3[] = new Array<Vec3>(54);
  for (let f = 0; f < 6; f++) {
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const i = f * 9 + r * 3 + c;
        if (f === 0) {
          pos[i] = [c - 1, 1, r - 1];
          nor[i] = [0, 1, 0];
        } else if (f === 1) {
          pos[i] = [1, 1 - r, 1 - c];
          nor[i] = [1, 0, 0];
        } else if (f === 2) {
          pos[i] = [c - 1, 1 - r, 1];
          nor[i] = [0, 0, 1];
        } else if (f === 3) {
          pos[i] = [c - 1, -1, 1 - r];
          nor[i] = [0, -1, 0];
        } else if (f === 4) {
          pos[i] = [-1, 1 - r, c - 1];
          nor[i] = [-1, 0, 0];
        } else {
          pos[i] = [1 - c, 1 - r, -1];
          nor[i] = [0, 0, -1];
        }
      }
    }
  }
  return { pos, nor };
}

// Build the facelet permutation of a rotation: perm[new slot] = old slot.
function rotationPerm(
  apply: (v: Vec3) => Vec3,
  applyInv: (v: Vec3) => Vec3,
): number[] {
  const { pos, nor } = slotGeometry();
  const byKey = new Map<string, number>();
  for (let i = 0; i < 54; i++) {
    byKey.set(pos[i].join(',') + '|' + nor[i].join(','), i);
  }
  const perm = new Array<number>(54);
  for (let i = 0; i < 54; i++) {
    const p = applyInv(pos[i]);
    const n = applyInv(nor[i]);
    const old = byKey.get(p.join(',') + '|' + n.join(','));
    if (old === undefined) throw new Error('rotation geometry mismatch');
    perm[i] = old;
  }
  return perm;
}

function rotateFacelets(s: string, perm: number[]): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 54; i++) out[i] = s[perm[i]];
  return out.join('');
}

// Face map of a rotation: rhoFace[F] = face whose normal is M(normal of F).
function rotationFaceMap(apply: (v: Vec3) => Vec3): number[] {
  const map = new Array<number>(6);
  for (let f = 0; f < 6; f++) {
    const n = apply(FACE_NORMALS[f]);
    for (let g = 0; g < 6; g++) {
      const ng = FACE_NORMALS[g];
      if (ng[0] === n[0] && ng[1] === n[1] && ng[2] === n[2]) map[f] = g;
    }
  }
  return map;
}

type Axis = {
  // Cubie of the rotation (null = identity axis).
  rho: Cubie | null;
  // invFaceMap[face in the axis frame] = face in the original frame.
  invFaceMap: number[];
};

const SOLVED_STR = 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB';

function buildAxes(): Axis[] {
  const axes: Axis[] = [{ rho: null, invFaceMap: [0, 1, 2, 3, 4, 5] }];
  const rots: { apply: (v: Vec3) => Vec3; applyInv: (v: Vec3) => Vec3 }[] = [
    // R -> U (rotate about the F axis).
    { apply: (v) => [-v[1], v[0], v[2]], applyInv: (v) => [v[1], -v[0], v[2]] },
    // F -> U (rotate about the R axis).
    { apply: (v) => [v[0], v[2], -v[1]], applyInv: (v) => [v[0], -v[2], v[1]] },
  ];
  for (const r of rots) {
    const perm = rotationPerm(r.apply, r.applyInv);
    const rho = fromFacelets(rotateFacelets(SOLVED_STR, perm));
    if (rho === null) throw new Error('rotation cubie failed');
    // Conjugation by rho maps a move on face F to a move on face
    // rotationFaceMap(applyInv)[F]. A solution M* of the conjugated cube
    // rho*C*rho^-1 translates back as conjugation by rho^-1, i.e. by the
    // INVERSE of that map.
    const conjMap = rotationFaceMap(r.applyInv);
    const invFaceMap = new Array<number>(6);
    for (let f = 0; f < 6; f++) invFaceMap[conjMap[f]] = f;
    axes.push({ rho, invFaceMap });
  }
  return axes;
}

function conjugate(c: Cubie, rho: Cubie): Cubie {
  return multiplyInto(multiplyInto(rho, c), invertCubie(rho));
}

function translateMoves(moves: number[], faceMap: number[]): number[] {
  return moves.map((m) => faceMap[(m / 3) | 0] * 3 + (m % 3));
}

// Invert a move list: reverse the order and invert each move. A solution
// of the inverse cube, inverted this way, solves the original cube.
function invertMoves(moves: number[]): number[] {
  return moves
    .slice()
    .reverse()
    .map((m) => ((m / 3) | 0) * 3 + (2 - (m % 3)) % 3);
}

// ---------------------------------------------------------------------------
// Driver: solve one cube, best over axes and phase-1 depths.
// ---------------------------------------------------------------------------

function envInt(name: string, def: number): number {
  const v = process.env[name];
  if (v === undefined || v === '') return def;
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : def;
}

const NODES_PER_CUBE = envInt('RUBIK_NODES_PER_CUBE', 25000000);
// Budget for the inverse-cube search (only run when the direct result is
// at or above INV_THRESHOLD; the two-phase optimum is not symmetric under
// inversion, so the inverse often finds a shorter total).
const NODES_PER_CUBE_INV = envInt('RUBIK_NODES_PER_CUBE_INV', 20000000);
const INV_THRESHOLD = envInt('RUBIK_INV_THRESHOLD', 19);
const CAP_FIRST = envInt('RUBIK_CAP_FIRST', 1500);
const CAP_TOTAL = envInt('RUBIK_CAP_TOTAL', 20000);
// Nodes one phase-2 search may spend on a single endpoint.
const P2_NODE_CAP = envInt('RUBIK_P2_NODE_CAP', 200000);
if (process.env.RUBIK_USE_TF === '0') USE_TF = false;

const AXES: Axis[] = buildAxes();

type SolveResult = { moves: number[]; nodes: number; best: number };

function solveWithAxes(orig: Cubie, nodeLimit: number): SolveResult {
  const ctx: Ctx = { nodes: 0, nodeLimit, aborted: false, best: Infinity, bestMoves: null, orig };
  const axisData = AXES.map((ax) => {
    const cStar = ax.rho ? conjugate(orig, ax.rho) : orig;
    const d1min = minPhase1Depth(ctx, cStar);
    // Endpoints already phase-2'd (by H-state key) are never re-done: a
    // later pass only reaches the same H-state at a larger d1, which can
    // only give a worse total.
    const seen = new Set<number>();
    return { ax, cStar, d1min, seen, maxD: d1min - 1 };
  });

  outer: for (let extra = 0; extra <= 4; extra++) {
    for (const ad of axisData) {
      if (ctx.aborted || ctx.best <= 16) break outer;
      const D = Math.min(12, ad.d1min + extra);
      if (D <= ad.maxD) continue;
      ad.maxD = D;
      // One enumeration pass may spend at most half of the cube's remaining
      // budget, so no single pass starves the other axes/depths.
      const enumCap =
        ctx.nodes + Math.max(150000, ((ctx.nodeLimit - ctx.nodes) / 2) | 0);
      const eps = enumeratePhase1(ctx, ad.cStar, D, CAP_FIRST, CAP_TOTAL, false, enumCap, ad.seen);
      eps.sort((a, b) => a.d1 + a.h2v - (b.d1 + b.h2v));
      for (const ep of eps) {
        if (ctx.aborted || ctx.best <= 16) break;
        const limit = Math.min(18, ctx.best - ep.d1 - 1);
        if (limit < ep.h2v) continue;
        const sol2 = searchPhase2(ctx, ep.cp, ep.ep, ep.sp, limit, ctx.nodes + P2_NODE_CAP);
        if (sol2 === null) continue;
        const total = ep.d1 + sol2.length;
        // Shortening across the phase boundary can save up to 2 moves.
        if (total - 2 >= ctx.best) continue;
        const movesOrig = shortenMoves(translateMoves(ep.path.concat(sol2), ad.ax.invFaceMap));
        const test = cloneCubie(orig);
        applyMoves(test, movesOrig);
        if (isSolved(test) && movesOrig.length < ctx.best) {
          ctx.best = movesOrig.length;
          ctx.bestMoves = movesOrig;
        }
      }
    }
  }

  if (ctx.bestMoves !== null) {
    return { moves: ctx.bestMoves, nodes: ctx.nodes, best: ctx.best };
  }
  // Fallback: unbounded two-phase on the identity axis. Phase-1 depth is at
  // most 12 and phase-2 at most 18, so this always finds a solution.
  const fb: Ctx = { nodes: 0, nodeLimit: Infinity, aborted: false, best: Infinity, bestMoves: null, orig };
  const s = coordsOf(orig);
  for (let D = h1(s.tw, s.fl, s.sl); D <= 12; D++) {
    const eps = enumeratePhase1(fb, orig, D, 1, 1, true, Infinity, new Set<number>());
    if (eps.length === 0) continue;
    const sol2 = searchPhase2(fb, eps[0].cp, eps[0].ep, eps[0].sp, 18, Infinity);
    if (sol2 !== null) {
      const moves = shortenMoves(eps[0].path.concat(sol2));
      const test = cloneCubie(orig);
      applyMoves(test, moves);
      if (isSolved(test)) return { moves, nodes: ctx.nodes, best: moves.length };
    }
  }
  return { moves: [], nodes: ctx.nodes, best: 0 };
}

function solveOne(orig: Cubie): SolveResult {
  const direct = solveWithAxes(orig, NODES_PER_CUBE);
  if (direct.best < INV_THRESHOLD && (direct.moves.length > 0 || isSolved(orig))) return direct;
  // The two-phase optimum is not symmetric under inversion: the inverse
  // cube often admits a shorter total, so solve it too when the direct
  // result is still long (or when the direct search failed outright).
  const invRes = solveWithAxes(invertCubie(orig), NODES_PER_CUBE_INV);
  if (invRes.moves.length === 0 || invRes.best >= direct.best) return direct;
  const back = shortenMoves(invertMoves(invRes.moves));
  const test = cloneCubie(orig);
  applyMoves(test, back);
  if (isSolved(test) && back.length < direct.best) {
    return { moves: back, nodes: direct.nodes + invRes.nodes, best: back.length };
  }
  return direct;
}

// ---------------------------------------------------------------------------
// Main.
// ---------------------------------------------------------------------------

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

function main(): void {
  buildMoveTables();
  buildPruningTables();
  for (const id of readdirSync(INPUT_DIR).sort()) {
    const text = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
    const cube = fromFacelets(text);
    let moves: number[] = [];
    let nodes = 0;
    let best = 0;
    if (cube !== null) {
      const r = solveOne(cube);
      moves = r.moves;
      nodes = r.nodes;
      best = r.best;
    }
    mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
    writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), movesToString(moves) + '\n');
    console.error(`${id}: ${moves.length} moves (best=${best}) nodes=${nodes}`);
  }
}

main();
