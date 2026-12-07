[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/ccdwddw/rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/ccdwddw/rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

# Rubik's Cube solver

A Kociemba two-phase solver in TypeScript, written from scratch for
make.fun's `rubiks-cube-solver-01` (6 December 2026 run). One run of
`node main.ts` answers all 10 cubes of a set.

## Approach

A cube is kept as cubies (corner permutation/orientation, edge
permutation/orientation). The search works in six coordinates:

- **Phase 1** — reach the subgroup G1 (all corners and edges oriented, the
  four E-slice edges inside the slice): twist (3^7), flip (2^11),
  slice (C(12,4)·4! = 11,880).
- **Phase 2** — solve inside G1: corner permutation (8!), permutation of the
  eight U/D edges (8!), permutation of the four slice edges (4!).

All move tables and pruning tables are **generated at runtime** from the six
face turns (nothing is shipped, so the repository stays small). The pruning
tables are exact BFS depths:

- phase 1: (twist, flip) pairs, slice alone, plus (twist, slice position)
  and (flip, slice position) pairs — the last two capture the interaction
  the separate tables miss (a move that fixes the twist often disturbs the
  slice), which is what makes the phase-1 search fast enough to enumerate
  many endpoints;
- phase 2: (corner perm, slice perm) and (U/D edge perm, slice perm) pairs.

The search is IDA* in both phases. For each cube it enumerates phase-1
solutions at increasing phase-1 depth and, for each endpoint, runs a
phase-2 IDA* that finds the shortest finish for that endpoint, keeping the
shortest total. A slightly longer phase 1 often finishes much shorter in
phase 2, and that is what beats a first-solution-only two-phase search.
Duplicate endpoints (the same G1 state reached by another phase-1 sequence)
are skipped, and commuting neighbours are tried in one canonical order
(U before D, R before L, F before B).

Every budget is a node count, never the wall clock, so two runs on the same
set write the same bytes. The program reads no clock and no files outside
its input/output directories.

## Validation

Practice set (kit `practice/`, pars 14–16), scored with the published
formula `200 + 800·min(1, par/moves)²` per cube, replaying each solution
against the kit's own move definitions:

| cube | scramble | par | moves | points |
|------|----------|-----|-------|--------|
| i001 | 18 | 16 | 21 | 664.40 |
| i002 | 16 | 14 | 22 | 523.97 |
| i003 | 17 | 15 | 22 | 571.90 |
| i004 | 16 | 14 | 23 | 496.41 |
| i005 | 18 | 16 | 20 | 712.00 |
| i006 | 16 | 14 | 22 | 523.97 |
| i007 | 18 | 16 | 22 | 623.14 |
| i008 | 17 | 15 | 19 | 698.61 |
| i009 | 17 | 15 | 21 | 608.16 |
| i010 | 17 | 15 | 21 | 608.16 |

**Total: 603,072 / 1,000,000** (mean 21.3 moves; all 10 solved). Two
consecutive runs on the practice set write byte-identical outputs.
Wall time for the whole set: ~14 s on this machine (limit 60 s), including
~2 s of table generation.

A second, independently drawn set of 10 random 16–18-move scrambles (not
in the kit) also solves 10/10, scoring 619,463 at mean 21.3 moves, so the
result is not fitted to the practice set. Edge cases: an already-solved
cube answers with an empty solution, and a one-move scramble answers with
its single inverse move.

## Files

- `main.ts` — the whole solver (I/O, coordinates, tables, search).
- `README.md` — this file.
- `LICENSE` — MIT.
