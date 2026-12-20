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
import { useConfirmation } from "./confirmation";
import { useState, type FormEvent } from "react";
import { api, type Session, type Target } from "../../shared/api";

const capabilities = [
  "read",
  "publish",
  "rollback",
  "activate",
  "audit",
  "issue",
  "import",
];
export function Administration({
  session,
  target,
  close,
  done,
  zh,
}: {
  session: Session;
  target?: Target;
  close: () => void;
  done: () => Promise<void>;
  zh: boolean;
}) {
  const [create, mode] = useState(true);
  const [busy, pending] = useState(false);
  const [failed, error] = useState(false);
  const { confirmAction, confirmation } = useConfirmation(zh);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const login = String(data.get("login"));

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
            schema: JSON.parse(String(data.get("schema"))),
          }
        : {
            op: "grant",
            login,
            project: target?.project,
            cluster_id: target?.scope.cluster,
            capabilities: data.getAll("cap"),
            hours: Number(data.get("hours")),
          };
      confirmAction(
        create
          ? zh
            ? "创建集群并指定负责人？"
            : "Create cluster and assign owner?"
          : zh
            ? "替换该成员在当前集群的全部权限？未勾选任何项将撤销全部权限。"
            : "Replace grants for this cluster? Empty selection revokes all access.",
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
              </FieldGroup>
            </TabsContent>
            <TabsContent value="grant">
              <FieldGroup>
                <FieldDescription className="wrap-anywhere">
                  {[
                    target?.project,
                    target?.environment,
                    target?.application,
                    target?.cluster,
                  ].join(" / ")}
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
                  <FieldGroup className="grid grid-cols-2 sm:grid-cols-3">
                    {capabilities.map((cap) => (
                      <Field key={cap} orientation="horizontal">
                        <Checkbox id={cap} name="cap" value={cap} />
                        <FieldLabel htmlFor={cap}>{cap}</FieldLabel>
                      </Field>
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
