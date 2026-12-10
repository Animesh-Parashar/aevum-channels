# Running the demo with Docker

One image (`Dockerfile` at the repo root) holds everything the demo needs: the demo server and the
standalone agent CLI (`apps/server`), the built web lab (`apps/web/dist`, served by the server on the
same origin as `/api`), the compiled contracts (`contracts/out`) and `anvil`/`cast` from Foundry
(installed with the official `foundryup` installer, pinned to `v1.10.1`, the version the repo is built with).

No key is baked into the image. Fork mode only uses anvil's public dev keys on chain id 440050 (a local
fork id, so nothing signed there can replay on the real testnet, 44005). Testnet keys are given at run time.

**What was tested.** The image was built with `docker build` (legacy builder) and smoke-tested with the same
layout `docker-compose.yml` describes, but wired by hand: one network, an anvil container aliased `anvil`, and
the server container with the compose environment. The results were `/api/config` and the web lab served, the
agent CLI in the container at 20/20 paid requests, and the withdrawing-channel voucher refused with 402. The
compose file itself was not run, because Docker Compose was not installed on the test machine.

## Prerequisites

- Docker with the Compose plugin (`docker compose version`).
- The contract libraries checked out (they are git submodules):
  `git submodule update --init --recursive`. The build stops with a clear message if `contracts/lib` is empty.
- Network access during the build (npm registry, Foundry release download, solc download by `forge build`)
  and at run time (the anvil fork reads state from `https://rpc-test.qday.info`).
- About 6 GB of RAM for the build (`@x402/evm`'s type build is memory hungry; x402 packages are built one at a time).

## One command (published image)

```sh
docker run --rm -p 8402:8402 -e DEMO_CONTROLS=1 ghcr.io/animesh-parashar/aevum-channels:latest
# open http://127.0.0.1:8402
```

The image is built and published by `.github/workflows/docker.yml`. In one container the server starts its own
anvil, forked from `https://rpc-test.qday.info`, deploys the contracts on the fork and serves the lab. The first
start reads state from the public Aevum RPC and can take a few minutes when that RPC is slow; anvil retries
fork reads (`--timeout 45000 --retries 10`) and the server restarts anvil after a failed fork read until `ANVIL_START_TIMEOUT_S` (default 300 s).
The image prefers IPv4 (`/etc/gai.conf`, `--dns-result-order=ipv4first`), because Docker networks often lack
IPv6 while the RPC's DNS lists IPv6 addresses first. `DEMO_CONTROLS=1` is safe here: on the fork only anvil's
public dev keys sign, on chain id 440050.

## Local fork demo (default)

```sh
docker compose up --build
# open http://127.0.0.1:8402
```

`docker-compose.yml` starts two containers from the same image:

| service  | what it runs |
|----------|--------------|
| `anvil`  | `anvil --fork-url https://rpc-test.qday.info --hardfork shanghai --chain-id 440050` on port 8545 (inside the compose network only) |
| `server` | `node apps/server/src/main.ts` with `MODE=fork DEMO_CONTROLS=1 RPC_URL=http://anvil:8545 ANVIL_AUTOSTART=0`, published on `127.0.0.1:8402` |

On boot the server deploys the contracts on the fork if their CREATE2 addresses have no code (on a fork of
the testnet they already exist), funds the built-in demo agent from the tUSD8 owner (impersonated, fork
only) and serves the lab at `/`.

Run the standalone agent (a separate process from the server, as in a real deployment) inside the server
container; it uses anvil accounts #6/#7 and makes 20 paid requests:

```sh
docker compose exec server node apps/server/src/agent-cli.ts        # N=20 by default
docker compose exec -e N=100 server node apps/server/src/agent-cli.ts
```

Settings (environment of `docker compose`):

| variable | default | effect |
|----------|---------|--------|
| `HOST_PORT` | `8402` | host port for the lab (bound to 127.0.0.1) |
| `DEMO_TOKEN` | empty | when set, every `POST /api/demo/*` requires header `x-demo-token`; the lab shows a token field |
| `FORK_UPSTREAM_RPC` | `https://rpc-test.qday.info` | RPC the anvil fork reads from |

Server state (policy journal, channel rows, agent vouchers) lives on a tmpfs at `/state`, so it is
empty whenever the server container starts, matching a fresh fork. If you restart only `anvil`, restart
`server` too (`docker compose restart anvil server`): the old rows would point at channels the new fork
does not have.

Stop with `docker compose down`.

## Testnet mode (same image)

Testnet mode sends real transactions on QDay Aevum testnet and needs funded keys
(see `apps/server/.env.example`). Keep them in an env file outside the image and outside git, for
example `apps/server/.env` (git- and docker-ignored), and pass it at run time:

```sh
docker build -t aevum-channels:local .
docker run --rm --name aevum-testnet \
  --env-file apps/server/.env \
  -e MODE=testnet -e HOST=0.0.0.0 -e PORT=8402 \
  -e STATE_DIR=/state/server -v aevum-testnet-state:/state \
  -p 127.0.0.1:8402:8402 \
  aevum-channels:local
```

- The env file must set `SERVER_PRIVATE_KEY`, `FACILITATOR_PRIVATE_KEY` and `RECEIVER_ADDRESS`; the
  built-in agent also needs `AGENT_PAYER_PRIVATE_KEY` and `AGENT_AUTHORIZER_PRIVATE_KEY`. The server refuses
  anvil/hardhat dev keys on testnet.
- Use a named volume for `/state` on testnet: the policy journal and channel rows must survive restarts
  (they track claims that are not yet verified on L1).
- If the page is reachable by anyone else, set `DEMO_TOKEN` (or `DEMO_CONTROLS=0`): every demo control
  spends testnet funds.
- Do not use `docker run -e KEY=...` for private keys on a shared machine (they show up in shell history and
  `docker inspect`); prefer `--env-file` with a file only you can read.

## What the image contains

Build stages:

1. `foundry`: `curl -fsSL https://foundry.paradigm.xyz | bash`, then `foundryup --install v1.10.1`
   (override with `--build-arg FOUNDRY_VERSION=...`).
2. `build`: `pnpm install --frozen-lockfile` (pnpm 9.15.9 via corepack), the four vendored `x402-ts`
   packages built serially, `packages/finality` and `packages/settlement-policy`, `pnpm --filter
   @aevum-channels/web build`, and `forge build` in `contracts/` (Shanghai EVM, solc 0.8.28).
3. `runtime`: `node:24-bookworm-slim` with the built workspace, `anvil` and `cast`, running as the
   unprivileged `node` user under `tini`. Default command: `node apps/server/src/main.ts`.

`.dockerignore` keeps `.env*` files, `node_modules`, build outputs and local `.aevum-state` out of the build
context.

The server serves the lab from `WEB_DIST` (`/app/apps/web/dist` in the image). Outside Docker it does the
same automatically once `pnpm --filter @aevum-channels/web build` has been run; `WEB_DIST=0` turns it off.
