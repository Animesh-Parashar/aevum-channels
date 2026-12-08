# Changes from upstream for QDay Aevum

Upstream: x402-foundation/x402 `contracts/evm` @ `b823aa5a723532c51abbad9396f85229a2f6398f`.
Target: QDay Aevum testnet (chain 44005), which runs the **Shanghai** EVM: no EIP-1153
(`TSTORE`/`TLOAD`) and no EIP-5656 (`MCOPY`).

The monetary logic of `x402BatchSettlement` and `ERC3009DepositCollector` is unchanged. Every
change is listed here. `git diff <vendor-commit> -- contracts/` shows them exactly.

| # | File | Change | Why |
|---|---|---|---|
| 1 | `foundry.toml` | `evm_version = "cancun"` → `"shanghai"` | Aevum executes Shanghai. Cancun bytecode deploys but reverts with `invalid opcode` when it reaches `TSTORE`/`MCOPY`. |
| 2 | `src/x402BatchSettlement.sol` | `ReentrancyGuardTransient` → OpenZeppelin `ReentrancyGuard` (storage slot) | Transient storage does not exist on Shanghai. Every function that had `nonReentrant` still has it. |
| 3 | `lib/openzeppelin-contracts` | Submodule pinned to **v5.3.0** (`e4f70216d759d8e6a64144a9e1f7bbeed78e7079`) instead of upstream's v5.5.0 (`fcbae539…`) | In OZ v5.5.0, `SignatureChecker` and `Bytes` contain inline-assembly `mcopy`, and `EIP712 → MessageHashUtils → Strings → Bytes` pulls it into this contract. Solc refuses to compile `mcopy` for Shanghai. v5.3.0 is the newest release whose import graph for these contracts has no `mcopy`. |
| 4 | `src/x402BatchSettlement.sol` | `ECDSA.recoverCalldata(digest, sig)` → `ECDSA.recover(digest, sig)` (one call site, in `_processVoucherClaim`) | `recoverCalldata` was added in OZ v5.5.0. Both accept exactly 65-byte signatures and apply the same `(v,r,s)` recovery with the low-`s` check, so they accept and reject the same signatures. The only difference is gas (calldata vs memory copy). |

## Consequences

- **Addresses are not canonical.** Upstream deploys at the same CREATE2 address on every chain using
  the Cancun init code. The Shanghai init code is different, so the Aevum deployment has different
  addresses. Clients, servers and facilitators must be configured with them (see `../sdk-patch`).
- **Six upstream tests are excluded.** They live in `test/Deploy.t.sol` and assert that the init-code
  hash equals upstream's canonical Cancun build. A Shanghai build cannot satisfy that. All other 214
  upstream tests run and pass (`make test`).
- **The upstream audit reports in `audits/` cover the upstream build, not this one.** Changes 2–4
  have not been audited.
- Gas changes: the storage-based guard and `recover(bytes memory)` cost more than the transient
  guard and calldata recovery. Measured numbers are in the repository's benchmark results.
