# Meridian Rust SDK 发布

## 版本管理

- 客户端和协议两个包共用根 `Cargo.toml` 的 `workspace.package.version`。同时改 `workspace.dependencies.meridian-protocol.version` 为同版本的精确约束（例如 `=0.1.1`）。Cargo 会校验本地路径依赖的版本是否匹配。服务端版本单独维护。
- 两包一起发。0.1.x 的兼容修复递增补丁号，破坏现有 API 的变更进入 0.2.0。SDK 版本、业务配置契约、配置发布序号分别管理。改变线上协议前，先验证新旧客户端与服务端的兼容性。
- 项目内使用路径构建。Cargo 打包后把客户端依赖转换为 crates.io 上的 `meridian-config-protocol`。应用只依赖 `meridian-config-client`，按需用 Cargo 的 `package` 字段保留原导入名。

## 独立的配置派生宏

[meridian-config-client-derive](meridian-derive/README.md) 是编译期可选包，独立维护版本。应用用 `#[derive(MeridianConfig)]` 生成字段规则，仍由应用完成业务分组和运行时更新。仅发布宏时执行 `cargo publish --locked --dry-run --registry crates-io -p meridian-config-client-derive`，通过检查并获授权后去掉 `--dry-run`。无需重新发布客户端或协议。

## 从仓库根发布客户端和协议

先用 `cargo check --workspace` 同步锁文件，检查只包含预期差异。使用支持同时发布多个包的 Cargo（已用 1.93.1 验证）。在终端用 `cargo login --registry crates-io` 配置有权发布这两个包的凭据，网页登录不等于命令行认证。不要将令牌写入文件、命令参数或日志。

```sh
make check
make sdk-dry-run
for archive in target/package/tmp-crate/meridian-config-*.crate; do tar tf "$archive"; done
```

核对版本、许可、README、源码、示例与 Cargo 元数据，排除业务配置、密钥及服务端内容。使用干净的工作树，确认当前版本从未发布。显式指定两个 SDK 包，禁止从根目录直接发布整个工作区。

```sh
cargo publish --locked --registry crates-io -p meridian-config-protocol -p meridian-config-client
```

Cargo 先发协议，再发客户端。上传超时先查 crates.io 和索引。若协议已成功且内容一致，仅重试客户端。已发布的版本无法覆盖，修复后提升版本。需要撤回时先评估已有锁文件和下游应用，再按包和版本执行 yank。

## 下游验收

从 StackLoom 的 `backend/` 修改工作区依赖版本，更新并检查 `Cargo.lock`。两个包都应有 registry 来源和校验和。执行 `cargo tree --locked -p monolith -i meridian-config-protocol`、`cargo test --locked -p monolith` 和 `cargo build --locked -p monolith`。用隔离档案启动，核对就绪接口与运行实例实际生效版本。参见 StackLoom 的 `backend/MERIDIAN.md`。
