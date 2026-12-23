import { ApiError } from "@/shared/api";
export const labels = {
  zh: {
    workspace: "工作空间",
    scope: "项目与集群",
    scopeSearch: "搜索项目、环境、应用或集群",
    recent: "最近使用",
    otherClusters: "其他可用集群",
    noMatch: "没有匹配的项目或集群",
    failure: "操作失败，请检查权限或刷新后重试",
    signin: "登录",
    account: "账号",
    password: "密码",
    signout: "退出",
    sets: "配置集",
    reason: "变更原因",
    preview: "预览变更",
    publish: "确认发布",
    cancel: "取消",
    pending: "待激活",
    drain: "确认旧服务和任务已排空",
    activate: "激活",
    discard: "取消候选",
    restore: "恢复此版本",
    empty: "暂无记录",
    noRecords: "没有匹配的记录",
    unavailable: "无法获取实例状态",
    current: "当前版本",
    production: "生产",
    environment: "环境",
    passwordMin: "密码至少需要 8 位",
    accountInvalid:
      "账号须以小写字母开头，只能包含小写字母、数字和连字符，最多 63 位",
    sliderFailed: "滑块验证已失效，请重新点击登录",
    loginFailed: "账号或密码不正确，请重新输入。",
    wrongOrigin: "当前地址未获授权，请从配置的 Meridian 控制台地址登录",
    tooMany: "登录请求过多，请稍后重试",
    serviceError: "无法连接登录服务，请检查 Meridian 服务后重试",
    sessionError: "登录会话未建立，请检查浏览器是否允许本站 Cookie",
    conflict: "版本已变化，请重新加载",
    noFields: "未配置可编辑字段",
    title: "登录 Meridian",
    unassigned: "尚未分配集群",
    abandon: "确定放弃编辑？",
    diff: "查看差异",
    loading: "加载中",
    prev: "上一页",
    next: "下一页",
  },
  en: {
    workspace: "Workspace",
    scope: "Project & cluster",
    scopeSearch: "Search projects, environments, apps or clusters",
    recent: "Recently used",
    otherClusters: "Other available clusters",
    noMatch: "No matching projects or clusters",
    failure: "Operation failed. Verify access or refresh.",
    signin: "Sign in",
    account: "Account",
    password: "Password",
    signout: "Sign out",
    sets: "Config sets",
    reason: "Change reason",
    preview: "Preview",
    publish: "Publish",
    cancel: "Cancel",
    pending: "Pending",
    drain: "Old traffic and workers drained",
    activate: "Activate",
    discard: "Cancel candidate",
    restore: "Restore version",
    empty: "No records",
    noRecords: "No matching records",
    unavailable: "Instance status unavailable",
    current: "Current version",
    production: "Production",
    environment: "Environment",
    passwordMin: "Enter at least 8 characters.",
    accountInvalid:
      "Start with a lowercase letter. Use up to 63 lowercase letters, digits or hyphens.",
    sliderFailed: "Verification expired. Select sign in again.",
    loginFailed: "Check your username or password.",
    wrongOrigin: "Open the configured Meridian console address to sign in.",
    tooMany: "Too many sign-in requests. Try again later.",
    serviceError:
      "Unable to reach the sign-in service. Check Meridian and retry.",
    sessionError:
      "Session unavailable. Check that cookies are enabled for this site.",
    conflict: "Version changed. Reload first.",
    noFields: "No editable fields",
    title: "Sign in to Meridian",
    unassigned: "No assigned clusters",
    abandon: "Discard edits?",
    diff: "View diff",
    loading: "Loading",
    prev: "Previous",
    next: "Next",
  },
};

const problems: Record<string, [string, string]> = {
  plan_invalid: [
    "仅支持已发布配置的热更新字段。",
    "Only hot edits to published values are supported.",
  ],
  canary_wait: [
    "请等待全部灰度实例应用新版本。",
    "Wait for all canary instances to apply the new release.",
  ],
  canary_targets: [
    "请重新选择在线且已同步的实例，并保留至少一个对照实例。",
    "Select healthy targets and leave one control instance.",
  ],
  schedule_time: [
    "发布时间已过或超过一年，请重新选择。",
    "Choose a future time within one year.",
  ],
  review_comment: ["请填写审核意见。", "Enter a review comment."],
  self_review: [
    "需要其他审核人员通过此申请。",
    "Another reviewer must approve this release.",
  ],
  resource_in_use: [
    "请先处理待发布版本，归档前还需撤销有效凭据。",
    "Resolve pending releases and revoke active keys before archiving.",
  ],
  renewal_interval: [
    "提前时间需为 1 至 359 小时，新凭据有效期至少为其两倍且不超过 720 小时。",
    "Use a lead of 1–359 hours and a lifetime of at least twice the lead, up to 720 hours.",
  ],
  unpublished: ["来源集群尚未发布。", "The source cluster has no release."],
  inventory_missing: [
    "缺少部署兼容清单。请由管理员登记当前集群可部署的应用版本后重试。",
    "Missing deployment inventory. Ask an administrator to register supported builds for this cluster.",
  ],
  inventory_expired: [
    "部署兼容清单已过期。请更新集群的应用版本清单。",
    "Deployment inventory expired. Refresh the supported builds.",
  ],
  incompatible: [
    "应用版本不兼容。请核对部署清单、在线实例和目标协议。",
    "Check deployed builds, live instances and the target protocol for compatibility.",
  ],
  set_size: [
    "单个配置集不能超过 256 KiB。请缩减内容或拆分配置集。",
    "Each group is limited to 256 KiB. Reduce or split it.",
  ],
  config_size: [
    "配置总大小不能超过 1 MiB。请缩减内容。",
    "Total configuration exceeds 1 MiB. Reduce its size.",
  ],
  request_size: [
    "请求过大。请分批提交配置和结构变更。",
    "Request too large. Split configuration and schema changes.",
  ],
  required_set: ["缺少必填配置集，请补齐后重试。", "Add the required group."],
  required_field: ["缺少必填字段，请补齐后重试。", "Fill the required field."],
  field_invalid: [
    "字段值无效，请检查类型、格式和取值范围。",
    "Check the field type, format and range.",
  ],
  field_dependency: [
    "缺少关联字段，请检查该字段的依赖。",
    "Check required dependencies for this field.",
  ],
  unchanged: [
    "没有配置变化，无需发布。",
    "No configuration changes to publish.",
  ],
  protected: [
    "包含只读或受保护的字段，请移除后重试。",
    "Remove read-only or protected fields.",
  ],
  import_required: [
    "需要通过受信导入流程更新应用协议或初始化配置。",
    "Use a trusted import to migrate the protocol or initialize this configuration.",
  ],
  grant_read_required: [
    "所选权限还需要读取配置。",
    "Selected permissions require read access.",
  ],
  grant_publish_required: [
    "恢复版本还需要发布配置权限。",
    "Restore requires publish access.",
  ],
  no_active_channel: [
    "启用规则前请至少选择一个已启用渠道。",
    "Select at least one enabled channel for an active rule.",
  ],
  channel_in_use: [
    "停用将影响已有规则，请刷新后核对。",
    "Disabling this channel affects active rules. Refresh and review.",
  ],
  duplicate_name: ["名称已被使用，请更换名称。", "This name is already taken."],
  channel_limit: [
    "当前集群最多可添加 16 个渠道。",
    "A cluster supports up to 16 channels.",
  ],
  rule_limit: [
    "当前集群最多可添加 32 条规则。",
    "A cluster supports up to 32 rules.",
  ],
  busy: ["请求过于频繁，请稍后重试。", "Too many requests. Try again later."],
  unavailable: [
    "服务暂不可用，请稍后重试。",
    "Service unavailable. Please try again later.",
  ],
};
export const problemText = (code: string, zh: boolean) =>
  problems[code]?.[zh ? 0 : 1];
export function failureText(e: unknown, zh: boolean, fallback: string) {
  if (!(e instanceof ApiError)) return fallback;
  return [
    e.field,
    problemText(e.code, zh) ?? fallback,
    e.trace && (zh ? "追踪编号 " : "Trace ") + e.trace,
  ]
    .filter(Boolean)
    .join(" · ");
}
