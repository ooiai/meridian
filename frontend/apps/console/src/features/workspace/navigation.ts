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
  ["schema", "配置契约", "Contract", ScrollText],
  ["history", "发布记录", "Releases", History],
  ["instances", "运行实例", "Instances", Radio],
  ["clients", "机器凭据", "Clients", KeyRound],
  ["audit", "审计日志", "Audit", ClipboardList],
] as const;
