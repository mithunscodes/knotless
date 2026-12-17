# Knotless: build, test and run end to end.
#   make test         build every contract, run all Rust tests
#   make lint         rustfmt and clippy (warnings are errors)
#   make node         start a local Stellar network (quickstart, port 8000)
#   make e2e          against the local node: the family flow and the Loop Lab
#                     as scripts (they also run on testnet: KNOTLESS_NETWORK=testnet)

.PHONY: build test lint node e2e

build:
	stellar contract build
	cd loop-lab && stellar contract build

test: build
	cargo test --workspace
	cd loop-lab && cargo test

lint:
	cargo fmt --all --check
	cargo clippy --all-targets -- -D warnings
	cd loop-lab && cargo fmt --all --check && cargo clippy --all-targets -- -D warnings

node:
	docker run -d --rm --name knotless-node -p 8000:8000 stellar/quickstart:latest --local --limits unlimited

e2e: build
	cd scripts && npm ci && node family.mjs && node loop-lab.mjs
