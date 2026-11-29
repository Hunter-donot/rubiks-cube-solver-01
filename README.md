# rubiks-cube-solver-01

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/Hunter-donot/rubiks-cube-solver-01/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/Hunter-donot/rubiks-cube-solver-01/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

A Rubik's Cube solver that answers a whole set of 10 cubes in one run, in about 35 seconds, averaging 18.0 moves per cube on the practice set (score 745,064). It is a fresh two-phase Kociemba solver, written from scratch: it searches all three axes (U/D, R/L, F/B) and the inverse cube, six orientations in total, sharing one node-counted budget, and keeps the shortest solution it finds. All search budgets are counted in nodes, never in wall-clock time, so two runs produce byte-identical output.

## Run it

```sh
node main.ts
```

Reads `/input/<id>/cube.txt` for each cube (a 54-letter Kociemba facelet string, faces U, R, F, D, L, B) and writes `/output/<id>/solution.txt` with the moves separated by spaces (U, U2, U' each count as one move, half-turn metric). No network, no packages, only Node built-ins. Needs Node 22.

## How it works

- Kociemba coordinates (twist, flip, slice, corner permutation, edge permutations) with pruning tables built at startup by breadth-first search.
- Phase 1: depth-first search to the G1 subgroup (depth at most 12), with an endpoint cache so each distinct G1 endpoint is completed once.
- Phase 2: optimal IDA* completion inside G1 for every endpoint found.
- The same search runs on the cube, its inverse, and both rotated by 90° around the F and R axes, so all three axes are covered; the shortest of the six solutions wins.
- Deterministic: the same input always gives the same output.

## Bounty

Entered in [rubiks-cube-solver-01-run-20261129](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129) on make.fun.
