# Rubik's Cube Solver

[![rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/Hunter-donot/rubiks-cube-solver-01/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/Hunter-donot/rubiks-cube-solver-01/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)

A fast, deterministic Rubik's Cube solver for the
[make.fun bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129).
It reads 10 scrambled cubes and writes a short solution for each, in the
half-turn metric (U, U2 and U' each count as one move).

## How it works

The solver is a from-scratch two-phase (Kociemba-style) search in a single
self-contained `main.ts` (Node 22, no dependencies, no network):

- **Phase 1** brings the cube into subgroup H (oriented corners and edges,
  slice edges in the middle layer), guided by combined pruning tables
  (twist x flip, twist x slice, flip x slice) built by BFS at startup.
- **Phase 2** solves inside H with an optimal IDA* search per endpoint,
  guided by combined tables (corner perm x slice, edge perm x slice).
- **Many endpoints, three axes:** for each cube the search tries many
  phase-1 endpoints at several depths, with three choices of the "vertical"
  axis (U/D, R/L, F/B) via whole-cube conjugation, and keeps the shortest
  verified total.
- **Inverse cube:** when the direct result is still long, the inverse cube
  is solved the same way and inverted back — the two-phase optimum is not
  symmetric under inversion, so this often finds a shorter total.
- **Deterministic:** every search limit is a node count, never wall-clock,
  so two runs produce byte-identical solutions.

On the practice set it scores **740.829** (10/10 solved, 16–20 moves,
average 18.1) in about 28 seconds, inside the 60-second budget.

## Run it

```sh
node main.ts
```

It reads `/input/<id>/cube.txt` (a 54-letter facelet string) and writes
`/output/<id>/solution.txt` (moves separated by spaces) for each of the 10
instances. `MAKEFUN_INPUT_DIR` and `MAKEFUN_OUTPUT_DIR` override the paths.

## License

MIT — see [LICENSE](LICENSE).
