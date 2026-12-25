.DEFAULT_GOAL := check

CARGO := cargo
PNPM := pnpm
GIT := git
CONFIG ?= backend/config.yml

MERIDIAN := $(CARGO) run --locked -p meridian --
SDK_PACKAGES := -p meridian-config-protocol -p meridian-config-client -p meridian-config-client-derive
CONSOLE := $(PNPM) --filter @ooiai/meridian-console

.PHONY: config-init config-prod-init config-check server web docker-images docker-logs docker-prod docker-prod-check docker-prod-init docker-prod-stop docker-prod-logs
.PHONY: help install docker docker-build docker-stop meridian-server meridian-ui migrate \
	check check-backend check-ui build build-backend build-ui \
	sdk-check sdk-dry-run git-run git-commit

help: ## 显示常用命令
	@echo 'Meridian · make <目标>（默认 check）'
	@awk -F ':.*## ' '/^[a-z][a-z-]*:.*## / {printf "  %-18s %s\n", $$1, $$2}' Makefile

# Development
install: ## 按锁文件安装前端依赖
	cd frontend && $(PNPM) install --frozen-lockfile

config-init: ## 首次创建本机 backend/config.yml，保留已有文件
	@/usr/bin/python3 deploy/config_init.py

config-prod-init: ## 在全新外部配置目录创建模板、根密钥和首次管理员口令
	@sh deploy/docker.sh production config-init

config-check: ## 验证原生启动配置、数据库、Redis 和已有项目密钥
	MERIDIAN_CONFIG_FILE="$(CONFIG)" $(MERIDIAN) check

server: ## 使用 CONFIG 启动 Rust 服务，默认 backend/config.yml
	MERIDIAN_CONFIG_FILE="$(CONFIG)" $(MERIDIAN) serve

web: ## 启动本机控制台
web: meridian-ui

ifndef MERIDIAN_SANDBOX_DIR
docker docker-build: config-init
endif
docker: ## 增量构建 API 和控制台镜像，启动本机 Meridian
	@sh deploy/docker.sh local up

docker-build: ## 跳过 Docker 层缓存重建两个镜像，启动本机 Meridian
	@sh deploy/docker.sh local build

docker-images: ## 仅构建镜像，无需启动环境或数据库
	@sh deploy/docker.sh production images

docker-stop: ## 停止本机应用，保留数据库与 Redis
docker-logs: ## 查看本机应用日志
docker-stop docker-logs:
	@sh deploy/docker.sh local $(@:docker-%=%)

docker-prod: ## 使用外部 PostgreSQL、Redis 迁移并启动
	@sh deploy/docker.sh production up

docker-prod-check: ## 检查外部连接及密钥
docker-prod-init: ## 外部空库首次迁移并创建管理员
docker-prod-stop: ## 停止外部部署应用
docker-prod-logs: ## 查看外部部署日志
docker-prod-check docker-prod-init docker-prod-stop docker-prod-logs:
	@sh deploy/docker.sh production $(@:docker-prod-%=%)

meridian-server: server

meridian-ui: ## 启动控制台（默认端口 8608）
	cd frontend && $(PNPM) dev:console

migrate: ## 对当前环境的数据库执行迁移，可显式指定 CONFIG
	$(if $(filter command line environment,$(origin CONFIG)),MERIDIAN_CONFIG_FILE="$(CONFIG)") $(MERIDIAN) migrate

# Checks and builds
check: check-backend check-ui ## 检查完整 Rust 工作区和控制台

check-backend: ## 检查 Rust 格式、Clippy 并运行测试（含 SDK）
	$(CARGO) fmt --all --check
	$(CARGO) clippy --locked --workspace --all-targets -- -D warnings
	$(CARGO) test --locked --workspace

check-ui: build-ui ## 构建控制台后检查 TypeScript 类型
	cd frontend && $(CONSOLE) typecheck
	cd frontend/apps/console && node --test tests/routes.mjs tests/shutdown.mjs

build: build-backend build-ui ## 构建发布版服务端和控制台

build-backend: ## 构建 Rust release 二进制
	$(CARGO) build --locked --release -p meridian

build-ui: ## 构建前端工作区
	cd frontend && $(PNPM) build

# Rust SDK
sdk-check: ## 检查 SDK 客户端、协议、派生宏及示例
	$(CARGO) check --locked --all-targets $(SDK_PACKAGES)

sdk-dry-run: ## 模拟向 crates.io 发布三个 SDK 包，不上传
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
