// Rubik's cube solver: two-phase (Kociemba) search, written from scratch.
// Node 22, erasable TypeScript only. Deterministic: every budget is a node
// count, never wall-clock time, never Math.random / Date.now.
// Usage: MAKEFUN_INPUT_DIR=<dir> MAKEFUN_OUTPUT_DIR=<dir> node main.ts
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
const FACES = 'URFDLB';
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of each face (U<->D, R<->L, F<->B)

// Six basic quarter turns as cubie tables (cp, co, ep, eo). Applying move m to
// cube c: newCp[to] = c.cp[m.cp[to]], newCo[to] = (c.co[m.cp[to]] + m.co[to]) % 3
// (edges likewise mod 2). Corner order URF,UFL,ULB,UBR,DFR,DLF,DBL,DRB;
// edge order UR,UF,UL,UB,DR,DF,DL,DB,FR,FL,BL,BR.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// Compose two full moves (a then b). Each move is {cp, co, ep, eo}.
function composeFull(a: { cp: number[]; co: number[]; ep: number[]; eo: number[] }, b: { cp: number[]; co: number[]; ep: number[]; eo: number[] }): { cp: number[]; co: number[]; ep: number[]; eo: number[] } {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 8; to++) { cp[to] = a.cp[b.cp[to]]; co[to] = (a.co[b.cp[to]] + b.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { ep[to] = a.ep[b.ep[to]]; eo[to] = (a.eo[b.ep[to]] + b.eo[to]) % 2; }
  return { cp, co, ep, eo };
}

// 18 moves: face * 3 + power (0 = quarter, 1 = half, 2 = counter-quarter).
const M_CP: number[][] = [];
const M_CO: number[][] = [];
const M_EP: number[][] = [];
const M_EO: number[][] = [];
const MOVE_NAMES: string[] = [];
for (let f = 0; f < 6; f++) {
  let m = BASIC[f];
  for (let p = 0; p < 3; p++) {
    M_CP.push(m.cp); M_CO.push(m.co); M_EP.push(m.ep); M_EO.push(m.eo);
    MOVE_NAMES.push(FACES[f] + ['', '2', "'"][p]);
    m = composeFull(m, BASIC[f]);
  }
}

// Facelet tables (Kociemba order: faces U,R,F,D,L,B, 9 facelets each).
// Verified against the kit checker's cube.mjs (authoritative): DR=[32,16],
// BL=[50,39], BR=[48,14].
const CORNER_FACELET = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EDGE_FACELET = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

interface CubeState { cp: number[]; co: number[]; ep: number[]; eo: number[]; }

function cubeFromFacelets(s: string): CubeState {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELET[i];
    let ori = 0;
    while (ori < 3 && s[fl[ori]] !== 'U' && s[fl[ori]] !== 'D') ori++;
    const c0 = s[fl[ori]];
    const c1 = s[fl[(ori + 1) % 3]];
    const c2 = s[fl[(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) if (CORNER_COLOR[k][0] === c0 && CORNER_COLOR[k][1] === c1 && CORNER_COLOR[k][2] === c2) { j = k; break; }
    cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.indexOf(a + b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.indexOf(b + a); o = 1; }
    ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

function applyMovesToCube(c: CubeState, moves: number[]): CubeState {
  const cp = c.cp.slice();
  const co = c.co.slice();
  const ep = c.ep.slice();
  const eo = c.eo.slice();
  for (const m of moves) {
    const mcp = M_CP[m]; const mco = M_CO[m]; const mep = M_EP[m]; const meo = M_EO[m];
    const ncp = new Array(8); const nco = new Array(8); const nep = new Array(12); const neo = new Array(12);
    for (let to = 0; to < 8; to++) { ncp[to] = cp[mcp[to]]; nco[to] = (co[mcp[to]] + mco[to]) % 3; }
    for (let to = 0; to < 12; to++) { nep[to] = ep[mep[to]]; neo[to] = (eo[mep[to]] + meo[to]) % 2; }
    for (let i = 0; i < 8; i++) { cp[i] = ncp[i]; co[i] = nco[i]; }
    for (let i = 0; i < 12; i++) { ep[i] = nep[i]; eo[i] = neo[i]; }
  }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------- combinatorics
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const C: number[][] = [];
for (let n = 0; n <= 12; n++) {
  C.push(new Array(13).fill(0));
  C[n][0] = 1;
  for (let k = 1; k <= n; k++) C[n][k] = C[n - 1][k - 1] + C[n - 1][k];
}

function permEncode(a: number[]): number {
  let idx = 0;
  const n = a.length;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) smaller++;
    idx = idx * (n - i) + smaller;
  }
  return idx;
}
function permDecode(idx: number, n: number): number[] {
  const a = new Array(n);
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    a[i] = avail[q];
    avail.splice(q, 1);
    idx -= q * f;
  }
  return a;
}

// twist: base-3 number of co[0..6]; flip: base-2 number of eo[0..10].
function twistEncode(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function twistDecode(t: number): number[] {
  const co = new Array(8);
  let sum = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; t = (t / 3) | 0; sum += co[i]; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function flipEncode(eo: number[]): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
function flipDecode(f: number): number[] {
  const eo = new Array(12);
  let sum = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f % 2; f = (f / 2) | 0; sum += eo[i]; }
  eo[11] = sum % 2;
  return eo;
}

// slice: the combination index (0..494) of the positions of the 4 E-slice
// edges (FR,FL,BL,BR = 8..11) among the 12 edge positions. Only the
// positions matter for phase 1 (in G1 the slice edges sit in slice
// positions, in any order), so the permutation is not encoded.
// Positions are mirrored (q = 11 - p) so the solved positions 8,9,10,11
// map to comb 0, i.e. the solved slice coordinate is 0.
function sliceEncode(ep: number[]): number {
  const pos: number[] = [];
  for (let p = 0; p < 12; p++) if (ep[p] >= 8) pos.push(p);
  const q0 = 11 - pos[3];
  const q1 = 11 - pos[2];
  const q2 = 11 - pos[1];
  const q3 = 11 - pos[0];
  return C[q3][4] + C[q2][3] + C[q1][2] + C[q0][1];
}
function sliceDecode(s: number): number[] {
  const q = new Array(4);
  let rem = s;
  let p = 11;
  for (let k = 4; k >= 1; k--) {
    while (C[p][k] > rem) p--;
    q[k - 1] = p;
    rem -= C[p][k];
    p--;
  }
  const pos = [11 - q[3], 11 - q[2], 11 - q[1], 11 - q[0]];
  const ep = new Array(12).fill(-1);
  for (let i = 0; i < 4; i++) ep[pos[i]] = 8 + i;
  return ep;
}

// ---------------------------------------------------------------- move tables
// Phase 1 coordinate move tables (flat: [coord * 18 + move]).
const TWIST_MOVE = new Uint16Array(2187 * 18);
const FLIP_MOVE = new Uint16Array(2048 * 18);
const SLICE_MOVE = new Uint16Array(495 * 18);
for (let t = 0; t < 2187; t++) {
  const co = twistDecode(t);
  for (let m = 0; m < 18; m++) {
    const nco = new Array(8);
    for (let to = 0; to < 8; to++) nco[to] = (co[M_CP[m][to]] + M_CO[m][to]) % 3;
    TWIST_MOVE[t * 18 + m] = twistEncode(nco);
  }
}
for (let f = 0; f < 2048; f++) {
  const eo = flipDecode(f);
  for (let m = 0; m < 18; m++) {
    const neo = new Array(12);
    for (let to = 0; to < 12; to++) neo[to] = (eo[M_EP[m][to]] + M_EO[m][to]) % 2;
    FLIP_MOVE[f * 18 + m] = flipEncode(neo);
  }
}
for (let s = 0; s < 495; s++) {
  const ep = sliceDecode(s);
  for (let m = 0; m < 18; m++) {
    const nep = new Array(12);
    for (let to = 0; to < 12; to++) nep[to] = ep[M_EP[m][to]];
    SLICE_MOVE[s * 18 + m] = sliceEncode(nep);
  }
}

// Phase 2 moves (only these keep a G1 cube in G1): U,U2,U',D,D2,D',R2,F2,L2,B2.
const P2 = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];
const P2_FACE = [0, 0, 0, 3, 3, 3, 1, 2, 4, 5];
const CP_MOVE2 = new Uint16Array(40320 * 10);
const EP_MOVE2 = new Uint16Array(40320 * 10);
const SP_MOVE2 = new Uint8Array(24 * 10);
for (let c = 0; c < 40320; c++) {
  const cp = permDecode(c, 8);
  for (let i = 0; i < 10; i++) {
    const m = P2[i];
    const ncp = new Array(8);
    for (let to = 0; to < 8; to++) ncp[to] = cp[M_CP[m][to]];
    CP_MOVE2[c * 10 + i] = permEncode(ncp);
  }
}
for (let e = 0; e < 40320; e++) {
  const ep = permDecode(e, 8);
  for (let i = 0; i < 10; i++) {
    const m = P2[i];
    const nep = new Array(8);
    for (let to = 0; to < 8; to++) nep[to] = ep[M_EP[m][to]];
    EP_MOVE2[e * 10 + i] = permEncode(nep);
  }
}
for (let s = 0; s < 24; s++) {
  const sp = permDecode(s, 4);
  for (let i = 0; i < 10; i++) {
    const m = P2[i];
    const nsp = new Array(4);
    for (let to = 0; to < 4; to++) nsp[to] = sp[M_EP[m][8 + to] - 8];
    SP_MOVE2[s * 10 + i] = permEncode(nsp);
  }
}

// ---------------------------------------------------------------- pruning tables
// BFS distances to solved over a product of two coordinates. dist is 255 for
// unreachable (never happens for the products used here).
function buildPrune(n1: number, n2: number, move1: Uint16Array | Uint8Array, move2: Uint16Array | Uint8Array, nMoves: number): Uint8Array {
  const N = n1 * n2;
  const dist = new Uint8Array(N).fill(255);
  const q = new Int32Array(N);
  dist[0] = 0;
  q[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const s = q[head++];
    const d = dist[s];
    const a = (s / n2) | 0;
    const b = s % n2;
    const base1 = a * nMoves;
    const base2 = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = move1[base1 + m] * n2 + move2[base2 + m];
      if (dist[ns] === 255) { dist[ns] = d + 1; q[tail++] = ns; }
    }
  }
  return dist;
}

const SLICE_TWIST = buildPrune(495, 2187, SLICE_MOVE, TWIST_MOVE, 18);
const SLICE_FLIP = buildPrune(495, 2048, SLICE_MOVE, FLIP_MOVE, 18);
const TWIST_FLIP = buildPrune(2187, 2048, TWIST_MOVE, FLIP_MOVE, 18);
const CP_SLICE = buildPrune(40320, 24, CP_MOVE2, SP_MOVE2, 10);
const EP_SLICE = buildPrune(40320, 24, EP_MOVE2, SP_MOVE2, 10);

function h1(tw: number, fl: number, sl: number): number {
  const a = SLICE_TWIST[sl * 2187 + tw];
  const b = SLICE_FLIP[sl * 2048 + fl];
  const c = TWIST_FLIP[tw * 2048 + fl];
  return a > b ? (a > c ? a : c) : (b > c ? b : c);
}
function h2(cp: number, ep: number, sp: number): number {
  const a = CP_SLICE[cp * 24 + sp];
  const b = EP_SLICE[ep * 24 + sp];
  return a > b ? a : b;
}

// ---------------------------------------------------------------- search
const BUDGET = { budget: true };
const FOUND = { found: true };
let inlineSolution: number[] | null = null;
let nodes = 0; // nodes spent on the current cube
let nodeLimit = 0; // node budget for the current attempt
let totalNodes = 0; // nodes spent on all cubes so far (global budget)
let globalLimit = 0;

const p2Path: number[] = []; // phase-2 moves (indices into P2)
// Memo of phase-2 failures: key = G1 state + the two previous faces,
// value = largest remaining depth proven unsolvable for that context.
const p2Memo = new Map<number, number>();
let initCube: CubeState = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };

function dfs2(cp: number, ep: number, sp: number, depth: number, maxDepth: number, prevFace: number, prevPrevFace: number): boolean {
  if (++nodes > nodeLimit) throw BUDGET;
  const rem = maxDepth - depth;
  const h = h2(cp, ep, sp);
  if (h > rem) return false;
  if (h === 0) return true;
  if (depth === maxDepth) return false;
  const key = ((cp * 40320 + ep) * 24 + sp) * 49 + prevFace * 7 + prevPrevFace;
  const failed = p2Memo.get(key);
  if (failed !== undefined && failed >= rem) return false;
  for (let i = 0; i < 10; i++) {
    const f = P2_FACE[i];
    if (f === prevFace) continue;
    if (f === prevPrevFace && OPP[prevFace] === f) continue;
    p2Path.push(i);
    if (dfs2(CP_MOVE2[cp * 10 + i], EP_MOVE2[ep * 10 + i], SP_MOVE2[sp * 10 + i], depth + 1, maxDepth, f, prevFace)) return true;
    p2Path.pop();
  }
  const prev = p2Memo.get(key);
  if (prev === undefined || prev < rem) {
    if (p2Memo.size > 1000000) p2Memo.clear();
    p2Memo.set(key, rem);
  }
  return false;
}

// ---- Phase-1 leaf collection ----
// A G1 state found by phase 1, with the phase-1 path that reaches it.
interface Leaf { cp: number; ep: number; sp: number; depth: number; prevFace: number; prevPrevFace: number; path: number[]; h: number; triedT: number; }
let curCube: CubeState = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
let rootTw = 0;
let rootFl = 0;
let rootSl = 0;
const leafSeen = new Set<number>(); // G1 states already collected (keep shallowest)
const triedMap = new Map<number, number>(); // G1 state -> max phase-2 remaining depth tried for it
const leavesByD1: (Leaf[] | undefined)[] = [];

// Phase-1 DFS to depth exactly d1; collects every G1 state reached at that
// depth (deduped by state). The phase-1 tree for a given d1 does not depend
// on the total length, so each level is collected once and reused for every
// total-length target; only the cheap phase-2 retry differs per target.
function collectDFS(tw: number, fl: number, sl: number, depth: number, d1: number, prevFace: number, prevPrevFace: number, path: number[], out: Leaf[], tryT: number): void {
  if (++nodes > nodeLimit) throw BUDGET;
  const h = h1(tw, fl, sl);
  if (h > d1 - depth) return;
  if (h === 0) {
    // A G1 state: try phase 2 inline (this also makes a partial,
    // budget-cut collection productive) and, at the target depth, collect it.
    const g1 = applyMovesToCube(curCube, path);
    const cp = permEncode(g1.cp);
    const ep = permEncode(g1.ep.slice(0, 8));
    const sp = permEncode([g1.ep[8] - 8, g1.ep[9] - 8, g1.ep[10] - 8, g1.ep[11] - 8]);
    const h2v = h2(cp, ep, sp);
    const key0 = (cp * 40320 + ep) * 24 + sp;
    if (tryT > 0 && tryT - depth >= h2v && (triedMap.get(key0) ?? -1) < tryT - depth) {
      const leaf: Leaf = { cp, ep, sp, depth, prevFace, prevPrevFace, path: path.slice(), h: h2v, triedT: -1 };
      const res = tryLeaf(leaf, tryT - depth, tryT);
      if (res !== null) { inlineSolution = res; throw FOUND; }
    }
    if (depth === d1) {
      const key = key0;
      if (!leafSeen.has(key)) {
        leafSeen.add(key);
        out.push({ cp, ep, sp, depth, prevFace, prevPrevFace, path: path.slice(), h: h2v, triedT: -1 });
      }
    }
    if (depth === d1) return;
  } else if (depth === d1) {
    return;
  }
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (f === prevPrevFace && OPP[prevFace] === f) continue;
    path.push(m);
    collectDFS(TWIST_MOVE[tw * 18 + m], FLIP_MOVE[fl * 18 + m], SLICE_MOVE[sl * 18 + m], depth + 1, d1, f, prevFace, path, out, tryT);
    path.pop();
  }
}

// Node caps for collecting one phase-1 level (full trees: d1<=11 cost
// ~0.5k/5k/50k/700k nodes; d1=12/13 are partial by design).
const COLLECT_CAP = [0, 0, 0, 0, 0, 0, 0, 20000, 100000, 500000, 2500000, 6000000, 25000000, 30000000];

function getLeaves(d1: number, allowanceLeft: number, tryT: number): Leaf[] {
  const have = leavesByD1[d1];
  if (have !== undefined) return have;
  const out: Leaf[] = [];
  const cap = COLLECT_CAP[d1] < allowanceLeft ? COLLECT_CAP[d1] : allowanceLeft;
  nodeLimit = nodes + cap;
  try {
    collectDFS(rootTw, rootFl, rootSl, 0, d1, 6, 6, [], out, tryT);
  } catch (e) {
    if (e === FOUND) throw e;
    if (e !== BUDGET) throw e;
  }
  // Most promising leaves first: smallest (depth + phase-2 lower bound).
  out.sort((a, b) => (a.depth + a.h) - (b.depth + b.h) || a.h - b.h);
  leavesByD1[d1] = out;
  return out;
}

// Phase 2 for one leaf, iterative deepening from its lower bound to rem, so
// the phase-2 part found is the shortest for that leaf. Returns the full
// move list or null.
function tryLeaf(leaf: Leaf, rem: number, T: number): number[] | null {
  leaf.triedT = T;
  const k = (leaf.cp * 40320 + leaf.ep) * 24 + leaf.sp;
  const prev = triedMap.get(k);
  if (prev === undefined || prev < rem) triedMap.set(k, rem);
  for (let d2 = leaf.h; d2 <= rem; d2++) {
    p2Path.length = 0;
    if (dfs2(leaf.cp, leaf.ep, leaf.sp, 0, d2, leaf.prevFace, leaf.prevPrevFace)) {
      const out = leaf.path.slice();
      for (const i of p2Path) out.push(P2[i]);
      return out;
    }
  }
  return null;
}

// Phase 1 only, first G1 state found (for the fallback path).
let fbPath: number[] = [];
function dfs1First(tw: number, fl: number, sl: number, depth: number, d1max: number, prevFace: number, prevPrevFace: number, path: number[]): boolean {
  if (++nodes > nodeLimit) throw BUDGET;
  if (h1(tw, fl, sl) === 0) { fbPath = path.slice(); return true; }
  if (depth === d1max) return false;
  if (h1(tw, fl, sl) > d1max - depth) return false;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (f === prevPrevFace && OPP[prevFace] === f) continue;
    path.push(m);
    if (dfs1First(TWIST_MOVE[tw * 18 + m], FLIP_MOVE[fl * 18 + m], SLICE_MOVE[sl * 18 + m], depth + 1, d1max, f, prevFace, path)) return true;
    path.pop();
  }
  return false;
}

// Fallback: first G1 state at phase-1 depth <= 14, then phase-2 deepening.
// Only reached when the main search exhausts its node budget; guarantees a
// valid (if longer) solution instead of an empty answer.
function fallback(cube: CubeState, limit: number): number[] | null {
  initCube = cube;
  try {
    for (let d1 = 10; d1 <= 14; d1++) {
      fbPath = [];
      nodeLimit = nodes + limit;
      if (dfs1First(twistEncode(cube.co), flipEncode(cube.eo), sliceEncode(cube.ep), 0, d1, 6, 6, [])) break;
    }
    if (fbPath.length === 0) return null;
    const g1 = applyMovesToCube(cube, fbPath);
    const cp = permEncode(g1.cp);
    const ep = permEncode(g1.ep.slice(0, 8));
    const sp = permEncode([g1.ep[8] - 8, g1.ep[9] - 8, g1.ep[10] - 8, g1.ep[11] - 8]);
    const h = h2(cp, ep, sp);
    const n = fbPath.length;
    const prevFace = n > 0 ? (fbPath[n - 1] / 3) | 0 : 6;
    const prevPrevFace = n > 1 ? (fbPath[n - 2] / 3) | 0 : 6;
    for (let d2 = h; d2 <= 22; d2++) {
      p2Path.length = 0;
      nodeLimit = nodes + limit;
      if (dfs2(cp, ep, sp, 0, d2, prevFace, prevPrevFace)) {
        const out: number[] = fbPath.slice();
        for (const i of p2Path) out.push(P2[i]);
        return out;
      }
    }
  } catch (e) {
    if (e !== BUDGET) throw e;
  }
  return null;
}

function solveCube(cube: CubeState, allowance: number): number[] | null {
  const startNodes = nodes;
  curCube = cube;
  rootTw = twistEncode(cube.co);
  rootFl = flipEncode(cube.eo);
  rootSl = sliceEncode(cube.ep);
  leafSeen.clear();
  triedMap.clear();
  leavesByD1.length = 0;
  inlineSolution = null;
  const rootH1 = h1(rootTw, rootFl, rootSl);
  if (rootH1 === 0) return [];
  // Keep 3M nodes in reserve for the fallback so a cube is never left
  // with no solution at all.
  const reserve = 3000000;
  const budget = allowance > reserve ? allowance - reserve : allowance;
  // Total length ascending; inside each total, phase-1 depth ascending.
  // A level is only collected once its leaves could plausibly fit the
  // current total (remaining phase-2 room >= 6).
  for (let T = 16; T <= 22; T++) {
    for (let d1 = rootH1; d1 <= 13 && d1 <= T; d1++) {
      if (T - d1 < 6) continue;
      const spent = nodes - startNodes;
      if (spent >= budget) break;
      const left = budget - spent;
      let leaves: Leaf[];
      try {
        leaves = getLeaves(d1, left, T);
      } catch (e) {
        if (e === FOUND && inlineSolution !== null) return inlineSolution;
        throw e;
      }
      if (inlineSolution !== null) return inlineSolution;
      const spent2 = nodes - startNodes;
      if (spent2 >= budget) break;
      // One phase-2 sweep over this level's leaves, node-capped.
      nodeLimit = nodes + Math.min(3000000, budget - spent2);
      try {
        for (const leaf of leaves) {
          if ((triedMap.get((leaf.cp * 40320 + leaf.ep) * 24 + leaf.sp) ?? -1) >= T - leaf.depth) continue;
          const rem = T - leaf.depth;
          if (rem < leaf.h) continue;
          const res = tryLeaf(leaf, rem, T);
          if (res !== null) return res;
        }
      } catch (e) {
        if (e !== BUDGET) throw e;
        // Sweep budget exhausted: move on to the next level / total.
      }
    }
    if (nodes - startNodes >= budget) break;
  }
  // Fallback with the reserved budget.
  const spent = nodes - startNodes;
  const left = allowance - spent;
  if (left > 20000) {
    const res = fallback(cube, left);
    if (res !== null) return res;
  }
  return null;
}

// ---------------------------------------------------------------- main
const IN_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const ids = readdirSync(IN_DIR).sort();
globalLimit = 450000000;
for (let ci = 0; ci < ids.length; ci++) {
  const id = ids[ci];
  const facelets = readFileSync(join(IN_DIR, id, 'cube.txt'), 'utf8').trim();
  const cube = cubeFromFacelets(facelets);
  const remaining = ids.length - ci;
  const allowance = Math.floor((globalLimit - totalNodes) / remaining);
  nodes = 0;
  const sol = solveCube(cube, allowance);
  totalNodes += nodes;
  const text = sol === null ? '\n' : sol.map((m) => MOVE_NAMES[m]).join(' ') + '\n';
  mkdirSync(join(OUT_DIR, id), { recursive: true });
  writeFileSync(join(OUT_DIR, id, 'solution.txt'), text);
}
