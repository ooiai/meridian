import { useId, useState, type ReactNode } from "react";
import { ChevronDown, RotateCw } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { Spinner } from "@/shared/ui/spinner";
import { tabs } from "./navigation";

type Section = (typeof tabs)[number][0];

export function PageHeader({
  section,
  zh,
  title,
  description,
  onRefresh,
  refreshing,
  children,
}: {
  section: Section;
  zh: boolean;
  title?: string;
  description?: ReactNode;
  onRefresh?: () => void;
  refreshing?: boolean;
  children?: ReactNode;
}) {
  const [, cn, en, Icon] = tabs.find(([id]) => id === section)!;
  const refresh = zh ? "刷新" : "Refresh";
  return (
    <header className="page-heading">
      <h1>
        <Icon aria-hidden />
        {title ?? (zh ? cn : en)}
      </h1>
      {onRefresh && (
        <Button
          variant="outline"
          size="icon"
          className="page-refresh"
          title={refresh}
          aria-label={refresh}
          onClick={onRefresh}
          disabled={refreshing}
        >
          {refreshing ? <Spinner /> : <RotateCw />}
        </Button>
      )}
      {children && <div className="page-actions">{children}</div>}
      {description && <div className="page-description">{description}</div>}
    </header>
  );
}

// Keep dialog triggers mounted when a narrow toolbar is collapsed.
export function MoreActions({
  zh,
  children,
}: {
  zh: boolean;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  return (
    <div className="more-actions">
      <Button
        variant="outline"
        aria-controls={id}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        {zh ? "更多操作" : "More actions"}
        <ChevronDown data-icon="inline-end" />
      </Button>
      <div id={id} className="more-items" data-expanded={expanded}>
        {children}
      </div>
    </div>
  );
}

export function PageSkeleton() {
  return (
    <div className="workspace-panel" aria-busy="true">
      <Skeleton className="h-9 w-36" />
      <Skeleton className="h-20 w-full" />
      <Skeleton className="h-56 w-full" />
    </div>
  );
}
