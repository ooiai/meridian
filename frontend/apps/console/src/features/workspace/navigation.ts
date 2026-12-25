import {
  Activity,
  Container,
  Server,
  KeySquare,
  SquareTerminal,
  Layers,
  Layers3,
  History,
  Radio,
  BellRing,
  BellDot,
  KeyRound,
  ClipboardList,
  LayoutDashboard,
  FolderKanban,
  UsersRound,
} from "lucide-react";

export const tabs = [
  ["overview", "工作台", "Overview", LayoutDashboard],
  ["current", "配置管理", "Configuration", Layers3],
  ["history", "发布历史", "Releases", History],
  ["instances", "运行实例", "Instances", Radio],
  ["clients", "接入凭据", "Credentials", KeyRound],
  ["alerts", "告警中心", "Alert center", BellDot],
  ["notifications", "告警通知", "Notifications", BellRing],
  ["projects", "项目管理", "Projects", FolderKanban],
  ["members", "成员与权限", "Members & access", UsersRound],
  ["servers", "服务器列表", "Servers", Server],
  ["ssh", "SSH 凭据", "SSH credentials", KeySquare],
  ["terminal","SSH 终端","SSH Terminal",SquareTerminal],
  ["docker", "Docker 管理", "Docker management", Container],
  ["compose", "Compose 编排", "Compose projects", Layers],
  ["operations", "系统状态", "System status", Activity],
  ["audit", "审计日志", "Audit", ClipboardList],
] as const;

export const sections = [
  ["", "", ["overview"]],
  ["配置中心", "Configuration", ["current", "history"]],
  [
    "应用管理",
    "Applications",
    ["instances", "clients", "alerts", "notifications"],
  ],
  ["服务器管理", "Servers", ["servers", "ssh", "terminal"]],
  ["容器管理", "Containers", ["docker", "compose"]],
  [
    "系统管理",
    "Administration",
    ["projects", "members", "audit", "operations"],
  ],
] as const;

export const descriptions = {
  current: [
    "编辑配置值和字段规则，预览差异后发布。",
    "Edit values and field rules, then review changes before publishing.",
  ],
  history: [
    "查看版本、生效方式和变更原因。恢复旧版本会生成一次新发布。",
    "Review releases and reasons. Restoring a version creates a new release.",
  ],
  instances: [
    "点击刷新查看最新状态。已观测是实例发现的版本，已应用是实际运行的版本。",
    "Refresh to check the latest status. Compare observed and applied versions to track rollout.",
  ],
  clients: [
    "支持自动轮换的在线实例会自行换证。旧版 SDK 或只读挂载需手动轮换。",
    "Supported online instances rotate automatically. Older SDKs and read-only mounts require manual rotation.",
  ],
  audit: [
    "追溯当前集群的操作人、时间和变更字段。",
    "Track operators, timestamps and affected fields in this cluster.",
  ],
} as const;
