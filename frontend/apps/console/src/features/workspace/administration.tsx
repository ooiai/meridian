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
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const login = String(data.get("login"));
    pending(true);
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
      if (
        !confirm(
          create
            ? zh
              ? "创建集群并指定负责人？"
              : "Create cluster and assign owner?"
            : zh
              ? "替换该成员在当前集群的全部权限？未勾选任何项将撤销全部权限。"
              : "Replace grants for this cluster? Empty selection revokes all access.",
        )
      )
        return;
      await api("config/provision", payload, session.csrf);
      await done();
    } catch {
      error(true);
    } finally {
      pending(false);
    }
  }
  return (
    <div className="backdrop">
      <form
        role="dialog"
        aria-modal="true"
        className="card dialog setup"
        onSubmit={submit}
      >
        <div className="actions">
          <button
            type="button"
            className={create ? "primary" : ""}
            onClick={() => mode(true)}
          >
            {zh ? "创建集群" : "Create cluster"}
          </button>
          <button
            type="button"
            disabled={!target}
            className={create ? "" : "primary"}
            onClick={() => mode(false)}
          >
            {zh ? "成员授权" : "Member grants"}
          </button>
        </div>
        <label>
          {create
            ? zh
              ? "初始负责人"
              : "Initial owner"
            : zh
              ? "成员账号"
              : "Account"}
          <input name="login" required pattern="[a-z][a-z0-9\-]{0,62}" />
        </label>
        {create ? (
          <>
            {["project", "environment", "application", "cluster"].map(
              (name, i) => (
                <label key={name}>
                  {zh ? ["项目", "环境", "应用", "集群"][i] : name}
                  <input name={name} required pattern="[a-z][a-z0-9\-]{0,62}" />
                </label>
              ),
            )}
            <label>
              <input type="checkbox" name="production" />
              {zh ? "生产环境" : "Production"}
            </label>
            <label>
              {zh ? "契约版本" : "Contract version"}
              <input
                name="version"
                type="number"
                min="1"
                defaultValue="1"
                required
              />
            </label>
            <label>
              {zh
                ? "契约 JSON，仅填字段规则，不填配置值"
                : "Contract JSON, field rules only"}
              <textarea rows={6} name="schema" required />
            </label>
          </>
        ) : (
          <>
            <p>
              {[
                target?.project,
                target?.environment,
                target?.application,
                target?.cluster,
              ].join(" / ")}
            </p>
            <label>
              {zh ? "有效小时" : "Valid hours"}
              <input
                type="number"
                name="hours"
                min="1"
                max="720"
                defaultValue={24}
                required
              />
            </label>
            <div>
              {capabilities.map((cap) => (
                <label key={cap}>
                  <input type="checkbox" name="cap" value={cap} />
                  {cap}{" "}
                </label>
              ))}
            </div>
          </>
        )}
        {failed && (
          <p role="alert">
            {zh
              ? "操作失败，请检查账号、契约与权限"
              : "Check account, contract and privileges."}
          </p>
        )}
        <div className="actions">
          <button type="button" disabled={busy} onClick={close}>
            {zh ? "取消" : "Cancel"}
          </button>
          <button className="primary" disabled={busy}>
            {zh ? "确认" : "Confirm"}
          </button>
        </div>
      </form>
    </div>
  );
}
