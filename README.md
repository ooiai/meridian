# Meridian

独立的多项目配置管理服务。Rust 负责权限、版本和分发，PostgreSQL 保存完整发布和审计，Redis 用于变更通知和短期实例状态。独立的 TanStack Start 控制台只接入管理 API。StackLoom 通过 Rust SDK 作为消费方接入，业务服务关停后控制台仍可使用。

## Meridian 自身的启动配置

Meridian 启动前需要能访问自己的 PostgreSQL 和 Redis。StackLoom 的业务连接仍在控制台分项目管理。以下命令均在 Meridian 根目录运行。

| 场景 | 配置入口 | 操作 |
| --- | --- | --- |
| 本机原生 | [开发模板](backend/config.example.yml) → `backend/config.yml` | `make config-init` 只补缺失文件。初始化本地依赖后运行 `make config-check`、`make server`、`make web` |
| 本机 Docker | 同一份 `backend/config.yml`，自动识别内置服务端口 | `make docker`、`make docker-logs`、`make docker-stop` |
| 外部数据库 | [部署模板](backend/config.production.example.yml) → `$MERIDIAN_CONFIG_DIR/config.yml` | `make docker-prod-check`、`make docker-prod`、`make docker-prod-logs`、`make docker-prod-stop` |

原生开发和 `make docker` 共用 `backend/config.yml`，分别编辑 `database.url`、`redis.url`，两者可混用不同连接方式。保留原有账号、密码、数据库名和连接参数。

| 依赖位置 | PostgreSQL 主机和端口 | Redis 主机和端口 |
| --- | --- | --- |
| 本机内置容器，默认值 | `127.0.0.1:35471` | `127.0.0.1:35472` |
| 同一组内置容器，也可写服务名 | `meridian-local-pg:5432` | `meridian-local-redis:6379` |
| 宿主机服务或宿主机发布的端口，按实际端口填写 | `host.docker.internal:5432` | `host.docker.internal:6379` |
| 已有 Docker 网络中的其他服务，按实际别名填写 | `db:5432` | `cache:6379` |

前两行由本机开发模式自动转换。第三行在原生开发时使用本机回环地址，在 Docker 内通过宿主机网关连接。Linux 上仅监听 `127.0.0.1` 的服务通常无法通过网关访问。第四行用 `MERIDIAN_DATA_NETWORK=实际网络名 make docker`，原生进程需要能自行解析并访问这些别名。详见[地址规则](docs/operations.md)。

地址转换只在内存中进行。修改代码或配置后，执行 `make docker` 更新本机 Docker 服务。首次初始化随机生成内置数据库密码，已有配置不会被覆盖。实际配置仅限运行账号读取，禁止提交。

### 外部 PostgreSQL 和 Redis

新环境先准备专用 PostgreSQL 数据库、Redis 和控制台域名。运行账号须能使用 Docker 并拥有配置文件。下例配置目录必须尚不存在。已有部署直接使用配套的配置、根密钥和部署标识，跳过两项初始化。

```sh
export MERIDIAN_CONFIG_DIR="$HOME/meridian-prod"
make docker-images
make config-prod-init
```

用编辑器打开 `$MERIDIAN_CONFIG_DIR/config.yml`。填写 `database.url`、`redis.url`、`server.origin` 和稳定的 `server.deployment`。数据库地址使用容器可访问的内网 DNS、IP 或 `host.docker.internal` 加宿主机端口。若 PostgreSQL、Redis 在已有 Docker 网络，另设 `export MERIDIAN_DATA_NETWORK=实际网络名`，URL 使用该网络内的服务别名和容器端口。容器中的 127.0.0.1 指向容器自己。

```sh
make docker-prod-check
make docker-prod-init   # 仅首次空库，迁移并创建 admin.username
make docker-prod
```

初始化命令生成随机根密钥 `master.key` 和首次登录口令 `admin.secret`。管理员口令只在初始化命令中挂载。妥善保管口令，离线备份数据库及对应密钥。日常修改配置后重新执行 `make docker-prod`，会检查连接、执行迁移并重建两个应用容器，期间短暂中断。无需重建镜像，不会创建、停止或替换外部 PostgreSQL、Redis。两种模式默认占用相同宿主机端口，同时运行时请按[部署手册](docs/operations.md)改端口。

## 本机 Docker 启动

在 Meridian 根目录运行 `make docker`。需要 Rust、rustup（首次构建自动安装 wasm32-wasip1）、Docker Compose v2 或更高版本、系统 Python 3 和 PyYAML、OpenSSL 和支持 `--retry-all-errors` 的 curl。每次启动都会增量构建 API 和控制台镜像，复用未变更的 Docker 构建层。构建成功后使用新镜像检查配置、执行迁移。Compose 只替换镜像或运行参数有变化的容器。服务端跟踪挂载的 YAML、根密钥和可选运维文件的文件标识、大小及时间戳，支持原地修改和原子替换。仅更新时间戳也可能触发服务端重建。首次启动按配置创建所需的内置服务，并在空库初始化管理员。已有 `deploy/local.sh` 环境复用原来的容器、数据卷和 `.lab`。请先停掉占用 6621、6622、8608 的原生 Meridian 服务。命令不会停止其他进程。

Docker 的 8608 和本机管理端口 6621 现在要求 mTLS。浏览器通过已配置的 HTTPS 网关访问。首次部署按[内部通信与证书](docs/operations.md#内部通信与证书)配置网关和续期。没有网关、需要直接本机开发时使用下文的原生启动方式。本机初始账号为 `developer`，密码在仓库根目录的 `.lab/password`。重复启动不会重置口令，修改口令文件也不能更改数据库中已有的密码。

平台管理员可在“成员与权限 → 新建成员”创建普通账号，随后按集群添加授权。在权限详情中可停用、启用普通账号或重置密码。本人改密入口位于侧边栏。具有 read 和 issue 权限的成员可在“接入凭据”签发、轮换和撤销机器凭据。在线且支持自动轮换的实例可一键换证，SDK 登记新凭据前可取消轮换。中心收到新凭据心跳后自动撤销旧凭据。首次签发和手动轮换的文件仅下载一次。操作步骤见[运维手册](docs/operations.md)。

StackLoom 契约 v2 在“配置管理”中管理数据库、Redis、Apalis、对象存储、通知、身份、监听和监控等。选择正确的项目、环境和集群，确认有 read、import 和 publish 权限。敏感字段仅支持替换。发布、排空及回滚见[运维手册](docs/operations.md)。

- `make docker-build` 跳过 Docker 层缓存，强制重建两个镜像并启动。Cargo 仍可复用挂载的编译缓存。
- 容器收到 SIGTERM 后停止接收新请求，服务端结束长轮询，在途请求最多保留 8 秒。镜像构建完成后，运行 `sh tests/docker-lifecycle.sh` 可在独立 Compose 项目验证复用、配置重载和退出。
- `make docker-stop` 停止 API 与控制台，保留本机 PostgreSQL、Redis 和数据，便于切回原生开发。已绑定的业务实例冷启动需要机器 API 在线。
- 容器仅绑定本机回环端口。备份时将 PostgreSQL 数据与匹配的 `.lab/key` 安全保存。请勿删除或重新生成已有环境的密钥。业务首次绑定使用宿主机 CLI，按下节执行 `cargo build --locked`。

## 本地原生开发

在仓库根执行。需要 Rust 2024 工具链、Node 26、pnpm 12.29.0、Python 3、OpenSSL 和 Docker。初次运行预留 35471、35472、6621、6622、8608。运行前核对机器没有同名容器和数据卷。仅本机隔离开发使用。

```sh
make config-init
cargo build --locked
(cd frontend && pnpm install --frozen-lockfile)
sh deploy/local.sh
. .lab/env
python3 deploy/sample.py
make server
```

另开终端运行 `make web`，浏览器打开 [Meridian](http://meridian.localhost:8608)。登录名 `developer`，随机口令在本机 `.lab/password`。若本机不能解析子域，将 `meridian.localhost` 解析到 127.0.0.1。禁止改用和业务应用相同的主机名共享 Cookie。`local.sh` 是一次性初始化命令，已有环境先启动所需依赖，再执行 `make config-check` 和上述两个 make 入口。保管好 `.lab/key`，数据卷与密钥必须配套。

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
| sdk/rust | [Rust SDK 版本与发布](sdk/rust/README.md)，包含 meridian-config-protocol、meridian-config-client 和 meridian-config-client-derive |
| frontend/apps/console | 中文和英文管理端。`/apiv1/auth/*`、`/apiv1/config/*` 同源转发 |
| deploy | 本地引导、管理中心 Compose、业务槽位签发和回收 |
| tests | 一次性测试环境专用，包含业务邮件、浏览器、故障与规模验证 |

日常检查使用 `make check`。部署、备份、凭据轮换、业务接入见 [运维手册](docs/operations.md)。StackLoom 项目另有 `backend/MERIDIAN.md`。未在仓库放入任何运行密钥或业务 YAML。
