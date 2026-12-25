import { useState } from "react";
import { ApiError } from "@/shared/api";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldDescription,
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
import { Spinner } from "@/shared/ui/spinner";
import { useWrite } from "./protected-writes";
import { VerificationCancelled } from "./password-dialog";

export type Host = {
  agent?: boolean;
  bound?: boolean;
  online?: boolean;
  id: string;
  revision: string;
  name: string;
  address: string;
  profile: string;
};

export function hostError(error: unknown, zh: boolean) {
  const code = error instanceof ApiError ? error.code : "";
  const messages: Record<string, [string, string]> = {
    docker_duplicate: [
      "服务器名称或地址已存在。",
      "Server name or address already exists.",
    ],
    docker_profile: [
      "证书档案缺失或无效，请检查服务端证书文件。",
      "Check the certificate files on the Meridian server.",
    ],
    docker_unavailable: [
      "连接失败，请核对内网地址、证书及 Docker API 权限。",
      "Check the endpoint, certificates and Docker API access.",
    ],
    conflict: [
      "服务器已变更或正在执行操作，请刷新后重试。",
      "Server changed or busy. Refresh and retry.",
    ],
    invalid: [
      "请检查名称、内网 IPv4 地址、端口和证书档案。",
      "Check the name, private IPv4 address, port and profile.",
    ],
  };
  return (
    messages[code]?.[zh ? 0 : 1] ??
    (zh ? "请求失败，请刷新后重试。" : "Request failed. Refresh and retry.")
  );
}

export function DockerHostDialog({
  host,
  profiles,
  zh,
  deployment,
  close,
  saved,
}: {
  host: Host | null;
  profiles: string[];
  zh: boolean;
  deployment: string;
  close: () => void;
  saved: (id: string) => Promise<void>;
}) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const write = useWrite();
  const [busy, setBusy] = useState<"save" | "test">();
  const [message, setMessage] = useState<{ error: boolean; text: string }>();
  const [ip, port] = host?.address.split(":") ?? ["", "2376"];
  const [profile, setProfile] = useState(
    host?.profile ?? profiles[0] ?? "default",
  );
  const options = profiles.includes(profile)
    ? profiles
    : [profile, ...profiles];
  async function submit(form: HTMLFormElement, test: boolean) {
    if (busy || !form.reportValidity()) return;
    const data = new FormData(form);
    const item = {
      name: String(data.get("name")).trim(),
      address: String(data.get("ip")).trim() + ":" + data.get("port"),
      profile,
    };
    setBusy(test ? "test" : "save");
    setMessage(undefined);
    try {
      const body = { deployment, item };
      if (test) {
        const { count } = await write<{ count: number }>("config/dockerhost", {
          ...body,
          op: "test",
        });
        setMessage({
          error: false,
          text: t(
            "连接成功，受管容器 " + count + " 个。",
            "Connected. Managed containers: " + count,
          ),
        });
      } else {
        const { id } = await write<{ id: string }>("config/dockerhost", {
          ...body,
          ...(host
            ? { op: "update", host: host.id, revision: host.revision }
            : { op: "create" }),
        });
        await saved(id);
      }
    } catch (e) {
      if (!(e instanceof VerificationCancelled))
        setMessage({ error: true, text: hostError(e, zh) });
    } finally {
      setBusy(undefined);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-lg"
        showCloseButton={!busy}
      >
        <DialogHeader>
          <DialogTitle>
            {host
              ? t("编辑服务器", "Edit server")
              : t("添加服务器", "Add server")}
          </DialogTitle>
          <DialogDescription>
            {t(
              "使用双向 TLS 连接 Docker。测试连接不会保存修改。",
              "Connect to Docker over mTLS. Testing does not save changes.",
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-5"
          onInput={() => setMessage(undefined)}
          onSubmit={(e) => {
            e.preventDefault();
            void submit(e.currentTarget, false);
          }}
        >
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="host-name">
                {t("服务器名称", "Server name")}
              </FieldLabel>
              <Input
                id="host-name"
                name="name"
                required
                maxLength={64}
                defaultValue={host?.name}
                disabled={!!busy}
                placeholder="node-a"
              />
            </Field>
            <div className="grid grid-cols-[1fr_6rem] gap-3">
              <Field>
                <FieldLabel htmlFor="host-ip">
                  {t("内网 IPv4 地址", "Private IPv4")}
                </FieldLabel>
                <Input
                  id="host-ip"
                  name="ip"
                  required
                  maxLength={15}
                  defaultValue={ip}
                  placeholder="10.0.1.11"
                  disabled={!!busy}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="host-port">{t("端口", "Port")}</FieldLabel>
                <Input
                  id="host-port"
                  name="port"
                  type="number"
                  min={1}
                  max={65535}
                  required
                  defaultValue={port}
                  disabled={!!busy}
                />
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor="host-profile">
                {t("证书档案", "Certificate profile")}
              </FieldLabel>
              <Select
                disabled={!!busy}
                value={profile}
                onValueChange={(v) => {
                  setProfile(v);
                  setMessage(undefined);
                }}
              >
                <SelectTrigger id="host-profile">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {options.map((p) => (
                      <SelectItem key={p} value={p}>
                        {p}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <FieldDescription>
                {profiles.includes(profile)
                  ? t(
                      "档案可供多台服务器使用，私钥保留在 Meridian 服务端。",
                      "Servers may share a profile. Private keys stay on the server.",
                    )
                  : t(
                      "此档案尚未就绪。可先保存服务器，待服务端配置证书后再连接。",
                      "This profile is missing. Save now and connect once certificates are installed.",
                    )}
              </FieldDescription>
            </Field>
          </FieldGroup>
          {message && (
            <Alert variant={message.error ? "destructive" : "default"}>
              <AlertDescription>{message.text}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button
              type="button"
              className="sm:mr-auto"
              variant="outline"
              disabled={!!busy}
              onClick={(e) => void submit(e.currentTarget.form!, true)}
            >
              {busy === "test" && <Spinner data-icon="inline-start" />}
              {t("测试连接", "Test connection")}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={!!busy}
              onClick={close}
            >
              {t("取消", "Cancel")}
            </Button>
            <Button type="submit" disabled={!!busy}>
              {busy === "save" && <Spinner data-icon="inline-start" />}
              {t("保存", "Save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
