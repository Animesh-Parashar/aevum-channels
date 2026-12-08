# Upstream source

The Solidity sources, tests, scripts and audit reports in this folder were vendored from
[x402-foundation/x402](https://github.com/x402-foundation/x402), directory `contracts/evm`,
at commit `b823aa5a723532c51abbad9396f85229a2f6398f` (2026-12-08). They are licensed under the
Apache License 2.0 (see `LICENSE-x402-Apache-2.0`); original copyright and author notices are kept.

Library submodules are pinned to the same commits upstream uses:

| Library | Commit |
|---|---|
| forge-std | `1801b0541f4fda118a10798fd3486bb7051c5dd6` |
| openzeppelin-contracts | upstream pins `fcbae5394ae8ad52d8e580a3477db99814b9d565` (v5.5.0); **this repository pins v5.3.0 `e4f70216d759d8e6a64144a9e1f7bbeed78e7079`** (see `AEVUM_CHANGES.md`, change 3) |
| permit2 (tests and mocks only, not deployed) | `cc56ad0f3439c502c246fc5cfcc3db92bb8b7219` |

The first commit that adds this folder contains the upstream files unmodified. Every later change
is a separate commit and is listed in `AEVUM_CHANGES.md`.
