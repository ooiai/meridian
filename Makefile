.DEFAULT_GOAL := check

CARGO := cargo
PNPM := pnpm
GIT := git

MERIDIAN := $(CARGO) run --locked -p meridian --
SDK_PACKAGES := -p meridian-config-protocol -p meridian-config-client
CONSOLE := $(PNPM) --filter @ooiai/meridian-console

.PHONY: help install meridian-server meridian-ui migrate \
	check check-backend check-ui build build-backend build-ui \
	sdk-check sdk-dry-run git-run git-commit

help: ## 显示常用命令
	@echo 'Meridian · make <目标>（默认 check）'
	@awk -F ':.*## ' '/^[a-z][a-z-]*:.*## / {printf "  %-18s %s\n", $$1, $$2}' Makefile

# Development
install: ## 按锁文件安装前端依赖
	cd frontend && $(PNPM) install --frozen-lockfile

meridian-server: ## 启动服务端（本地开发先执行 . .lab/env）
	$(MERIDIAN) serve

meridian-ui: ## 启动控制台（默认端口 8608）
	cd frontend && $(PNPM) dev:console

migrate: ## 对当前环境的数据库执行迁移
	$(MERIDIAN) migrate

# Checks and builds
check: check-backend check-ui ## 检查完整 Rust 工作区和控制台

check-backend: ## 检查 Rust 格式、Clippy 并运行测试（含 SDK）
	$(CARGO) fmt --all --check
	$(CARGO) clippy --locked --workspace --all-targets -- -D warnings
	$(CARGO) test --locked --workspace

check-ui: build-ui ## 构建控制台后检查 TypeScript 类型
	cd frontend && $(CONSOLE) typecheck

build: build-backend build-ui ## 构建发布版服务端和控制台

build-backend: ## 构建 Rust release 二进制
	$(CARGO) build --locked --release -p meridian

build-ui: ## 构建前端工作区
	cd frontend && $(PNPM) build

# Rust SDK
sdk-check: ## 仅检查 SDK 两个包及示例
	$(CARGO) check --locked --all-targets $(SDK_PACKAGES)

sdk-dry-run: ## 模拟向 crates.io 发布两个 SDK 包，不上传
	$(CARGO) publish --locked --dry-run --registry crates-io $(SDK_PACKAGES)

# Git
# Keep commit messages literal when Make exports command-line variables.
unexport m
git-run git-commit: export GIT_MESSAGE := $(value m)

define git_commit_if_needed
	@changes="$$($(GIT) status --porcelain)" || exit $$?; \
	if [ -z "$$changes" ]; then \
		echo "No changes to commit"; \
	elif ! printf '%s\n' "$$GIT_MESSAGE" | grep -q '[^[:space:]]'; then \
		echo "Provide a commit message with m='msg'." >&2; \
		exit 2; \
	else \
		$(GIT) add . && $(GIT) commit -m "$$GIT_MESSAGE" $(1); \
	fi
endef

define git_push_if_needed
	$(call git_commit_if_needed,&& $(GIT) push)
endef

git-run: ## m='说明'  暂存并提交全部变更，成功后推送
	$(call git_push_if_needed)

git-commit: ## m='说明'  暂存并提交全部变更
	$(call git_commit_if_needed)
