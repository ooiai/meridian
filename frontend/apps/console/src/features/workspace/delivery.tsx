import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type Page, type Plan } from "@/shared/api";
import { Button } from "@/shared/ui/button";
import { DialogFooter } from "@/shared/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldError,
} from "@/shared/ui/field";
import { Checkbox } from "@/shared/ui/checkbox";
import { Input } from "@/shared/ui/input";
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectValue,
  SelectGroup,
  SelectItem,
} from "@/shared/ui/select";
import { Alert, AlertTitle, AlertDescription } from "@/shared/ui/alert";
import { labels } from "./messages";
import { localTime } from "./records";

export type Strategy =
  { kind: "schedule"; at: number } | { kind: "canary"; instances: string[] };

export function DeliveryFooter({
  zh,
  scopeKey,
  cid,
  csrf,
  busy,
  review,
  enabled,
  confirmed,
  back,
  submit,
  preview,
}: {
  zh: boolean;
  scopeKey: string;
  cid: string;
  csrf: string;
  busy: boolean;
  review: boolean;
  enabled: boolean;
  confirmed?: Strategy;
  back: () => void;
  submit: () => void;
  preview: (strategy?: Strategy) => void;
}) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const [kind, choose] = useState("now");
  const [selected, pick] = useState<string[]>([]);
  const [date, setDate] = useState("");
  const at = Math.floor(Date.parse(date) / 1000);
  const query = useQuery({
    queryKey: ["config", scopeKey, "pilot-targets"],
    enabled: kind === "canary",
    queryFn: ({ signal }) =>
      api<Page>("config/instances", { cluster_id: cid }, csrf, signal),
  });
  const live =
    query.data?.items
      ?.filter(
        (r) =>
          r.status === "active" &&
          r.applied === query.data?.version &&
          r.applied === r.observed,
      )
      .map((r) => String(r.instance)) ?? [];
  const valid =
    kind === "now" ||
    (kind === "schedule"
      ? at > Date.now() / 1000
      : selected.length > 0 &&
        selected.length < live.length &&
        selected.every((n) => live.includes(n)));
  const next: Strategy | undefined =
    kind === "canary"
      ? { kind, instances: selected }
      : kind === "schedule"
        ? { kind, at }
        : undefined;
  const changed = JSON.stringify(next) !== JSON.stringify(confirmed);
  return (
    <>
      {enabled && (
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="delivery-kind">
              {t("发布方式", "Delivery")}
            </FieldLabel>
            <Select value={kind} onValueChange={choose}>
              <SelectTrigger id="delivery-kind">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="now">
                    {review
                      ? t("审核后全量发布", "Release after approval")
                      : t("立即全量发布", "Release now")}
                  </SelectItem>
                  <SelectItem value="canary">
                    {t("灰度发布", "Canary")}
                  </SelectItem>
                  <SelectItem value="schedule">
                    {t("定时发布", "Schedule")}
                  </SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
          {kind === "schedule" && (
            <Field>
              <FieldLabel htmlFor="release-date">
                {t("发布时间", "Publish at")} ·{" "}
                {Intl.DateTimeFormat().resolvedOptions().timeZone}
              </FieldLabel>
              <Input
                id="release-date"
                type="datetime-local"
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
              <FieldDescription>
                {t(
                  "请选择未来一年内的时间。执行前会重新核对权限和版本。",
                  "Within one year. Access and version are checked at dispatch.",
                )}
              </FieldDescription>
            </Field>
          )}
          {kind === "canary" && (
            <Field>
              <FieldLabel>
                {t("灰度实例", "Canary instances")} · {selected.length} /{" "}
                {live.length}
              </FieldLabel>
              <FieldDescription>
                {t(
                  "仅显示已同步的在线实例。至少保留一个实例运行原版本，验证后手动全量发布。",
                  "Leave at least one healthy instance on the original release. Promote manually after verification.",
                )}
              </FieldDescription>
              <FieldGroup className="max-h-48 gap-3 overflow-y-auto">
                {live.map((n) => (
                  <Field key={n} orientation="horizontal">
                    <Checkbox
                      id={"pilot-" + n}
                      checked={selected.includes(n)}
                      onCheckedChange={(v) =>
                        pick(
                          v === true
                            ? [...selected, n]
                            : selected.filter((x) => x !== n),
                        )
                      }
                    />
                    <FieldLabel htmlFor={"pilot-" + n}>{n}</FieldLabel>
                  </Field>
                ))}
              </FieldGroup>
              {query.isError || query.data?.items === null ? (
                <FieldError>
                  {t("无法获取实例状态", "Instances unavailable")}
                </FieldError>
              ) : (
                !query.isPending &&
                live.length < 2 && (
                  <FieldError>
                    {t(
                      "至少需要两个已同步实例。",
                      "Two synchronized instances required.",
                    )}
                  </FieldError>
                )
              )}
            </Field>
          )}
          {confirmed && !changed && (
            <Alert>
              <AlertTitle>{t("已核对发布计划", "Plan checked")}</AlertTitle>
              <AlertDescription>
                {confirmed.kind === "schedule"
                  ? localTime(confirmed.at)
                  : confirmed.instances.join(" · ")}
              </AlertDescription>
            </Alert>
          )}
        </FieldGroup>
      )}
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={back}>
          {labels[zh ? "zh" : "en"].cancel}
        </Button>
        <Button
          disabled={busy || !valid || query.isFetching}
          onClick={() => (changed ? preview(next) : submit())}
        >
          {changed
            ? t("核对发布计划", "Review plan")
            : review
              ? t("提交审核", "Submit for review")
              : kind === "schedule"
                ? t("确认定时发布", "Schedule release")
                : kind === "canary"
                  ? t("开始灰度", "Start canary")
                  : labels[zh ? "zh" : "en"].publish}
        </Button>
      </DialogFooter>
    </>
  );
}

export function PlanStatus({
  plan,
  items,
  version,
  zh,
}: {
  plan: Plan;
  items?: Page["items"];
  version: string;
  zh: boolean;
}) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const done = plan.instances.filter((name) =>
    items?.some(
      (r) =>
        r.instance === name && r.applied === version && r.status === "active",
    ),
  ).length;
  return (
    <Alert variant={plan.state === "failed" ? "destructive" : "default"}>
      <AlertTitle>
        {plan.at ? t("定时发布", "Scheduled release") : t("灰度发布", "Canary")}{" "}
        · {plan.at ? localTime(plan.at) : plan.instances.join(" · ")}
      </AlertTitle>
      <AlertDescription>
        {plan.state === "review"
          ? t("通过审核后才会启动计划。", "Starts after approval.")
          : plan.state === "failed"
            ? t(
                "执行检查未通过，原版本仍在使用。核对权限和环境后取消计划并重新提交。",
                "Dispatch blocked. Cancel the plan and recheck access and environment.",
              )
            : plan.state === "canary"
              ? t(
                  "已应用 " +
                    done +
                    " / " +
                    plan.instances.length +
                    "。撤回会以更高版本重新发布原配置。",
                  "Applied " +
                    done +
                    " / " +
                    plan.instances.length +
                    ". Cancelling republishes the prior configuration at a higher version.",
                )
              : t(
                  "等待调度执行，当前配置继续生效。",
                  "Waiting for dispatch. Current values remain in use.",
                )}
      </AlertDescription>
    </Alert>
  );
}
