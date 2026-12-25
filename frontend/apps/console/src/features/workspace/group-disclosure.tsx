import {
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Folder,
  FolderOpen,
} from "lucide-react";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { ButtonGroup } from "@/shared/ui/button-group";

type Disclosure = {
  zh: boolean;
  opened: Set<string>;
  setOpened: (groups: Set<string>) => void;
  disabled?: boolean;
};

export function GroupDisclosure({
  zh,
  opened,
  setOpened,
  disabled,
  all,
  total,
}: Disclosure & { all: Set<string>; total?: number }) {
  const count = total ?? all.size;
  const openCount = [...all].filter((group) => opened.has(group)).length;
  return (
    <div className="config-disclosure flex items-center justify-between gap-3">
      <span className="config-count text-sm text-muted-foreground">
        {total !== undefined ? all.size + " / " : ""}
        {count} {zh ? "个配置集" : count === 1 ? "group" : "groups"}
      </span>
      <ButtonGroup aria-label={zh ? "配置集显示" : "Group display"}>
        <Button
          type="button"
          variant="outline"
          disabled={disabled || openCount === all.size}
          onClick={() => setOpened(all)}
        >
          <ChevronsUpDown data-icon="inline-start" />
          {zh ? "全部展开" : "Expand all"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={disabled || !openCount}
          onClick={() => setOpened(new Set())}
        >
          <ChevronsDownUp data-icon="inline-start" />
          {zh ? "全部折叠" : "Collapse all"}
        </Button>
      </ButtonGroup>
    </div>
  );
}

export function GroupToggle({
  zh,
  opened,
  setOpened,
  disabled,
  group,
  count,
  controls,
  edited = 0,
}: Disclosure & {
  group: string;
  count: number;
  controls: string;
  edited?: number;
}) {
  const open = opened.has(group);
  const Icon = open ? FolderOpen : Folder;
  return (
    <Button
      variant="ghost"
      className="config-toggle"
      aria-expanded={open}
      aria-controls={controls}
      type="button"
      disabled={disabled}
      onClick={() => {
        const next = new Set(opened);
        if (open) next.delete(group);
        else next.add(group);
        setOpened(next);
      }}
    >
      <span className="config-folder">
        <Icon aria-hidden />
      </span>
      <code className="min-w-0 wrap-anywhere">{group}</code>
      {edited > 0 && (
        <Badge variant="secondary">
          {zh ? "已修改" : "Edited"} · {edited}
        </Badge>
      )}
      <span className="ml-auto shrink-0 text-xs font-normal text-muted-foreground">
        {count} {zh ? "个字段" : count === 1 ? "field" : "fields"}
      </span>
      <ChevronRight aria-hidden className="config-chevron" />
    </Button>
  );
}
