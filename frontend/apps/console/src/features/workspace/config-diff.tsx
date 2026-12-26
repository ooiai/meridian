import { useState } from "react";
import { stringify } from "yaml";
import { LockKeyhole } from "lucide-react";
import type { Preview, Secrets, StructureChange } from "@/shared/api";
import { CodeEditor } from "@/shared/code-editor";
import { Badge } from "@/shared/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";

export type Change = {
  path: string;
  before?: unknown;
  after?: unknown;
  redacted?: boolean;
  destination?: { before?: string; after?: string };
};

export function previewChanges(result: Preview, current?: Secrets): Change[] {
  const changes: Change[] = [];
  for (const path of result.paths) {
    const [group, key] = path.split(".");
    if (!key) continue;
    const secret = result.secrets?.[group]?.[key];
    if (secret) {
      // Only the server's credential-free destination may be shown for a URL.
      const before = current?.[group]?.[key]?.destination;
      const after = secret.destination;
      changes.push({
        path,
        redacted: true,
        destination: before || after ? { before, after } : undefined,
      });
      continue;
    }
    const before = result.before[group]?.[key];
    const after = result.after[group]?.[key];
    if (JSON.stringify(before) !== JSON.stringify(after))
      changes.push({ path, before, after });
  }
  return changes;
}

export function ConfigDiff({
  changes,
  currentSecrets,
  nextSecrets,
  structure = [],
  labels,
  zh,
}: {
  changes: Change[];
  currentSecrets?: Secrets;
  nextSecrets?: Secrets;
  structure?: StructureChange[];
  labels: [string, string];
  zh: boolean;
}) {
  const [format, setFormat] = useState<"yaml" | "json">("yaml");
  const [rules, setRules] = useState(false);
  const hidden = changes.filter((change) => change.redacted);
  const values = changes.filter((change) => !change.redacted);
  // Only server-projected rows are safe for the diff. Form drafts may contain secrets.
  for (const { path } of hidden) {
    const [group, key] = path.split(".");
    const before = currentSecrets?.[group]?.[key]?.rows;
    const after = nextSecrets?.[group]?.[key]?.rows;
    if (before && after && JSON.stringify(before) !== JSON.stringify(after)) {
      values.push({ path, before, after });
    }
  }
  const showRules = structure.length > 0 && (rules || !values.length);
  const name = showRules
    ? zh
      ? "字段规则"
      : "Field rules"
    : zh
      ? "配置值"
      : "Values";
  function document(side: "before" | "after") {
    // Null denotes a missing rule, but is a valid configuration value.
    const entries = (showRules ? structure : values)
      .filter(
        (row) => row[side] !== undefined && (!showRules || row[side] !== null),
      )
      .map((row) => [row.path, row[side]]);
    if (!entries.length) return "";
    const data = Object.fromEntries(entries);
    return format === "json"
      ? JSON.stringify(data, null, 2)
      : stringify(data, { lineWidth: 0 }).replace(/\n$/, "");
  }
  return (
    <div className="flex min-w-0 flex-col gap-2" data-config-diff="">
      {hidden.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <LockKeyhole aria-hidden size={15} />
          {zh
            ? "受保护字段已变更，内容已脱敏"
            : "Protected fields changed. Values hidden."}
          {hidden.map(({ path, destination }) => (
            <Badge
              variant="outline"
              key={path}
              className="max-w-full whitespace-normal wrap-anywhere"
            >
              {path}
              {destination && (
                <code>
                  {[destination.before, destination.after]
                    .filter(Boolean)
                    .join(" → ")}
                </code>
              )}
            </Badge>
          ))}
        </div>
      )}
      {(values.length > 0 || structure.length > 0) && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            {values.length && structure.length ? (
              <Tabs
                value={showRules ? "rules" : "values"}
                onValueChange={(v) => setRules(v === "rules")}
              >
                <TabsList>
                  <TabsTrigger value="values">
                    {zh ? "配置值" : "Values"} · {values.length}
                  </TabsTrigger>
                  <TabsTrigger value="rules">
                    {zh ? "字段规则" : "Rules"} · {structure.length}
                  </TabsTrigger>
                </TabsList>
              </Tabs>
            ) : (
              <Badge variant="outline">
                {name} · {showRules ? structure.length : values.length}
              </Badge>
            )}
            <Tabs
              value={format}
              onValueChange={(v) => setFormat(v as typeof format)}
            >
              <TabsList>
                <TabsTrigger value="yaml">YAML</TabsTrigger>
                <TabsTrigger value="json">JSON</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
          <CodeEditor
            zh={zh}
            name={name}
            format={format}
            labels={labels}
            original={document("before")}
            text={document("after")}
            readOnly
          />
        </>
      )}
    </div>
  );
}
