import {
  Layers3,
  ScrollText,
  History,
  Radio,
  KeyRound,
  ClipboardList,
} from "lucide-react";
export const tabs = [
  ["current", "运行配置", "Configuration", Layers3],
  ["schema", "配置结构", "Structure", ScrollText],
  ["history", "发布记录", "Releases", History],
  ["instances", "运行实例", "Instances", Radio],
  ["clients", "机器凭据", "Clients", KeyRound],
  ["audit", "审计日志", "Audit", ClipboardList],
] as const;

export const sections = [
  ["配置管理", "Configuration", ["current", "schema", "history"]],
  ["运行监控", "Monitoring", ["instances", "clients"]],
  ["安全管理", "Security", ["audit"]],
] as const;
