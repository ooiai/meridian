import { ComposeServices } from "./compose-services";
import { CodeEditor } from "@/shared/code-editor";
import { FileCode2, Braces, FolderTree, LockKeyhole } from "lucide-react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/shared/ui/tabs";
import { ComposeMounts } from "./compose-mounts";
import { ComposeSecrets, type Changes } from "./compose-secrets";
import type { DirectoryRequest } from "./compose-directory";

export type Files = {
  files: { name: string; text: string }[];
  env: string;
  secrets?: string[];
  updated?: string[];
};
type Props = {
  zh: boolean;
  doc: Files;
  baseline?: Files;
  labels?: [string, string];
  changes: Changes;
  publicKey?: string;
  disabled: boolean;
  directory: DirectoryRequest;
  onChange: (value: Files) => void;
  onSecrets: (value: Changes) => void;
};
export function ComposeFiles({
  zh,
  doc,
  baseline,
  labels,
  changes,
  publicKey,
  disabled,
  directory,
  onChange,
  onSecrets,
}: Props) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const files = [...doc.files, { name: ".env", text: doc.env }].map((f) => {
    const env = f.name === ".env";
    const before =
      (env
        ? baseline?.env
        : baseline?.files.find((x) => x.name === f.name)?.text) ?? "";
    return {
      ...f,
      env,
      before,
      changed: f.text !== before,
      protected: !env && before.includes("# [Meridian: protected]"),
    };
  });
  function edit(name: string, text: string) {
    onChange(
      name === ".env"
        ? { ...doc, env: text }
        : {
            ...doc,
            files: doc.files.map((f) => (f.name === name ? { name, text } : f)),
          },
    );
  }
  const initial =
    (labels && files.find((f) => f.changed)?.name) || files[0].name;
  return (
    <Tabs
      key={labels ? "preview" : "edit"}
      defaultValue={initial}
      className="min-w-0 gap-3"
    >
      <TabsList className="compose-file-tabs">
        {files.map(({ name, env, changed }) => (
          <TabsTrigger key={name} value={name} aria-label={name}>
            {env ? <Braces /> : <FileCode2 />}
            <span className="truncate">{name}</span>
            {changed && (
              <span
                aria-hidden
                className="size-1.5 shrink-0 rounded-full bg-primary"
              />
            )}
          </TabsTrigger>
        ))}
        <TabsTrigger value="mounts">
          <FolderTree />
          {t("挂载目录", "Mounts")}
        </TabsTrigger>
        <TabsTrigger value="secrets">
          <LockKeyhole />
          {t("敏感变量", "Secrets")}
          {!!Object.keys(changes).length && (
            <span aria-hidden className="size-1.5 rounded-full bg-primary" />
          )}
        </TabsTrigger>
      </TabsList>
      {files.map((f) => (
        <TabsContent key={f.name} value={f.name} className="min-w-0">
          {!labels && (f.env || f.protected) && (
            <p className="mb-2 text-muted-foreground">
              {f.env
                ? t(
                    "每行一个 NAME=value，密码和令牌请使用「敏感变量」。",
                    "One NAME=value per line. Use Secrets for passwords and tokens.",
                  )
                : t(
                    "YAML 含受保护的内嵌值，仅允许调整挂载。",
                    "Inline secrets protected. Only mounts can change in YAML.",
                  )}
            </p>
          )}
          {!labels && !f.env && !f.protected && (
            <div className="mb-2">
              <ComposeServices
                text={f.text}
                zh={zh}
                disabled={disabled}
                edit={(text) => edit(f.name, text)}
              />
            </div>
          )}
          <CodeEditor
            zh={zh}
            name={f.name}
            format={f.env ? "env" : "yaml"}
            hint={
              f.env
                ? "MODE=production"
                : "services:\n  web:\n    image: nginx:alpine"
            }
            text={f.text}
            original={labels ? f.before : undefined}
            labels={labels}
            readOnly={disabled || !!labels || f.protected}
            onChange={(text) => edit(f.name, text)}
          />
        </TabsContent>
      ))}
      <TabsContent value="mounts" className="flex min-w-0 flex-col gap-4">
        <p className="text-muted-foreground">
          {t(
            "更换或移除挂载不会迁移或删除数据。可选择已有目录，或输入绝对路径。",
            "Changing mounts never moves or deletes data. Browse the server or enter an absolute path.",
          )}
        </p>
        {doc.files.map((file) => (
          <ComposeMounts
            key={file.name}
            file={file}
            zh={zh}
            directory={directory}
            disabled={disabled || !!labels || !publicKey}
            onChange={(f) => edit(f.name, f.text)}
          />
        ))}
      </TabsContent>
      <TabsContent value="secrets">
        <ComposeSecrets
          zh={zh}
          names={baseline?.secrets ?? []}
          changes={changes}
          publicKey={publicKey}
          disabled={disabled || !!labels}
          onChange={onSecrets}
        />
      </TabsContent>
    </Tabs>
  );
}
