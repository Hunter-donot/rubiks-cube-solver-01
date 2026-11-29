// Rubik's Cube solver V4 — fresh implementation (no code from earlier entries).
// Approach: Kociemba two-phase (phase-1 to G1, optimal phase-2), plus
//   * phase-2.5: from each phase-1 endpoint, a small full-group IDA* (all 18
//     moves, lower-bound tables) that may leave G1 and shave a move off the
//     phase-2 optimum, and
//   * peephole shortening: sliding windows of the final solution are replaced
//     by shorter equivalents found with a small IDA*.
// Deterministic: every search is capped by a node count, never by wall clock.
// Node 22, no dependencies, only node built-ins. Reads /input/<id>/cube.txt
// (54-letter Kociemba facelet string), writes /output/<id>/solution.txt.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const MOVE_NAMES = ['U', 'U2', "U'", 'R', 'R2', "R'", 'F', 'F2', "F'", 'D', 'D2', "D'", 'L', 'L2', "L'", 'B', 'B2', "B'"];

// Corners URF,UFL,ULB,UBR,DFR,DLF,DBL,DRB ; edges UR,UF,UL,UB,DR,DF,DL,DB,FR,FL,BL,BR.
// The six face turns as cubie permutations and orientation changes.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// The 18 moves: m = face*3 + power (0 quarter, 1 half, 2 counter-quarter),
// each a face turn applied (power+1) times.
const MOVE_CP: number[][] = [];
const MOVE_CO: number[][] = [];
const MOVE_EP: number[][] = [];
const MOVE_EO: number[][] = [];
for (let face = 0; face < 6; face++) {
  for (let power = 0; power < 3; power++) {
    let cp = [0, 1, 2, 3, 4, 5, 6, 7];
    let co = [0, 0, 0, 0, 0, 0, 0, 0];
    let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    let eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const B = BASIC[face];
    for (let k = 0; k <= power; k++) {
      const ncp = new Array(8);
      const nco = new Array(8);
      const nep = new Array(12);
      const neo = new Array(12);
      for (let to = 0; to < 8; to++) { const fr = B.cp[to]; ncp[to] = cp[fr]; nco[to] = (co[fr] + B.co[to]) % 3; }
      for (let to = 0; to < 12; to++) { const fr = B.ep[to]; nep[to] = ep[fr]; neo[to] = (eo[fr] + B.eo[to]) % 2; }
      cp = ncp; co = nco; ep = nep; eo = neo;
    }
    MOVE_CP.push(cp); MOVE_CO.push(co); MOVE_EP.push(ep); MOVE_EO.push(eo);
  }
}

// Phase-2 moves: quarter turns of U and D, half turns of R, L, F, B.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
// Allowed next moves after move m (no same face twice; opposite faces only in
// one order: U then D ok, D then U not; R then L ok, L then R not;
// F then B ok, B then F not). Faces order U,R,F,D,L,B; opposite: U<->D, R<->L, F<->B.
const OPP_FACE = [3, 4, 5, 0, 1, 2];
const ALLOWED: number[][] = [];
for (let m = 0; m < 18; m++) {
  const face = (m / 3) | 0;
  const list: number[] = [];
  for (let n = 0; n < 18; n++) {
    const nf = (n / 3) | 0;
    if (nf === face) continue;
    if (nf === OPP_FACE[face] && OPP_FACE[face] < face) continue;
    list.push(n);
  }
  ALLOWED.push(list);
}
const ALL_MOVES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];

// ---------- combinatorics ----------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function cnk(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) s = (s * (n - i)) / (i + 1);
  return Math.round(s);
}
function permToIndex(p: number[]): number {
  const n = p.length;
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx = idx * (n - i) + c;
  }
  return idx;
}
function indexToPerm(idx: number, n: number, out: number[]): number[] {
  const rem: number[] = [];
  for (let i = 0; i < n; i++) rem.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const c = (idx / f) | 0;
    idx -= c * f;
    out[i] = rem[c];
    rem.splice(c, 1);
  }
  return out;
}
function combRank(set: number[]): number {
  let r = 0;
  for (let i = 0; i < set.length; i++) r += cnk(set[i], i + 1);
  return r;
}
function combUnrank(rank: number, k: number, n: number, out: number[]): number[] {
  let x = n - 1;
  for (let i = k - 1; i >= 0; i--) {
    while (cnk(x, i + 1) > rank) x--;
    out[i] = x;
    rank -= cnk(x, i + 1);
    x--;
  }
  return out;
}

// ---------- facelet parsing (Kociemba order, faces U,R,F,D,L,B) ----------
const fl = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fl('U', 9), fl('R', 1), fl('F', 3)], [fl('U', 7), fl('F', 1), fl('L', 3)],
  [fl('U', 1), fl('L', 1), fl('B', 3)], [fl('U', 3), fl('B', 1), fl('R', 3)],
  [fl('D', 3), fl('F', 9), fl('R', 7)], [fl('D', 1), fl('L', 9), fl('F', 7)],
  [fl('D', 7), fl('B', 9), fl('L', 7)], [fl('D', 9), fl('R', 9), fl('B', 7)],
];
const EDGE_FACELET = [
  [fl('U', 6), fl('R', 2)], [fl('U', 8), fl('F', 2)], [fl('U', 4), fl('L', 2)], [fl('U', 2), fl('B', 2)],
  [fl('D', 6), fl('R', 8)], [fl('D', 2), fl('F', 8)], [fl('D', 4), fl('L', 8)], [fl('D', 8), fl('B', 8)],
  [fl('F', 6), fl('R', 4)], [fl('F', 4), fl('L', 6)], [fl('B', 6), fl('L', 4)], [fl('B', 4), fl('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
interface Cubies { cp: number[]; co: number[]; ep: number[]; eo: number[]; }
function parseCube(s: string): Cubies | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j; co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}
function applyMoves(c: Cubies, moves: number[]): Cubies {
  const cp = c.cp.slice();
  const co = c.co.slice();
  const ep = c.ep.slice();
  const eo = c.eo.slice();
  for (const m of moves) {
    const mp = MOVE_CP[m];
    const mc = MOVE_CO[m];
    const me = MOVE_EP[m];
    const md = MOVE_EO[m];
    const ncp = new Array(8);
    const nco = new Array(8);
    const nep = new Array(12);
    const neo = new Array(12);
    for (let to = 0; to < 8; to++) { const fr = mp[to]; ncp[to] = cp[fr]; nco[to] = (co[fr] + mc[to]) % 3; }
    for (let to = 0; to < 12; to++) { const fr = me[to]; nep[to] = ep[fr]; neo[to] = (eo[fr] + md[to]) % 2; }
    for (let i = 0; i < 8; i++) { cp[i] = ncp[i]; co[i] = nco[i]; }
    for (let i = 0; i < 12; i++) { ep[i] = nep[i]; eo[i] = neo[i]; }
  }
  return { cp, co, ep, eo };
}
function isSolved(c: Cubies): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ---------- Kociemba coordinates ----------
// twist: corner orientations (first 7 corners, base 3) -> 0..2186
// flip: edge orientations (first 11 edges, base 2) -> 0..2047
// slice: positions of the 4 E-slice edges (pieces 8..11) -> 0..494
// cperm: corner permutation -> 0..40319
// epud: permutation of the 8 U/D edges (pieces 0..7) in position order -> 0..40319
// epe: permutation of the 4 E-slice edges (pieces 8..11) in position order -> 0..23
function twistOf(co: number[]): number {
  let idx = 0;
  for (let i = 0; i < 7; i++) idx = idx * 3 + co[i];
  return idx;
}
function flipOf(eo: number[]): number {
  let idx = 0;
  for (let i = 0; i < 11; i++) idx = idx * 2 + eo[i];
  return idx;
}
function sliceOf(ep: number[]): number {
  // Positions of the 4 E-slice pieces, flipped (p -> 11-p) so the solved
  // cube (E edges at 8..11) has coordinate 0, the identity of the tables.
  const set: number[] = [];
  for (let p = 0; p < 12; p++) if (ep[p] >= 8) set.push(11 - p);
  set.sort((a, b) => a - b);
  return combRank(set);
}
function cpermOf(cp: number[]): number { return permToIndex(cp); }
function epudOf(ep: number[]): number {
  const seq: number[] = [];
  for (let p = 0; p < 12; p++) if (ep[p] < 8) seq.push(ep[p]);
  return permToIndex(seq);
}
function epeOf(ep: number[]): number {
  const seq: number[] = [];
  for (let p = 0; p < 12; p++) if (ep[p] >= 8) seq.push(ep[p] - 8);
  return permToIndex(seq);
}
function coordsOf(c: Cubies): number[] {
  return [twistOf(c.co), flipOf(c.eo), sliceOf(c.ep), cpermOf(c.cp), epudOf(c.ep), epeOf(c.ep)];
}


// ---------- coordinate move tables ----------
// Single-coordinate tables: [index * 18 + move] -> new index. These are
// well defined on their own: twist, flip, slice, corner permutation.
// (The U/D and E edge permutations are NOT well defined on their own under
// all 18 moves -- their transition also needs the slice -- so they are only
// built for phase 2, where the slice is fixed at 0.)
function buildCoordTables(): {
  tw: Uint16Array; fl: Uint16Array; sl: Uint16Array; cp: Uint16Array;
  eu2: Uint16Array; ee2: Uint8Array; sle: Uint16Array;
} {
  const tw = new Uint16Array(2187 * 18);
  const fl = new Uint16Array(2048 * 18);
  const sl = new Uint16Array(495 * 18);
  const cpT = new Uint16Array(40320 * 18);
  const eu2 = new Uint16Array(40320 * 18);
  const ee2 = new Uint8Array(24 * 18);
  const sle = new Uint16Array(11880 * 18);
  const co = new Array(8);
  const nco = new Array(8);
  const cpA = new Array(8);
  const ncp = new Array(8);
  const eo = new Array(12);
  const neo = new Array(12);
  const coFromIdx = (idx: number): void => {
    let s = 0;
    for (let i = 6; i >= 0; i--) { co[i] = idx % 3; s += co[i]; idx = (idx / 3) | 0; }
    co[7] = (3 - (s % 3)) % 3;
  };
  const eoFromIdx = (idx: number): void => {
    let s = 0;
    for (let i = 10; i >= 0; i--) { eo[i] = idx % 2; s += eo[i]; idx = (idx / 2) | 0; }
    eo[11] = s % 2;
  };
  const posPerm = (m: number): number[] => {
    const pp = new Array(12);
    for (let to = 0; to < 12; to++) pp[MOVE_EP[m][to]] = to;
    return pp;
  };
  const PP: number[][] = [];
  for (let m = 0; m < 18; m++) PP.push(posPerm(m));
  for (let idx = 0; idx < 2187; idx++) {
    coFromIdx(idx);
    for (let m = 0; m < 18; m++) {
      const mp = MOVE_CP[m];
      const mc = MOVE_CO[m];
      for (let to = 0; to < 8; to++) nco[to] = (co[mp[to]] + mc[to]) % 3;
      tw[idx * 18 + m] = twistOf(nco);
    }
  }
  for (let idx = 0; idx < 2048; idx++) {
    eoFromIdx(idx);
    for (let m = 0; m < 18; m++) {
      const me = MOVE_EP[m];
      const md = MOVE_EO[m];
      for (let to = 0; to < 12; to++) neo[to] = (eo[me[to]] + md[to]) % 2;
      fl[idx * 18 + m] = flipOf(neo);
    }
  }
  for (let idx = 0; idx < 495; idx++) {
    const set = new Array(4);
    combUnrank(idx, 4, 12, set);
    for (let m = 0; m < 18; m++) {
      const pp = PP[m];
      // set holds FLIPPED positions (see sliceOf); unflip, apply pp, flip back.
      const ns = set.map((q) => 11 - pp[11 - q]).sort((a, b) => a - b);
      sl[idx * 18 + m] = combRank(ns);
    }
  }
  for (let idx = 0; idx < 40320; idx++) {
    indexToPerm(idx, 8, cpA);
    for (let m = 0; m < 18; m++) {
      const mp = MOVE_CP[m];
      for (let to = 0; to < 8; to++) ncp[to] = cpA[mp[to]];
      cpT[idx * 18 + m] = permToIndex(ncp);
    }
  }
  // Phase-2 edge tables (slice fixed at 0: U/D pieces sit at positions 0..7,
  // E pieces at 8..11). newSeq[newPos] = oldSeq[oldPos].
  for (let idx = 0; idx < 40320; idx++) {
    const seq = new Array(8);
    indexToPerm(idx, 8, seq);
    for (let m = 0; m < 18; m++) {
      const pp = PP[m];
      const ns = new Array(8);
      for (let i = 0; i < 8; i++) ns[pp[i]] = seq[i];
      eu2[idx * 18 + m] = permToIndex(ns);
    }
  }
  for (let idx = 0; idx < 24; idx++) {
    const seq = new Array(4);
    indexToPerm(idx, 4, seq);
    for (let m = 0; m < 18; m++) {
      const pp = PP[m];
      const ns = new Array(4);
      for (let i = 0; i < 4; i++) ns[pp[8 + i] - 8] = seq[i];
      ee2[idx * 18 + m] = permToIndex(ns);
    }
  }
  // Combined (slice, epe) move table: index = slice*24 + epe (11880 states).
  for (let idx = 0; idx < 11880; idx++) {
    const slIdx = (idx / 24) | 0;
    const eeIdx = idx % 24;
    const set = new Array(4);
    combUnrank(slIdx, 4, 12, set);
    const seq = new Array(4);
    indexToPerm(eeIdx, 4, seq);
    for (let m = 0; m < 18; m++) {
      const pp = PP[m];
      // set holds FLIPPED positions; new flipped position of the piece that
      // sat at flipped position set[i] is 11 - pp[11 - set[i]].
      const nset = set.map((q) => 11 - pp[11 - q]).sort((a, b) => a - b);
      const ns = new Array(4);
      for (let i = 0; i < 4; i++) {
        // seq[i] is the piece at the i-th smallest ORIGINAL E position, which
        // is flipped position set[3-i]; it moves to flipped position
        // 11 - pp[11 - set[3-i]]. ns is indexed by ascending ORIGINAL
        // position = descending flipped position, hence the 3 - index.
        ns[3 - nset.indexOf(11 - pp[11 - set[3 - i]])] = seq[i];
      }
      sle[idx * 18 + m] = combRank(nset) * 24 + permToIndex(ns);
    }
  }
  return { tw, fl, sl, cp: cpT, eu2, ee2, sle };
}

// ---------- pruning tables (BFS distances) ----------
// BFS over one coordinate with a move table and a move list.
function bfsDist(size: number, table: Uint16Array | Uint8Array, moves: number[], start: number): Uint8Array {
  const dist = new Uint8Array(size).fill(255);
  dist[start] = 0;
  let frontier = new Uint32Array(1024);
  frontier[0] = start;
  let flen = 1;
  let d = 0;
  while (flen > 0) {
    let next = new Uint32Array(Math.max(1024, flen * 2));
    let nlen = 0;
    for (let i = 0; i < flen; i++) {
      const base = frontier[i] * 18;
      for (let k = 0; k < moves.length; k++) {
        const ns = table[base + moves[k]];
        if (dist[ns] === 255) {
          dist[ns] = d + 1;
          if (nlen === next.length) { const g = new Uint32Array(next.length * 2); g.set(next.subarray(0, nlen)); next = g; }
          next[nlen++] = ns;
        }
      }
    }
    frontier = next;
    flen = nlen;
    d++;
  }
  return dist;
}
// BFS over a pair of coordinates (index = a * sizeB + b).
function bfsDist2(sizeA: number, sizeB: number, tableA: Uint16Array | Uint8Array, tableB: Uint16Array | Uint8Array, moves: number[], startA: number, startB: number): Uint8Array {
  const size = sizeA * sizeB;
  const dist = new Uint8Array(size).fill(255);
  dist[startA * sizeB + startB] = 0;
  let frontier = new Uint32Array(1024);
  frontier[0] = startA * sizeB + startB;
  let flen = 1;
  let d = 0;
  while (flen > 0) {
    let next = new Uint32Array(Math.max(1024, flen * 2));
    let nlen = 0;
    for (let i = 0; i < flen; i++) {
      const cur = frontier[i];
      const a = (cur / sizeB) | 0;
      const b = cur - a * sizeB;
      const ba = a * 18;
      const bb = b * 18;
      for (let k = 0; k < moves.length; k++) {
        const m = moves[k];
        const ns = tableA[ba + m] * sizeB + tableB[bb + m];
        if (dist[ns] === 255) {
          dist[ns] = d + 1;
          if (nlen === next.length) { const g = new Uint32Array(next.length * 2); g.set(next.subarray(0, nlen)); next = g; }
          next[nlen++] = ns;
        }
      }
    }
    frontier = next;
    flen = nlen;
    d++;
  }
  return dist;
}

interface Tables {
  tw: Uint16Array; fl: Uint16Array; sl: Uint16Array; cp: Uint16Array;
  eu2: Uint16Array; ee2: Uint8Array; sle: Uint16Array;
  // phase-1 pruning (all moves)
  twFl: Uint8Array; slFl: Uint8Array; slTw: Uint8Array;
  // phase-2 pruning (phase-2 moves only)
  cpEe: Uint8Array; euEe: Uint8Array;
  // phase-2.5 lower bounds (all moves, single coordinates)
  twD: Uint8Array; flD: Uint8Array; slD: Uint8Array; cpD: Uint8Array; sleD: Uint8Array;
}
function buildTables(): Tables {
  const t = buildCoordTables();
  const twFl = bfsDist2(2187, 2048, t.tw, t.fl, ALL_MOVES, 0, 0);
  const slFl = bfsDist2(495, 2048, t.sl, t.fl, ALL_MOVES, 0, 0);
  const slTw = bfsDist2(495, 2187, t.sl, t.tw, ALL_MOVES, 0, 0);
  const cpEe = bfsDist2(40320, 24, t.cp, t.ee2, P2_MOVES, 0, 0);
  const euEe = bfsDist2(40320, 24, t.eu2, t.ee2, P2_MOVES, 0, 0);
  const twD = bfsDist(2187, t.tw, ALL_MOVES, 0);
  const flD = bfsDist(2048, t.fl, ALL_MOVES, 0);
  const slD = bfsDist(495, t.sl, ALL_MOVES, 0);
  const cpD = bfsDist(40320, t.cp, ALL_MOVES, 0);
  const sleD = bfsDist(11880, t.sle, ALL_MOVES, 0);
  if (process.env.V4_DEBUG) {
    const stats = (name: string, a: Uint8Array): void => {
      let mx = 0, un = 0;
      for (let i = 0; i < a.length; i++) { if (a[i] === 255) un++; else if (a[i] > mx) mx = a[i]; }
      console.error(`TABLE ${name} size=${a.length} max=${mx} unvisited=${un}`);
    };
    stats('twFl', twFl); stats('slFl', slFl); stats('slTw', slTw);
    stats('cpEe', cpEe); stats('euEe', euEe);
    stats('twD', twD); stats('flD', flD); stats('slD', slD); stats('cpD', cpD); stats('sleD', sleD);
  }
  return { ...t, twFl, slFl, slTw, cpEe, euEe, twD, flD, slD, cpD, sleD };
}

// ---------- search scratch (reused, indexed by depth) ----------
// Each search kind gets its own scratch: the phase-2 / phase-2.5 searches
// run nested inside the phase-1 DFS, so sharing one scratch would clobber
// the phase-1 node's child list.
const MAXD = 24;
interface Scratch { data: Int32Array[]; h: Int32Array[]; idx: Int32Array[]; }
function makeScratch(): Scratch {
  const s: Scratch = { data: [], h: [], idx: [] };
  for (let d = 0; d < MAXD; d++) {
    s.data.push(new Int32Array(18 * 6));
    s.h.push(new Int32Array(18));
    s.idx.push(new Int32Array(18));
  }
  return s;
}
const S1 = makeScratch(); // phase-1 DFS
const S2 = makeScratch(); // phase-2 search
const S25 = makeScratch(); // phase-2.5 / full-group search
// phase-2 moves allowed after move m (subset of P2_MOVES)
const P2_ALLOWED: number[][] = [];
for (let m = 0; m < 18; m++) P2_ALLOWED.push(ALLOWED[m].filter((n) => P2_MOVES.includes(n)));

interface Counter { nodes: number; budget: number; }

// ---------- phase-2 search: optimal completion inside G1 ----------
// State (cp, eu, ee); moves P2_MOVES; pruning max(cpEe, euEe). Iterative
// deepening from the lower bound, so the first solution found is optimal.
function dfs2(T: Tables, cp: number, eu: number, ee: number, depth: number, bound: number, lastMove: number, ctr: Counter, path: Int8Array): number {
  if (ctr.nodes >= ctr.budget) return -2; // aborted
  ctr.nodes++;
  if (cp === 0 && eu === 0 && ee === 0) return depth;
  const h = Math.max(T.cpEe[cp * 24 + ee], T.euEe[eu * 24 + ee]);
  if (depth + h > bound) return -1;
  const moves = lastMove < 0 ? P2_MOVES : P2_ALLOWED[lastMove];
  const cd = S2.data[depth];
  const ch = S2.h[depth];
  const ci = S2.idx[depth];
  let n = 0;
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    const cp2 = T.cp[cp * 18 + m];
    const eu2 = T.eu2[eu * 18 + m];
    const ee2 = T.ee2[ee * 18 + m];
    const h2 = Math.max(T.cpEe[cp2 * 24 + ee2], T.euEe[eu2 * 24 + ee2]);
    cd[n * 6 + 0] = m; cd[n * 6 + 1] = cp2; cd[n * 6 + 2] = eu2; cd[n * 6 + 3] = ee2;
    ch[n] = h2;
    ci[n] = n;
    n++;
  }
  for (let i = 1; i < n; i++) {
    const hv = ch[i];
    const iv = ci[i];
    let j = i - 1;
    while (j >= 0 && ch[j] > hv) { ch[j + 1] = ch[j]; ci[j + 1] = ci[j]; j--; }
    ch[j + 1] = hv; ci[j + 1] = iv;
  }
  for (let i = 0; i < n; i++) {
    const k = ci[i];
    if (depth + 1 + ch[i] > bound) continue;
    path[depth] = cd[k * 6 + 0];
    const r = dfs2(T, cd[k * 6 + 1], cd[k * 6 + 2], cd[k * 6 + 3], depth + 1, bound, cd[k * 6 + 0], ctr, path);
    if (r >= 0) return r;
    if (r === -2) return -2;
  }
  return -1;
}
function phase2Search(T: Tables, cp: number, eu: number, ee: number, bound: number, lastMove: number, ctr: Counter, path: Int8Array): number[] | null {
  if (bound < 0) return null;
  const lb = Math.max(T.cpEe[cp * 24 + ee], T.euEe[eu * 24 + ee]);
  for (let b = lb; b <= bound; b++) {
    const r = dfs2(T, cp, eu, ee, 0, b, lastMove, ctr, path);
    if (r >= 0) return Array.from(path.slice(0, r));
    if (r === -2) return null;
  }
  return null;
}

// ---------- phase-2.5 search: full-group IDA* from a G1 endpoint ----------
// State (tw, fl, sl, cp, sleIdx); all 18 moves; heuristic max of the small
// full-group tables. May leave G1, so it can beat the phase-2 optimum.
function epIsIdentity(ep: number[]): boolean {
  for (let i = 0; i < 12; i++) if (ep[i] !== i) return false;
  return true;
}
// Full-group IDA*. State (tw, fl, sl, cp, sle) via tables plus the edge
// permutation ep maintained incrementally: the solved test MUST check ep
// (cp/tw/fl/sl/sle = 0 alone does not imply the U/D edges are in place).
function dfs25(T: Tables, tw: number, fl: number, sl: number, cp: number, sle: number, ep: number[], depth: number, bound: number, lastMove: number, ctr: Counter, path: Int8Array): number {
  if (ctr.nodes >= ctr.budget) return -2;
  ctr.nodes++;
  if (tw === 0 && fl === 0 && cp === 0 && epIsIdentity(ep)) return depth;
  const h = Math.max(T.twD[tw], T.flD[fl], T.slD[sl], T.cpD[cp], T.sleD[sle]);
  if (depth + h > bound) return -1;
  const moves = lastMove < 0 ? ALL_MOVES : ALLOWED[lastMove];
  const cd = S25.data[depth];
  const ch = S25.h[depth];
  const ci = S25.idx[depth];
  let n = 0;
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    const tw2 = T.tw[tw * 18 + m];
    const fl2 = T.fl[fl * 18 + m];
    const sl2 = T.sl[sl * 18 + m];
    const cp2 = T.cp[cp * 18 + m];
    const sle2 = T.sle[sle * 18 + m];
    const h2 = Math.max(T.twD[tw2], T.flD[fl2], T.slD[sl2], T.cpD[cp2], T.sleD[sle2]);
    cd[n * 6 + 0] = m; cd[n * 6 + 1] = tw2; cd[n * 6 + 2] = fl2; cd[n * 6 + 3] = sl2; cd[n * 6 + 4] = cp2; cd[n * 6 + 5] = sle2;
    ch[n] = h2;
    ci[n] = n;
    n++;
  }
  for (let i = 1; i < n; i++) {
    const hv = ch[i];
    const iv = ci[i];
    let j = i - 1;
    while (j >= 0 && ch[j] > hv) { ch[j + 1] = ch[j]; ci[j + 1] = ci[j]; j--; }
    ch[j + 1] = hv; ci[j + 1] = iv;
  }
  for (let i = 0; i < n; i++) {
    const k = ci[i];
    if (depth + 1 + ch[i] > bound) continue;
    const m = cd[k * 6 + 0];
    path[depth] = m;
    // apply the move to the edge permutation (4 positions change)
    const chp = CHANGED_EP[m];
    const fi = EP_FROM_IDX[m];
    const v0 = ep[chp[0]]; const v1 = ep[chp[1]]; const v2 = ep[chp[2]]; const v3 = ep[chp[3]];
    const sv = [v0, v1, v2, v3];
    ep[chp[0]] = sv[fi[0]]; ep[chp[1]] = sv[fi[1]]; ep[chp[2]] = sv[fi[2]]; ep[chp[3]] = sv[fi[3]];
    const r = dfs25(T, cd[k * 6 + 1], cd[k * 6 + 2], cd[k * 6 + 3], cd[k * 6 + 4], cd[k * 6 + 5], ep, depth + 1, bound, m, ctr, path);
    ep[chp[0]] = v0; ep[chp[1]] = v1; ep[chp[2]] = v2; ep[chp[3]] = v3;
    if (r >= 0) return r;
    if (r === -2) return -2;
  }
  return -1;
}
function phase25Search(T: Tables, cp: number, ep: number[], bound: number, lastMove: number, ctr: Counter, path: Int8Array): number[] | null {
  if (bound < 0) return null;
  // G1 endpoint: tw=fl=sl=0, sleIdx = 0*24 + ee.
  const ee = epeOf(ep);
  const lb = Math.max(T.cpD[cp], T.sleD[ee]);
  const epWork = ep.slice();
  for (let b = lb; b <= bound; b++) {
    const r = dfs25(T, 0, 0, 0, cp, ee, epWork, 0, b, lastMove, ctr, path);
    if (r >= 0) return Array.from(path.slice(0, r));
    if (r === -2) return null;
  }
  return null;
}
// Generic full-group IDA* from arbitrary coordinates (used by the peephole).
function fullSearch(T: Tables, tw: number, fl: number, sl: number, cp: number, sle: number, ep: number[], bound: number, ctr: Counter, path: Int8Array): number[] | null {
  if (bound < 0) return null;
  const lb = Math.max(T.twD[tw], T.flD[fl], T.slD[sl], T.cpD[cp], T.sleD[sle]);
  const epWork = ep.slice();
  for (let b = lb; b <= bound; b++) {
    const r = dfs25(T, tw, fl, sl, cp, sle, epWork, 0, b, -1, ctr, path);
    if (r >= 0) return Array.from(path.slice(0, r));
    if (r === -2) return null;
  }
  return null;
}
function invertMove(m: number): number {
  const face = (m / 3) | 0;
  const p = m % 3;
  return face * 3 + (p === 0 ? 2 : p === 2 ? 0 : 1);
}
function invertMoves(moves: number[]): number[] {
  const out: number[] = [];
  for (let i = moves.length - 1; i >= 0; i--) out.push(invertMove(moves[i]));
  return out;
}

// ---------- two-phase solver ----------
// Inline phase-2.5 is disabled: its IDA* tree (~100k nodes per endpoint with
// the small-table heuristic) eats the whole budget and almost never pays off.
const ENABLE_P25 = false;
// Phase-1 DFS (bound maxPhase1, pruned by the phase-1 tables and by the
// best total found so far). At every G1 node it runs the optimal phase-2
// search and the phase-2.5 search, and keeps the best total.
const CHANGED_EP: number[][] = [];
const EP_FROM_IDX: number[][] = [];
for (let m = 0; m < 18; m++) {
  const ch: number[] = [];
  for (let to = 0; to < 12; to++) if (MOVE_EP[m][to] !== to) ch.push(to);
  CHANGED_EP.push(ch);
  const fi: number[] = [];
  for (let i = 0; i < ch.length; i++) fi.push(ch.indexOf(MOVE_EP[m][ch[i]]));
  EP_FROM_IDX.push(fi);
}
const SOLVED: Cubies = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };

interface TwoPhaseCtx {
  T: Tables;
  ctr: Counter;
  maxPhase1: number;
  bestLen: number;
  bestMoves: number[];
  path: Int8Array;
  ep: number[];
  seen: Map<number, number>;
  p2path: Int8Array;
  start: Cubies;
  endpoints: { depth: number; lastMove: number; d2: number; cp: number; ep: number[]; path: number[] }[];
  dbgP2Calls: number;
  dbgP2Nodes: number;
  dbgP2Found: number;
  dbgP25Calls: number;
  dbgP25Nodes: number;
  dbgP25Found: number;
}

function tryEndpoint(ctx: TwoPhaseCtx, cp: number, depth: number, lastMove: number): void {
  const T = ctx.T;
  const eu = epudOf(ctx.ep);
  const ee = epeOf(ctx.ep);
  const key = (cp * 40320 + eu) * 24 + ee;
  const prev = ctx.seen.get(key);
  if (prev !== undefined && prev <= depth) return;
  ctx.seen.set(key, depth);
  const lb2 = Math.max(T.cpEe[cp * 24 + ee], T.euEe[eu * 24 + ee]);
  if (depth + lb2 >= ctx.bestLen) return;
  ctx.dbgP2Calls++;
  const nBefore = ctx.ctr.nodes;
  const p2 = phase2Search(T, cp, eu, ee, ctx.bestLen - depth - 1, lastMove, ctx.ctr, ctx.p2path);
  ctx.dbgP2Nodes += ctx.ctr.nodes - nBefore;
  if (p2 !== null) {
    ctx.dbgP2Found++;
    const total = depth + p2.length;
    // Remember the endpoint for a post-DFS phase-2.5 attempt (shave 1 move).
    if (ctx.endpoints.length < 8 || total < ctx.endpoints[ctx.endpoints.length - 1].depth + ctx.endpoints[ctx.endpoints.length - 1].d2) {
      ctx.endpoints.push({ depth, lastMove, d2: p2.length, cp, ep: ctx.ep.slice(), path: Array.from(ctx.path.slice(0, depth)) });
      ctx.endpoints.sort((a, b) => (a.depth + a.d2) - (b.depth + b.d2));
      if (ctx.endpoints.length > 8) ctx.endpoints.length = 8;
    }
    if (total < ctx.bestLen) {
      ctx.bestLen = total;
      ctx.bestMoves = [...Array.from(ctx.path.slice(0, depth)), ...p2];
      if (process.env.V4_DEBUG) {
        const ok = isSolved(applyMoves(ctx.start, ctx.bestMoves));
        const epCube = applyMoves(ctx.start, Array.from(ctx.path.slice(0, depth)));
        const eco = coordsOf(epCube);
        console.error(`BEST d1=${depth} d2=${p2.length} total=${total} valid=${ok} tracked cp=${cp} eu=${eu} ee=${ee} replayed cp=${eco[3]} eu=${eco[4]} ee=${eco[5]} epTracked=${ctx.ep.join(',')} epReplayed=${epCube.ep.join(',')}`);
      }
    }
    const b25 = Math.min(p2.length - 1, ctx.bestLen - depth - 1);
    if (ENABLE_P25 && b25 >= 1) {
      ctx.dbgP25Calls++;
      const nB25 = ctx.ctr.nodes;
      const p25 = phase25Search(T, cp, ee, b25, lastMove, ctx.ctr, ctx.p2path);
      ctx.dbgP25Nodes += ctx.ctr.nodes - nB25;
      if (p25 !== null) ctx.dbgP25Found++;
      if (p25 !== null && depth + p25.length < ctx.bestLen) {
        ctx.bestLen = depth + p25.length;
        ctx.bestMoves = [...Array.from(ctx.path.slice(0, depth)), ...p25];
      }
    }
  } else {
    const lbF = Math.max(T.cpD[cp], T.sleD[ee]);
    if (ENABLE_P25 && depth + lbF < ctx.bestLen) {
      ctx.dbgP25Calls++;
      const nB25b = ctx.ctr.nodes;
      const p25 = phase25Search(T, cp, ee, ctx.bestLen - depth - 1, lastMove, ctx.ctr, ctx.p2path);
      ctx.dbgP25Nodes += ctx.ctr.nodes - nB25b;
      if (p25 !== null) ctx.dbgP25Found++;
      if (p25 !== null && depth + p25.length < ctx.bestLen) {
        ctx.bestLen = depth + p25.length;
        ctx.bestMoves = [...Array.from(ctx.path.slice(0, depth)), ...p25];
      }
    }
  }
}

function dfs1(ctx: TwoPhaseCtx, tw: number, fl: number, sl: number, cp: number, depth: number, lastMove: number): void {
  const T = ctx.T;
  if (ctx.ctr.nodes >= ctx.ctr.budget) return;
  ctx.ctr.nodes++;
  const h1 = Math.max(T.twFl[tw * 2048 + fl], T.slFl[sl * 2048 + fl], T.slTw[sl * 2187 + tw]);
  if (depth + h1 > ctx.maxPhase1) return; // cannot reach G1 within the phase-1 depth limit
  if (depth + h1 >= ctx.bestLen) return; // cannot improve the best total
  if (tw === 0 && fl === 0 && sl === 0) tryEndpoint(ctx, cp, depth, lastMove);
  if (depth >= ctx.maxPhase1) return;
  const moves = lastMove < 0 ? ALL_MOVES : ALLOWED[lastMove];
  const cd = S1.data[depth];
  const ch = S1.h[depth];
  const ci = S1.idx[depth];
  let n = 0;
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    const tw2 = T.tw[tw * 18 + m];
    const fl2 = T.fl[fl * 18 + m];
    const sl2 = T.sl[sl * 18 + m];
    const cp2 = T.cp[cp * 18 + m];
    const h2 = Math.max(T.twFl[tw2 * 2048 + fl2], T.slFl[sl2 * 2048 + fl2], T.slTw[sl2 * 2187 + tw2]);
    cd[n * 6 + 0] = m; cd[n * 6 + 1] = tw2; cd[n * 6 + 2] = fl2; cd[n * 6 + 3] = sl2; cd[n * 6 + 4] = cp2;
    ch[n] = h2;
    ci[n] = n;
    n++;
  }
  for (let i = 1; i < n; i++) {
    const hv = ch[i];
    const iv = ci[i];
    let j = i - 1;
    while (j >= 0 && ch[j] > hv) { ch[j + 1] = ch[j]; ci[j + 1] = ci[j]; j--; }
    ch[j + 1] = hv; ci[j + 1] = iv;
  }
  const ep = ctx.ep;
  for (let i = 0; i < n; i++) {
    const k = ci[i];
    if (depth + 1 + ch[i] > ctx.maxPhase1) continue;
    if (depth + 1 + ch[i] >= ctx.bestLen) continue;
    const m = cd[k * 6 + 0];
    ctx.path[depth] = m;
    // apply the move to the edge permutation (4 positions change)
    const chp = CHANGED_EP[m];
    const fi = EP_FROM_IDX[m];
    const v0 = ep[chp[0]];
    const v1 = ep[chp[1]];
    const v2 = ep[chp[2]];
    const v3 = ep[chp[3]];
    const sv = [v0, v1, v2, v3];
    ep[chp[0]] = sv[fi[0]];
    ep[chp[1]] = sv[fi[1]];
    ep[chp[2]] = sv[fi[2]];
    ep[chp[3]] = sv[fi[3]];
    dfs1(ctx, cd[k * 6 + 1], cd[k * 6 + 2], cd[k * 6 + 3], cd[k * 6 + 4], depth + 1, m);
    ep[chp[0]] = v0;
    ep[chp[1]] = v1;
    ep[chp[2]] = v2;
    ep[chp[3]] = v3;
    if (ctx.ctr.nodes >= ctx.ctr.budget) return;
  }
}

function solveTwoPhase(T: Tables, start: Cubies, nodeBudget: number, maxPhase1: number): { moves: number[]; nodes: number } | null {
  const dfsBudget = nodeBudget; // phase-2.5 disabled: it never paid off, so the DFS keeps the whole share
  const ctr: Counter = { nodes: 0, budget: dfsBudget };
  const ctx: TwoPhaseCtx = {
    T,
    ctr,
    maxPhase1,
    bestLen: 22,
    bestMoves: [],
    path: new Int8Array(24),
    ep: start.ep.slice(),
    seen: new Map<number, number>(),
    p2path: new Int8Array(24),
    start,
    endpoints: [],
    dbgP2Calls: 0, dbgP2Nodes: 0, dbgP2Found: 0,
    dbgP25Calls: 0, dbgP25Nodes: 0, dbgP25Found: 0,
  };
  const c = coordsOf(start);
  if (process.env.V4_DEBUG) console.error(`START coords tw=${c[0]} fl=${c[1]} sl=${c[2]} cp=${c[3]} eu=${c[4]} ee=${c[5]} h1=${Math.max(T.twFl[c[0] * 2048 + c[1]], T.slFl[c[2] * 2048 + c[1]], T.slTw[c[2] * 2187 + c[0]])}`);
  dfs1(ctx, c[0], c[1], c[2], c[3], 0, -1);
  // Phase-2.5 (post-DFS) is disabled: across ~60 calls it never found a
  // completion shorter than the phase-2 optimum, so the nodes are better
  // spent on the phase-1 DFS. Kept here as a no-op for reference.
  if (false) {
  ctr.budget = nodeBudget;
  for (const e of ctx.endpoints) {
    if (ctr.nodes >= ctr.budget) break;
    if (e.depth + e.d2 > ctx.bestLen) continue; // a shave cannot beat the best
    if (e.d2 > 10) continue; // bound >= 10 is too expensive for this heuristic
    ctx.dbgP25Calls++;
    const nB = ctr.nodes;
    const p25 = phase25Search(T, e.cp, e.ep, e.d2 - 1, e.lastMove, ctr, ctx.p2path);
    ctx.dbgP25Nodes += ctr.nodes - nB;
    if (p25 !== null) ctx.dbgP25Found++;
    if (p25 !== null && e.depth + p25.length < ctx.bestLen) {
      ctx.bestLen = e.depth + p25.length;
      ctx.bestMoves = [...e.path, ...p25];
    }
  }
  }
  if (process.env.V4_DEBUG) console.error(`DONE bestLen=${ctx.bestLen} moves=${ctx.bestMoves.length} nodes=${ctr.nodes} seenEndpoints=${ctx.seen.size} p2calls=${ctx.dbgP2Calls} p2nodes=${ctx.dbgP2Nodes} p2found=${ctx.dbgP2Found} p25calls=${ctx.dbgP25Calls} p25nodes=${ctx.dbgP25Nodes} p25found=${ctx.dbgP25Found}`);
  if (ctx.bestMoves.length === 0) return null;
  return { moves: ctx.bestMoves, nodes: ctr.nodes };
}

// ---------- peephole shortening ----------
// A window's net effect, as a cube state W, is solved optimally (small IDA*);
// the inverse of that solution has the same net effect and is shorter.
function peephole(T: Tables, moves: number[], nodeBudget: number): number[] {
  const ctr: Counter = { nodes: 0, budget: nodeBudget };
  const path = new Int8Array(24);
  let cur = moves.slice();
  for (let pass = 0; pass < 6; pass++) {
    let improved = false;
    for (let w = 8; w >= 5; w--) {
      for (let i = 0; i + w <= cur.length; i++) {
        if (ctr.nodes >= ctr.budget) return cur;
        const W = applyMoves(SOLVED, cur.slice(i, i + w));
        const co = coordsOf(W);
        const sleIdx = co[2] * 24 + co[5];
        const rep = fullSearch(T, co[0], co[1], co[2], co[3], sleIdx, W.ep, w - 1, ctr, path);
        if (rep !== null) {
          const R = invertMoves(rep);
          cur = [...cur.slice(0, i), ...R, ...cur.slice(i + w)];
          improved = true;
          break;
        }
      }
      if (improved) break;
    }
    if (!improved) break;
  }
  return cur;
}

// Inverse cube state: (cp,co,ep,eo) -> (cp^-1, co', ep^-1, eo') with
// co'[cp[i]] = (-co[i]) mod 3 and eo'[ep[i]] = eo[i]. A solution S for the
// inverse cube, inverted, solves the original cube (same length).
function inverseCube(c: Cubies): Cubies {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[c.cp[i]] = i; co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[c.ep[i]] = i; eo[c.ep[i]] = c.eo[i]; }
  return { cp, co, ep, eo };
}


// ---------- cube rotations (3 axes) ----------
// Facelet layout (Kociemba, from the kit): U[r][c]=(c-1,1,r-1), R[r][c]=(1,1-r,1-c),
// F[r][c]=(c-1,1-r,1), D[r][c]=(c-1,-1,1-r), L[r][c]=(-1,1-r,c-1), B[r][c]=(1-c,1-r,-1).
// A rotation permutes facelets: the sticker at 3D position p (with face normal n)
// moves to R(p) with normal R(n). The permutation is computed at startup from
// the 3D coordinates, so no hand-typed 54-element table is needed.
const FACE_POS = [
  (r: number, c: number): [number, number, number] => [c - 1, 1, r - 1],
  (r: number, c: number): [number, number, number] => [1, 1 - r, 1 - c],
  (r: number, c: number): [number, number, number] => [c - 1, 1 - r, 1],
  (r: number, c: number): [number, number, number] => [c - 1, -1, 1 - r],
  (r: number, c: number): [number, number, number] => [-1, 1 - r, c - 1],
  (r: number, c: number): [number, number, number] => [1 - c, 1 - r, -1],
];
const FACE_NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
function rotationPerm(rot: (p: [number, number, number]) => [number, number, number]): number[] {
  const keyOf = (p: [number, number, number], n: number[]): string => p.join(',') + '|' + n.join(',');
  const lookup = new Map<string, number>();
  for (let f = 0; f < 6; f++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    lookup.set(keyOf(FACE_POS[f](r, c), FACE_NORMAL[f]), f * 9 + r * 3 + c);
  }
  const perm = new Array(54);
  for (let f = 0; f < 6; f++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    const p = FACE_POS[f](r, c);
    const n = FACE_NORMAL[f];
    const np = rot(p);
    const nn = rot([n[0], n[1], n[2]]);
    const to = lookup.get(keyOf(np, nn));
    if (to === undefined) throw new Error('rotationPerm: no target facelet');
    perm[f * 9 + r * 3 + c] = to;
  }
  return perm;
}
// RotA: (x,y,z)->(y,-x,z): U->R, R->D, D->L, L->U (R/L axis becomes the U/D axis).
// RotB: (x,y,z)->(x,-z,y): U->F, F->D, D->B, B->U (F/B axis becomes the U/D axis).
const ROT_A = rotationPerm((p) => [p[1], -p[0], p[2]]);
const ROT_B = rotationPerm((p) => [p[0], -p[2], p[1]]);
// Face maps of the rotations (face index -> face index), and their inverses.
const FACE_MAP_A = [1, 3, 2, 4, 0, 5]; // U->R, R->D, F->F, D->L, L->U, B->B
const FACE_MAP_B = [2, 1, 3, 5, 4, 0]; // U->F, R->R, F->D, D->B, L->L, B->U
function invertFaceMap(m: number[]): number[] {
  const inv = new Array(6);
  for (let i = 0; i < 6; i++) inv[m[i]] = i;
  return inv;
}
const FACE_MAP_A_INV = invertFaceMap(FACE_MAP_A);
const FACE_MAP_B_INV = invertFaceMap(FACE_MAP_B);

function toFacelets(c: Cubies): string {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++)
    out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++)
    out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}
function rotateFacelets(f: string, perm: number[]): string {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[perm[i]] = f[i];
  return out.join('');
}
function relabelFacelets(f: string, faceMap: number[]): string {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[i] = FACES[faceMap[FACES.indexOf(f[i])]];
  return out.join('');
}
// Rotate a cube state to another axis: permute facelet positions by the
// rotation, then relabel the letters by the rotation's face map so the
// centres are back in place. The result is the same cube seen from the
// rotated frame; a solution S' for it maps back via the INVERSE face map.
function rotateCube(c: Cubies, perm: number[], faceMap: number[]): Cubies {
  return parseCube(relabelFacelets(rotateFacelets(toFacelets(c), perm), faceMap))!;
}
function mapMove(m: number, faceMap: number[]): number {
  return faceMap[(m / 3) | 0] * 3 + (m % 3);
}
function mapMoves(moves: number[], faceMap: number[]): number[] {
  return moves.map((m) => mapMove(m, faceMap));
}
function rotationTest(): void {
  // Rotating the solved cube stays solved; RotA^4 and RotB^4 are the identity.
  const sA = rotateCube(SOLVED, ROT_A, FACE_MAP_A);
  const sB = rotateCube(SOLVED, ROT_B, FACE_MAP_B);
  if (!isSolved(sA) || !isSolved(sB)) { console.error('ROTTEST solved FAILED'); return; }
  const comp = (a: number[], b: number[]): number[] => a.map((_, i) => b[a[i]]);
  const id = (p: number[]): boolean => p.every((v, i) => v === i);
  let pA = ROT_A.slice();
  for (let k = 0; k < 3; k++) pA = comp(pA, ROT_A);
  let pB = ROT_B.slice();
  for (let k = 0; k < 3; k++) pB = comp(pB, ROT_B);
  if (!id(pA) || !id(pB)) { console.error('ROTTEST pow4 FAILED'); return; }
  // Move-mapping consistency: rotate then turn the mapped face == turn then rotate.
  let seed = 777;
  const rnd = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let t = 0; t < 100; t++) {
    const len = 1 + ((rnd() * 10) | 0);
    const S: number[] = [];
    for (let i = 0; i < len; i++) S.push((rnd() * 18) | 0);
    const C = applyMoves(SOLVED, S);
    for (const [perm, fm] of [[ROT_A, FACE_MAP_A], [ROT_B, FACE_MAP_B]] as const) {
      for (let mi = 0; mi < 18; mi++) {
        const a = applyMoves(rotateCube(C, perm, fm), [mapMove(mi, fm)]);
        const b = rotateCube(applyMoves(C, [mi]), perm, fm);
        if (JSON.stringify(a) !== JSON.stringify(b)) { console.error('ROTTEST move-map FAILED', mi); return; }
      }
    }
  }
  console.error('ROTTEST OK');
}

// ---------- main ----------
function selfTest(): void {
  // inverseCube(applyMoves(SOLVED, S)) must equal applyMoves(SOLVED, invertMoves(S))
  let seed = 987654321;
  const rnd = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let t = 0; t < 200; t++) {
    const len = 1 + ((rnd() * 12) | 0);
    const S: number[] = [];
    for (let i = 0; i < len; i++) S.push((rnd() * 18) | 0);
    const C = applyMoves(SOLVED, S);
    const inv = inverseCube(C);
    const want = applyMoves(SOLVED, invertMoves(S));
    const same = JSON.stringify(inv) === JSON.stringify(want);
    if (!same) { console.error('SELFTEST inverseCube FAILED', JSON.stringify(S)); return; }
    // also: C followed by the inverse must be solved
    if (!isSolved(applyMoves(C, invertMoves(S)))) { console.error('SELFTEST inverse-solve FAILED', JSON.stringify(S)); return; }
  }
  console.error('SELFTEST inverseCube OK');
}
function tableTest(T: Tables): void {
  // Validate the coordinate move tables against applyMoves on random walks.
  let seed = 424242;
  const rnd = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let t = 0; t < 60; t++) {
    let cube = SOLVED;
    let tw = 0, fl = 0, sl = 0, cp = 0, sle = 0;
    const len = 1 + ((rnd() * 14) | 0);
    for (let i = 0; i < len; i++) {
      const m = (rnd() * 18) | 0;
      cube = applyMoves(cube, [m]);
      tw = T.tw[tw * 18 + m]; fl = T.fl[fl * 18 + m]; sl = T.sl[sl * 18 + m];
      cp = T.cp[cp * 18 + m]; sle = T.sle[sle * 18 + m];
      const co = coordsOf(cube);
      const wantSle = co[2] * 24 + co[5];
      const checkSle = P2_MOVES.includes(m);
      if (tw !== co[0] || fl !== co[1] || sl !== co[2] || cp !== co[3] || (checkSle && sle !== wantSle)) {
        console.error(`TABLETEST FAIL t=${t} step=${i} move=${MOVE_NAMES[m]} got tw=${tw} fl=${fl} sl=${sl} cp=${cp} sle=${sle} want tw=${co[0]} fl=${co[1]} sl=${co[2]} cp=${co[3]} sle=${wantSle}`);
        return;
      }
    }
  }
  console.error('TABLETEST coord tables OK');
}
function main(): void {
  if (process.env.V4_DEBUG) { selfTest(); rotationTest(); }
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const T = buildTables();
  if (process.env.V4_DEBUG) tableTest(T);
  const ids = readdirSync(I).sort();
  const perCubeBudget = Number(process.env.V4_NODES ?? 6000000);
  const peepBudget = Number(process.env.V4_PEEP_NODES ?? 200000);
  for (const id of ids) {
    const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cube = parseCube(facelets);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    if (process.env.V4_DEBUG) console.error(`--- ${id} ---`);
    // Solve 6 orientations (3 axes x original/inverse) with an equal share
    // of the budget; the shortest solution wins. A solution for a rotated
    // cube maps back through the inverse face map; for an inverse cube,
    // through inversion (composition order matters: invert first, then map).
    const rotA = rotateCube(cube, ROT_A, FACE_MAP_A);
    const rotB = rotateCube(cube, ROT_B, FACE_MAP_B);
    const orientations: { c: Cubies; back: (m: number[]) => number[] }[] = [
      { c: cube, back: (m) => m },
      { c: inverseCube(cube), back: invertMoves },
      { c: rotA, back: (m) => mapMoves(m, FACE_MAP_A_INV) },
      { c: inverseCube(rotA), back: (m) => mapMoves(invertMoves(m), FACE_MAP_A_INV) },
      { c: rotB, back: (m) => mapMoves(m, FACE_MAP_B_INV) },
      { c: inverseCube(rotB), back: (m) => mapMoves(invertMoves(m), FACE_MAP_B_INV) },
    ];
    const share = Math.floor(perCubeBudget / orientations.length);
    let res: { moves: number[]; nodes: number } | null = null;
    for (const o of orientations) {
      const r = solveTwoPhase(T, o.c, share, 12);
      if (r !== null) {
        const back = o.back(r.moves);
        if (res === null || back.length < res.moves.length) res = { moves: back, nodes: r.nodes };
      }
    }
    if (res === null) res = solveTwoPhase(T, cube, perCubeBudget * 4, 13);
    let moves: number[] = res !== null ? res.moves : [];
    if (process.env.V4_DEBUG) console.error(`SOLVE ${id} len=${moves.length} valid=${moves.length > 0 ? isSolved(applyMoves(cube, moves)) : 'n/a'} resNodes=${res !== null ? res.nodes : -1}`);
    if (moves.length > 0 && !isSolved(applyMoves(cube, moves))) moves = [];
    if (moves.length > 0) {
      const improved = peephole(T, moves, peepBudget);
      if (isSolved(applyMoves(cube, improved))) moves = improved;
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
  }
}
main();
