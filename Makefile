# Knotless: build, test and run end to end.
#   make test         build every contract, run all Rust tests
#   make lint         rustfmt and clippy (warnings are errors), app type check
#   make node         start a local Stellar network (quickstart, port 8000)
#   make e2e          against the local node: the family flow and the Loop Lab
#                     as scripts, then the web app in Chrome with virtual passkeys
#                     (scripts also run on testnet: KNOTLESS_NETWORK=testnet)
#   make app          build the web app into app/dist (testnet by default)
#   make app-dev      run the web app against the local node

.PHONY: build test lint node e2e app app-dev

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
	cd app && npm ci && npm run typecheck

node:
	docker run -d --rm --name knotless-node -p 8000:8000 stellar/quickstart:latest --local --limits unlimited

e2e: build
	cd scripts && npm ci && node family.mjs && node loop-lab.mjs
	cd app && npm ci && npm run build && npm run e2e

app: build
	cd app && npm ci && npm run build

app-dev: build
	cd app && npm ci && npx vite --open "/?network=local"
