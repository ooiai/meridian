import { TriangleAlert, KeyRound } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import type { Page } from "@/shared/api";
import { recordLabel } from "./records";

export function Monitoring({
  tab,
  page,
  zh,
  only,
  action,
}: {
  tab: "instances" | "clients";
  page?: Page;
  zh: boolean;
  only?: boolean;
  action: () => void;
}) {
  const keys = tab === "clients";
  const t = (zhText: string, enText: string) => (zh ? zhText : enText);
  const alarms = page?.items?.filter((item) => item.alert) ?? [];
  const count = keys
    ? (page?.notices?.total ?? 0)
    : (page?.stats?.alerts ?? alarms.length);
  const urgent = keys
    ? (page?.notices?.urgent ?? 0)
    : (page?.stats?.urgent ??
      alarms.filter(
        (a) => a.alert !== "pending_restart" && a.alert !== "out_of_sync",
      ).length);
  if (!count && !only) return null;
  const Icon = keys ? KeyRound : TriangleAlert;
  return (
    <Alert variant={urgent ? "destructive" : "default"}>
      <Icon />
      <AlertTitle>
        {keys
          ? t("凭据到期提醒", "Credential expiry")
          : t("实例异常告警", "Instance alerts")}{" "}
        · {count}
      </AlertTitle>
      <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 wrap-anywhere">
          {!count
            ? t("当前没有待处理项。", "Nothing outstanding.")
            : keys
              ? [
                  urgent
                    ? t(
                        urgent + " 个已过期或将在 24 小时内到期",
                        urgent + " expired or due within 24h",
                      )
                    : "",
                  count > urgent
                    ? t(
                        count - urgent + " 个将在 7 天内到期",
                        count - urgent + " due within 7 days",
                      )
                    : "",
                ]
                  .filter(Boolean)
                  .join(" · ")
              : alarms
                  .slice(0, 3)
                  .map(
                    (item) =>
                      String(item.instance) +
                      " · " +
                      recordLabel(String(item.alert), zh),
                  )
                  .join(" / ")}
        </span>
        <Button variant="outline" size="sm" onClick={action}>
          {only === undefined
            ? keys
              ? t("查看凭据", "View credentials")
              : t("查看实例", "View instances")
            : only
              ? t("显示全部", "Show all")
              : keys
                ? t("只看提醒", "Only expiring")
                : t("只看异常", "Only alerts")}
        </Button>
      </AlertDescription>
    </Alert>
  );
}
