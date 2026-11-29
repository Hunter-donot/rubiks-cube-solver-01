# Rubik's Cube Solver

A from-scratch two-phase (Kociemba) solver for the 3x3x3 Rubik's cube, written
in erasable TypeScript for Node 22. It reads ten scrambled cubes, searches
phase-1 (orientation + E-slice) coordinates with BFS pruning tables, then
phase-2 (corner / UD-edge / slice permutation) coordinates, iterating total
solution length upward so the shortest solution found within the node budget
wins. All search budgets are node counts, so two runs produce byte-identical
output. No network, no installed packages, only Node built-ins.

Bounty: https://make.fun/bounty/rubiks-cube-solver-01-run-20261129

![Rubik's Cube Solver](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)
![Rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/Hunter-donot/rubiks-cube-solver-01/rank.svg)
![Reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/Hunter-donot/rubiks-cube-solver-01/reward.svg)

## Run

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Practice set: 10/10 solved, average 19.3 moves, about 20 seconds on one CPU.
