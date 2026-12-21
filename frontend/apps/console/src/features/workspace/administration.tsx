import { Boxes, UsersRound } from "lucide-react";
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
  FieldLegend,
  FieldSet,
} from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { Textarea } from "@/shared/ui/textarea";
import { FieldEditor, fieldEdit } from "./field-editor";
import { useConfirmation } from "./confirmation";
import { useState, type FormEvent } from "react";
import { api, type Session, type Target } from "../../shared/api";

const firstField = { kind: "field", group: "+" } as const;
const blank = { values: {}, rules: {} };
const capabilities = [
  ["read", "读取配置", "Read configuration"],
  ["publish", "发布配置", "Publish"],
  ["rollback", "恢复版本", "Restore releases"],
  ["activate", "激活候选", "Activate candidates"],
  ["audit", "查看审计", "View audit log"],
  ["issue", "管理机器凭据", "Manage credentials"],
  ["import", "导入配置", "Import configuration"],
] as const;

export function Administration({
  initial,
  session,
  target,
  close,
  done,
  zh,
}: {
  initial: "create" | "grant";
  session: Session;
  target?: Target;
  close: () => void;
  done: () => Promise<void>;
  zh: boolean;
}) {
  const [create, mode] = useState(initial === "create");
  const [advanced, setAdvanced] = useState(false);
  const [busy, pending] = useState(false);
  const [failed, error] = useState(false);
  const { confirmAction, confirmation } = useConfirmation(zh);
  const scope =
    target &&
    [
      target.project,
      target.environment,
      target.application,
      target.cluster,
    ].join(" / ");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const login = String(data.get("login"));
    const grants = data.getAll("cap");
    const selected = capabilities
      .filter(([code]) => grants.includes(code))
      .map((cap) => cap[zh ? 1 : 2])
      .join(zh ? "、" : ", ");

    error(false);
    try {
      const payload = create
        ? {
            op: "create",
            login,
            project: data.get("project"),
            application: data.get("application"),
            cluster: data.get("cluster"),
            environment: data.get("environment"),
            production: data.has("production"),
            version: data.get("version"),
            schema: advanced
              ? JSON.parse(String(data.get("schema")))
              : fieldEdit(blank, firstField, data).structure!.rules,
          }
        : {
            op: "grant",
            login,
            project: target?.project,
            cluster_id: target?.scope.cluster,
            capabilities: grants,
            hours: Number(data.get("hours")),
          };
      confirmAction(
        create
          ? zh
            ? "创建集群并指定负责人？"
            : "Create cluster and assign owner?"
          : [
              scope,
              selected
                ? zh
                  ? `将 ${login} 的权限替换为${selected}，有效期 ${payload.hours} 小时？`
                  : `Replace access for ${login} with ${selected} for ${payload.hours} hours?`
                : zh
                  ? `撤销 ${login} 在此集群的全部权限？`
                  : `Revoke all access for ${login} on this cluster?`,
            ].join("\n"),
        async () => {
          pending(true);
          try {
            await api("config/provision", payload, session.csrf);
            await done();
          } catch {
            error(true);
          } finally {
            pending(false);
          }
        },
      );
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
        className="max-h-[90dvh] overflow-y-auto sm:max-w-lg"
        aria-describedby={undefined}
        showCloseButton={false}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{zh ? "项目与授权" : "Projects & grants"}</DialogTitle>
        </DialogHeader>
        <form className="flex flex-col gap-4" onSubmit={submit}>
          <Tabs
            value={create ? "create" : "grant"}
            onValueChange={(value) => mode(value === "create")}
            className="gap-4"
          >
            <TabsList className="w-full">
              <TabsTrigger value="create" disabled={busy}>
                <Boxes />
                {zh ? "创建集群" : "Create cluster"}
              </TabsTrigger>
              <TabsTrigger value="grant" disabled={!target || busy}>
                <UsersRound />
                {zh ? "成员授权" : "Member grants"}
              </TabsTrigger>
            </TabsList>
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
              <Input
                id="member"
                name="login"
                required
                pattern="[a-z][a-z0-9\-]{0,62}"
              />
            </Field>
            <TabsContent value="create">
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
                          required
                          pattern="[a-z][a-z0-9\-]{0,62}"
                        />
                      </Field>
                    ),
                  )}
                </FieldGroup>
                <Field orientation="horizontal">
                  <Checkbox name="production" id="production" />
                  <FieldLabel htmlFor="production">
                    {zh ? "生产环境" : "Production"}
                  </FieldLabel>
                </Field>
                <Field>
                  <FieldLabel htmlFor="version">
                    {zh ? "契约版本" : "Contract version"}
                  </FieldLabel>
                  <Input
                    id="version"
                    name="version"
                    type="number"
                    min="1"
                    defaultValue="1"
                    required
                  />
                </Field>
                <Tabs
                  value={advanced ? "json" : "visual"}
                  onValueChange={(value) => setAdvanced(value === "json")}
                >
                  <TabsList className="w-full">
                    <TabsTrigger value="visual">
                      {zh ? "首个字段" : "First field"}
                    </TabsTrigger>
                    <TabsTrigger value="json">
                      {zh ? "契约 JSON" : "Contract JSON"}
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
                {!advanced ? (
                  <>
                    <FieldDescription>
                      {zh
                        ? "创建后在运行配置中填写初始值，也可以导入文件添加更多字段。"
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
                    <FieldLabel htmlFor="schema">
                      {zh ? "契约 JSON" : "Contract JSON"}
                    </FieldLabel>
                    <FieldDescription>
                      {zh
                        ? "仅填字段规则，不填配置值"
                        : "Field rules only, without configuration values."}
                    </FieldDescription>
                    <Textarea
                      id="schema"
                      className="min-h-32"
                      rows={6}
                      name="schema"
                      required
                    />
                  </Field>
                )}
              </FieldGroup>
            </TabsContent>
            <TabsContent value="grant">
              <FieldGroup>
                <FieldDescription className="wrap-anywhere">
                  {scope}
                </FieldDescription>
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
                <FieldSet>
                  <FieldLegend>{zh ? "权限" : "Permissions"}</FieldLegend>
                  <FieldDescription>
                    {zh
                      ? "保存将替换该成员在此集群的权限。全部留空会撤销授权。"
                      : "Saving replaces access on this cluster. Leave all unchecked to revoke access."}
                  </FieldDescription>
                  <FieldGroup className="grid grid-cols-2 gap-2">
                    {capabilities.map(([cap, cn, en]) => (
                      <FieldLabel key={cap} htmlFor={cap}>
                        <Field orientation="horizontal" className="gap-2 p-2.5">
                          <Checkbox id={cap} name="cap" value={cap} />
                          <span className="flex min-w-0 flex-col gap-0.5 wrap-anywhere">
                            {zh ? cn : en}
                            <code className="text-xs text-muted-foreground">
                              {cap}
                            </code>
                          </span>
                        </Field>
                      </FieldLabel>
                    ))}
                  </FieldGroup>
                </FieldSet>
              </FieldGroup>
            </TabsContent>
          </Tabs>
          {failed && (
            <Alert variant="destructive">
              <AlertDescription>
                {zh
                  ? "操作失败，请检查账号、契约与权限"
                  : "Check account, contract and privileges."}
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
            <Button type="submit" disabled={busy}>
              {zh ? "确认" : "Confirm"}
            </Button>
          </DialogFooter>
        </form>
        {confirmation}
      </DialogContent>
    </Dialog>
  );
}
