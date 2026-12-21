# 运维与接入手册

## YAML 与 Docker 部署

首次创建和运行命令见 [README](../README.md)。启动时读取一次配置。Rust CLI 和服务端按以下顺序选择整套配置，不合并多个来源。

1. 显式 `MERIDIAN_CONFIG_FILE`。原生 `make server` 和 `make config-check` 通过 `CONFIG=/绝对路径/config.yml` 指定，默认 `backend/config.yml`。使用自定义配置执行迁移时同步传 `make migrate CONFIG=/绝对路径/config.yml`。
2. 未指定 YAML 时，若设置了旧版部署标识、数据库、Redis 或密钥环境变量之一，使用整套旧变量。配置不完整会退出，避免恢复任务落到错误的数据库。
3. 均未设置时读取当前工作目录下的 `backend/config.yml`。相对文件路径以 YAML 所在目录为准。未知字段、无效连接池范围、缺少连接 URL都会报错。

### 连接与访问

- 直接填写 `database.url` 和 `redis.url`，支持 `postgres://`、`postgresql://`、`redis://` 和 `rediss://`。用户名、密码中的特殊字符按 URL 编码。配置文件权限 0600，禁止写入 Git 和镜像。旧版 YAML 升级时将两项连接文件内容分别放进对应的 url 字段，移除原文件引用。先备份再运行 `make config-check`，本机环境运行 `make docker` 增量构建并启动。
- 原生开发与 `make docker` 共用 `backend/config.yml`。`local-test` 按 `database.url`、`redis.url` 分别选路，只启动配置引用的内置依赖。改动后重启。地址转换保留认证、库名及查询参数，不回写 YAML，连接失败不会自动换库。
  - 内置 PostgreSQL 使用回环端口 35471 或 `meridian-local-pg:5432`，Redis 使用回环端口 35472 或 `meridian-local-redis:6379`。原生进程连接本机发布端口，容器走服务名。回环地址支持 `127.0.0.1`、`localhost`、`[::1]`。
  - 其他回环端口在 `make docker` 中转换为 `host.docker.internal` 并保留端口。显式填写 `host.docker.internal` 时始终选择宿主机，原生开发解析为 `127.0.0.1`。API 容器通过 `host-gateway` 访问宿主机。Linux 上需确保服务监听或发布到 Docker 网关可达的地址，并允许对应来源。仅绑定回环通常不可达，无需对公网开放。
  - 自定义容器名使用容器内端口。启动前设置 `export MERIDIAN_DATA_NETWORK=实际网络名`，仅 API 加入该网络。原生进程没有 Docker 内部 DNS 时，优先使用宿主机发布端口。`make docker-prod` 直接使用 YAML 中的地址，不转换回环地址。
- 数据库容器使用 `meridian-local-data` 卷，开发部署标识为 `local-test`。修改现有 PostgreSQL 密码时应同步调整数据库角色，改配置不会重置数据库密码。
- [外部部署](../deploy/compose.production.yml) 默认读取 `/etc/meridian`，用 `MERIDIAN_CONFIG_DIR` 指定宿主机绝对路径。服务器容器只读挂载 config.yml 和 master.key 到 /etc/meridian，容器内路径固定。保留模板中的密钥、口令相对路径及两个容器监听地址。外部网络可用 [网络覆盖文件](../deploy/compose.network.yml) 接入。控制台仅连接 API，不挂载凭据。
- `make docker-images` 单独构建两份镜像。可通过 `MERIDIAN_SERVER_IMAGE`、`MERIDIAN_UI_IMAGE` 指定已分发的镜像标签。保持各命令环境变量一致。默认使用执行者 UID/GID，生产应使用非 root 账号，必要时设置 `MERIDIAN_UID`、`MERIDIAN_GID` 并保证文件可读。正式环境请设置精确 HTTPS 来源，不带路径和末尾斜线。
- 宿主机默认只在回环地址发布 8608 和 6622。可设置 `MERIDIAN_CONSOLE_PORT` 和 `MERIDIAN_MACHINE_PORT`。浏览器使用外层网关公开的 origin。StackLoom 档案中的 endpoint 应指向独立机器 HTTPS 网关，后端转至 6622。多环境并存时隔离部署标识、域名、数据库、Redis 和密钥。
- `docker-prod-check` 执行数据库连接、Redis PING 和已有项目活动密钥抽样解密，不写入配置。空库没有历史密钥可核对。部署时先执行检查再迁移，执行账号需有迁移权限。若生产要求 DDL 分权，请使用独立迁移任务和运行身份，检查成功后分别执行 migrate 与 serve。应用运行过程中 Redis 故障仍按下文降级。验收还需检查实例心跳、发布观察版本和实际应用版本。
- 配置切换会重建容器。回退时恢复匹配的镜像、配置和根密钥，确认迁移兼容再启动。切勿对原数据库生成新密钥或改写部署标识。
- 如果启动检查报 Redis PING 失败，核对网络、ACL 和 Redis 持久化状态。快照目录不可写也可能令服务拒绝命令。修复后验证快照和实例心跳。

## 旧版环境变量与权限

平台使用独立 PostgreSQL 数据库、Redis 和专用密钥。设置 `MERIDIAN_DEPLOYMENT` 为稳定的小写标识，`MERIDIAN_DATABASE_FILE` 和 `MERIDIAN_REDIS_FILE` 指向各自 URL 文件，`MERIDIAN_KEY_FILE` 指向单独保管的 32 字节随机根密钥的十六进制文件。初始登录口令文件为 `MERIDIAN_PASSWORD_FILE`，14–256 字节。秘密文件由运行账号读取，权限 0600，不传入浏览器、命令参数、Git 或镜像。迁移用 DDL 角色，日常运行角色按表和序列授予所需最小权限。不要让业务进程持有运维文件。正式环境管理和机器入口均由受信网关终止 TLS，应用到网关走受保护网络。禁止把 6621、6622 直接暴露给公网。

在受信主机按顺序执行 `meridian migrate`、`meridian init-admin <login>`、`meridian serve`。init-admin 仅空平台可用。`meridian add-user <login>` 读取该用户独立口令文件。控制台部署时设置精确 `MERIDIAN_ORIGIN`，例如 `https://meridian.example.org`，不带结尾斜线。管理会话 8 小时，发布、激活、撤销和授权须在登录后 15 分钟内完成，超时重新登录。首次创建项目显式指定负责人，生产集群默认仅授予 read 和 audit。成员授权整体替换，传空数组立即撤权。管理身份、业务登录、机器凭据分别验证。

Compose 文件在 `deploy/compose.yml`。先在外部创建可从容器访问的 PostgreSQL、Redis，配置上述三个运行秘密路径，设置可读文件的非 root MERIDIAN_UID、MERIDIAN_GID。`docker compose -f deploy/compose.yml config -q` 检查后执行 build，再用 `docker compose -f deploy/compose.yml run --rm server migrate` 和已初始化的管理员启动 `up -d`。初次建管理员可在受信主机单独执行 CLI，使用相同部署、密钥和数据库。容器内 localhost 指向自身，不能照搬宿主机 URL。控制台只代理管理路由。机器访问需要独立 HTTPS 网关，长轮询超时建议超过 36 秒。

## 版本与发布

21 张核心表外加 deployment_inventory。平台表不进入业务库。项目、环境、应用、集群、配置集和发布清单由复合外键约束。部署标识参与包裹密钥的认证数据，修改标识将导致已有数据无法直接解密。每项目一个写入密钥，旧密钥保留解密能力。AES-256-GCM 加密配置修订，HMAC 绑定清单与内容。契约版本不可原地改写。每次更新均整版校验，变更的集合产生独立修订。预览 300 秒内有效，提交时重验权限、契约、集群指针和幂等键。变更原因和字段名会持久保存，禁止写秘密。

首次基线含必填密钥、私密列或其他受保护值时，通过受信 CLI 完整导入。StackLoom v2 启用受管配置。普通 read 只显示 editable 字段。带 `managed: true` 的读取额外需要 import，发布再需 publish。控制台按契约显示 access 为 managed 的值，secret 只允许替换。连接只展示协议、主机、端口与路径。客户端列表只展示 columns，未提交的 private 列按 identity 保留，新增或更名须补齐私密列。预览、候选及历史同样脱敏。禁止在 URL 路径和普通文本字段中放入凭据。

### 控制台配置管理

- **项目管理**可用表单定义首个字段，也可在“字段规则 JSON”中录入完整规则。**成员授权**按所选集群分配权限。
- **运行配置**可填写初始值、修改已有值、编辑文本、导入和导出。下载的是当前生效版本的可见普通值，排除草稿、密钥和私密列。导入需 read、import 和 publish，文件内容在浏览器解析，只有预览和确认发布会提交配置。
- **字段管理**可搜索、查看字段类型和生效方式。具有上述权限的平台管理员可以新增配置集及普通字段。在“编辑字段”的“操作”中选择编辑、移除可选值、删除定义及值，或删除整个可编辑配置集。删除最后一个字段同时移除配置集。普通字段的增删改随配置发布，无需填写版本号、登记新构建或排空实例。删除字段、修改类型时先核对依赖它的应用，发布后查看运行实例。旧值或新值涉及协调切换时仍需排空和激活。
- **发布记录**可恢复同一应用协议下的历史版本。恢复不同字段定义还需要平台管理员权限。**运行实例**核对实际应用进度。**机器凭据**可查看和撤销，签发仍由受信 CLI 完成。**审计日志**记录操作人和变更路径。

JSON、YAML 和 YML 文件上限 1 MiB，顶层为配置集，第二层为字段。示例仅适用于具有对应普通字段的应用。

```yaml
runtime:
  label: worker
  timeout: 30
  enabled: true
```

导入默认合并，仅更新文件中提供的值。完整替换会移除未提供的可选普通值，保留受保护字段，缺少必填值会校验失败。编辑文本默认完整替换。管理员导入时默认识别新增字符串、整数和布尔值，创建可选、热更新字段。取消“识别新增字段”可以拒绝文件里的未知字段。新建字段只会改变读取该字段的应用。

在“运行配置”选择集群，检查变更原因、预览字段和生效方式。hot 会通知在线实例，restart 需逐实例重启，coordinated 先生成候选，排空旧实例和任务后用 activate 权限激活，再启动新实例。逐一确认 active 且 observed 与 applied 都达到发布版本。数据库、队列和对象的搬迁由部署方单独完成。

### 动态字段与旧客户端

迁移保留已有字段规则、凭据、历史发布和协议版本。普通字段变更会保存独立的不可变规则，机器接口继续使用原有应用协议版本和摘要。应用协议升级仍由部署方通过 CLI 执行。先升级中心，再升级客户端。

- 旧 SDK 按原协议接收字段，新增字段不下发。删除旧协议必填项、修改类型等导致原协议校验失败时，旧 SDK 报告 incompatible。
- 本仓库新版 Rust SDK 在机器请求中声明支持动态字段，读取完整快照。应用只读取自己使用的字段，并校验类型和必填项。运行中校验失败会报告 validation_failed，applied 保持原值。新进程首次拉取失败或配置无效会阻止启动。发生此类错误应及时修正或恢复历史版本，避免重启和扩容失败。
- 热更新取决于应用实现。StackLoom 保留邮件展示名称及主题前缀热更新，忽略未知字段，其他已使用值发生变化可能需要重启。确认 observed 与 applied 一致后再判断实例是否已应用新版本。

CLI 形式为 `meridian <action> <操作者登录名> < request.json`，支持 JSON 或 YAML 标准输入。操作者口令从文件读。provision 输入中的 login 是授权目标，和 CLI 的操作者分开。模板见 [project.json](../examples/project.json)，初次发布脚本见 [sample.py](../deploy/sample.py)。ID 为十进制字符串，request_id 为调用方生成的唯一字符串。

| 操作 | 输入要点 |
| --- | --- |
| provision | op 为 create、schema、grant、inventory、rotate-key、freeze、unfreeze。均需 login、project，且操作者为平台管理员 |
| grant | 在 provision 内传 cluster_id、capabilities、hours。权限包括 read、publish、rollback、activate、audit、import、issue。生产开通限定时长 |
| inventory | 传 cluster_id、hours、builds。builds 为构建 ID 到支持的契约数组的映射，每项含 version 和 digest。包含可再次启动的扩容模板和回退构建 |
| current / history / clients / instances / audit | 传 cluster_id。current 可指定 release_id。history 和 audit 用 before 游标 |
| preview / publish | CLI 为受保护导入，传 cluster_id、expected_release_id、request_id、reason、完整 sets。首次基线 null。publish 追加服务器返回的 preview_token。回滚用 rollback_of 替代 sets |
| activate / cancel | 传 cluster_id、pending_id、expected_release_id、新 request_id。激活须额外传 drained=true。排空由外部部署系统验证 |
| credential | 传 cluster_id、instance、op。issue 和 rotate 传 hours，revoke 传 public_id。签发会输出一次性秘密，仅允许受保护管道接收 |

生产初次绑定使用 `deploy/bind.py --production --build <经核验构建ID>`，脚本为操作者显式申请临时 read、import、activate、issue、audit，登记单个初始构建。生产扩容前维护全部构建清单，不能把单构建引导当作清单同步。首次发布、协调切换与应用协议升级仍要检查构建清单，协议升级还会核对在线实例声明。新旧程序混跑时先发布同时支持两种契约的版本，再移除旧版模板，更新清单，导入新契约对应的完整配置，排空后激活。跨版本回退先重发兼容旧契约的配置。构建能力来自受信部署声明，不提供镜像签名验证。

## 业务资源与部署槽位

一份受信模板只对应一个明确集群。为每个项目和环境分配独立的业务数据库及角色、会话 Redis、Apalis 队列 Redis、存储桶和访问策略、OAuth 凭据和回调地址。不要只靠 server.prefix 隔离 Apalis。StackLoom v1 对照资源摘要，v2 校验作用域、契约和初始绑定锚点，允许在集群内受控更换连接。每次变更都须独立核验目标资源的归属。网络策略和下游授权仍须独立核对。不同信任域和生产、测试应各用独立中心和密钥。预估数据库总连接时计入每个业务池、额外日志清理池、迁移、中心以及运维余量。

在受信主机构建并导入一次后，使用 `deploy/bind.py` 的 `--template /private/template.json` 保存部署参数和资源摘要。业务容器场景用 `--mount /run/meridian --endpoint https://机器网关 --count 2`。已有集群仅用模板和 `--existing <集群ID> --start 3 --count 1` 扩容，原有槽位保持不变。模板与凭据文件走受保护分发。运行以下命令生成业务 Compose，随后在部署主机用相同项目名检查、启动。脚本按槽位单独挂载文件，业务容器不会读取相邻副本凭据。

```sh
python3 deploy/compose_slots.py /private/slots --count 3 --image stackloom-backend:local > /private/stackloom.json
docker compose -p stackloom-managed -f /private/stackloom.json config -q
docker compose -p stackloom-managed -f /private/stackloom.json up -d
```

缩容先在网关摘除目标，确认队列处理结束，停止并移除对应服务，再执行 `python3 deploy/retire.py /private/slots/dev-3.json --login <操作者> --stopped`。按剩余数量重新渲染 Compose。重新签发用新空目录。裸 scale 不会自动发证。轮换机器凭据先 rotate，安全写入新文件，核验读取和新心跳，再 revoke 旧 public_id。单文件挂载在替换文件后要重建容器以更新挂载。撤销阻止后续读取，不能收回进程内已有快照，泄露时同时隔离进程并轮换下游秘密。每台开发机分配独立 instance，受信主机签发后只转交本机档案和秘密，确认 credential_file 为接收端路径。

## 恢复

- Redis 不可用时 PostgreSQL 仍负责读取与发布。实例列表返回未知，不能作为全部生效的证据。等待约 25–30 秒后客户端重新核对。机器 API 失联时在运行进程保留当前快照。冷启动 30 秒重试预算，无明文磁盘回退。
- 协调候选未激活时旧发布继续可读。确认旧业务流量、Worker、定时任务和扩容模板已排空，再激活并先放一个新实例。失败时维持入口关闭，重新评估数据库、队列和存储迁移。普通回滚只恢复可编辑字段。受管回滚需要 read、publish、rollback、import，只恢复同一应用协议下的可编辑和受管字段，包含历史密钥值。先核对下游密钥仍然有效。两种回滚都生成更高版本，遵循同样的生效方式。
- 定期备份平台库和相应密钥，异地维护撤权记录及各集群已交付版本上界。离线恢复到**新数据库**，锁定外部入口。核对密钥和清单后只在恢复副本执行 [recover.sql](../deploy/recover.sql)，这会冻结全部项目、撤销全部会话、授权和机器凭据、禁用普通账号。重新核实管理员与恢复点之后的变更，重新授予权限，逐集群核对最高序号，提高 next_version，重发高于历史上界的有效发布，换发身份，使用全新 Redis 空间，核验后开放入口。无法证明最高版本时建立新部署并从可信原始配置重新导入。不要直接更改旧库部署标识。
- 根密钥丢失无法解密，不能通过重置密钥找回历史内容。样例演练没有测量生产 RPO/RTO。
