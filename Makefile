FORGE ?= forge
AEVUM_RPC ?= https://rpc-test.qday.info
# Upstream's canonical-address deployment tests assert Cancun init-code hashes; see contracts/AEVUM_CHANGES.md.
NON_APPLICABLE = test/Deploy.t.sol

.PHONY: build test test-fork check-shanghai check

build:
	cd contracts && $(FORGE) build

check-shanghai: build
	node tools/check-shanghai.mjs contracts/out src/ --no-metadata

test:
	cd contracts && $(FORGE) test --no-match-path '{test/*fork*,$(NON_APPLICABLE)}'

test-fork:
	cd contracts && $(FORGE) test --match-path test/aevum/AevumFork.t.sol --fork-url $(AEVUM_RPC) -vv

check: check-shanghai test test-fork
