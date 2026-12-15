# 本地验收记录

2026-12-15。使用独立测试容器 PostgreSQL 16、Redis 7 和专用业务库 stackloom_test。只使用合成收件人和隔离服务。所有时间均来自本次工作站运行。禁止将 tests 目录中的负载和故障脚本连接到共享环境。

## 复现

Linux、Docker、OpenSSL、curl、psql、Chrome、Node 26、pnpm、Rust 和 /usr/bin/python3 的 requests、PyYAML。先在一个独立的全新本地环境按 README 完成依赖安装、`cargo build --locked` 和 `sh deploy/local.sh`。不要将已有开发数据卷用作测试目标。StackLoom 位置可自行设置，运行测试时不读取其 config.yml。

```sh
. .lab/env
export STACKLOOM_ROOT="$(cd ../stackloom && pwd)"
(cd "$STACKLOOM_ROOT/backend" && cargo build --locked -p monolith --features smtp-native-roots)
export MONOLITH="$STACKLOOM_ROOT/backend/target/debug/monolith"
export CHROME_PATH=/usr/bin/google-chrome
export MERIDIAN_ADMIN_BIND=127.0.0.1:36621 MERIDIAN_MACHINE_BIND=127.0.0.1:36622
export MERIDIAN_ORIGIN=http://meridian.localhost:18608
"$MERIDIAN_BIN" add-user observer
make check
sh tests/acceptance.sh
```

测试 observer 仅在一次性环境复用测试口令。脚本启动的进程由退出处理器关闭，测试数据库、恢复副本、容器、测试口令和 .lab 资料由测试环境所有者管理。控制台使用 18608，业务 36618、36619、36624、36627、36628，第二个中心使用 36631、36632，容器副本使用 36700–36702。测试镜像使用 Linux host 网络，限本机执行。若再次使用相同环境，先确保无旧进程、旧心跳已过期、测试身份与证书仍有效。前期通过 MERIDIAN_TEST_POSTGRES 指向一次性 PG 容器。最后在独立仓库从空库执行 local.sh 和完整 acceptance.sh，通过全部脚本。

## 实测

| 范围 | 观测结果 |
| --- | --- |
| 独立构建 | 独立仓库离线安装锁文件，make check 通过，包括 Rust 格式、Clippy、单元测试、Console 构建与类型。Rust release 构建通过 |
| 平台镜像 | 后端和控制台 Dockerfile 构建通过。两个正式镜像、两个原生业务进程共同通过浏览器回归，管理代理访问机器路由返回 404 |
| 数据库 | 22 张平台表，重复迁移成功。真实 PG 约束拒绝跨项目集群指针、跨应用契约和重复指针。不可变历史、故意中断事务回滚通过 |
| 发布和权限 | 两项目同名子资源隔离。并发发布一次 200、一次 409。相同请求重放、密钥轮换后读旧修订、回滚新版本、激活前仍读旧值、取消后拒绝激活、只读生产负责人、撤销授权、凭据双版本重叠及单独撤销均通过 |
| 兼容 | 清单缺失、离线旧模板、在线旧实例、准备后清单变化均拦截，兼容版本激活后拒绝旧契约 get |
| 控制台 | Chrome 1440×900，http://meridian.localhost:18608。实际生产构建登录、切换集群、预览发布、刷新、观察两个副本、查看契约、回滚、创建新项目、后退、双标签退出通过 |
| 业务 | 文件模式启动就绪。两个原生集中模式进程运行。隔离 SMTP STARTTLS 接收注册、密码找回、系统邮件各两封，切换前后 From 与 Subject 均正确 |
| 业务容器 | 同一已编译 monolith 在 Debian 容器中 2→3→1。v2 两实例生效，短信重启项和后续邮件变更使 observed=4、applied=2，恢复签名后 3 实例生效 v6，缩到 1 实例生效 v7。离场凭据获取返回 401 |
| Web/H5 | 类型检查通过，Web 27 项，H5 40 项和 1 项 Vitest，生产代理 2 项通过。以各自 Vite 的实际 proxy 配置在 18606、18607 转发，/ping 和带对应客户端身份的 /sys/captcha/slider/config 返回 200 |
| StackLoom Rust | api-http、app、common、infra-auth、monolith 合计 50 项通过。另跑 Redis 客户端会话刷新、退出及全局撤销 1 项通过。4 项文档测试按原标记忽略 |
| 故障与恢复 | 第二节点无法访问 Redis，实例返回未知，发布可由另一节点读回。节点停机后已有进程就绪，冷启动 30 秒超时拒绝。隔离备份、恢复、读取比对、错误根密钥拒绝和全部冻结撤权约 3.94–4.19 秒 |
| 第二种配置 | 独立 sample 项目和 Rust worker 实际拉取首版并就绪。单独的异构契约脚本测试跨版本拒绝 |

## 合成负载

单机、32 个逻辑处理器可用，同机 PostgreSQL、Redis、Node 发送器，单中心，文件描述符上限 8192。每个模拟客户端有独立凭据。指标从发送发布请求到客户端完成 wait、get、校验标签和 report 返回，含网络及服务端耗时。非真实业务副本。

| 客户端 | 配置内容字节 | 冷启动全部完成 | 成功 | P95 | P99 |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 43 | 220 ms | 100 | 424 ms | 424 ms |
| 1000 | 48 | 932 ms | 1000 | 838 ms | 841 ms |

首次 1000 并发仅 193 个完成。改为 Redis 命令连接复用，并提高服务和发送端文件描述符上限后，三轮均为 1000/1000，P95 分别为 645、1553、838 毫秒。上表使用独立仓库空库复跑的最后一轮。未单独分离两个改动的贡献。未测最大配置、跨主机多项目长稳和 CPU、内存峰值，不能据此承诺生产 SLA。

## 交付限制

- 业务数据库、Redis、Apalis、身份系统及对象存储由部署侧提供隔离，中心验证范围和受信资源摘要。尚未对真实云资源、OAuth、短信、对象存储、跨网关上传和 SSE 全链路进行验收。
- Compose 靠受信命令按槽位签发，缩容和凭据轮换需要编排端执行。没有接入外部工作负载身份或自动弹性伸缩控制器。生产证书、密钥托管、真实流量排空、主库故障切换和历史版本上界重建仍需在目标环境演练。
- 未对真实用户执行登录及外部邮件发送。心跳表示 SDK 报告状态，Worker 存活检查不能代替每种业务任务端到端执行。
- StackLoom 原有全仓 cargo fmt --all --check 未通过，涉及 OAuth 等多个已有文件，未批量改写。构建报告原有 neocrates 本地补丁未采用和 apalis-redis 0.7.4 未来兼容性警告。
