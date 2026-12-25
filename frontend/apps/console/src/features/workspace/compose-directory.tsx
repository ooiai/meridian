import { useState } from "react";
import {
  ArrowUp,
  Folder,
  FolderOpen,
  FolderPlus,
  RefreshCw,
  Search,
} from "lucide-react";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/shared/ui/dialog";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { Spinner } from "@/shared/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { VerificationCancelled } from "./password-dialog";

type Info = { mode: string; uid: number; gid: number };
type Page = {
  detail: "listed";
  path: string;
  info: Info;
  items: (Info & { name: string })[];
  selectable: boolean;
  more: boolean;
};
export type DirectoryRequest = (request: {
  path: string;
  search?: string;
  after?: string;
  create?: string;
}) => Promise<
  | Page
  | {
      detail:
        "created" | "mount" | "exists" | "invalid" | "drift" | "unavailable";
      path: string;
    }
>;
type Props = {
  zh: boolean;
  source: string;
  disabled: boolean;
  request: DirectoryRequest;
  select: (path: string) => void;
};

export function ComposeDirectory({
  zh,
  source,
  disabled,
  request,
  select,
}: Props) {
  const t = (a: string, b: string) => (zh ? a : b);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [page, setPage] = useState<Page>();
  const [path, setPath] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");
  const [leaf, setLeaf] = useState<string>();
  async function load(
    destination: string,
    search = "",
    after = "",
    create?: string,
  ) {
    setBusy(true);
    setError("");
    try {
      const result = await request({
        path: destination,
        search,
        after,
        create,
      });
      if (result.detail === "created") {
        setLeaf(undefined);
        await load(result.path);
      } else if (result.detail === "listed") {
        setPage({
          ...result,
          items:
            after && page ? [...page.items, ...result.items] : result.items,
        });
        setPath(result.path);
        setQuery(search);
        setFilter(search);
        setLeaf(undefined);
      } else {
        setError(
          result.detail === "exists"
            ? t(
                "目录已存在，请刷新后选择。",
                "Already exists. Refresh to select it.",
              )
            : t(
                "目录不可访问。请检查路径、权限和安全限制。",
                "Directory unavailable. Check path and permissions.",
              ),
        );
      }
    } catch (e) {
      if (!(e instanceof VerificationCancelled))
        setError(
          t(
            "未能确认操作结果，请刷新目录并检查 Agent。",
            "Result unknown. Refresh and check the agent.",
          ),
        );
    } finally {
      setBusy(false);
    }
  }
  const current = page?.path;
  const parent = current?.slice(0, current.lastIndexOf("/")) || "/";
  const shown = page?.items.filter((item) =>
    item.name.toLowerCase().includes(query.toLowerCase()),
  );
  const go = () => void load(path.trim().replace(/\/+$/, "") || "/");
  const locked = busy || disabled;
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v && !busy) setOpen(false);
      }}
    >
      <Button
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={() => {
          const start = source.startsWith("/") ? source : ".";
          setOpen(true);
          setPath(start);
          setPage(undefined);
          setLeaf(undefined);
          setQuery("");
          void load(start);
        }}
      >
        <FolderOpen data-icon="inline-start" />
        {t("浏览服务器", "Browse server")}
      </Button>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl"
        showCloseButton={!busy}
      >
        <DialogHeader>
          <DialogTitle>
            {t("选择服务器目录", "Choose server directory")}
          </DialogTitle>
          <DialogDescription>
            {t(
              "仅列出目录。权限为八进制，所有者和用户组显示 UID / GID。",
              "Directories only. Permissions are octal. Owner and group are UID / GID.",
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Button
            size="icon"
            variant="outline"
            aria-label={t("上一级", "Parent")}
            disabled={locked || !current || current === "/"}
            onClick={() => void load(parent)}
          >
            <ArrowUp />
          </Button>
          <Input
            className="min-w-0 flex-1 font-mono"
            disabled={locked}
            aria-label={t("服务器路径", "Server path")}
            value={path}
            onChange={(e) => setPath(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                go();
              }
            }}
          />
          <Button
            variant="outline"
            disabled={locked || !path.trim()}
            onClick={go}
          >
            {t("前往", "Go")}
          </Button>
          <Button
            size="icon"
            variant="outline"
            aria-label={t("刷新目录", "Refresh directory")}
            disabled={locked}
            onClick={() => void load(current || ".", query)}
          >
            <RefreshCw />
          </Button>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={locked}
            onClick={() => void load("/")}
          >
            {t("根目录", "Root")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={locked}
            onClick={() => void load(".")}
          >
            {t("项目目录", "Project")}
          </Button>
          <Input
            className="min-w-32 flex-1"
            type="search"
            placeholder={t("搜索当前目录", "Search this directory")}
            aria-label={t("搜索当前目录", "Search this directory")}
            value={query}
            disabled={locked || !current}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && current) {
                e.preventDefault();
                void load(current, query);
              }
            }}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={locked || !current}
            onClick={() => void load(current!, query)}
          >
            <Search data-icon="inline-start" />
            {t("搜索", "Search")}
          </Button>
        </div>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {busy && (
          <div role="status" className="flex items-center gap-2 text-sm">
            <Spinner />
            {t("正在访问服务器…", "Contacting server…")}
          </div>
        )}
        {page && (
          <>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="min-w-0 flex-1 break-all font-mono">
                {page.path}
              </span>
              <span className="text-muted-foreground">
                {page.info.mode} · {page.info.uid} / {page.info.gid}
              </span>
            </div>
            <div className="max-h-64 overflow-y-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("目录", "Directory")}</TableHead>
                    <TableHead>{t("权限", "Mode")}</TableHead>
                    <TableHead>UID / GID</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {!shown?.length && (
                    <TableRow>
                      <TableCell colSpan={3}>
                        {t("没有匹配的子目录", "No matching subdirectories")}
                      </TableCell>
                    </TableRow>
                  )}
                  {shown?.map((item) => (
                    <TableRow key={item.name}>
                      <TableCell>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={locked}
                          onClick={() =>
                            void load(
                              (page.path === "/" ? "" : page.path) +
                                "/" +
                                item.name,
                            )
                          }
                        >
                          <Folder data-icon="inline-start" />
                          {item.name}
                        </Button>
                      </TableCell>
                      <TableCell>{item.mode}</TableCell>
                      <TableCell>
                        {item.uid} / {item.gid}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {(page.more || filter !== query) && (
                <Button
                  variant="ghost"
                  disabled={locked}
                  onClick={() =>
                    void load(
                      page.path,
                      query,
                      filter === query ? page.items.at(-1)?.name : "",
                    )
                  }
                >
                  {filter === query
                    ? t("加载更多", "Load more")
                    : t("搜索当前目录全部条目", "Search all entries here")}
                </Button>
              )}
            </div>
            {leaf !== undefined && (
              <Field>
                <FieldLabel htmlFor="new-directory">
                  {t("新目录名", "New directory name")}
                </FieldLabel>
                <Input
                  id="new-directory"
                  disabled={locked}
                  value={leaf}
                  onChange={(e) => setLeaf(e.target.value)}
                />
                <p className="text-sm text-muted-foreground">
                  {t(
                    "确认后立即在当前目录创建，取消挂载不会删除目录。",
                    "Creates immediately. Cancelling a mount will not delete it.",
                  )}
                </p>
                <div className="flex justify-end gap-2">
                  <Button
                    variant="ghost"
                    disabled={locked}
                    onClick={() => setLeaf(undefined)}
                  >
                    {t("取消新建", "Cancel creation")}
                  </Button>
                  <Button
                    disabled={
                      locked ||
                      !leaf.trim() ||
                      leaf.startsWith(".") ||
                      leaf.includes("/")
                    }
                    onClick={() => void load(page.path, "", "", leaf.trim())}
                  >
                    {t("确认创建", "Create directory")}
                  </Button>
                </div>
              </Field>
            )}
          </>
        )}
        <DialogFooter>
          <Button
            variant="outline"
            className="mr-auto"
            disabled={
              locked ||
              !current ||
              current === "/" ||
              leaf !== undefined ||
              current !== path
            }
            onClick={() => setLeaf("")}
          >
            <FolderPlus data-icon="inline-start" />
            {t("新建目录", "New folder")}
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => setOpen(false)}
          >
            {t("取消", "Cancel")}
          </Button>
          <Button
            disabled={
              locked ||
              !page?.selectable ||
              current !== path ||
              leaf !== undefined
            }
            onClick={() => {
              select(page!.path);
              setOpen(false);
            }}
          >
            {t("选择此目录", "Select directory")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
