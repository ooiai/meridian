import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type Target } from "@/shared/api";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
import { Input } from "@/shared/ui/input";
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldDescription,
  FieldError,
} from "@/shared/ui/field";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/shared/ui/dialog";
import {
  Select,
  SelectGroup,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import {
  Item,
  ItemGroup,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/shared/ui/item";
import { Spinner } from "@/shared/ui/spinner";
import { failureText } from "./messages";

type Comparison = {
  release: string;
  version: string;
  current: string | null;
  items: {
    path: string;
    before: unknown;
    after: unknown;
    missing: boolean;
    new: boolean;
    mismatch: boolean;
  }[];
};
export function EnvironmentSync({
  sources,
  target,
  zh,
  admin,
  csrf,
  deployment,
  scopeKey,
  current,
  disabled,
  preview,
}: {
  sources: Target[];
  target: Target;
  zh: boolean;
  admin: boolean;
  csrf: string;
  deployment: string;
  scopeKey: string;
  current: string | null;
  disabled: boolean;
  preview: (data: object) => void;
}) {
  const [open, setOpen] = useState(false),
    [id, setId] = useState(""),
    [paths, select] = useState<string[]>([]);
  const t = (cn: string, en: string) => (zh ? cn : en);
  const options = sources.filter(
    (s) =>
      s.scope.project === target.scope.project &&
      s.scope.application === target.scope.application &&
      s.scope.environment !== target.scope.environment &&
      s.capabilities.includes("read"),
  );
  const source = options.find((s) => s.scope.cluster === id);
  const managed = target.capabilities.includes("import");
  const sync = { source: source?.scope, target: target.scope, deployment };
  const query = useQuery({
    queryKey: [
      "config",
      scopeKey,
      "sync",
      source?.scope,
      source?.epoch,
      current,
    ],
    enabled: open && !!source,
    refetchOnWindowFocus: false,
    queryFn: ({ signal }) =>
      api<Comparison>(
        "config/sync",
        { cluster_id: target.scope.cluster, sync },
        csrf,
        signal,
      ),
  });
  const data = query.data;
  const label = t("跨环境同步", "Sync environments");
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        select([]);
        setId("");
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" disabled={disabled}>
          {label}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>
            {t(
              "仅比较同项目、同应用下可编辑的普通字段。保留目标独有字段，排除受管值、密钥和私密列。",
              "Only editable fields in this project and app. Target-only fields stay intact. Managed values, secrets and private columns are excluded.",
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (
              !data ||
              query.isFetching ||
              !source ||
              !paths.length ||
              data.current !== current
            )
              return;
            const reason = String(
              new FormData(e.currentTarget).get("reason") ?? "",
            ).trim();
            if (!reason) return;
            setOpen(false);
            preview({
              sync: { ...sync, release: data.release, paths },
              cluster_id: target.scope.cluster,
              managed,
              expected_release_id: current,
              request_id: crypto.randomUUID(),
              reason,
            });
          }}
        >
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="sync-source">
                {t("来源环境与集群", "Source environment and cluster")}
              </FieldLabel>
              <Select
                value={id}
                onValueChange={(value) => {
                  setId(value);
                  select([]);
                }}
                disabled={!options.length}
              >
                <SelectTrigger id="sync-source">
                  <SelectValue
                    placeholder={
                      options.length
                        ? t("选择来源", "Choose a source")
                        : t(
                            "没有可读取的其他环境",
                            "No other readable environments",
                          )
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {options.map((s) => (
                      <SelectItem key={s.scope.cluster} value={s.scope.cluster}>
                        {s.environment} / {s.cluster}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <FieldDescription>
                {t("目标", "Target")} ·{" "}
                {[
                  target.project,
                  target.environment,
                  target.application,
                  target.cluster,
                ].join(" / ")}{" "}
                {target.production && (
                  <Badge variant="destructive">{t("生产", "Production")}</Badge>
                )}
              </FieldDescription>
            </Field>
            {source &&
              (query.isFetching ? (
                <Spinner />
              ) : query.isError ? (
                <FieldError>
                  {failureText(
                    query.error,
                    zh,
                    t(
                      "无法比较，请确认来源已发布。",
                      "Check that the source has a release.",
                    ),
                  )}
                </FieldError>
              ) : (
                data && (
                  <>
                    <FieldDescription>
                      {t("来源版本", "Source version")} v{data.version} ·{" "}
                      {data.items.length
                        ? t("目标值 → 来源值", "Target → source")
                        : t("没有可同步的差异", "No changes to sync")}
                    </FieldDescription>
                    {data.current !== current && (
                      <FieldError>
                        {t(
                          "目标版本已变化，请刷新。",
                          "Target changed. Refresh first.",
                        )}
                      </FieldError>
                    )}
                    <ItemGroup className="gap-2">
                      {data.items.map((item) => {
                        const blocked =
                          item.mismatch || (item.new && (!managed || !admin));
                        return (
                          <Item variant="outline" key={item.path}>
                            <Checkbox
                              id={"sync-" + item.path}
                              checked={paths.includes(item.path)}
                              disabled={blocked}
                              onCheckedChange={(v) =>
                                select(
                                  v === true
                                    ? [...paths, item.path]
                                    : paths.filter((x) => x !== item.path),
                                )
                              }
                            />
                            <ItemContent className="min-w-0">
                              <ItemTitle>
                                <FieldLabel htmlFor={"sync-" + item.path}>
                                  {item.path}
                                </FieldLabel>
                                {item.mismatch ? (
                                  <Badge variant="destructive">
                                    {t("类型不同", "Type mismatch")}
                                  </Badge>
                                ) : (
                                  item.new && (
                                    <Badge variant="secondary">
                                      {blocked
                                        ? t(
                                            "需管理员及导入权限",
                                            "Admin and import required",
                                          )
                                        : t("新增字段", "New field")}
                                    </Badge>
                                  )
                                )}
                              </ItemTitle>
                              <ItemDescription className="line-clamp-none wrap-anywhere">
                                {item.missing
                                  ? "—"
                                  : JSON.stringify(item.before)}{" "}
                                → {JSON.stringify(item.after)}
                              </ItemDescription>
                            </ItemContent>
                          </Item>
                        );
                      })}
                    </ItemGroup>
                    <Field>
                      <FieldLabel htmlFor="sync-reason">
                        {t("同步原因", "Sync reason")}
                      </FieldLabel>
                      <Input
                        id="sync-reason"
                        name="reason"
                        maxLength={240}
                        required
                      />
                    </Field>
                  </>
                )
              ))}
            <DialogFooter>
              <Button
                disabled={
                  !paths.length ||
                  !source ||
                  !data ||
                  data.current !== current ||
                  query.isFetching ||
                  query.isError
                }
              >
                {t("预览同步", "Preview sync")} · {paths.length}
              </Button>
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}
