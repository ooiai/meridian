# 运维与接入手册

## 首次启动与权限

平台使用独立 PostgreSQL 数据库、Redis 和专用密钥。设置 `MERIDIAN_DEPLOYMENT` 为稳定的小写标识，`MERIDIAN_DATABASE_FILE` 和 `MERIDIAN_REDIS_FILE` 指向各自 URL 文件，`MERIDIAN_KEY_FILE` 指向单独保管的 32 字节随机根密钥的十六进制文件。初始登录口令文件为 `MERIDIAN_PASSWORD_FILE`，14–256 字节。秘密文件由运行账号读取，权限 0600，不传入浏览器、命令参数、Git 或镜像。迁移用 DDL 角色，日常运行角色按表和序列授予所需最小权限。不要让业务进程持有运维文件。正式环境管理和机器入口均由受信网关终止 TLS，应用到网关走受保护网络。禁止把 6621、6622 直接暴露给公网。

在受信主机按顺序执行 `meridian migrate`、`meridian init-admin <login>`、`meridian serve`。init-admin 仅空平台可用。`meridian add-user <login>` 读取该用户独立口令文件。控制台部署时设置精确 `MERIDIAN_ORIGIN`，例如 `https://meridian.example.org`，不带结尾斜线。管理会话 8 小时，发布、激活、撤销和授权须在登录后 15 分钟内完成，超时重新登录。首次创建项目显式指定负责人，生产集群默认仅授予 read 和 audit。成员授权整体替换，传空数组立即撤权。管理身份、业务登录、机器凭据分别验证。

Compose 文件在 `deploy/compose.yml`。先在外部创建可从容器访问的 PostgreSQL、Redis，配置上述三个运行秘密路径，设置可读文件的非 root MERIDIAN_UID、MERIDIAN_GID。`docker compose -f deploy/compose.yml config -q` 检查后执行 build，再用 `docker compose -f deploy/compose.yml run --rm server migrate` 和已初始化的管理员启动 `up -d`。初次建管理员可在受信主机单独执行 CLI，使用相同部署、密钥和数据库。容器内 localhost 指向自身，不能照搬宿主机 URL。控制台只代理管理路由。机器访问需要独立 HTTPS 网关，长轮询超时建议超过 36 秒。

## 版本与发布

21 张核心表外加 deployment_inventory。平台表不进入业务库。项目、环境、应用、集群、配置集和发布清单由复合外键约束。部署标识参与包裹密钥的认证数据，修改标识将导致已有数据无法直接解密。每项目一个写入密钥，旧密钥保留解密能力。AES-256-GCM 加密配置修订，HMAC 绑定清单与内容。契约版本不可原地改写。每次更新均整版校验，变更的集合产生独立修订。预览 300 秒内有效，提交时重验权限、契约、集群指针和幂等键。受保护连接通过受信 CLI 导入，后台不会向浏览器返回其内容。变更原因和字段名会持久保存，禁止写秘密。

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

生产初次绑定使用 `deploy/bind.py --production --build <经核验构建ID>`，脚本为操作者显式申请临时 read、import、activate、issue、audit，登记单个初始构建。生产扩容前维护全部构建清单，不能把单构建引导当作清单同步。发布和激活前检查清单有效期与契约。切换契约时另查在线报告。新旧程序混跑时先发布同时支持两种契约的版本，再移除旧版模板，更新清单，导入新契约对应的完整配置，排空后激活。跨版本回退先重发兼容旧契约的配置。构建能力来自受信部署声明，不提供镜像签名验证。

## 业务资源与部署槽位

一份受信模板只对应一个明确集群。为每个项目和环境分配独立的业务数据库及角色、会话 Redis、Apalis 队列 Redis、存储桶和访问策略、OAuth 凭据和回调地址。不要只靠 server.prefix 隔离 Apalis。资源摘要可发现模板和下发配置不匹配，不能证明两个模板背后的实际资源互不相同。网络策略和下游授权仍须独立核对。不同信任域和生产、测试应各用独立中心和密钥。预估数据库总连接时计入每个业务池、额外日志清理池、迁移、中心以及运维余量。

在受信主机构建并导入一次后，使用 `deploy/bind.py` 的 `--template /private/template.json` 保存部署参数和资源摘要。业务容器场景用 `--mount /run/meridian --endpoint https://机器网关 --count 2`。已有集群仅用模板和 `--existing <集群ID> --start 3 --count 1` 扩容，原有槽位保持不变。模板与凭据文件走受保护分发。运行以下命令生成业务 Compose，随后在部署主机用相同项目名检查、启动。脚本按槽位单独挂载文件，业务容器不会读取相邻副本凭据。

```sh
python3 deploy/compose_slots.py /private/slots --count 3 --image stackloom-backend:local > /private/stackloom.json
docker compose -p stackloom-managed -f /private/stackloom.json config -q
docker compose -p stackloom-managed -f /private/stackloom.json up -d
```

缩容先在网关摘除目标，确认队列处理结束，停止并移除对应服务，再执行 `python3 deploy/retire.py /private/slots/dev-3.json --login <操作者> --stopped`。按剩余数量重新渲染 Compose。重新签发用新空目录。裸 scale 不会自动发证。轮换机器凭据先 rotate，安全写入新文件，核验读取和新心跳，再 revoke 旧 public_id。单文件挂载在替换文件后要重建容器以更新挂载。撤销阻止后续读取，不能收回进程内已有快照，泄露时同时隔离进程并轮换下游秘密。每台开发机分配独立 instance，受信主机签发后只转交本机档案和秘密，确认 credential_file 为接收端路径。

## 恢复

- Redis 不可用时 PostgreSQL 仍负责读取与发布。实例列表返回未知，不能作为全部生效的证据。等待约 25–30 秒后客户端重新核对。机器 API 失联时在运行进程保留当前快照。冷启动 30 秒重试预算，无明文磁盘回退。
- 协调候选未激活时旧发布继续可读。确认旧业务流量、Worker、定时任务和扩容模板已排空，再激活并先放一个新实例。失败时维持入口关闭，重新评估数据库、队列和存储迁移。普通回滚只恢复可编辑字段并生成更高版本。
- 定期备份平台库和相应密钥，异地维护撤权记录及各集群已交付版本上界。离线恢复到**新数据库**，锁定外部入口。核对密钥和清单后只在恢复副本执行 [recover.sql](../deploy/recover.sql)，这会冻结全部项目、撤销全部会话、授权和机器凭据、禁用普通账号。重新核实管理员与恢复点之后的变更，重新授予权限，逐集群核对最高序号，提高 next_version，重发高于历史上界的有效发布，换发身份，使用全新 Redis 空间，核验后开放入口。无法证明最高版本时建立新部署并从可信原始配置重新导入。不要直接更改旧库部署标识。
- 根密钥丢失无法解密，不能通过重置密钥找回历史内容。样例演练没有测量生产 RPO/RTO。
