.PHONY: check meridian-server meridian-ui migrate build
check:
	cargo fmt --all --check
	cargo clippy --locked --workspace --all-targets -- -D warnings
	cargo test --locked --workspace
	cd frontend && pnpm --filter @ooiai/meridian-console build && pnpm --filter @ooiai/meridian-console typecheck
meridian-server:
	cargo run --locked -p meridian -- serve
meridian-ui:
	cd frontend && pnpm dev:console
migrate:
	cargo run --locked -p meridian -- migrate
build:
	cargo build --locked --release -p meridian
	cd frontend && pnpm build
