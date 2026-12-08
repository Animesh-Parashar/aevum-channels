# Vendored upstream: x402 TypeScript SDK

- Source: https://github.com/x402-foundation/x402
- Commit: `b823aa5a723532c51abbad9396f85229a2f6398f`
- License: Apache-2.0 (see `LICENSE`, copied verbatim from the upstream repo root; upstream `NOTICE` copied as `NOTICE`).
- Method: `git archive b823aa5a… <paths> | tar -x --strip-components=1` (tracked files only, no build output).

## Copied paths (upstream `typescript/<path>` -> `x402-ts/<path>`)

| Upstream | Here |
|---|---|
| `typescript/packages/core` | `packages/core` (`@x402/core` 2.33.0) |
| `typescript/packages/mechanisms/evm` | `packages/mechanisms/evm` (`@x402/evm` 2.33.0) |
| `typescript/packages/http/express` | `packages/http/express` (`@x402/express` 2.33.0) |
| `typescript/packages/http/fetch` | `packages/http/fetch` (`@x402/fetch` 2.33.0) |
| `typescript/tsconfig.base.json` | `tsconfig.base.json` (extended by each package `tsconfig.json`) |
| `typescript/scripts/mirror-cjs-dts.mjs` | `scripts/mirror-cjs-dts.mjs` (run by each package `build` script) |

The first commit containing this directory is the unmodified snapshot. All later
changes to vendored files are listed in `AEVUM_SDK_PATCH.md` and reproduced as a
unified diff in `aevum-sdk.patch`.
