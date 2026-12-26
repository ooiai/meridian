import { expect, test, type Page } from "@playwright/test";
import { code, replaceCode } from "./code-editor";

test.use({ locale: "en-US" });

const origin =
  process.env.MERIDIAN_E2E_ORIGIN ?? "http://meridian.localhost:8608";
const target = {
  project: "demo",
  environment: "dev",
  application: "app",
  cluster: "default",
  epoch: "1",
  scope: { project: "1", environment: "1", application: "1", cluster: "1" },
  capabilities: ["read", "publish", "import"],
};
const rule = { kind: "string", mode: "hot", editable: true };
const values = { runtime: { region: "west", label: "old" } };
const current = {
  current: "2",
  version: "2",
  contract: { version: "1" },
  values,
  secrets: {
    runtime: {
      private: { configured: true, destination: "redis://old.example" },
    },
  },
  rules: { runtime: { fields: { region: rule, label: rule } } },
};
const long = "very-long-value-".repeat(15);

async function fits(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() =>
        [
          document.documentElement,
          ...document.querySelectorAll(
            '[role="dialog"], .code-editor,.cm-scroller',
          ),
        ].every((node) => node.scrollWidth <= node.clientWidth + 2),
      ),
    )
    .toBe(true);
}
test.beforeEach(async ({ page }) => {
  await page.route("**/apiv1/**", (r) => r.fulfill({ status: 404 }));
  await page.route("**/apiv1/config/draft", (r) => r.fulfill({ body: "null" }));
  await page.route("**/apiv1/auth/session", (r) =>
    r.fulfill({
      json: {
        admin: true,
        csrf: "",
        deployment: "local-test",
        login: "developer",
        items: [
          target,
          {
            ...target,
            environment: "test",
            scope: { ...target.scope, environment: "2", cluster: "2" },
          },
        ],
      },
    }),
  );
  await page.route("**/apiv1/config/current", (r) =>
    r.fulfill({ json: current }),
  );
});
for (const width of [1440, 390]) {
  test(
    "source, fullscreen and redacted release diff at " + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height: 850 });
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      const tab = (name: string) =>
        page.getByRole("tab", { name, exact: true });
      const editor = page.getByRole("textbox", { name: "配置文本" });
      const next = { runtime: { region: "east", label: long } };
      await page.route("**/apiv1/config/preview", (r) => {
        expect(r.request().postDataJSON().document).toEqual(next);
        return r.fulfill({
          json: {
            mode: "hot",
            paths: ["runtime.region", "runtime.label", "runtime.private"],
            before: values,
            after: next,
            secrets: {
              runtime: {
                private: {
                  configured: true,
                  destination: "redis://new.example",
                },
              },
            },
            structure: [
              {
                path: "runtime.region",
                before: rule,
                after: { ...rule, max: 80 },
              },
            ],
          },
        });
      });
      await page.goto(origin + "?tab=current");
      if (width < 768) await button("更多操作").click();
      await expect(button("导入配置")).toBeVisible();
      await fits(page);
      await tab("源码视图").click();
      await expect(editor).toHaveAttribute("contenteditable", "true");
      await expect.poll(() => code(editor)).toContain("west");
      await replaceCode(editor, '{"runtime":');
      await expect(page.locator(".cm-lint-marker-error").first()).toBeVisible();
      if (width === 1440) {
        await page.locator(".cm-lint-marker-error").first().hover();
        await expect(
          page.locator(".cm-diagnostic-error").first(),
        ).toContainText("JSON 格式无效");
      }
      await replaceCode(editor, JSON.stringify(next, null, 2));
      await button("全屏").click();
      await expect.poll(() => code(editor)).toContain(long);
      await editor.press("ControlOrMeta+End");
      await editor.press("Space");
      await expect.poll(() => code(editor)).toMatch(/} $/);
      await button("退出全屏").click();
      await editor.press("ControlOrMeta+z");
      await expect.poll(() => code(editor)).toBe(JSON.stringify(next, null, 2));
      await tab("YML").click();
      await expect.poll(() => code(editor)).toContain("region: east");
      await fits(page);
      await page.getByLabel("变更原因").fill("code editor test");
      await button("预览变更").click();
      const diff = page.locator("[data-config-diff]");
      await expect(diff).toContainText("内容已脱敏");
      await expect(diff).toContainText(
        "redis://old.example → redis://new.example",
      );
      await expect(diff.locator(".cm-content").first()).toHaveAttribute(
        "aria-readonly",
        "true",
      );
      await expect(diff.locator(".code-editor")).not.toContainText(
        "runtime.private",
      );
      if (width >= 768) {
        await expect(diff.locator(".cm-merge-a")).toContainText("west");
        await expect(diff.locator(".cm-merge-b")).toContainText("east");
        await button("单栏对比").click();
      } else await expect(button("双栏对比")).toHaveCount(0);
      await expect(diff.locator(".cm-deletedChunk").first()).toContainText(
        "west",
      );
      await button("下一处变更").click();
      await fits(page);
      await diff.getByRole("tab", { name: /字段规则/ }).click();
      await diff.getByRole("tab", { name: "JSON" }).click();
      await expect(diff.locator(".cm-content")).toContainText('"max": 80');
      await button("取消").click();
      await expect.poll(() => code(editor)).toContain(long);
    },
  );
}
test("form preview uses the server diff for both URL and password fields", async ({
  page,
}) => {
  const url = { kind: "string", mode: "coordinated", access: "secret" };
  const secrets = {
    cache: { url: { configured: true }, other: { configured: true } },
  };
  const before = "redis://old.example:6379/8";
  const after = "redis://new.example:6379/9";
  await page.route("**/apiv1/config/current", (r) =>
    r.fulfill({
      json: {
        ...current,
        values: {},
        secrets,
        form_values: { cache: { url: before } },
        rules: {
          cache: {
            fields: {
              url: { ...url, format: "redis_plaintext" },
              other: { ...url, format: "redis" },
            },
          },
        },
      },
    }),
  );
  const replacement = "redis://next.example";
  await page.route("**/apiv1/config/preview", (r) => {
    expect(r.request().postDataJSON()).toMatchObject({
      form: true,
      scope: target.scope,
      deployment: "local-test",
      changes: { cache: { url: after, other: replacement } },
    });
    return r.fulfill({
      json: {
        mode: url.mode,
        paths: ["cache.url", "cache.other"],
        changes: [
          { path: "cache.url", kind: "changed", before, after },
          {
            path: "cache.other",
            kind: "changed",
            before: "redis://previous.example",
            after: replacement,
          },
        ],
        before: {},
        after: {},
        secrets,
      },
    });
  });
  await page.goto(origin + "?tab=current");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("全部展开").click();
  await page.getByLabel("url", { exact: true }).fill(after);
  await page.getByLabel("other", { exact: true }).fill(replacement);
  await page.getByLabel("变更原因").fill("URL diff");
  await button("预览变更").click();
  const diff = page.locator("[data-config-diff]");
  await expect(diff.locator(".cm-merge-a")).toContainText(before);
  await expect(diff.locator(".cm-merge-b")).toContainText(after);
  await expect(diff.locator(".cm-merge-a")).toContainText(
    "redis://previous.example",
  );
  await expect(diff.locator(".cm-merge-b")).toContainText(replacement);
  await expect(diff).not.toContainText("内容已脱敏");
});

test("history comparison distinguishes null, additions and removals without private values", async ({
  page,
}) => {
  await page.route("**/apiv1/config/history", (r) =>
    r.fulfill({
      json: {
        ...current,
        items: ["2", "1"].map((id) => ({
          id,
          version: id,
          contract: "1",
          event: "activated",
          reason: "test",
          mode: "hot",
        })),
      },
    }),
  );
  await page.route("**/apiv1/config/compare", (r) =>
    r.fulfill({
      json: {
        changes: [
          { path: "runtime.title", kind: "added", after: null },
          { path: "runtime.old", kind: "removed", before: "one" },
          {
            path: "runtime.hidden",
            redacted: true,
            kind: "changed",
            before: "masked-before",
            after: "masked-after",
          },
        ],
        structure: [],
      },
    }),
  );
  await page.goto(origin + "?tab=history");
  await page.getByRole("button", { name: "版本对比" }).first().click();
  const diff = page.locator("[data-config-diff]");
  await expect(diff.locator(".cm-merge-a")).toContainText("runtime.old: one");
  await expect(diff.locator(".cm-merge-b")).toContainText(
    "runtime.title: null",
  );
  await expect(diff).not.toContainText("masked-");
  await page.setViewportSize({ width: 360, height: 780 });
  await expect(diff.locator(".cm-deletedChunk")).toContainText("runtime.old");
  await fits(page);
});

test("sync compares target to source and keeps field selection separate", async ({
  page,
}) => {
  await page.route("**/apiv1/config/sync", (r) =>
    r.fulfill({
      json: {
        release: "9",
        version: "4",
        current: "2",
        items: [
          { path: "runtime.region", before: "west", after: "east" },
          { path: "runtime.label", before: "old", after: 12, mismatch: true },
        ],
      },
    }),
  );
  await page.goto(origin + "?tab=current");
  await page.getByRole("button", { name: "跨环境同步" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox").click();
  await page.getByRole("option", { name: "test / default" }).click();
  await expect(dialog.locator(".cm-merge-a")).toContainText(
    "runtime.region: west",
  );
  await expect(dialog.locator(".cm-merge-b")).toContainText(
    "runtime.region: east",
  );
  await expect(
    dialog.getByRole("checkbox", { name: "runtime.label" }),
  ).toBeDisabled();
  await dialog.getByRole("checkbox", { name: "runtime.region" }).check();
  await page.setViewportSize({ width: 390, height: 780 });
  await expect(dialog.locator(".cm-deletedChunk")).toContainText("west");
  await expect(
    dialog.getByRole("button", { name: "预览同步 · 1" }),
  ).toBeEnabled();
  await fits(page);
});

test("file picker and editor controls follow the console language in English Chrome", async ({
  page,
}) => {
  await page.goto(origin + "?tab=current");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  await button("导入配置").click();
  await expect(dialog.locator('input[type="file"]')).toBeHidden();
  await expect(dialog.getByText("未选择文件")).toBeVisible();
  const pick = async (region: string) => {
    const chooser = page.waitForEvent("filechooser");
    await button("选择文件").click();
    const picker = await chooser;
    await picker.setFiles({
      name: "settings.yml",
      mimeType: "text/yaml",
      buffer: Buffer.from("runtime:\n  region: " + region),
    });
  };
  const editor = dialog.getByRole("textbox", { name: "配置文本" });
  await pick("east");
  await expect(dialog.getByText("settings.yml")).toBeVisible();
  await expect.poll(() => code(editor)).toContain("region: east");
  await pick("west");
  await expect.poll(() => code(editor)).toContain("region: west");
  await expect(dialog.getByTitle("折叠此行").first()).toBeAttached();
  await button("查找").click();
  await expect(button("全部替换")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  const fileName = "配置".repeat(34) + ".json";
  await dialog.getByText("选择或拖入配置文件").evaluate((el, name) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(['{"runtime":{"region":"south"}}'], name));
    el.dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer }));
  }, fileName);
  await expect(dialog.getByText(fileName)).toBeVisible();
  await expect.poll(() => code(editor)).toContain("south");
  await fits(page);
  await button("取消").click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await button("EN").click();
  await button("Import configuration").click();
  await expect(button("Choose file")).toBeVisible();
  await expect(dialog.getByText("No file selected")).toBeVisible();
});

test("record drafts survive reload and compare changed private columns in both diffs", async ({
  page,
}) => {
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const rows = [
    { id: "one", origins: ["https://old.test"] },
    { id: "two", origins: [] },
  ];
  const changed = [{ ...rows[0], origins: ["https://new.test"] }, rows[1]];
  const projection = (rows: typeof changed) => ({
    app: { clients: { configured: true, rows } },
  });
  const clients = {
    kind: "array",
    mode: "coordinated",
    format: "records",
    access: "secret",
    identity: "id",
    columns: ["id", "origins"],
    private: ["token"],
    lists: ["origins"],
    revealable: true,
  };
  const path = "app.clients";
  const secret = crypto.randomUUID();
  const changes = {
    app: { clients: [changed[0], { ...rows[1], token: secret }] },
  };
  const previous = crypto.randomUUID();
  const comparison = [
    {
      path,
      kind: "changed",
      before: [rows[0], { ...rows[1], token: previous }],
      after: changes.app.clients,
    },
  ];
  const reason = "record edits";
  let published = false;
  let draft: { changes: typeof changes; reason: string } | null = null;
  await page.route("**/apiv1/config/current", (route) =>
    route.fulfill({
      json: {
        ...current,
        secrets: projection(rows),
        rules: { app: { fields: { clients } } },
        pending: published ? "3" : null,
        proposed: published
          ? {
              version: "3",
              time: new Date().toISOString(),
              mode: clients.mode,
              compatibility: "compatible",
              secrets: projection(changed),
              changes: comparison,
            }
          : undefined,
      },
    }),
  );
  await page.route("**/apiv1/config/draft", (route) => {
    const body = route.request().postDataJSON();
    if (body.op === "save")
      draft = { changes: body.changes, reason: body.reason };
    return route.fulfill({
      body: JSON.stringify(draft),
      contentType: "application/json",
    });
  });
  await page.route("**/apiv1/config/preview", (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ changes, reason });
    return route.fulfill({
      json: {
        mode: clients.mode,
        paths: [path],
        secrets: projection(changed),
        changes: comparison,
      },
    });
  });
  await page.route("**/apiv1/config/publish", (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ changes, reason });
    published = true;
    return route.fulfill({ json: { event: "prepared" } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin + "?tab=current");
  await button("全部展开").click();
  const origins = page.getByLabel("origins").first();
  await origins.fill("https://new.test");
  await page.getByLabel("token", { exact: true }).last().fill(secret);
  await page.getByPlaceholder("变更原因").fill(reason);
  await button("保存草稿").click();
  await expect(button("草稿已保存")).toBeVisible();
  expect(published).toBe(false);
  expect(
    await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
  ).not.toContain(secret);
  await page.reload();
  await button("恢复草稿").click();
  await button("全部展开").click();
  await expect(origins).toHaveValue("https://new.test");
  await fits(page);
  await button("预览变更").click();
  const diff = page.locator("[data-config-diff]");
  await expect(diff).toContainText("new.test");
  await expect(diff).toContainText(previous);
  await expect(diff).toContainText(secret);
  await button("确认发布").click();
  await expect(page.getByText(/修改已保存到 v3/)).toBeVisible();
  await expect(origins).toHaveValue("https://old.test");
  await expect(origins).toBeDisabled();
  await expect(diff).toContainText("new.test");
  await expect(diff).toContainText(previous);
  await expect(diff).toContainText(secret);
});
