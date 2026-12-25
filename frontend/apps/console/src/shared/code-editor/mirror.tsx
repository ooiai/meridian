import { useCallback, useEffect, useRef, useState } from "react";
import { EditorState, type Text } from "@codemirror/state";
import {
  EditorView,
  highlightActiveLine,
  keymap,
  lineNumbers,
  placeholder,
} from "@codemirror/view";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  HighlightStyle,
  StreamLanguage,
  syntaxHighlighting,
} from "@codemirror/language";
import { openSearchPanel, searchKeymap } from "@codemirror/search";
import { json, jsonParseLinter } from "@codemirror/lang-json";
import { yaml } from "@codemirror/lang-yaml";
import { linter, lintGutter } from "@codemirror/lint";
import {
  MergeView,
  getChunks,
  getOriginalDoc,
  unifiedMergeView,
} from "@codemirror/merge";
import { tags } from "@lezer/highlight";
import { parseDocument } from "yaml";
import {
  Search,
  ChevronUp,
  ChevronDown,
  Columns2,
  Rows2,
  Maximize2,
  Minimize2,
} from "lucide-react";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/shared/ui/dialog";
import type { CodeProps } from "./index";
import "./mirror.css";

const lintJson = jsonParseLinter();
const dotenv = StreamLanguage.define({
  token(s) {
    if (s.eatSpace()) return null;
    if (s.match(/^#.*/)) return "comment";
    if (s.match(/^[\w.-]+(?=\s*=)/)) return "propertyName";
    if (s.eat("=")) return "operator";
    s.skipToEnd();
    return "string";
  },
});
const colors = syntaxHighlighting(
  HighlightStyle.define([
    {
      tag: [tags.propertyName, tags.definition(tags.propertyName)],
      color: "#194bb6",
    },
    { tag: [tags.string, tags.literal], color: "#11664b" },
    { tag: [tags.bool, tags.number, tags.keyword], color: "#8a40b1" },
    { tag: tags.comment, color: "#64748b", fontStyle: "italic" },
  ]),
);
const collapseUnchanged = { margin: 3, minSize: 8 };
function lines(doc: Text, from: number, to: number) {
  if (from >= to || from > doc.length || !doc.length) return 0;
  return (
    doc.lineAt(Math.min(to - 1, doc.length)).number -
    doc.lineAt(from).number +
    1
  );
}
export default function Mirror({
  zh,
  name,
  text,
  readOnly: locked,
  format,
  hint,
  original,
  labels,
  onChange,
}: CodeProps) {
  const readOnly = !!locked || !onChange || original !== undefined;
  const t = (cn: string, en: string) => (zh ? cn : en);
  const [full, setFull] = useState(false);
  const mobile = useIsMobile();
  const [unified, setUnified] = useState(false);
  const diff = original !== undefined;
  const comparison = diff ? text : undefined;
  const split = diff && !mobile && !unified;
  // Keep the editor, selection and undo history when moving into the dialog.
  const [root] = useState(() => document.createElement("div"));
  const view = useRef<EditorView | null>(null);
  const mount = useCallback(
    (parent: HTMLDivElement | null) => {
      if (parent) {
        parent.appendChild(root);
        view.current?.requestMeasure();
      }
    },
    [root],
  );
  const [stats, setStats] = useState({ added: 0, removed: 0, count: 0 });
  const latest = useRef({ text, onChange });
  const [left, right] = labels ?? ["", name];
  useEffect(() => {
    latest.current = { text, onChange };
    const editor = view.current;
    if (
      !diff &&
      editor &&
      editor.state.doc.toString() !== text.replace(/\r\n?/g, "\n")
    ) {
      editor.dispatch({
        changes: { from: 0, to: editor.state.doc.length, insert: text },
      });
    }
  }, [text, onChange, diff]);
  useEffect(() => {
    const env = format === "env";
    const common = (label: string) => [
      env ? dotenv : format === "json" ? json() : yaml(),
      colors,
      lineNumbers(),
      EditorView.lineWrapping,
      EditorState.tabSize.of(2),
      EditorState.readOnly.of(readOnly),
      EditorView.editable.of(!readOnly),
      EditorView.contentAttributes.of({
        "aria-label": label,
        "aria-multiline": "true",
        "aria-readonly": String(readOnly),
        role: "textbox",
        tabindex: "0",
        autocapitalize: "off",
        autocomplete: "off",
        spellcheck: "false",
      }),
      EditorState.phrases.of(
        zh
          ? {
              "$ unchanged lines": "展开 $ 行未变内容",
              "$ more lines": "展开其余 $ 行",
              Find: "查找",
              Replace: "替换",
              replace: "替换",
              "replace all": "全部替换",
              "Go to line": "跳转到行",
              go: "跳转",
              "Fold line": "折叠此行",
              "Unfold line": "展开此行",
              "folded code": "已折叠的代码",
              unfold: "展开",
              "Folded lines": "已折叠行",
              "Unfolded lines": "已展开行",
              "current match": "当前匹配项",
              "on line": "所在行",
              "replaced match on line $": "已替换第 $ 行的匹配项",
              "replaced $ matches": "已替换 $ 处匹配项",
              Diagnostics: "诊断",
              "No diagnostics": "未发现问题",
              next: "下一个",
              previous: "上一个",
              all: "全部",
              "match case": "区分大小写",
              "by word": "全词",
              regexp: "正则",
              close: "关闭",
            }
          : {},
      ),
      keymap.of(searchKeymap),
    ];
    const doc = comparison ?? latest.current.text;
    let merge: MergeView | undefined;
    let editor: EditorView;
    if (original !== undefined) {
      if (split) {
        merge = new MergeView({
          parent: root,
          collapseUnchanged,
          a: { doc: original, extensions: common(left + " " + name) },
          b: { doc, extensions: common(right + " " + name) },
        });
        editor = merge.b;
      } else {
        editor = new EditorView({
          parent: root,
          doc,
          extensions: [
            common(right + " " + name),
            unifiedMergeView({
              original,
              mergeControls: false,
              collapseUnchanged,
            }),
          ],
        });
      }
      const before = merge?.a.state.doc ?? getOriginalDoc(editor.state);
      const chunks = getChunks(editor.state)!.chunks;
      let added = 0,
        removed = 0;
      for (const c of chunks) {
        removed += lines(before, c.fromA, c.toA);
        added += lines(editor.state.doc, c.fromB, c.toB);
      }
      setStats({ added, removed, count: chunks.length });
    } else {
      editor = new EditorView({
        parent: root,
        doc,
        extensions: [
          common(name),
          foldGutter(),
          bracketMatching(),
          highlightActiveLine(),
          history(),
          keymap.of([
            ...defaultKeymap,
            ...historyKeymap,
            ...foldKeymap,
            indentWithTab,
          ]),
          hint ? placeholder(hint) : [],
          env || readOnly
            ? []
            : [
                lintGutter(),
                format === "json"
                  ? linter((view) => {
                      const errors = lintJson(view);
                      if (!zh) return errors;
                      return errors.map((error) => ({
                        ...error,
                        message: "JSON 格式无效，请检查引号、逗号和括号。",
                      }));
                    })
                  : linter(({ state }) =>
                      parseDocument(state.doc.toString(), {
                        prettyErrors: false,
                      }).errors.map(({ pos: [from, to], code }) => ({
                        from: Math.min(from, state.doc.length),
                        to: Math.min(to, state.doc.length),
                        severity: "error",
                        message:
                          (zh ? "请检查 YAML 语法" : "Check YAML syntax") +
                          " · " +
                          code,
                      })),
                    ),
              ],
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !readOnly) {
              const value = update.state.doc.toString();
              if (value !== latest.current.text.replace(/\r\n?/g, "\n"))
                latest.current.onChange?.(value);
            }
          }),
        ],
      });
    }
    view.current = editor;
    return () => {
      view.current = null;
      if (merge) merge.destroy();
      else editor.destroy();
    };
  }, [
    root,
    split,
    zh,
    name,
    readOnly,
    original,
    left,
    right,
    format,
    hint,
    comparison,
  ]);
  function jump(step: number) {
    const editor = view.current!;
    const chunks = getChunks(editor.state)!.chunks;
    const pos = editor.state.selection.main.head;
    const index =
      step > 0
        ? chunks.findIndex((c) => c.fromB > pos)
        : chunks.findLastIndex((c) => c.fromB < pos);
    const chunk =
      chunks[index < 0 ? (step > 0 ? 0 : chunks.length - 1) : index];
    const anchor = Math.min(editor.state.doc.length, chunk.fromB);
    editor.dispatch({
      selection: { anchor },
      effects: EditorView.scrollIntoView(anchor, { y: "center" }),
    });
  }
  const toggle = split
    ? t("单栏对比", "Unified view")
    : t("双栏对比", "Split view");
  const expand = full
    ? t("退出全屏", "Exit fullscreen")
    : t("全屏", "Fullscreen");
  const search = t("查找", "Find");
  const body = (
    <div
      className="code-editor"
      data-full={full}
      data-diff={diff}
      data-format={format}
    >
      <div className="flex flex-wrap items-center gap-1 border-b bg-muted/50 px-2 py-1 text-xs text-muted-foreground">
        <span
          className="mr-auto flex min-w-0 items-center gap-2 px-1 font-mono"
          aria-live="polite"
        >
          {diff ? (
            stats.count ? (
              <>
                <b className="text-[var(--code-added)]">+{stats.added}</b>
                <b className="text-destructive">−{stats.removed}</b>
                <span>
                  {stats.count} {t("个变更块", "hunks")}
                </span>
              </>
            ) : (
              t("可见内容未变化", "Visible content unchanged")
            )
          ) : (
            <>
              {format.toUpperCase()} · {text.split("\n").length}{" "}
              {t("行", "lines")} {readOnly && t("只读", "Read only")}
            </>
          )}
        </span>
        {!diff && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            title={search}
            aria-label={search}
            onClick={() => view.current && openSearchPanel(view.current)}
          >
            <Search />
          </Button>
        )}
        {diff && stats.count > 0 && (
          <>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("上一处变更", "Previous change")}
              onClick={() => jump(-1)}
            >
              <ChevronUp />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("下一处变更", "Next change")}
              onClick={() => jump(1)}
            >
              <ChevronDown />
            </Button>
          </>
        )}
        {diff && !mobile && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setUnified(!unified)}
          >
            {split ? <Rows2 /> : <Columns2 />}
            {toggle}
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={expand}
          title={expand}
          onClick={() => setFull(!full)}
        >
          {full ? <Minimize2 /> : <Maximize2 />}
        </Button>
      </div>
      {diff && (
        <div
          className={`grid grid-cols-2 border-b text-xs font-medium ${split ? "" : "text-center"}`}
        >
          <div className="border-r bg-[var(--code-deletion)] px-3 py-2 text-destructive">
            − {left}
          </div>
          <div className="bg-[var(--code-addition)] px-3 py-2 text-[var(--code-added)]">
            + {right}
          </div>
        </div>
      )}
      <div
        ref={mount}
        className="code-viewport"
        onChange={(event) => event.stopPropagation()}
        data-short={
          diff &&
          !full &&
          text.split("\n").length + original.split("\n").length <= 6
        }
      />
    </div>
  );
  return full ? (
    <Dialog open onOpenChange={setFull}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="code-fullscreen h-dvh max-w-full rounded-none p-0 sm:max-w-full"
      >
        <DialogTitle className="sr-only">{name}</DialogTitle>
        {body}
      </DialogContent>
    </Dialog>
  ) : (
    body
  );
}
