// A Rubik's Cube solver for make.fun's rubiks-cube-solver-01 (6 December 2026 run).
//
// Written from scratch in this session: Herbert Kociemba's two-phase algorithm,
// with my own coordinate set, move tables, pruning tables and search. Nothing is
// copied from any existing solver; the only shared facts are the cube itself — the
// 54-letter facelet string (Kociemba order U, R, F, D, L, B) and the six face turns
// as cubie permutations, which are the competition's ground truth for what a move
// means and what the checker replays.
//
// How it works
// -----------
// A cube is kept as cubies: corner permutation/orientation (cp/co) and edge
// permutation/orientation (ep/eo). Six coordinates drive the search:
//
//   phase 1 (reach the subgroup G1: all edges and corners oriented, the four
//   E-slice edges inside the slice): twist (3^7 = 2187), flip (2^11 = 2048),
//   slice (C(12,4) * 4! = 11880).
//   phase 2 (solve inside G1): corner permutation (8! = 40320), permutation of
//   the eight U/D edges (8! = 40320), permutation of the four slice edges
//   (4! = 24).
//
// All move tables and pruning tables are generated at runtime from the six face
// turns (no tables are shipped, so the repository stays small). Pruning tables:
//   phase 1: exact depth of (twist, flip) pairs (2187 * 2048 states) plus exact
//     depth of the slice coordinate alone; the heuristic is their max.
//   phase 2: exact depths of (corner perm, slice perm) and (U/D edge perm,
//     slice perm) pairs; the heuristic is their max.
// The search is IDA* in both phases. For each cube it enumerates phase-1
// solutions at increasing phase-1 depth and, for each endpoint, runs a phase-2
// IDA* that finds the shortest finish for that endpoint, keeping the shortest
// total. That is what beats a first-solution-only two-phase search: a slightly
// longer phase 1 often finishes much shorter in phase 2.
//
// Determinism: every budget is a node count, never the wall clock, so two runs
// on the same set write the same bytes. The program reads no clock.
//
// Usage: node main.ts, with MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR (defaults
// /input and /output). It reads <id>/cube.txt for every id and writes
// <id>/solution.txt with a space-separated move string.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// The cube: faces, face turns, facelet layout
// ---------------------------------------------------------------------------

const FACE = 'URFDLB';
// Axis of a face: U/D -> 0, R/L -> 1, F/B -> 2.
const AXIS = [0, 1, 2, 0, 1, 2];
// The ten moves allowed in phase 2 (U/D quarter and half turns, half turns of
// R/L/F/B), as move numbers m = face * 3 + power (power 0 = quarter clockwise,
// 1 = half, 2 = quarter counter-clockwise).
const P2_MOVES = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];

// The six clockwise quarter turns as cubie permutations and orientation deltas.
// cp[i] is the corner cubie that moves into position i; co[i] the twist added
// there; ep/eo the same for edges. Corners are URF, UFL, ULB, UBR, DFR, DLF,
// DBL, DRB; edges UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR.
const BASIC_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const BASIC_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const BASIC_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const BASIC_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// The 18 moves, composed from the six basic turns: move m = face * 3 + power
// applies the basic turn power + 1 times. MOVE_CP[m][i] is the corner cubie
// that lands at position i; MOVE_CO[m][i] the twist added there (and likewise
// for edges). Composing "apply a, then b": cp[i] = aCp[bCp[i]],
// co[i] = (aCo[bCp[i]] + bCo[i]) % 3.
const MOVE_CP: number[][] = [];
const MOVE_CO: number[][] = [];
const MOVE_EP: number[][] = [];
const MOVE_EO: number[][] = [];
{
  const idCp = [0, 1, 2, 3, 4, 5, 6, 7];
  const idCo = [0, 0, 0, 0, 0, 0, 0, 0];
  const idEp = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const idEo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let f = 0; f < 6; f++) {
    let cp = idCp.slice();
    let co = idCo.slice();
    let ep = idEp.slice();
    let eo = idEo.slice();
    for (let k = 0; k < 3; k++) {
      const nCp = new Array(8);
      const nCo = new Array(8);
      const nEp = new Array(12);
      const nEo = new Array(12);
      for (let i = 0; i < 8; i++) {
        nCp[i] = cp[BASIC_CP[f][i]];
        nCo[i] = (co[BASIC_CP[f][i]] + BASIC_CO[f][i]) % 3;
      }
      for (let i = 0; i < 12; i++) {
        nEp[i] = ep[BASIC_EP[f][i]];
        nEo[i] = (eo[BASIC_EP[f][i]] + BASIC_EO[f][i]) % 2;
      }
      cp = nCp;
      co = nCo;
      ep = nEp;
      eo = nEo;
      MOVE_CP.push(cp.slice());
      MOVE_CO.push(co.slice());
      MOVE_EP.push(ep.slice());
      MOVE_EO.push(eo.slice());
    }
  }
}

const moveName = (m: number): string => FACE[(m / 3) | 0] + ['', '2', "'"][m % 3];

// Facelet positions of each corner and edge cubie (facelet indices into the
// 54-letter string, faces in U, R, F, D, L, B order, nine facelets each).
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

interface Cube {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
}

function toFacelets(c: Cube): string {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACE[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  }
  return out.join('');
}

/** The cube a facelet string names, or null when it names no reachable cube. */
function fromFacelets(s: string): Cube | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACE[i]) return null;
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
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  const c = { cp, co, ep, eo };
  if (toFacelets(c) !== s) return null;
  return c;
}

// ---------------------------------------------------------------------------
// Coordinates: encode/decode
// ---------------------------------------------------------------------------

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function permIndex(p: number[]): number {
  const n = p.length;
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}

function permFromIndex(idx: number, n: number, out: number[]): void {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const c = (idx / f) | 0;
    idx -= c * f;
    out[i] = avail[c];
    avail.splice(c, 1);
  }
}

// Binomial coefficients C(n, k) for n <= 12, k <= 4; 0 outside the range.
const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CNK.push([]);
  for (let k = 0; k <= 4; k++) {
    if (k < 0 || k > n) CNK[n][k] = 0;
    else if (k === 0 || k === n) CNK[n][k] = 1;
    else CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
  }
}

function twistOf(co: number[]): number {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}

function twistToCo(t: number, co: number[]): void {
  let s = 0;
  for (let i = 0; i < 7; i++) {
    co[i] = t % 3;
    s += co[i];
    t = (t / 3) | 0;
  }
  co[7] = (3 - (s % 3)) % 3;
}

function flipOf(eo: number[]): number {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
}

function flipToEo(f: number, eo: number[]): void {
  let s = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = f % 2;
    s += eo[i];
    f = (f / 2) | 0;
  }
  eo[11] = s % 2;
}

// Slice coordinate: which four edge positions hold the E-slice cubies
// (FR, FL, BL, BR = cubies 8..11), as a combination index (0..494), times 24,
// plus the permutation of those four cubies in position order (0..23).
function sliceOf(ep: number[]): number {
  const pos: number[] = [];
  const cub: number[] = [];
  for (let i = 0; i < 12; i++) {
    if (ep[i] >= 8) {
      pos.push(i);
      cub.push(ep[i] - 8);
    }
  }
  let comb = 0;
  for (let k = 0; k < 4; k++) comb += CNK[pos[k]][k + 1];
  // 494 - comb, so that the solved state (slice edges at positions 8..11,
  // comb 494) has coordinate 0, like every other coordinate here.
  return (494 - comb) * 24 + permIndex(cub);
}

function sliceToEp(s: number, ep: number[]): void {
  let rem = 494 - ((s / 24) | 0);
  const perm = s % 24;
  const pos = [0, 0, 0, 0];
  for (let k = 4; k >= 1; k--) {
    let n = k - 1;
    while (CNK[n + 1][k] <= rem) n++;
    pos[k - 1] = n;
    rem -= CNK[n][k];
  }
  const cub: number[] = [0, 0, 0, 0];
  permFromIndex(perm, 4, cub);
  let u = 0;
  let p = 0;
  for (let i = 0; i < 12; i++) {
    if (p < 4 && pos[p] === i) {
      ep[i] = cub[p] + 8;
      p++;
    } else {
      ep[i] = u++;
    }
  }
}

// ---------------------------------------------------------------------------
// Move tables: how each coordinate changes under each of the 18 moves.
// Generated at runtime from the six face turns above.
// ---------------------------------------------------------------------------

// twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m]:
// phase-1 coordinates under all 18 moves.
// cpMove[cp * 18 + m], epMove[ep * 18 + m], spMove[sp * 18 + m]: phase-2
// coordinates, filled only for the ten phase-2 moves.
let twistMove: Uint16Array;
let flipMove: Uint16Array;
let sliceMove: Uint16Array;
let cpMove: Uint16Array;
let epMove: Uint16Array;
let spMove: Uint16Array;

function buildMoveTables(): void {
  twistMove = new Uint16Array(2187 * 18);
  flipMove = new Uint16Array(2048 * 18);
  sliceMove = new Uint16Array(11880 * 18);
  cpMove = new Uint16Array(40320 * 18);
  epMove = new Uint16Array(40320 * 18);
  spMove = new Uint16Array(24 * 18);

  const co = new Array(8);
  const nCo = new Array(8);
  for (let t = 0; t < 2187; t++) {
    twistToCo(t, co);
    for (let m = 0; m < 18; m++) {
      const cpM = MOVE_CP[m];
      const coM = MOVE_CO[m];
      for (let i = 0; i < 8; i++) nCo[i] = (co[cpM[i]] + coM[i]) % 3;
      twistMove[t * 18 + m] = twistOf(nCo);
    }
  }

  const eo = new Array(12);
  const nEo = new Array(12);
  for (let f = 0; f < 2048; f++) {
    flipToEo(f, eo);
    for (let m = 0; m < 18; m++) {
      const epM = MOVE_EP[m];
      const eoM = MOVE_EO[m];
      for (let i = 0; i < 12; i++) nEo[i] = (eo[epM[i]] + eoM[i]) % 2;
      flipMove[f * 18 + m] = flipOf(nEo);
    }
  }

  const ep = new Array(12);
  const nEp = new Array(12);
  for (let s = 0; s < 11880; s++) {
    sliceToEp(s, ep);
    for (let m = 0; m < 18; m++) {
      const epM = MOVE_EP[m];
      for (let i = 0; i < 12; i++) nEp[i] = ep[epM[i]];
      sliceMove[s * 18 + m] = sliceOf(nEp);
    }
  }

  const cp = new Array(8);
  const nCp = new Array(8);
  for (let c = 0; c < 40320; c++) {
    permFromIndex(c, 8, cp);
    for (const m of P2_MOVES) {
      const cpM = MOVE_CP[m];
      for (let i = 0; i < 8; i++) nCp[i] = cp[cpM[i]];
      cpMove[c * 18 + m] = permIndex(nCp);
    }
  }

  for (let e = 0; e < 40320; e++) {
    permFromIndex(e, 8, ep);
    ep[8] = 8;
    ep[9] = 9;
    ep[10] = 10;
    ep[11] = 11;
    for (const m of P2_MOVES) {
      const epM = MOVE_EP[m];
      for (let i = 0; i < 12; i++) nEp[i] = ep[epM[i]];
      epMove[e * 18 + m] = permIndex(nEp.slice(0, 8));
    }
  }

  const sp4 = [0, 0, 0, 0];
  for (let s = 0; s < 24; s++) {
    for (let i = 0; i < 8; i++) ep[i] = i;
    permFromIndex(s, 4, sp4);
    for (let i = 0; i < 4; i++) ep[8 + i] = sp4[i] + 8;
    for (const m of P2_MOVES) {
      const epM = MOVE_EP[m];
      for (let i = 0; i < 12; i++) nEp[i] = ep[epM[i]];
      const tail = [nEp[8] - 8, nEp[9] - 8, nEp[10] - 8, nEp[11] - 8];
      spMove[s * 18 + m] = permIndex(tail);
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables: exact depths, by breadth-first search from solved.
// ---------------------------------------------------------------------------

// twistFlipPrun[tw * 2048 + fl]: exact phase-1 depth of the (twist, flip) pair.
// slicePrun[sl]: exact phase-1 depth of the slice coordinate alone.
// twistSlicePosPrun[tw * 495 + sp] / flipSlicePosPrun[fl * 495 + sp]: exact
// depths of (twist, slice position) and (flip, slice position), where the
// slice position is only which four edge slots hold slice cubies (495
// combinations, the cubies' order ignored). These capture the interaction the
// separate tables miss: a move that fixes the twist often disturbs the slice,
// so the pair costs more than either part alone.
// cpSlicePrun[cp * 24 + sp], epSlicePrun[ep * 24 + sp]: exact phase-2 depths
// of the (corner perm, slice perm) and (U/D edge perm, slice perm) pairs.
let twistFlipPrun: Uint8Array;
let slicePrun: Uint8Array;
let twistSlicePosPrun: Uint8Array;
let flipSlicePosPrun: Uint8Array;
let cpSlicePrun: Uint8Array;
let epSlicePrun: Uint8Array;

function bfsSingle(size: number, table: Uint16Array, moves: number[]): Uint8Array {
  const depth = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  depth[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const s = queue[head++];
    const d = depth[s] + 1;
    const base = s * 18;
    for (let k = 0; k < moves.length; k++) {
      const ns = table[base + moves[k]];
      if (depth[ns] === 255) {
        depth[ns] = d;
        queue[tail++] = ns;
      }
    }
  }
  return depth;
}

function bfsTwistFlip(): Uint8Array {
  const size = 2187 * 2048;
  const depth = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  depth[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const s = queue[head++];
    const tw = (s / 2048) | 0;
    const fl = s % 2048;
    const d = depth[s] + 1;
    const tb = tw * 18;
    const fb = fl * 18;
    for (let m = 0; m < 18; m++) {
      const ns = twistMove[tb + m] * 2048 + flipMove[fb + m];
      if (depth[ns] === 255) {
        depth[ns] = d;
        queue[tail++] = ns;
      }
    }
  }
  return depth;
}

function bfsPair(sizeA: number, sizeB: number, tableA: Uint16Array, tableB: Uint16Array, moves: number[]): Uint8Array {
  const size = sizeA * sizeB;
  const depth = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  depth[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const s = queue[head++];
    const a = (s / sizeB) | 0;
    const b = s % sizeB;
    const d = depth[s] + 1;
    const ab = a * 18;
    const bb = b * 18;
    for (const m of moves) {
      const ns = tableA[ab + m] * sizeB + tableB[bb + m];
      if (depth[ns] === 255) {
        depth[ns] = d;
        queue[tail++] = ns;
      }
    }
  }
  return depth;
}

function buildPruningTables(): void {
  twistFlipPrun = bfsTwistFlip();
  const all18: number[] = [];
  for (let m = 0; m < 18; m++) all18.push(m);
  slicePrun = bfsSingle(11880, sliceMove, all18);
  // Slice-position move table: how the 495 combinations move. The positions
  // a slice cubie lands on depend only on where slice cubies were, not which
  // is which, so the canonical representative (permutation 0) gives it.
  const slicePosMove = new Uint16Array(495 * 18);
  for (let sp = 0; sp < 495; sp++) {
    for (let m = 0; m < 18; m++) {
      slicePosMove[sp * 18 + m] = ((sliceMove[(sp * 24) * 18 + m] / 24) | 0);
    }
  }
  twistSlicePosPrun = bfsPair(2187, 495, twistMove, slicePosMove, all18);
  flipSlicePosPrun = bfsPair(2048, 495, flipMove, slicePosMove, all18);
  cpSlicePrun = bfsPair(40320, 24, cpMove, spMove, P2_MOVES);
  epSlicePrun = bfsPair(40320, 24, epMove, spMove, P2_MOVES);
}

function initTables(): void {
  buildMoveTables();
  buildPruningTables();
}


// ---------------------------------------------------------------------------
// Search. Budgets are node counts only, never the clock, so runs are
// deterministic: the same set always gets the same answers.
// ---------------------------------------------------------------------------

// Tunable budgets (node counts).
const NODES_PER_CUBE = 60_000_000; // total search nodes allowed per cube
const NODES_PER_LEVEL = 20_000_000; // ...of which at most this per phase-1 depth
const ENDPOINTS_PER_LEVEL = 1000; // phase-1 endpoints tried per phase-1 depth
const PHASE2_NODE_CAP = 200_000; // nodes allowed for one phase-2 attempt: a
// failed attempt (no finish within the limit) is the expensive case, so a bad
// endpoint must not eat the budget the other endpoints need.
const FIRST_TOTAL_LIMIT = 24; // first solution may be this long at most: hard
// cubes need a longer first answer, which the improvement passes then shorten
const MAX_D1_EXTRA = 3; // try phase-1 depths d1min .. d1min + this

class BudgetError extends Error {}
class EnumDone extends Error {}
class Phase2CapError extends Error {}

let nodes = 0;
let nodeCap = 0;
let endpointCap = 0;

function tick(): void {
  if (++nodes > nodeCap) throw new BudgetError();
}

// Phase-1 heuristic: the max of the four exact projection depths. Each is a
// lower bound on the moves still needed to reach G1, so their max is too.
function phase1Heuristic(tw: number, fl: number, sl: number): number {
  const sp = (sl / 24) | 0;
  return Math.max(
    twistFlipPrun[tw * 2048 + fl],
    slicePrun[sl],
    twistSlicePosPrun[tw * 495 + sp],
    flipSlicePosPrun[fl * 495 + sp],
  );
}

// Phase-1 depth-first search to exactly maxDepth, calling onSolution with
// every phase-1 solution found (as a list of move numbers). Moves never repeat
// a face, and never put three moves on one axis in a row (such a run always
// shortens: U D U = U2 D, and so on), which keeps every enumerated sequence
// minimal in that sense. Stops early once ENDPOINTS_PER_LEVEL solutions were
// reported (EnumDone) or the node cap is hit (BudgetError).
function dfs1(
  tw: number,
  fl: number,
  sl: number,
  depth: number,
  maxDepth: number,
  lastFace: number,
  prevAxis: number,
  seq: number[],
  onSolution: (seq: number[]) => void,
  found: { count: number },
): void {
  tick();
  const h = phase1Heuristic(tw, fl, sl);
  if (depth + h > maxDepth) return;
  if (depth === maxDepth) {
    if (tw === 0 && fl === 0 && sl === 0) {
      onSolution(seq);
      if (++found.count >= ENDPOINTS_PER_LEVEL) throw new EnumDone();
    }
    return;
  }
  const lastAxis = lastFace < 0 ? -1 : AXIS[lastFace];
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    const ax = AXIS[f];
    if (ax === lastAxis && lastAxis === prevAxis) continue;
    // Canonical order for commuting neighbours: U before D, R before L,
    // F before B. "D U" and "U D" reach the same state, so only one order is
    // ever tried; this also makes three same-axis moves in a row impossible.
    if (ax === lastAxis && f < lastFace) continue;
    seq.push(m);
    dfs1(
      twistMove[tw * 18 + m],
      flipMove[fl * 18 + m],
      sliceMove[sl * 18 + m],
      depth + 1,
      maxDepth,
      f,
      lastAxis,
      seq,
      onSolution,
      found,
    );
    seq.pop();
  }
}

// Phase-2 depth-first search to exactly maxDepth; returns the move list of a
// solution, or null. Only the ten phase-2 moves are tried, with the same
// face/axis pruning as phase 1.
function dfs2(
  cp: number,
  ep: number,
  sp: number,
  depth: number,
  maxDepth: number,
  lastFace: number,
  prevAxis: number,
  seq: number[],
): number[] | null {
  tick();
  if (nodes > endpointCap) throw new Phase2CapError();
  const h = Math.max(cpSlicePrun[cp * 24 + sp], epSlicePrun[ep * 24 + sp]);
  if (depth + h > maxDepth) return null;
  if (depth === maxDepth) {
    return cp === 0 && ep === 0 && sp === 0 ? seq.slice() : null;
  }
  const lastAxis = lastFace < 0 ? -1 : AXIS[lastFace];
  for (const m of P2_MOVES) {
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    const ax = AXIS[f];
    if (ax === lastAxis && lastAxis === prevAxis) continue;
    // Same canonical order as phase 1: only U before D, R before L, F before B.
    if (ax === lastAxis && f < lastFace) continue;
    seq.push(m);
    const r = dfs2(
      cpMove[cp * 18 + m],
      epMove[ep * 18 + m],
      spMove[sp * 18 + m],
      depth + 1,
      maxDepth,
      f,
      lastAxis,
      seq,
    );
    seq.pop();
    if (r !== null) return r;
  }
  return null;
}

// Phase-2 IDA*: the shortest finish for this endpoint, up to limit moves.
function searchPhase2(
  cp: number,
  ep: number,
  sp: number,
  lastFace: number,
  prevAxis: number,
  limit: number,
): number[] | null {
  const h0 = Math.max(cpSlicePrun[cp * 24 + sp], epSlicePrun[ep * 24 + sp]);
  endpointCap = nodes + PHASE2_NODE_CAP;
  for (let lim = h0; lim <= limit; lim++) {
    const r = dfs2(cp, ep, sp, 0, lim, lastFace, prevAxis, []);
    if (r !== null) return r;
  }
  return null;
}

// Apply a move sequence to a cube's cubies (fresh arrays).
function applySeq(cube: Cube, seq: number[]): Cube {
  const cp = cube.cp.slice();
  const co = cube.co.slice();
  const ep = cube.ep.slice();
  const eo = cube.eo.slice();
  const nCp = new Array(8);
  const nCo = new Array(8);
  const nEp = new Array(12);
  const nEo = new Array(12);
  for (const m of seq) {
    const cpM = MOVE_CP[m];
    const coM = MOVE_CO[m];
    const epM = MOVE_EP[m];
    const eoM = MOVE_EO[m];
    for (let i = 0; i < 8; i++) {
      nCp[i] = cp[cpM[i]];
      nCo[i] = (co[cpM[i]] + coM[i]) % 3;
    }
    for (let i = 0; i < 12; i++) {
      nEp[i] = ep[epM[i]];
      nEo[i] = (eo[epM[i]] + eoM[i]) % 2;
    }
    for (let i = 0; i < 8; i++) {
      cp[i] = nCp[i];
      co[i] = nCo[i];
    }
    for (let i = 0; i < 12; i++) {
      ep[i] = nEp[i];
      eo[i] = nEo[i];
    }
  }
  return { cp, co, ep, eo };
}

/** The shortest solution found for this cube (move numbers), or null. */
function solveCube(cube: Cube): number[] | null {
  const tw0 = twistOf(cube.co);
  const fl0 = flipOf(cube.eo);
  const sl0 = sliceOf(cube.ep);
  const d1min = phase1Heuristic(tw0, fl0, sl0);
  let best: number[] | null = null;
  let bestLen = Infinity;
  let firstD1 = -1; // the phase-1 depth the first solution was found at
  // Endpoints already tried (same G1 state reached again, by another phase-1
  // sequence or at another depth, with the same boundary moves): phase 2 on
  // them would only repeat work, so skip them.
  const seenEndpoints = new Set<number>();
  nodes = 0;
  const totalCap = NODES_PER_CUBE;

  // d1min is only a lower bound on the phase-1 depth (usually 3-4 below the
  // true depth), so climb until a solution appears, then try a few more
  // depths: a longer phase 1 often finishes much shorter in phase 2.
  for (let d1 = d1min; d1 <= d1min + 6; d1++) {
    if (best !== null && d1 > firstD1 + MAX_D1_EXTRA) break;
    if (d1 >= bestLen) break; // a longer phase 1 cannot beat the best total
    if (nodes >= totalCap) break;
    nodeCap = Math.min(totalCap, nodes + NODES_PER_LEVEL);
    const found = { count: 0 };
    const seq: number[] = [];
    try {
      dfs1(tw0, fl0, sl0, 0, d1, -1, -1, seq, (p1) => {
        const end = applySeq(cube, p1);
        const cpI = permIndex(end.cp);
        const epI = permIndex(end.ep.slice(0, 8));
        const tail = [end.ep[8] - 8, end.ep[9] - 8, end.ep[10] - 8, end.ep[11] - 8];
        const spI = permIndex(tail);
        const h2 = Math.max(cpSlicePrun[cpI * 24 + spI], epSlicePrun[epI * 24 + spI]);
        const lim = (best === null ? FIRST_TOTAL_LIMIT : bestLen - 1) - d1;
        if (h2 > lim) return; // this endpoint cannot finish within the limit
        const lastFace = p1.length > 0 ? (p1[p1.length - 1] / 3) | 0 : -1;
        const prevAxis = p1.length >= 2 ? AXIS[(p1[p1.length - 2] / 3) | 0] : -1;
        const ekey = (((cpI * 40320 + epI) * 24 + spI) * 6 + (lastFace + 1)) * 4 + (prevAxis + 1);
        if (seenEndpoints.has(ekey)) return;
        seenEndpoints.add(ekey);
        let p2: number[] | null = null;
        try {
          p2 = searchPhase2(cpI, epI, spI, lastFace, prevAxis, lim);
        } catch (e) {
          if (!(e instanceof Phase2CapError)) throw e;
          p2 = null; // this endpoint is too expensive to finish; try the next
        }
        if (p2 !== null) {
          if (best === null) firstD1 = d1;
          best = p1.concat(p2);
          bestLen = best.length;
        }
      }, found);
    } catch (e) {
      if (!(e instanceof BudgetError) && !(e instanceof EnumDone)) throw e;
    }
  }

  // Desperate fallback: if nothing was found at all (not expected for random
  // cubes), retry the shallowest phase-1 depth with a much longer total.
  if (best === null) {
    nodes = 0;
    nodeCap = NODES_PER_CUBE;
    const found = { count: 0 };
    const seq: number[] = [];
    try {
      dfs1(tw0, fl0, sl0, 0, d1min, -1, -1, seq, (p1) => {
        const end = applySeq(cube, p1);
        const cpI = permIndex(end.cp);
        const epI = permIndex(end.ep.slice(0, 8));
        const tail = [end.ep[8] - 8, end.ep[9] - 8, end.ep[10] - 8, end.ep[11] - 8];
        const spI = permIndex(tail);
        const lastFace = p1.length > 0 ? (p1[p1.length - 1] / 3) | 0 : -1;
        const prevAxis = p1.length >= 2 ? AXIS[(p1[p1.length - 2] / 3) | 0] : -1;
        let p2: number[] | null = null;
        try {
          p2 = searchPhase2(cpI, epI, spI, lastFace, prevAxis, 30 - d1min);
        } catch (e) {
          if (!(e instanceof Phase2CapError)) throw e;
          p2 = null;
        }
        if (p2 !== null) {
          best = p1.concat(p2);
          bestLen = best.length;
        }
      }, found);
    } catch (e) {
      if (!(e instanceof BudgetError) && !(e instanceof EnumDone)) throw e;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

initTables();

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const sol = solveCube(cube);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (sol ?? []).map(moveName).join(' ') + '\n');
}
