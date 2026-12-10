# Aevum Channels: reproducible local demo image (server + agent CLI + built web lab + anvil).
# Build:  docker build -t aevum-channels:local .
# Run:    see docs/DOCKER.md (docker compose up: anvil fork of Aevum + server in MODE=fork on :8402).
# No keys are baked in: fork mode uses anvil's public dev keys; testnet keys come from an env file at run time.

ARG NODE_IMAGE=node:24-bookworm-slim
# Pinned to the forge/anvil version the repo is developed with (`forge --version` → 1.10.1).
ARG FOUNDRY_VERSION=v1.10.1
ARG PNPM_VERSION=9.15.9

# ---- foundry (official installer, pinned)
FROM ${NODE_IMAGE} AS foundry
ARG FOUNDRY_VERSION
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates git \
 && rm -rf /var/lib/apt/lists/*
ENV FOUNDRY_DIR=/opt/foundry
RUN curl -fsSL https://foundry.paradigm.xyz | bash \
 && /opt/foundry/bin/foundryup --install "${FOUNDRY_VERSION}" \
 && /opt/foundry/bin/forge --version && /opt/foundry/bin/anvil --version

# ---- build: workspace install, x402-ts (serially: @x402/evm's tsup peaks at several GB), packages, web, contracts
FROM ${NODE_IMAGE} AS build
ARG PNPM_VERSION
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git \
 && rm -rf /var/lib/apt/lists/*
COPY --from=foundry /opt/foundry/bin/forge /opt/foundry/bin/anvil /opt/foundry/bin/cast /usr/local/bin/
RUN corepack enable && corepack prepare "pnpm@${PNPM_VERSION}" --activate
WORKDIR /app
COPY . .
RUN test -f contracts/lib/forge-std/src/Test.sol \
 || (echo 'contracts/lib is empty: run `git submodule update --init --recursive` before docker build' >&2; exit 1)
RUN pnpm install --frozen-lockfile
RUN pnpm -r --workspace-concurrency=1 --filter './x402-ts/**' run build \
 && pnpm -r --workspace-concurrency=1 --filter './packages/**' run build \
 && pnpm --filter @aevum-channels/web build
RUN cd contracts && forge build \
 && test -f out/x402BatchSettlement.sol/x402BatchSettlement.json

# ---- runtime
FROM ${NODE_IMAGE} AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl tini \
 && rm -rf /var/lib/apt/lists/*
# Prefer IPv4: Docker networks often have no IPv6 while DNS lists AAAA records first, which makes every
# anvil fork read wait on a failing IPv6 connect (anvil and node both resolve through getaddrinfo).
RUN echo 'precedence ::ffff:0:0/96  100' >> /etc/gai.conf
COPY --from=foundry /opt/foundry/bin/anvil /opt/foundry/bin/cast /usr/local/bin/
WORKDIR /app
COPY --from=build /app /app
# Writable state (server journal, agent voucher state); compose mounts a tmpfs here.
RUN mkdir -p /state && chown node:node /state
USER node
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8402 \
    MODE=fork \
    STATE_DIR=/state/server \
    AGENT_STATE_DIR=/state/agent-cli \
    WEB_DIST=/app/apps/web/dist \
    NODE_OPTIONS=--dns-result-order=ipv4first
EXPOSE 8402
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "apps/server/src/main.ts"]
