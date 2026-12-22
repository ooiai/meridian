import { useState } from "react";
import type { Session, Target } from "@/shared/api";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Textarea } from "@/shared/ui/textarea";
import { Badge } from "@/shared/ui/badge";
import { Checkbox } from "@/shared/ui/checkbox";
import {
  Field,
  FieldLabel,
  FieldDescription,
  FieldGroup,
  FieldError,
} from "@/shared/ui/field";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
  SheetTrigger,
} from "@/shared/ui/sheet";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { useConfirmation } from "./confirmation";
import { GrantFields } from "./administration";
import type { DirectoryData, Project, ResourceInfo } from "./directory";
import { useWrite } from "./protected-writes";
import { VerificationCancelled } from "./password-dialog";
import { failureText } from "./messages";

type Props = {
  data: DirectoryData;
  session: Session;
  zh: boolean;
  done: () => Promise<void>;
};
function useManager({ session, zh, done }: Props, route: string) {
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const write = useWrite();
  const { confirmation, confirmAction } = useConfirmation(zh);
  function save(payload: object, warning?: string) {
    const run = async () => {
      setBusy(true);
      setError("");
      try {
        await write("config/" + route, {
          ...payload,
          deployment: session.deployment,
        });
        setOpen(false);
        await done();
      } catch (e) {
        if (!(e instanceof VerificationCancelled))
          setError(
            failureText(
              e,
              zh,
              zh
                ? "保存失败，请核对名称、权限并刷新后重试。"
                : "Check the name and permissions, then refresh.",
            ),
          );
      } finally {
        setBusy(false);
      }
    };
    if (warning) confirmAction(warning, run);
    else void run();
  }
  return {
    open,
    toggle: (v: boolean) => {
      if (!busy) {
        setError("");
        setOpen(v);
      }
    },
    busy,
    save,
    feedback: (
      <>
        {error && <FieldError>{error}</FieldError>}
        {confirmation}
      </>
    ),
  };
}

export function RoleManager(props: Props) {
  const { zh, data } = props;
  const [id, setId] = useState("new");
  const selected = data.templates?.find((t) => t.id === id);
  const m = useManager(props, "template");
  const label = zh ? "角色模板" : "Role templates";
  return (
    <Sheet
      open={m.open}
      onOpenChange={(v) => {
        if (v) setId("new");
        m.toggle(v);
      }}
    >
      <SheetTrigger asChild>
        <Button variant="outline">{label}</Button>
      </SheetTrigger>
      <SheetContent className="overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{label}</SheetTitle>
          <SheetDescription>
            {zh
              ? "为单人和批量授权配置常用权限。项目管理员请在项目资源中指定。"
              : "Create presets for individual and bulk grants. Assign the project owner under Resources."}
          </SheetDescription>
        </SheetHeader>
        <form
          key={id}
          className="px-4 pb-6"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            m.save({
              op: selected ? "edit" : "create",
              id,
              revision: selected?.revision,
              name: f.get("name"),
              capabilities: f.getAll("cap"),
            });
          }}
        >
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="role-entry">
                {zh ? "管理模板" : "Manage template"}
              </FieldLabel>
              <Select value={id} onValueChange={setId}>
                <SelectTrigger id="role-entry">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="new">
                      {zh ? "新建模板" : "New template"}
                    </SelectItem>
                    {data.templates?.map((t) => (
                      <SelectItem key={t.id} value={t.id}>
                        {t.name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor="role-name">
                {zh ? "模板名称" : "Template name"}
              </FieldLabel>
              <Input
                id="role-name"
                name="name"
                required
                maxLength={48}
                defaultValue={selected?.name}
              />
            </Field>
            <GrantFields zh={zh} granted={selected?.capabilities} roleEditor />
            {m.feedback}
            <div className="flex flex-wrap gap-2">
              <Button disabled={m.busy}>
                {zh ? "保存模板" : "Save template"}
              </Button>
              {selected && (
                <Button
                  type="button"
                  variant="destructive"
                  disabled={m.busy}
                  onClick={() =>
                    m.save(
                      { op: "delete", id, revision: selected.revision },
                      (zh
                        ? "删除模板？已有授权保持不变。"
                        : "Delete template? Existing grants will stay unchanged.") +
                        " · " +
                        selected.name,
                    )
                  }
                >
                  {zh ? "删除模板" : "Delete template"}
                </Button>
              )}
            </div>
          </FieldGroup>
        </form>
      </SheetContent>
    </Sheet>
  );
}

type Resource = ResourceInfo & { scope?: Target["scope"]; review?: boolean };
export function ResourceManager(props: Props & { project: Project }) {
  const { project: p, zh, data, session } = props;
  const t = (cn: string, en: string) => (zh ? cn : en);
  const m = useManager(props, "resource");
  const [kind, setKind] = useState("project"),
    [id, setId] = useState(""),
    [owner, setOwner] = useState("");
  const clusters = data.clusters.filter((c) => c.scope.project === p.id);
  const groups: Record<string, Resource[]> = {
    project: [p],
    environment: data.environments?.filter((e) => e.project === p.id) ?? [],
    application: data.applications?.filter((a) => a.project === p.id) ?? [],
    cluster: clusters.map((c) => ({
      ...c,
      id: c.scope.cluster,
      enabled: c.active,
      name: [c.environment, c.application, c.cluster].join(" / "),
    })),
  };
  const group = groups[kind];
  const resource =
    id === "new" ? undefined : (group.find((r) => r.id === id) ?? group[0]);
  const deps = clusters.filter(
    (c) =>
      kind === "project" ||
      c.scope[kind as keyof Target["scope"]] === resource?.id,
  );
  const credentials = deps.reduce((n, c) => n + (c.credentials ?? 0), 0);
  const pending = deps.filter((c) => c.pending).length;
  const impact = t(
    "关联集群 " +
      deps.length +
      " 个，有效凭据 " +
      credentials +
      " 个，待处理发布 " +
      pending +
      " 个。",
    deps.length +
      " clusters, " +
      credentials +
      " active keys, " +
      pending +
      " pending releases.",
  );
  const base = {
    project_id: p.id,
    expected_epoch: p.epoch,
    kind,
    id: resource?.id,
    scope: resource?.scope,
  };
  const readonly = p.archived || !!resource?.archived;
  const title = t("资源管理", "Resources");
  function choose(k: string) {
    setKind(k);
    setId("");
    setOwner("");
  }
  function action(op: string, label: string, blocked = false) {
    return (
      <Button
        type="button"
        disabled={blocked || m.busy}
        variant={op === "archive" ? "destructive" : "outline"}
        onClick={() =>
          m.save(
            { ...base, op, confirm_impact: true },
            label +
              " · " +
              resource?.name +
              "\n" +
              impact +
              "\n" +
              (op === "disable" || op === "archive"
                ? t("将暂停相关配置访问。", "Configuration access will stop.")
                : t("仍有效的授权会恢复。", "Valid grants resume.")),
          )
        }
      >
        {label}
      </Button>
    );
  }
  return (
    <Sheet
      open={m.open}
      onOpenChange={(v) => {
        if (v) choose("project");
        m.toggle(v);
      }}
    >
      <SheetTrigger asChild>
        <Button variant="outline">{title}</Button>
      </SheetTrigger>
      <SheetContent className="overflow-y-auto sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>
            {title} · {p.name}
          </SheetTitle>
          <SheetDescription>
            {t(
              "显示名称可修改，资源标识保持不变。",
              "Display names can change. Resource IDs stay fixed.",
            )}
          </SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-5 px-4 pb-6">
          <Tabs value={kind} onValueChange={choose}>
            <TabsList className="w-full">
              {[
                ["project", "项目", "Project"],
                ["environment", "环境", "Environment"],
                ["application", "应用", "App"],
                ["cluster", "集群", "Cluster"],
              ].map(([k, cn, en]) => (
                <TabsTrigger key={k} value={k}>
                  {t(cn, en)}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          {kind !== "project" && (
            <Field>
              <FieldLabel htmlFor="resource-select">
                {t("选择资源", "Resource")}
              </FieldLabel>
              <Select value={resource?.id ?? "new"} onValueChange={setId}>
                <SelectTrigger id="resource-select">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {group.map((r) => (
                      <SelectItem key={r.id} value={r.id}>
                        {r.name}
                        {r.display_name && " · " + r.display_name}
                        {r.production && t(" · 生产", " · Production")}
                      </SelectItem>
                    ))}
                    {kind !== "cluster" && (
                      <SelectItem value="new">
                        {kind === "application"
                          ? t("新增应用", "New application")
                          : t("新增环境", "New environment")}
                      </SelectItem>
                    )}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
          )}
          <form
            key={kind + resource?.id}
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              m.save({
                ...base,
                op: resource ? "edit" : "create",
                code: f.get("code"),
                production: f.has("production"),
                display_name: f.get("display"),
                description: f.get("description"),
              });
            }}
          >
            <FieldGroup>
              {resource ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline">{resource.name}</Badge>
                  <Badge
                    variant={resource.enabled ? "secondary" : "destructive"}
                  >
                    {resource.archived
                      ? t("已归档", "Archived")
                      : resource.enabled
                        ? t("启用", "Enabled")
                        : t("已停用", "Disabled")}
                  </Badge>
                </div>
              ) : (
                <>
                  <Field>
                    <FieldLabel htmlFor="resource-code">
                      {t("资源标识", "Resource code")}
                    </FieldLabel>
                    <Input
                      id="resource-code"
                      name="code"
                      required
                      pattern="[a-z][a-z0-9\-]{0,62}"
                    />
                  </Field>
                  {kind === "environment" && (
                    <Field orientation="horizontal">
                      <Checkbox id="resource-prod" name="production" />
                      <FieldLabel htmlFor="resource-prod">
                        {t("生产环境", "Production")}
                      </FieldLabel>
                    </Field>
                  )}
                </>
              )}
              <Field>
                <FieldLabel htmlFor="resource-name">
                  {t("显示名称", "Display name")}
                </FieldLabel>
                <Input
                  name="display"
                  defaultValue={resource?.display_name}
                  id="resource-name"
                  maxLength={80}
                  disabled={readonly}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="resource-desc">
                  {t("描述", "Description")}
                </FieldLabel>
                <Textarea
                  name="description"
                  defaultValue={resource?.description}
                  id="resource-desc"
                  maxLength={500}
                  disabled={readonly}
                />
              </Field>
              <Button disabled={readonly || m.busy}>
                {t("保存资源", "Save resource")}
              </Button>
            </FieldGroup>
          </form>
          {kind === "project" && session.admin && !readonly && (
            <Field>
              <FieldLabel htmlFor="owner">
                {t("项目管理员", "Project owner")}
              </FieldLabel>
              <Select value={owner || p.owner || ""} onValueChange={setOwner}>
                <SelectTrigger id="owner">
                  <SelectValue placeholder={t("尚未指定", "Unassigned")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {data.members
                      .filter((m) => m.enabled || m.id === p.owner)
                      .map((m) => (
                        <SelectItem
                          value={m.id}
                          key={m.id}
                          disabled={!m.enabled}
                        >
                          {m.login}
                        </SelectItem>
                      ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <FieldDescription>
                {t(
                  "可管理本项目资源及成员授权，读取配置仍需集群授权。",
                  "Manages resources and access in this project. Reading values requires a cluster grant.",
                )}
              </FieldDescription>
              <Button
                variant="outline"
                disabled={m.busy || !owner || owner === p.owner}
                onClick={() =>
                  m.save(
                    { ...base, op: "owner", owner },
                    t(
                      "转交项目管理权限给 ",
                      "Transfer project management to ",
                    ) +
                      data.members.find((r) => r.id === owner)?.login +
                      "？",
                  )
                }
              >
                {p.owner
                  ? t("转交管理权限", "Transfer ownership")
                  : t("指定管理员", "Assign owner")}
              </Button>
              {p.owner && (
                <Button
                  variant="outline"
                  disabled={m.busy}
                  onClick={() =>
                    m.save(
                      { ...base, op: "owner", owner: null },
                      t(
                        "移除项目管理员？已有集群授权将保留。",
                        "Remove the project owner? Cluster grants will stay active.",
                      ),
                    )
                  }
                >
                  {t("移除项目管理员", "Remove owner")}
                </Button>
              )}
            </Field>
          )}
          {kind === "cluster" && resource && !readonly && (
            <Field>
              <FieldLabel>{t("发布审核", "Release review")}</FieldLabel>
              <FieldDescription>
                {t(
                  "启用后所有发布和回滚均需另一位有激活权限的成员审核。",
                  "All publications and rollbacks require another approver with activation access.",
                )}
              </FieldDescription>
              <Button
                variant="outline"
                disabled={m.busy || !!pending}
                onClick={() =>
                  m.save(
                    { ...base, op: "review", required: !resource.review },
                    resource.name +
                      " · " +
                      (resource.review
                        ? t("关闭独立审核？", "Disable independent review?")
                        : t("启用独立审核？", "Require independent review?")),
                  )
                }
              >
                {resource.review
                  ? t("关闭发布审核", "Disable review")
                  : t("启用发布审核", "Require review")}
              </Button>
            </Field>
          )}
          {resource && (
            <Field>
              <FieldDescription>
                {impact}
                {t(
                  "待处理发布会阻止停用和归档，归档前还需撤销有效凭据。",
                  "Pending releases block disabling or archiving. Revoke active keys before archiving.",
                )}
              </FieldDescription>
              <div className="flex flex-wrap gap-2">
                {kind !== "project" &&
                  !readonly &&
                  (resource.enabled
                    ? action("disable", t("停用", "Disable"), pending > 0)
                    : action("enable", t("启用", "Enable")))}
                {((kind === "cluster" && !p.archived) ||
                  (kind === "project" && session.admin)) &&
                  (resource.archived
                    ? action("restore", t("恢复归档", "Restore"))
                    : action(
                        "archive",
                        t("归档", "Archive"),
                        pending + credentials > 0,
                      ))}
              </div>
            </Field>
          )}
          {m.feedback}
        </div>
      </SheetContent>
    </Sheet>
  );
}
