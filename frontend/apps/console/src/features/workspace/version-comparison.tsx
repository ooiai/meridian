import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRightLeft } from "lucide-react";
import { api, type StructureChange } from "@/shared/api";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogContent,
} from "@/shared/ui/dialog";
import { Empty, EmptyTitle } from "@/shared/ui/empty";
import { FieldGroup, Field, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { Spinner } from "@/shared/ui/spinner";
import { ConfigDiff, type Change } from "./config-diff";

export function VersionComparison({
  pair,
  cluster,
  scopeKey,
  managed,
  csrf,
  zh,
  close,
}: {
  pair: [string, string];
  cluster: string;
  scopeKey: string;
  managed: boolean;
  csrf: string;
  zh: boolean;
  close: () => void;
}) {
  const [versions, show] = useState(pair);
  const [left, setLeft] = useState(pair[0]);
  const [right, setRight] = useState(pair[1]);
  const t = (cn: string, en: string) => (zh ? cn : en);
  const query = useQuery({
    queryKey: ["config", scopeKey, "compare", versions, managed],
    queryFn: ({ signal }) =>
      api<{ changes: Change[]; structure: StructureChange[] }>(
        "config/compare",
        {
          cluster_id: cluster,
          from_version: versions[0],
          to_version: versions[1],
          managed,
        },
        csrf,
        signal,
      ),
    enabled: versions[0] !== versions[1],
    retry: false,
    gcTime: 0,
  });
  const data = query.data;
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent className="config-dialog">
        <DialogHeader>
          <DialogTitle>{t("版本对比", "Compare releases")}</DialogTitle>
          <DialogDescription>
            {t(
              "输入当前集群的版本号，可跨页对比。受保护的值不会显示。",
              "Enter version numbers from this cluster, including other pages. Protected values stay hidden.",
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (left === versions[0] && right === versions[1])
              void query.refetch();
            else show([left, right]);
          }}
        >
          <FieldGroup className="grid grid-cols-[1fr_auto_1fr] items-end gap-3 sm:grid-cols-[1fr_auto_1fr_auto]">
            <Field>
              <FieldLabel htmlFor="from-version">
                {t("基准版本", "From version")}
              </FieldLabel>
              <Input
                id="from-version"
                value={left}
                required
                inputMode="numeric"
                pattern="[1-9][0-9]*"
                maxLength={19}
                onChange={(e) => setLeft(e.target.value)}
              />
            </Field>
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label={t("交换版本", "Swap versions")}
              onClick={() => {
                setLeft(right);
                setRight(left);
              }}
            >
              <ArrowRightLeft />
            </Button>
            <Field>
              <FieldLabel htmlFor="to-version">
                {t("目标版本", "To version")}
              </FieldLabel>
              <Input
                id="to-version"
                value={right}
                required
                inputMode="numeric"
                pattern="[1-9][0-9]*"
                maxLength={19}
                onChange={(e) => setRight(e.target.value)}
              />
            </Field>
            <Button
              className="col-span-full sm:col-span-1"
              type="submit"
              disabled={left === right || query.isFetching}
            >
              {t("对比", "Compare")}
            </Button>
          </FieldGroup>
        </form>
        {left === right && (
          <Alert>
            <AlertDescription>
              {t("请选择两个不同版本。", "Choose different versions.")}
            </AlertDescription>
          </Alert>
        )}
        {query.isFetching ? (
          <Spinner />
        ) : query.isError ? (
          <Alert variant="destructive">
            <AlertDescription>
              {t(
                "对比失败，请核对版本号后重试。",
                "Check version numbers and retry.",
              )}
            </AlertDescription>
          </Alert>
        ) : (
          data && (
            <>
              <div className="flex flex-wrap gap-2">
                <Badge>
                  v{versions[0]} → v{versions[1]}
                </Badge>
                <Badge variant="outline">
                  {t("值变更", "Value changes")} {data.changes.length}
                </Badge>
                <Badge variant="outline">
                  {t("结构变更", "Rule changes")} {data.structure.length}
                </Badge>
              </div>
              {data.changes.length || data.structure.length ? (
                <ConfigDiff
                  zh={zh}
                  labels={[`v${versions[0]}`, `v${versions[1]}`]}
                  changes={data.changes}
                  structure={data.structure}
                />
              ) : (
                <Empty>
                  <EmptyTitle>
                    {t("两个版本的配置和结构相同", "No differences")}
                  </EmptyTitle>
                </Empty>
              )}
            </>
          )
        )}
      </DialogContent>
    </Dialog>
  );
}
