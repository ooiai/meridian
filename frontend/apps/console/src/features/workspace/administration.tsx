import { scopeMessage, scopePath, ScopeSummary } from "./scope-picker";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import type { DirectoryData, Task } from "./directory";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import {
  Field,
  FieldGroup,
  FieldDescription,
  FieldLabel,
  FieldTitle,
  FieldLegend,
  FieldSet,
} from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { CodeEditor } from "@/shared/code-editor";
import { FieldEditor, fieldEdit } from "./field-editor";
import { useConfirmation } from "./confirmation";
import { useState, type FormEvent } from "react";
import { useWrite } from "./protected-writes";
import { VerificationCancelled } from "./password-dialog";
import type { Session, Target } from "../../shared/api";

const firstField = { kind: "field", group: "+" } as const;
const blank = { values: {}, rules: {} };
export const capabilities = [
  ["read", "读取配置", "Read configuration"],
  ["publish", "发布配置", "Publish"],
  ["rollback", "恢复版本", "Restore releases"],
  ["activate", "激活候选", "Activate candidates"],
  ["audit", "查看审计", "View audit log"],
  ["issue", "管理机器凭据", "Manage credentials"],
  ["import", "导入配置", "Import configuration"],
] as const;

export function Administration({
  task,
  directory,
  session,
  target,
  close,
  done,
  zh,
}: {
  task: Task;
  directory: DirectoryData;
  session: Session;
  target?: Target;
  close: () => void;
  done: () => Promise<void>;
  zh: boolean;
}) {
  const create = task.kind === "create";
  const project = create ? task.project : undefined;
  const available = directory.clusters.filter((c) => c.enabled);
  const [cluster, setCluster] = useState(
    (!create && task.cluster) ||
      target?.scope.cluster ||
      available[0]?.scope.cluster,
  );
  const selectedCluster = available.find((c) => c.scope.cluster === cluster);
  const [login, setLogin] = useState(
    create ? session.login : (task.login ?? ""),
  );
  const grant = directory.grants.find(
    (g) => g.login === login && g.cluster === cluster,
  );
  const [app, setApp] = useState("");
  const [env, setEnv] = useState("");
  const existing = available.filter((c) => c.scope.project === project?.id);
  const templates = existing.filter((c) => c.application === app);
  const environment =
    directory.environments?.find(
      (e) => e.project === project?.id && e.name === env,
    ) ?? existing.find((c) => c.environment === env);
  const title = create
    ? project
      ? zh
        ? "新增集群"
        : "Add cluster"
      : zh
        ? "新建项目"
        : "New project"
    : zh
      ? "成员授权"
      : "Grant access";
  const [schema, setSchema] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const write = useWrite();
  const [busy, pending] = useState(false);
  const [failed, error] = useState(false);
  const { confirmAction, confirmation } = useConfirmation(zh);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (!login) return;
    const grants = data.getAll("cap");
    const selected = capabilities
      .filter(([code]) => grants.includes(code))
      .map((cap) => cap[zh ? 1 : 2])
      .join(zh ? "、" : ", ");

    error(false);
    try {
      const payload = create
        ? {
            op: "create" as const,
            login,
            project: String(data.get("project")),
            application: String(data.get("application")),
            cluster: String(data.get("cluster")),
            environment: String(data.get("environment")),
            new_project: !project,
            project_id: project?.id,
            expected_epoch: project?.epoch,
            production: environment?.production ?? data.has("production"),
            template_cluster: templates.length
              ? data.get("template")
              : undefined,
            schema: templates.length
              ? undefined
              : advanced
                ? JSON.parse(schema)
                : fieldEdit(blank, firstField, data).structure!.rules,
          }
        : {
            op: "grant" as const,
            login,
            project: selectedCluster?.project,
            project_id: selectedCluster?.scope.project,
            expected_epoch: selectedCluster?.epoch,
            cluster_id: cluster,
            capabilities: grants,
            hours: Number(data.get("hours")),
          };
      const scope = payload.op === "create" ? payload : selectedCluster;
      if (!scope) return;
      const message = create
        ? zh
          ? "创建集群并指定 " + login + " 为初始负责人？"
          : "Create cluster and assign " + login + " as owner?"
        : selected
          ? zh
            ? `将 ${login} 的权限替换为${selected}，有效期 ${payload.hours} 小时？`
            : `Replace access for ${login} with ${selected} for ${payload.hours} hours?`
          : zh
            ? `撤销 ${login} 在此集群的全部权限？`
            : `Revoke all access for ${login} on this cluster?`;
      confirmAction(scopeMessage(scope, zh, message), async () => {
        pending(true);
        try {
          await write("config/provision", payload);
          await done();
        } catch (e) {
          if (!(e instanceof VerificationCancelled)) error(true);
        } finally {
          pending(false);
        }
      });
    } catch {
      error(true);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={() => {
        if (!busy) close();
      }}
    >
      <DialogContent
        className={
          advanced
            ? "config-dialog"
            : "max-h-[90dvh] overflow-y-auto sm:max-w-lg"
        }
        aria-describedby={undefined}
        showCloseButton={false}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <form className="flex flex-col gap-4" onSubmit={submit}>
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel htmlFor="member">
                {create
                  ? zh
                    ? "初始负责人"
                    : "Initial owner"
                  : zh
                    ? "成员账号"
                    : "Account"}
              </FieldLabel>
              <Select
                required
                value={login}
                onValueChange={setLogin}
                disabled={!create && !!task.login}
              >
                <SelectTrigger id="member" className="w-full">
                  <SelectValue
                    placeholder={zh ? "选择已有账号" : "Select account"}
                  />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {directory.members
                      .filter((m) => m.enabled)
                      .map((m) => (
                        <SelectItem key={m.login} value={m.login}>
                          {m.login}
                        </SelectItem>
                      ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            {create ? (
              <FieldGroup className="gap-4">
                <FieldGroup className="grid grid-cols-2">
                  {["project", "environment", "application", "cluster"].map(
                    (name, i) => (
                      <Field key={name}>
                        <FieldLabel htmlFor={name}>
                          {zh ? ["项目", "环境", "应用", "集群"][i] : name}
                        </FieldLabel>
                        <Input
                          id={name}
                          name={name}
                          defaultValue={
                            name === "project" ? project?.name : undefined
                          }
                          readOnly={name === "project" && !!project}
                          onChange={(e) => {
                            if (name === "application") setApp(e.target.value);
                            if (name === "environment") setEnv(e.target.value);
                          }}
                          required
                          pattern="[a-z][a-z0-9\-]{0,62}"
                        />
                      </Field>
                    ),
                  )}
                </FieldGroup>
                <Field orientation="horizontal">
                  <Checkbox
                    key={env + String(environment?.production)}
                    name="production"
                    id="production"
                    defaultChecked={environment?.production}
                    disabled={!!environment}
                  />
                  <FieldLabel htmlFor="production">
                    {zh ? "生产环境" : "Production"}
                  </FieldLabel>
                </Field>
                <FieldDescription>
                  {zh
                    ? "生产环境负责人默认仅可读取和审计。环境与应用可使用已有名称。"
                    : "Production owners start with read and audit only. Existing names may be reused."}
                </FieldDescription>
                {templates.length ? (
                  <Field>
                    <FieldLabel htmlFor="template">
                      {zh ? "复用字段结构" : "Copy field definitions"}
                    </FieldLabel>
                    <Select
                      key={app}
                      name="template"
                      defaultValue={templates[0].scope.cluster}
                    >
                      <SelectTrigger id="template" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {templates.map((c) => (
                            <SelectItem
                              value={c.scope.cluster}
                              key={c.scope.cluster}
                            >
                              {c.environment} / {c.cluster}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                    <FieldDescription>
                      {zh
                        ? "同一应用可沿用其他集群的字段定义，不复制配置值与凭据。"
                        : "Reuse field definitions without values or credentials."}
                    </FieldDescription>
                  </Field>
                ) : (
                  <>
                    <Tabs
                      value={advanced ? "json" : "visual"}
                      onValueChange={(value) => setAdvanced(value === "json")}
                    >
                      <TabsList className="w-full">
                        <TabsTrigger value="visual">
                          {zh ? "首个字段" : "First field"}
                        </TabsTrigger>
                        <TabsTrigger value="json">
                          {zh ? "字段规则 JSON" : "Field rules JSON"}
                        </TabsTrigger>
                      </TabsList>
                    </Tabs>
                    {!advanced ? (
                      <>
                        <FieldDescription>
                          {zh
                            ? "创建后在配置管理中填写初始值，也可以导入文件添加更多字段。"
                            : "Set the first value or import more fields after creation."}
                        </FieldDescription>
                        <FieldEditor
                          page={blank}
                          tool={firstField}
                          zh={zh}
                          definitionOnly
                        />
                      </>
                    ) : (
                      <Field>
                        <FieldTitle>
                          {zh ? "字段规则 JSON" : "Field rules JSON"}
                        </FieldTitle>
                        <FieldDescription>
                          {zh
                            ? "仅填字段规则，不填配置值"
                            : "Field rules only, without configuration values."}
                        </FieldDescription>
                        <CodeEditor
                          zh={zh}
                          name={zh ? "字段规则 JSON" : "Field rules JSON"}
                          format="json"
                          text={schema}
                          onChange={setSchema}
                          readOnly={busy}
                        />
                      </Field>
                    )}
                  </>
                )}
              </FieldGroup>
            ) : (
              <FieldGroup className="gap-4">
                <Field>
                  <FieldLabel htmlFor="cluster">
                    {zh ? "授权集群" : "Cluster"}
                  </FieldLabel>
                  <Select
                    required
                    value={cluster}
                    onValueChange={setCluster}
                    disabled={!!task.cluster}
                  >
                    <SelectTrigger
                      className="w-full data-[size=default]:h-auto"
                      id="cluster"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {available.map((c) => (
                          <SelectItem
                            key={c.scope.cluster}
                            value={c.scope.cluster}
                            textValue={scopePath(c)}
                            aria-label={scopePath(c)}
                          >
                            <ScopeSummary target={c} zh={zh} />
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
                <GrantFields
                  key={login + "/" + cluster}
                  zh={zh}
                  templates={directory.templates}
                  granted={grant?.capabilities}
                />
              </FieldGroup>
            )}
          </FieldGroup>
          {failed && (
            <Alert variant="destructive">
              <AlertDescription>
                {zh
                  ? "操作失败，请检查项目或集群是否重名、字段规则和登录有效期"
                  : "Check account, field rules and privileges."}
              </AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              type="button"
              disabled={busy}
              onClick={close}
            >
              {zh ? "取消" : "Cancel"}
            </Button>
            <Button
              type="submit"
              disabled={
                busy ||
                !login ||
                (advanced && !templates.length && !schema.trim())
              }
            >
              {zh ? "确认" : "Confirm"}
            </Button>
          </DialogFooter>
        </form>
        {confirmation}
      </DialogContent>
    </Dialog>
  );
}

function effectivePermissions(requested: string[]) {
  const effective = new Set(requested);
  if (effective.has("rollback")) effective.add("publish");
  if (requested.some((c) => c !== "audit")) effective.add("read");
  return effective;
}
export function GrantFields({
  zh,
  granted,
  batch = false,
  templates = [],
  roleEditor = false,
}: {
  zh: boolean;
  granted?: string[];
  batch?: boolean;
  templates?: DirectoryData["templates"];
  roleEditor?: boolean;
}) {
  const [requested, setRequested] = useState(granted ?? []);
  const effective = effectivePermissions(requested);
  const presets = [
    {
      id: "developer",
      name: zh ? "开发人员" : "Developer",
      capabilities: ["read", "publish"],
    },
    {
      id: "publisher",
      name: zh ? "发布人员" : "Publisher",
      capabilities: ["read", "publish", "rollback"],
    },
    {
      id: "operator",
      name: zh ? "运维人员" : "Operations",
      capabilities: ["read", "issue"],
    },
    {
      id: "reviewer",
      name: zh ? "审核人员" : "Reviewer",
      capabilities: ["read", "activate"],
    },
    {
      id: "auditor",
      name: zh ? "审计人员" : "Auditor",
      capabilities: ["audit"],
    },
    { id: "viewer", name: zh ? "访客" : "Viewer", capabilities: ["read"] },
    ...templates,
  ];
  const [preset, setPreset] = useState("custom");
  return (
    <>
      <Field>
        <FieldLabel htmlFor="role-select">
          {zh ? "角色模板" : "Role template"}
        </FieldLabel>
        <Select
          value={preset}
          onValueChange={(id) => {
            setPreset(id);
            const selected = presets.find((x) => x.id === id);
            if (selected) setRequested(selected.capabilities);
          }}
        >
          <SelectTrigger id="role-select">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="custom">
                {zh ? "自定义权限" : "Custom permissions"}
              </SelectItem>
              {presets.map((r) => (
                <SelectItem key={r.id} value={r.id}>
                  {r.name}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </Field>
      {!roleEditor && (
        <Field>
          <FieldLabel htmlFor="hours">
            {zh ? "有效小时" : "Valid hours"}
          </FieldLabel>
          <Input
            id="hours"
            type="number"
            name="hours"
            min="1"
            max="720"
            defaultValue={24}
            required
          />
        </Field>
      )}
      <FieldSet>
        <FieldLegend>{zh ? "权限" : "Permissions"}</FieldLegend>
        <FieldDescription>
          {roleEditor
            ? zh
              ? "模板仅用于填充权限，更新模板不会修改已有授权。"
              : "Templates fill permissions without changing existing grants."
            : batch
              ? zh
                ? "将替换所选范围内的全部原授权及到期时间，须至少选择一项权限。"
                : "Replace all grants and expirations in the selection. Choose at least one permission."
              : zh
                ? "有效期为 1 至 720 小时。保存会替换现有权限及到期时间，全部留空将撤销授权。"
                : "Saving replaces access on this cluster. Leave all unchecked to revoke access."}
        </FieldDescription>
        <FieldDescription>
          {zh
            ? "系统会勾选所需权限。取消读取会同时取消依赖它的权限，取消发布会同时取消恢复。"
            : "Required permissions are selected automatically. Clearing read or publish also clears dependent permissions."}
        </FieldDescription>
        <FieldGroup className="grid grid-cols-2 gap-2">
          {capabilities.map(([cap, cn, en]) => (
            <FieldLabel key={cap} htmlFor={cap}>
              <Field orientation="horizontal" className="gap-2 p-2.5">
                <Checkbox
                  id={cap}
                  name="cap"
                  value={cap}
                  checked={effective.has(cap)}
                  onCheckedChange={(value) => {
                    setPreset("custom");
                    if (value === true) setRequested([...requested, cap]);
                    else
                      setRequested(
                        requested.filter(
                          (c) =>
                            c !== cap &&
                            !(cap === "read" && c !== "audit") &&
                            !(cap === "publish" && c === "rollback"),
                        ),
                      );
                  }}
                />
                <span className="flex min-w-0 flex-col gap-0.5 wrap-anywhere">
                  {zh ? cn : en}
                  <code className="text-xs text-muted-foreground">{cap}</code>
                  {effective.has(cap) && !requested.includes(cap) && (
                    <span>{zh ? "自动包含" : "Included"}</span>
                  )}
                </span>
              </Field>
            </FieldLabel>
          ))}
        </FieldGroup>
      </FieldSet>
    </>
  );
}
