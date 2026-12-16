# Meridian

独立的多项目配置管理服务。Rust 负责权限、版本和分发，PostgreSQL 保存完整发布和审计，Redis 用于变更通知和短期实例状态。独立的 TanStack Start 控制台只接入管理 API。StackLoom 通过 Rust SDK 作为消费方接入，业务服务关停后控制台仍可使用。

## 本地快速启动

在仓库根执行。需要 Rust 2024 工具链、Node 26、pnpm 12.29.0、Python 3、OpenSSL 和 Docker。初次运行预留 35471、35472、6621、6622、8608。运行前核对机器没有同名容器和数据卷。仅本机隔离开发使用。

```sh
cargo build --locked
(cd frontend && pnpm install --frozen-lockfile)
sh deploy/local.sh
. .lab/env
python3 deploy/sample.py
make meridian-server
```

另开终端运行 `make meridian-ui`，浏览器打开 [Meridian](http://meridian.localhost:8608)。登录名 `developer`，随机口令在本机 `.lab/password`。若本机不能解析子域，将 `meridian.localhost` 解析到 127.0.0.1。禁止改用和业务应用相同的主机名共享 Cookie。`local.sh` 是一次性初始化命令，已有环境再次启动仅需 `docker start meridian-local-pg meridian-local-redis`、`. .lab/env` 和上述两个 make 入口。保管好 `.lab/key`，数据卷与密钥必须配套。

在第三个终端运行 `cargo run --locked -p meridian-config-client --example worker -- .lab/worker.json`。修改 sample 项目的 runtime.label，填写原因，预览并发布。到“运行实例”核对 observed、applied 与 status。样例客户端模拟运行时回调，真实业务消费验收见 [验证记录](docs/acceptance.md)。

也可使用原生 PostgreSQL 和 Redis，按照 [运维手册](docs/operations.md) 配置文件路径、执行迁移和首次管理员初始化。没有 Docker 依赖的运行进程包括二进制、SDK 和 Console。

## 工程边界

| 路径 | 职责 |
| --- | --- |
| backend/bin/meridian | 启动、迁移、运维命令。受信主机才能读根密钥和数据库凭据 |
| backend/crates/domain | 契约、字段类型、可见性、候选合成、变更级别 |
| backend/crates/infra | SQLx 事务、授权、密文、版本、机器状态 |
| backend/crates/api-http | 6621 管理路由与 6622 机器路由。两端均提供 GET /ready |
| backend/migrations/meridian | 独立数据库，按时间追加迁移 |
| sdk/rust | [Rust SDK 版本与发布](sdk/rust/README.md)，仅发布 meridian-config-protocol 和 meridian-config-client |
| frontend/apps/console | 中文和英文管理端。`/apiv1/auth/*`、`/apiv1/config/*` 同源转发 |
| deploy | 本地引导、管理中心 Compose、业务槽位签发和回收 |
| tests | 一次性测试环境专用，包含业务邮件、浏览器、故障与规模验证 |

日常检查使用 `make check`。部署、备份、凭据轮换、业务接入见 [运维手册](docs/operations.md)。StackLoom 项目另有 `backend/MERIDIAN.md`。未在仓库放入任何运行密钥或业务 YAML。
