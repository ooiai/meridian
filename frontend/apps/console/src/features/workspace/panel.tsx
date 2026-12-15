import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, RotateCw } from "lucide-react";
import {
  api,
  type Page,
  type Preview,
  type Fields,
  type Target,
} from "../../shared/api";
import { labels } from "./messages";
import { tabs } from "./navigation";
import type { Props } from "./workspace";
type Edit = {
  changes?: Fields;
  reason: string;
  expected_release_id: string | null;
  cluster_id: string;
  request_id: string;
  rollback_of?: string;
};
export function Panel({
  target,
  csrf,
  tab,
  lang,
  scopeKey,
  dirty,
}: Props & {
  target: Target;
  csrf: string;
  lang: "zh" | "en";
  scopeKey: string;
  dirty: (v: boolean) => void;
}) {
  const t = labels[lang],
    cache = useQueryClient();
  const [before, cursor] = useState<string[]>([]);
  const cid = target.scope.cluster;
  const [changes, edit] = useState<Fields>({});
  const [filter, filterBy] = useState("");
  const [reason, explain] = useState("");
  const [message, error] = useState("");
  const [busy, setBusy] = useState(false);
  const [candidate, preview] = useState<{ data: Edit; result: Preview }>();
  const [drain, setDrain] = useState(false);
  const [base, baseline] = useState<string | null | undefined>(undefined);
  const access = target.capabilities.includes(
    tab === "audit" ? "audit" : "read",
  );
  const data = useQuery({
    queryKey: ["config", scopeKey, tab, before.at(-1)],
    enabled: access,
    queryFn: ({ signal }) =>
      api<Page>(
        "config/" + tab,
        { cluster_id: cid, before: before.at(-1) },
        csrf,
        signal,
      ),
    refetchInterval: tab === "instances" ? 5000 : false,
  });
  const page = data.data;
  function reset() {
    edit({});
    preview(undefined);
    explain("");
    dirty(false);
    baseline(undefined);
    setDrain(false);
  }
  async function act(op: string, payload: unknown) {
    setBusy(true);
    error("");
    try {
      const res = await api<Preview>("config/" + op, payload, csrf);
      if (op === "preview") {
        preview({ data: payload as Edit, result: res });
        dirty(true);
      } else {
        reset();
        await cache.invalidateQueries({ queryKey: ["config", scopeKey] });
      }
    } catch (e) {
      error(e instanceof Error && e.message === "409" ? t.conflict : t.failure);
    } finally {
      setBusy(false);
    }
  }
  if (!access || data.isError) return <p role="alert">{t.failure}</p>;
  if (!page) return <p>{t.loading}…</p>;
  const title = tabs.find((x) => x[0] === tab)!;
  const canWrite = target.capabilities.includes("publish") && !page.pending;
  const req = {
    cluster_id: cid,
    expected_release_id: base === undefined ? page.current : base,
  };
  const rows = (page.items ?? []).filter(
    (row) =>
      !filter ||
      JSON.stringify(row).toLowerCase().includes(filter.toLowerCase()),
  );
  const columns = Object.keys(rows[0] ?? {}).filter((k) => k !== "supported");
  const current = page.values ?? {};
  const prepare = (rollback_of?: string) =>
    act("preview", {
      ...req,
      request_id: crypto.randomUUID(),
      reason: rollback_of ? "Rollback " + rollback_of : reason,
      ...(rollback_of ? { rollback_of } : { changes }),
    });
  return (
    <section>
      <div className="title">
        <h1>{title[lang === "zh" ? 1 : 2]}</h1>
        <button
          title="Refresh"
          onClick={() => {
            if (base === undefined || confirm(t.abandon)) {
              reset();
              void data.refetch();
            }
          }}
        >
          <RotateCw size={17} />
        </button>
      </div>
      <div className="facts">
        <div>
          {t.current}{" "}
          <b>
            {page.version ? "v" + page.version : "#" + (page.current ?? "—")}
          </b>
        </div>
        <div>
          {t.schema} <b>v{page.contract.version}</b>
        </div>
        <div>
          {t.pending} <b>{page.pending ?? "—"}</b>
        </div>
      </div>
      {message && <p role="alert">{message}</p>}
      {page.pending && target.capabilities.includes("activate") && (
        <div className="card">
          <label>
            <input
              type="checkbox"
              checked={drain}
              onChange={(e) => setDrain(e.target.checked)}
            />
            {t.drain}
          </label>
          <div className="actions">
            {["cancel", "activate"].map((op, i) => (
              <button
                key={op}
                disabled={busy || (!drain && i === 1)}
                onClick={() =>
                  act(op, {
                    ...req,
                    request_id: crypto.randomUUID(),
                    pending_id: page.pending,
                    drained: drain,
                  })
                }
              >
                {i ? t.activate : t.discard}
              </button>
            ))}
          </div>
        </div>
      )}
      {tab === "schema" ? (
        <article className="card table">
          <p>{page.contract.digest}</p>
          <table>
            <thead>
              <tr>
                {(lang === "zh"
                  ? ["字段", "类型", "必填", "可编辑", "策略"]
                  : ["Field", "Type", "Required", "Editable", "Mode"]
                ).map((text) => (
                  <th key={text}>{text}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {Object.entries(page.rules ?? {}).flatMap(([set, def]) =>
                Object.entries(def.fields).map(([name, f]) => (
                  <tr key={set + "." + name}>
                    <td>
                      {set}.{name}
                    </td>
                    <td>
                      {f.kind}
                      {f.nullable ? "?" : ""}
                    </td>
                    <td>{def.required && !f.optional ? "✓" : "—"}</td>
                    <td>{f.editable ? "✓" : "—"}</td>
                    <td>{f.mode}</td>
                  </tr>
                )),
              )}
            </tbody>
          </table>
        </article>
      ) : tab === "current" ? (
        <>
          {Object.keys(current).length === 0 && (
            <div className="card">{t.noFields}</div>
          )}
          {Object.entries(current).map(([set, fields]) => (
            <article key={set} className="card">
              <h2>{set}</h2>
              {Object.entries(fields).map(([name, value]) => {
                const v = changes[set]?.[name] ?? value;
                return (
                  <label className="field" key={name}>
                    <span>{name}</span>
                    <input
                      disabled={!canWrite || !!candidate}
                      type={
                        typeof value === "boolean"
                          ? "checkbox"
                          : typeof value === "number"
                            ? "number"
                            : "text"
                      }
                      checked={typeof v === "boolean" ? v : undefined}
                      value={String(v ?? "")}
                      onChange={(e) => {
                        if (base === undefined) baseline(page.current);
                        dirty(true);
                        edit({
                          ...changes,
                          [set]: {
                            ...changes[set],
                            [name]:
                              typeof value === "boolean"
                                ? e.target.checked
                                : typeof value === "number"
                                  ? Number(e.target.value)
                                  : e.target.value,
                          },
                        });
                      }}
                    />
                  </label>
                );
              })}
            </article>
          ))}
          {canWrite && (
            <div className="actions">
              <input
                placeholder={t.reason}
                value={reason}
                disabled={!!candidate}
                maxLength={240}
                onChange={(e) => explain(e.target.value)}
              />
              <button
                className="primary"
                disabled={
                  !reason.trim() ||
                  busy ||
                  !Object.keys(changes).length ||
                  !!candidate
                }
                onClick={() => prepare()}
              >
                {t.preview}
                <ArrowRight size={16} />
              </button>
            </div>
          )}
        </>
      ) : (
        <article className="card table">
          <input
            placeholder={lang === "zh" ? "筛选当前页" : "Filter page"}
            value={filter}
            onChange={(e) => filterBy(e.target.value)}
          />
          {rows.length ? (
            <table>
              <thead>
                <tr>
                  {columns.map((k) => (
                    <th key={k}>{k}</th>
                  ))}
                  {(tab === "history" || tab === "clients") && <th />}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, i) => (
                  <tr key={i}>
                    {columns.map((k) => (
                      <td key={k}>
                        {typeof row[k] === "object"
                          ? JSON.stringify(row[k])
                          : String(row[k])}
                      </td>
                    ))}
                    {tab === "clients" && (
                      <td>
                        {!row.revoked &&
                          target.capabilities.includes("issue") && (
                            <button
                              disabled={busy}
                              onClick={() => {
                                if (
                                  confirm(
                                    (lang === "zh"
                                      ? "撤销机器凭据？"
                                      : "Revoke credential? ") +
                                      target.project +
                                      " / " +
                                      row.instance +
                                      " / " +
                                      row.key,
                                  )
                                )
                                  void act("revoke", {
                                    op: "revoke",
                                    cluster_id: cid,
                                    instance: row.instance,
                                    public_id: row.key,
                                  });
                              }}
                            >
                              {lang === "zh" ? "撤销" : "Revoke"}
                            </button>
                          )}
                      </td>
                    )}
                    {tab === "history" && (
                      <td>
                        {row.event === "activated" &&
                          row.id !== page.current &&
                          canWrite &&
                          target.capabilities.includes("rollback") && (
                            <button
                              disabled={busy || !!page.pending}
                              onClick={() => prepare(String(row.id))}
                            >
                              {t.restore}
                            </button>
                          )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : page.items === null ? (
            t.unavailable
          ) : (
            t.empty
          )}
          {(tab === "history" || tab === "audit") && (
            <div className="actions">
              <button
                disabled={!before.length}
                onClick={() => cursor(before.slice(0, -1))}
              >
                {t.prev}
              </button>
              <button
                disabled={(page.items?.length ?? 0) < 50}
                onClick={() =>
                  cursor([...before, String(page.items?.at(-1)?.id)])
                }
              >
                {t.next}
              </button>
            </div>
          )}
        </article>
      )}
      {candidate && (
        <div className="backdrop">
          <article className="card dialog" role="dialog" aria-modal="true">
            <h2>
              {t.preview} · {candidate.result.mode}
            </h2>
            <p>
              {[
                target.project,
                target.environment,
                target.application,
                target.cluster,
              ].join(" / ")}
            </p>
            <p>
              #{candidate.data.expected_release_id ?? "—"} ·{" "}
              {candidate.data.reason}
            </p>
            {candidate.data.rollback_of && (
              <strong>
                {lang === "zh"
                  ? "受保护字段沿用当前值"
                  : "Protected fields keep current values"}
              </strong>
            )}
            {candidate.result.paths.map((path) => {
              const [set, k] = path.split(".");
              return (
                <div className="diff" key={path}>
                  {path}
                  <del>{JSON.stringify(candidate.result.before[set]?.[k])}</del>
                  <ins>{JSON.stringify(candidate.result.after[set]?.[k])}</ins>
                </div>
              );
            })}
            {message && <p role="alert">{message}</p>}
            <div className="actions">
              <button disabled={busy} onClick={() => preview(undefined)}>
                {t.cancel}
              </button>
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  act("publish", {
                    ...candidate.data,
                    preview_token: candidate.result.preview_token,
                  })
                }
              >
                {t.publish}
              </button>
            </div>
          </article>
        </div>
      )}
    </section>
  );
}
