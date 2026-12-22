import { useState, type FormEvent } from "react";
import type { Session, Target } from "@/shared/api";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/shared/ui/dialog";
import {
  Field,
  FieldLabel,
  FieldGroup,
  FieldSet,
  FieldLegend,
} from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { Tabs, TabsTrigger, TabsList } from "@/shared/ui/tabs";
import type { DirectoryData } from "./directory";
import { GrantFields, capabilities } from "./administration";
import { useWrite } from "./protected-writes";
import { VerificationCancelled } from "./password-dialog";
import { useConfirmation } from "./confirmation";

function Choices({
  title,
  items,
  values,
  change,
  zh,
}: {
  title: string;
  items: { id: string; label: string }[];
  values: string[];
  change: (v: string[]) => void;
  zh: boolean;
}) {
  const [filter, setFilter] = useState("");
  const matches = items.filter((i) =>
    i.label.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const all = matches.every((i) => values.includes(i.id));
  return (
    <FieldSet className="min-w-0 gap-2">
      <FieldLegend>
        {title} · {values.length}
      </FieldLegend>
      <Input
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        aria-label={(zh ? "搜索" : "Find ") + title}
        placeholder={zh ? "输入关键词筛选" : "Filter"}
      />
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={!matches.length}
        onClick={() =>
          change(
            all
              ? values.filter((id) => !matches.some((i) => i.id === id))
              : [...new Set([...values, ...matches.map((i) => i.id)])],
          )
        }
      >
        {all && matches.length
          ? zh
            ? "取消选中匹配项"
            : "Deselect matches"
          : zh
            ? "全选匹配项"
            : "Select matches"}{" "}
        ({matches.length})
      </Button>
      <FieldGroup className="max-h-40 gap-2 overflow-y-auto p-1">
        {matches.map((i) => (
          <Field orientation="horizontal" key={i.id}>
            <Checkbox
              aria-label={i.label}
              id={title + i.id}
              checked={values.includes(i.id)}
              onCheckedChange={(checked) =>
                change(
                  checked
                    ? [...values, i.id]
                    : values.filter((x) => x !== i.id),
                )
              }
            />
            <FieldLabel
              className="min-w-0 wrap-anywhere"
              htmlFor={title + i.id}
            >
              {i.label}
            </FieldLabel>
          </Field>
        ))}
      </FieldGroup>
    </FieldSet>
  );
}

export function BatchGrant({
  directory,
  session,
  target,
  zh,
  close,
  done,
}: {
  directory: DirectoryData;
  session: Session;
  target?: Target;
  zh: boolean;
  close: () => void;
  done: () => Promise<void>;
}) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const projects = directory.projects.filter(
    (p) =>
      p.enabled &&
      directory.clusters.some((c) => c.enabled && c.scope.project === p.id),
  );
  const [projectId, choose] = useState(
    projects.find((p) => p.id === target?.scope.project)?.id ?? projects[0]?.id,
  );
  const project = projects.find((p) => p.id === projectId);
  const clusters = directory.clusters.filter(
    (c) => c.enabled && c.scope.project === projectId,
  );
  const label = (c: (typeof clusters)[number]) =>
    [c.environment, c.application, c.cluster].join(" / ") +
    (c.production ? t(" · 生产", " · Production") : "");
  const [ids, setIds] = useState<string[]>([]);
  const [accounts, setAccounts] = useState<string[]>([]);
  const [mode, setMode] = useState("replace");
  const [busy, pending] = useState(false);
  const [error, fail] = useState("");
  const write = useWrite();
  const { confirmAction, confirmation } = useConfirmation(zh);
  const revoke = mode === "revoke";
  const selected = clusters.filter((c) => ids.includes(c.scope.cluster));
  const pairs = accounts.length * selected.length;
  const existing = directory.grants.filter(
    (g) => accounts.includes(g.login) && ids.includes(g.cluster),
  ).length;
  const limit = t(
    "每次最多处理 100 个成员与集群组合。",
    "Up to 100 member and cluster pairs per request.",
  );
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!project || !pairs || pairs > 100) return;
    const form = new FormData(e.currentTarget);
    const caps = capabilities.filter(([name]) =>
      form.getAll("cap").includes(name),
    );
    if (!revoke && !caps.length) {
      fail(
        t(
          "请选择权限。若要撤销，请切换到批量撤销。",
          "Choose permissions or switch to revoke.",
        ),
      );
      return;
    }
    fail("");
    const hours = revoke ? undefined : Number(form.get("hours"));
    const payload = {
      op: "batch-grant",
      mode,
      project: project.name,
      project_id: project.id,
      expected_epoch: project.epoch,
      deployment: session.deployment,
      logins: accounts,
      scopes: selected.map((c) => c.scope),
      capabilities: caps.map((c) => c[0]),
      hours,
    };
    confirmAction(
      [
        session.deployment + " / " + project.name,
        accounts.join(", "),
        ...selected.map(label),
        revoke
          ? t(
              "撤销以上范围的全部权限。",
              "Revoke all permissions in this selection.",
            )
          : t("替换为 ", "Replace with ") +
            caps.map((c) => c[zh ? 1 : 2]).join(", ") +
            " · " +
            hours +
            t(" 小时", " hours"),
        t("所选组合 ", "Selected pairs ") +
          pairs +
          t("，已有授权 ", ", existing grants ") +
          existing,
      ].join("\n"),
      async () => {
        pending(true);
        try {
          await write("config/provision", payload);
          await done();
        } catch (e) {
          if (!(e instanceof VerificationCancelled))
            fail(
              t(
                "批量操作未确认。请关闭窗口并刷新，核对最新权限后再操作。",
                "Close and refresh to verify current permissions before retrying.",
              ),
            );
        } finally {
          pending(false);
        }
      },
      revoke
        ? t("确认批量撤销？", "Revoke access?")
        : t("确认批量授权？", "Replace access?"),
    );
  }
  return (
    <Dialog
      open
      onOpenChange={() => {
        if (!busy) close();
      }}
    >
      <DialogContent
        className="flex max-h-[90dvh] flex-col overflow-hidden sm:max-w-2xl"
        onInteractOutside={(e) => e.preventDefault()}
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>{t("批量权限", "Bulk access")}</DialogTitle>
          <DialogDescription>
            {t(
              "同一项目内同时处理多名成员和多个集群。",
              "Update members across clusters in one project. ",
            )}
            {limit}
          </DialogDescription>
        </DialogHeader>
        <form className="flex min-h-0 flex-col gap-4" onSubmit={submit}>
          <Tabs
            value={mode}
            onValueChange={(value) => {
              setMode(value);
              fail("");
              setAccounts([]);
            }}
          >
            <TabsList className="w-full">
              <TabsTrigger value="replace">
                {t("批量授权", "Replace access")}
              </TabsTrigger>
              <TabsTrigger value="revoke">
                {t("批量撤销", "Revoke access")}
              </TabsTrigger>
            </TabsList>
          </Tabs>
          <FieldGroup className="-mx-1 min-h-0 gap-4 overflow-y-auto p-1">
            <Field>
              <FieldLabel htmlFor="batch-project">
                {t("所属项目", "Project")}
              </FieldLabel>
              <Select
                value={projectId}
                onValueChange={(id) => {
                  choose(id);
                  setIds([]);
                  setAccounts([]);
                  fail("");
                }}
              >
                <SelectTrigger id="batch-project" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {projects.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <FieldGroup className="grid gap-4 sm:grid-cols-2">
              <Choices
                title={t("成员", "Members")}
                items={directory.members
                  .filter((m) => m.enabled || revoke)
                  .map((m) => ({
                    id: m.login,
                    label:
                      m.login + (m.enabled ? "" : t(" · 停用", " · Disabled")),
                  }))}
                values={accounts}
                change={setAccounts}
                zh={zh}
              />
              <Choices
                key={projectId}
                title={t("集群", "Clusters")}
                items={clusters.map((c) => ({
                  id: c.scope.cluster,
                  label: label(c),
                }))}
                values={ids}
                change={setIds}
                zh={zh}
              />
            </FieldGroup>
            {!revoke && (
              <GrantFields zh={zh} batch templates={directory.templates} />
            )}
          </FieldGroup>
          {(error || pairs > 100) && (
            <Alert variant="destructive">
              <AlertDescription>{pairs > 100 ? limit : error}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={close}
            >
              {t("取消", "Cancel")}
            </Button>
            <Button
              type="submit"
              variant={revoke ? "destructive" : "default"}
              disabled={busy || !pairs || pairs > 100}
            >
              {t("核对变更", "Review changes")} · {pairs}
            </Button>
          </DialogFooter>
        </form>
        {confirmation}
      </DialogContent>
    </Dialog>
  );
}
