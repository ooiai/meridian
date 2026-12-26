import { expect, test, type Page } from "@playwright/test";
import { replaceCode } from "./code-editor";

const origin =
  process.env.MERIDIAN_E2E_ORIGIN ?? "http://meridian.localhost:8608";
const target = {
  environment: "dev",
  application: "app",
  cluster: "default",
  epoch: "1",
};
const session = {
  login: "operator",
  deployment: "local-test",
  admin: true,
  csrf: "",
  items: [
    {
      ...target,
      project: "alpha",
      scope: { cluster: "11" },
      capabilities: ["read", "publish"],
    },
    {
      ...target,
      project: "beta",
      scope: { cluster: "22" },
      capabilities: ["read"],
    },
  ],
};
const config = {
  current: "1",
  version: "1",
  contract: { version: "1" },
  values: {
    runtime: { enabled: false, fallback: null, region: "west" },
    log: { level: "info" },
  },
  rules: {
    runtime: {
      fields: {
        enabled: { kind: "boolean", mode: "hot" },
        fallback: { kind: "boolean", mode: "restart", nullable: true },
        region: {
          kind: "string",
          mode: "coordinated",
          choices: ["west", "east"],
        },
      },
    },
  },
};

async function choose(page: Page, name: string, option: string) {
  await page.getByRole("combobox", { name, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

test.beforeEach(async ({ page }) => {
  await page.route("**/apiv1/**", (route) => route.fulfill({ status: 404 }));
  await page.route("**/apiv1/config/draft", (route) =>
    route.fulfill({ body: "null" }),
  );
  await page.route("**/apiv1/auth/session", (route) =>
    route.fulfill({ json: session }),
  );
  await page.route("**/apiv1/config/current", (route) =>
    route.fulfill({ json: config }),
  );
  await page.route("**/apiv1/config/directory", (route) =>
    route.fulfill({
      json: {
        projects: [],
        members: [
          { id: "3", login: "viewer", enabled: true },
          { id: "1", login: "operator", enabled: true, admin: true },
        ],
        clusters: session.items.map((c) => ({
          ...c,
          enabled: true,
          scope: { ...c.scope, project: "1" },
        })),
        grants: [],
      },
    }),
  );
  await page.goto(origin + "?tab=current");
});

test("SSH file picker follows console language and clears stale filenames", async ({
  page,
}) => {
  await page.route("**/apiv1/config/servers", (route) =>
    route.fulfill({ json: { hosts: [], credentials: [], origins: [] } }),
  );
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  await button("SSH 凭据").click();
  await button("新增 SSH 凭据").click();
  await dialog.getByRole("tab", { name: "私钥登录" }).click();
  await expect(dialog.locator('input[type="file"]')).toBeHidden();
  await expect(dialog.getByText("未选择文件")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  const key = dialog.getByLabel("SSH 私钥", { exact: true });
  const name = "fixture".repeat(14) + ".txt";
  const pick = async () => {
    const chooser = page.waitForEvent("filechooser");
    await button("选择文件").click();
    const picker = await chooser;
    await picker.setFiles({
      name,
      mimeType: "text/plain",
      buffer: Buffer.from("plain text fixture"),
    });
    await expect(key).toHaveValue("plain text fixture");
    await expect(dialog.getByText(name)).toBeVisible();
  };
  await pick();
  expect(
    await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBe(true);
  await key.fill("");
  await expect(dialog.getByText("未选择文件")).toBeVisible();
  await pick();
  await dialog.getByRole("tab", { name: "密码登录" }).click();
  await dialog.getByRole("tab", { name: "私钥登录" }).click();
  await expect(key).toHaveValue("");
  await expect(dialog.getByText("未选择文件")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1440, height: 900 });
  await button("EN").click();
  await button("New SSH credential").click();
  await dialog.getByRole("tab", { name: "Private key" }).click();
  await expect(button("Choose file")).toBeVisible();
  await expect(dialog.getByText("No file selected")).toBeVisible();
});

test("idle, focus and reconnect leave the page alone until manual refresh", async ({
  page,
}) => {
  await page.clock.install();
  await page.reload();
  const refresh = page.getByRole("button", { name: "刷新" });
  await expect(refresh).toBeEnabled();
  const calls: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/apiv1/")) calls.push(path);
  });
  await page.clock.fastForward(65000);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("online"));
  });
  await page.clock.runFor(100);
  expect(calls).toEqual([]);
  const current = page.waitForResponse("**/apiv1/config/current");
  await refresh.click();
  await current;
  await expect(refresh).toBeEnabled();
  expect(calls).toEqual(["/apiv1/config/current"]);
  await page.getByRole("button", { name: "成员与权限" }).click();
  await expect(page.getByRole("heading", { name: "成员与权限" })).toBeVisible();
  await page.clock.fastForward(65000);
  const directory = page.waitForResponse("**/apiv1/config/directory");
  await refresh.click();
  await directory;
  await expect(refresh).toBeEnabled();
  expect(calls).toEqual([
    "/apiv1/config/current",
    "/apiv1/config/directory",
    "/apiv1/config/directory",
  ]);
});

test("persistent denial clears the form and waits for explicit retry", async ({
  page,
}) => {
  const field = page.getByRole("checkbox", { name: "enabled" });
  await page.getByRole("button", { name: "全部展开" }).click();
  await expect(field).toBeVisible();
  let attempts = 0;
  await page.route("**/apiv1/config/current", (route) => {
    attempts++;
    return attempts <= 2 ? route.fulfill({ status: 403 }) : route.fallback();
  });
  await page.getByRole("button", { name: "刷新" }).click();
  const retry = page.getByRole("button", { name: "重试" });
  await expect(retry).toBeEnabled();
  await expect(field).toHaveCount(0);
  expect(attempts).toBe(1);
  await retry.click();
  await expect.poll(() => attempts).toBe(2);
  await expect(retry).toBeEnabled();
  await retry.click();
  await page.getByRole("button", { name: "全部展开" }).click();
  await expect(field).toBeVisible();
  expect(attempts).toBe(3);
});

test("an expired session hides the workspace and returns to sign-in", async ({
  page,
}) => {
  await page.getByRole("button", { name: "全部展开" }).click();
  await expect(page.getByRole("checkbox", { name: "enabled" })).toBeVisible();
  await page.route("**/apiv1/auth/providers", (route) =>
    route.fulfill({ json: { sso: false, slider: false } }),
  );
  await page.route("**/apiv1/auth/session", (route) =>
    route.fulfill({ status: 401 }),
  );
  await page.route("**/apiv1/config/current", (route) =>
    route.fulfill({ status: 401 }),
  );
  await page.getByRole("button", { name: "刷新" }).click();
  await expect(page.getByLabel("账号", { exact: true })).toBeVisible();
  await expect(page.getByRole("tab", { name: "表单视图" })).toHaveCount(0);
});

test("showing a secret is scoped to one field and never creates a draft", async ({
  page,
}) => {
  const item = {
    ...session.items[0],
    capabilities: ["read", "import", "publish"],
  };
  await page.route("**/apiv1/auth/session", (route) =>
    route.fulfill({ json: { ...session, items: [item] } }),
  );
  const rule = { kind: "string", mode: "coordinated", access: "secret" };
  let reads = 0;
  await page.route("**/apiv1/config/current", (route) => {
    const body = route.request().postDataJSON();
    if (body.reveal) {
      expect(body).toMatchObject({
        cluster_id: "11",
        scope: item.scope,
        deployment: session.deployment,
        expected_release_id: "1",
        reveal: { group: "app", key: "first" },
      });
      reads++;
      if (reads === 2) return route.fulfill({ status: 428, json: {} });
      return route.fulfill({ json: { value: "sample" } });
    }
    return route.fulfill({
      json: {
        ...config,
        rules: {
          app: {
            fields: { first: { ...rule, revealable: true }, second: rule },
          },
        },
        secrets: {
          app: { first: { configured: true }, second: { configured: true } },
        },
      },
    });
  });
  await page.reload();
  await page.getByRole("button", { name: "全部展开" }).click();
  const first = page.locator('[data-field="app.first"] input');
  const toggle = page.locator('button[aria-controls="app.first"]');
  await expect(first).toHaveAttribute("type", "password");
  await expect(first).toHaveValue("");
  await expect(page.locator('button[aria-controls="app.second"]')).toHaveCount(
    0,
  );
  expect(reads).toBe(0);
  await toggle.click();
  await expect(first).toHaveValue("sample");
  await expect(first).toHaveAttribute("type", "text");
  await expect(page.locator('[data-edited="true"]')).toHaveCount(0);
  await toggle.click();
  await expect(first).toHaveValue("");
  // A failed read must not enter the password verification flow for writes.
  await toggle.click();
  await expect(page.getByText("读取失败", { exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(first).toHaveAttribute("type", "password");
  await first.fill("replacement");
  await toggle.click();
  await expect(first).toHaveValue("replacement");
  await expect(first).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "全部折叠" }).click();
  await page.getByRole("button", { name: "全部展开" }).click();
  await expect(first).toHaveAttribute("type", "password");
  await expect(first).toHaveValue("replacement");
  expect(reads).toBe(2);
});

test("group filter, typed edits, draft cancellation and read-only project", async ({
  page,
}) => {
  const checked = page.getByRole("checkbox", { name: "enabled" });
  await choose(page, "配置集", "runtime");
  await expect(page.getByLabel("level")).toHaveCount(0);
  await checked.check();
  const fallback = page.getByRole("combobox", { name: "fallback" });
  await expect(fallback).toHaveText("");
  await choose(page, "fallback", "true");
  await expect(fallback).toHaveText("true");
  await choose(page, "fallback", "false");
  await expect(fallback).toHaveText("false");
  await choose(page, "region", "east");
  await page.getByLabel("变更原因").fill("Test");
  const preview = page.waitForRequest("**/apiv1/config/preview");
  await page.route("**/apiv1/config/preview", (route) =>
    route.fulfill({ json: { mode: "hot", paths: [] } }),
  );
  await page.getByRole("button", { name: "预览变更" }).click();
  expect((await preview).postDataJSON()).toMatchObject({
    cluster_id: "11",
    changes: { runtime: { enabled: true, fallback: false, region: "east" } },
  });
  await page.getByRole("dialog").getByRole("button", { name: "取消" }).click();
  await fallback.click();
  const empty = page.getByRole("option", { name: "空值", exact: true });
  await expect(empty).toHaveText("");
  expect(await empty.evaluate((el) => el.offsetHeight)).toBeGreaterThanOrEqual(
    28,
  );
  await empty.click();
  await expect(fallback).toHaveText("");
  const cleared = page.waitForRequest("**/apiv1/config/preview");
  await page.getByRole("button", { name: "预览变更" }).click();
  expect((await cleared).postDataJSON().changes.runtime.fallback).toBeNull();
  await page.getByRole("dialog").getByRole("button", { name: "取消" }).click();
  await choose(page, "项目与集群", "beta / dev / app / default");
  const confirm = page.getByRole("alertdialog");
  await confirm.getByRole("button", { name: "取消" }).click();
  await expect(checked).toBeChecked();
  await expect(
    page.getByRole("combobox", { name: "项目与集群" }),
  ).toContainText("alpha");
  await choose(page, "项目与集群", "beta / dev / app / default");
  await confirm.getByRole("button", { name: "确认" }).click();
  await page.getByRole("button", { name: "全部展开" }).click();
  await expect(checked).toBeDisabled();
  await expect(checked).not.toBeChecked();
  await expect(page.getByRole("combobox", { name: "region" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "预览变更" })).toHaveCount(0);
  await page.goBack();
  await page.getByRole("button", { name: "全部展开" }).click();
  await expect(checked).toBeEnabled();
  await expect(checked).not.toBeChecked();
});

test("new project submits the JSON schema from the CodeMirror editor", async ({
  page,
}) => {
  const schema = {
    runtime: {
      required: true,
      fields: { title: { kind: "string", mode: "hot", editable: true } },
    },
  };
  const requests: unknown[] = [];
  await page.route("**/apiv1/config/provision", (route) => {
    requests.push(route.request().postDataJSON().schema);
    return route.fulfill({ json: {} });
  });
  await page.getByRole("button", { name: "项目管理" }).click();
  await page.getByRole("button", { name: "新建项目" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("tab", { name: "字段规则 JSON" }).click();
  for (const name of ["project", "environment", "application", "cluster"]) {
    await dialog.locator(`[name="${name}"]`).fill(name);
  }
  const editor = dialog.getByRole("textbox", { name: "字段规则 JSON" });
  await replaceCode(editor, "{");
  const submit = dialog.getByRole("button", { name: "确认" });
  await submit.click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await replaceCode(editor, JSON.stringify(schema));
  await submit.click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "确认" })
    .click();
  await expect(dialog).toHaveCount(0);
  expect(requests).toEqual([schema]);
});

test("member grants require confirmation and submit only selected permissions", async ({
  page,
}) => {
  const requests: unknown[] = [];
  await page.route("**/apiv1/config/provision", (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: {} });
  });
  await page.getByRole("button", { name: "成员与权限" }).click();
  await page.getByRole("button", { name: "添加授权" }).click();
  const dialog = page.getByRole("dialog");
  await choose(page, "成员账号", "viewer");
  const permission = (name: string) => dialog.getByRole("checkbox", { name });
  await permission("rollback").check();
  await expect(permission("publish")).toBeChecked();
  await expect(permission("read")).toBeChecked();
  await permission("read").uncheck();
  await expect(permission("rollback")).not.toBeChecked();
  await expect(permission("publish")).not.toBeChecked();
  await permission("read").check();
  await dialog.getByRole("checkbox", { name: "audit" }).check();
  await dialog.getByRole("button", { name: "确认" }).click();
  const confirm = page.getByRole("alertdialog");
  const scope = confirm.locator(".scope-details");
  await expect(scope).toContainText("alpha");
  await expect(scope.locator('[data-slot="badge"]')).toHaveText("dev");
  await expect(scope).toContainText("app / default");
  await expect(confirm).toContainText("viewer");
  await expect(confirm).toContainText("读取配置、查看审计");
  await expect(confirm).toContainText("24 小时");
  await confirm.getByRole("button", { name: "取消" }).click();
  expect(requests).toHaveLength(0);
  await dialog.getByRole("button", { name: "确认" }).click();
  await confirm.getByRole("button", { name: "确认" }).click();
  await expect(dialog).toHaveCount(0);
  expect(requests).toEqual([
    {
      op: "grant",
      login: "viewer",
      project: "alpha",
      cluster_id: "11",
      project_id: "1",
      expected_epoch: "1",
      hours: 24,
      capabilities: ["read", "audit"],
    },
  ]);
});

test("collapsed sidebar keeps active, disabled and translated menu labels", async ({
  page,
}) => {
  const toggle = page.getByRole("button", { name: "切换侧边栏" });
  await toggle.click();
  const sidebar = page.locator('[data-slot="sidebar"]');
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");
  await expect(
    sidebar.getByRole("button", { name: "配置管理" }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    sidebar.getByRole("button", { name: "审计日志" }),
  ).toBeDisabled();
  await sidebar.getByRole("button", { name: "发布历史" }).hover();
  await expect(page.getByRole("tooltip")).toHaveText("发布历史");
  await sidebar.getByRole("button", { name: "EN" }).click();
  await page.getByRole("button", { name: "Toggle sidebar" }).click();
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  await expect(
    sidebar.getByRole("button", { name: "Projects", exact: true }),
  ).toBeVisible();
});

test("mobile drawer closes for authorization and draft confirmation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/apiv1/config/schema", (route) =>
    route.fulfill({ json: config }),
  );
  const toggle = page.getByRole("button", { name: "切换侧边栏" });
  const drawer = page.locator('[data-slot="sidebar"][data-mobile]');
  const checked = page.getByRole("checkbox", { name: "enabled" });
  await toggle.click();
  await drawer.getByRole("button", { name: "关闭侧边栏" }).click();
  await expect(drawer).toBeHidden();
  await toggle.click();
  await expect(drawer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await page.getByRole("button", { name: /runtime/ }).click();
  await checked.check();
  await toggle.click();
  await drawer.getByRole("button", { name: "工作台" }).click();
  await expect(drawer).toBeHidden();
  const confirm = page.getByRole("alertdialog");
  await confirm.getByRole("button", { name: "取消" }).click();
  await expect(checked).toBeChecked();
  await toggle.click();
  await drawer.getByRole("button", { name: "工作台" }).click();
  await confirm.getByRole("button", { name: "确认" }).click();
  await expect(page.getByRole("heading", { name: "工作台" })).toBeVisible();
  await toggle.click();
  await drawer.getByRole("button", { name: "项目管理" }).click();
  await expect(drawer).toBeHidden();
  await page.getByRole("button", { name: "新建项目" }).click();
  await page
    .getByRole("dialog", { name: "新建项目" })
    .getByRole("button", { name: "取消" })
    .click();
  await expect(toggle).toBeEnabled();
});

test("notification scope matches the picker and wraps without hiding production", async ({
  page,
}) => {
  const dev = {
    ...session.items[0],
    environment: "development",
    application: "monolith",
  };
  const live = {
    ...session.items[1],
    production: true,
    environment: "live",
    application: "worker".repeat(10),
  };
  await page.route("**/apiv1/auth/session", (route) =>
    route.fulfill({ json: { ...session, items: [dev, live] } }),
  );
  await page.reload();
  await page.route("**/apiv1/config/notifications", (route) =>
    route.fulfill({
      json: { revision: "1", channels: [], rules: [], history: [] },
    }),
  );
  await page.getByRole("button", { name: "告警通知" }).click();
  const title = page
    .locator('[data-slot="card-title"]')
    .filter({ hasText: "alpha" });
  const summary = title.locator(".scope-details");
  const badge = summary.locator('[data-slot="badge"]');
  await expect(badge).toHaveText("development");
  await expect(summary).toContainText("monolith / default");
  await expect(summary.locator("svg")).toHaveCount(1);
  await expect(title.getByRole("button")).toHaveCount(0);
  const frame = (el: Element) => {
    const style = getComputedStyle(el);
    return [
      style.backgroundColor,
      style.border,
      style.borderRadius,
      style.padding,
      style.font,
      style.color,
      style.gap,
      style.height,
    ];
  };
  await page.evaluate(() => document.fonts.ready);
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const picker = page.locator("#scope");
    await expect(async () => {
      expect(await summary.evaluate(frame)).toEqual(
        await picker.evaluate(frame),
      );
    }).toPass({ timeout: 3000 });
    expect(await badge.evaluate((el) => el.clientHeight)).toBe(
      await picker
        .locator('[data-slot="badge"]')
        .evaluate((el) => el.clientHeight),
    );
    expect(await summary.evaluate((el) => el.tabIndex)).toBe(-1);
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.getByRole("combobox", { name: "项目与集群" }).click();
  await page.getByRole("option", { name: /beta/ }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  const selected = page
    .locator('[data-slot="card-title"]')
    .filter({ hasText: "beta" });
  await expect(selected.locator('[data-variant="destructive"]')).toHaveText(
    "生产 · live",
  );
  await expect(selected).toContainText(live.application + " / default");
  expect(
    await selected.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
});

test("scope search, keyboard selection and recent access follow cluster IDs", async ({
  page,
}) => {
  const live = {
    ...session.items[0],
    environment: "live",
    production: true,
    application: "worker",
    scope: { cluster: "33" },
  };
  let items = [...session.items, live];
  await page.route("**/apiv1/auth/session", (route) =>
    route.fulfill({ json: { ...session, items } }),
  );
  await page.reload();
  const picker = page.getByRole("combobox", { name: "项目与集群" });
  const search = page.getByPlaceholder("搜索项目、环境、应用或集群");
  await picker.click();
  await expect(search).toBeFocused();
  await search.fill("missing");
  await expect(page.getByText("没有匹配的项目或集群")).toBeVisible();
  await search.fill("ALPHA default");
  await expect(page.getByRole("option")).toHaveCount(2);
  await search.press("ArrowDown");
  const current = page.waitForRequest("**/apiv1/config/current");
  await search.press("Enter");
  expect((await current).postDataJSON().cluster_id).toBe("33");
  await expect(picker).toContainText("生产 · live");
  await picker.click();
  await expect(search).toHaveValue("");
  const recent = page.getByRole("group", { name: "最近使用" });
  await expect(recent.getByRole("option")).toHaveCount(2);
  await expect(recent.getByRole("option").first()).toHaveAttribute(
    "data-cluster",
    "33",
  );
  await expect(page.getByRole("option")).toHaveCount(3);
  await search.fill("live worker");
  await expect(page.getByRole("option")).toHaveCount(1);
  await search.press("Escape");
  await expect(picker).toBeFocused();
  items = session.items;
  await page.evaluate(() => window.dispatchEvent(new Event("meridian-auth")));
  await expect(picker).toContainText("请选择集群");
  await expect(page.getByText("该集群不存在或访问权限已失效")).toBeVisible();
  await picker.click();
  await expect(page.getByRole("option")).toHaveCount(2);
  await expect(page.getByText("生产 · live")).toHaveCount(0);
});

test("single-group search and contract filters work on a narrow screen", async ({
  page,
}) => {
  await page.route("**/apiv1/config/current", (route) =>
    route.fulfill({
      json: { ...config, values: { runtime: config.values.runtime } },
    }),
  );
  await page.route("**/apiv1/config/schema", (route) =>
    route.fulfill({ json: config }),
  );
  await page.setViewportSize({ width: 320, height: 740 });
  await page.reload();
  await expect(page.getByRole("combobox", { name: "配置集" })).toHaveCount(0);
  await page.getByPlaceholder("搜索配置集或字段").fill("enabled");
  await expect(page.getByRole("checkbox", { name: "enabled" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "region" })).toHaveCount(0);
  await page.getByRole("tab", { name: "字段管理" }).click();
  const filter = page.getByPlaceholder("搜索字段、类型或生效方式");
  await filter.fill("协调切换");
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(page.locator("tbody")).toContainText("runtime.region");
  await filter.fill("missing");
  await expect(page.getByText("没有匹配的记录")).toBeVisible();
  await page.getByRole("button", { name: "清除筛选" }).click();
  await expect(page.locator("tbody tr")).toHaveCount(3);
  expect(
    await page
      .locator('[data-slot="table-container"]')
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
});

test("empty cells stay blank without hiding zero or literal hyphens", async ({
  page,
}) => {
  await page.route("**/apiv1/config/instances", (route) =>
    route.fulfill({
      json: {
        ...config,
        items: [
          {
            instance: "demo",
            status: "active",
            observed: 0,
            applied: null,
            build: "-",
            time: null,
          },
        ],
      },
    }),
  );
  await page.getByRole("button", { name: "运行实例" }).click();
  const cell = (name: string) => page.locator(`td[data-column="${name}"]`);
  await expect(cell("observed")).toHaveText("0");
  await expect(cell("build")).toHaveText("-");
  await expect(cell("applied")).toHaveText("");
  await expect(cell("heartbeat")).toHaveText("");
});

test("release state, contract restrictions and audit detail stay distinct", async ({
  page,
}) => {
  const item = {
    ...session.items[0],
    capabilities: ["read", "publish", "rollback", "import", "audit"],
  };
  await page.route("**/apiv1/auth/session", (route) =>
    route.fulfill({ json: { ...session, items: [item] } }),
  );
  const time = "2026-12-21T10:12:03Z";
  await page.route("**/apiv1/config/history", (route) =>
    route.fulfill({
      json: {
        current: "52",
        contract: { version: "2" },
        items: ["52", "51", "50"].map((id, i) => ({
          id,
          time,
          version: String(9 - i),
          mode: "hot",
          contract: i === 2 ? "1" : "2",
          reason: "update",
          author: "operator",
          event: "activated",
        })),
      },
    }),
  );
  await page.route("**/apiv1/config/audit", (route) =>
    route.fulfill({
      json: {
        current: "52",
        contract: { version: "2" },
        items: [
          {
            id: "200",
            time,
            actor: "7",
            action: "publish",
            metadata: { release_id: "52", paths: ["runtime.enabled"] },
          },
        ],
      },
    }),
  );
  await page.reload();
  await page.getByRole("button", { name: "发布历史" }).click();
  const current = page.getByRole("row").filter({ hasText: "v9" });
  await expect(current).toContainText("#52");
  await expect(current).toContainText("当前版本");
  await expect(current.getByRole("button", { name: "恢复此版本" })).toHaveCount(
    0,
  );
  const restore = page.getByRole("button", { name: "恢复此版本" });
  await expect(restore).toHaveCount(2);
  await expect(restore.first()).toBeEnabled();
  await expect(restore.last()).toBeDisabled();
  await page.setViewportSize({ width: 320, height: 700 });
  const details = current.getByRole("button", { name: "查看详情" });
  const compare = current.getByRole("button", { name: "版本对比" });
  await expect(details).toBeVisible();
  const center = (el: Element) =>
    el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2;
  expect(
    Math.abs(
      (await details.evaluate(center)) - (await compare.evaluate(center)),
    ),
  ).toBeLessThan(2);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "审计日志" }).click();
  await expect(page.locator("tbody")).not.toContainText("release_id");
  await page.getByPlaceholder("筛选当前页").fill("runtime.enabled");
  await page.getByRole("button", { name: "查看详情" }).click();
  const dialog = page.getByRole("dialog", { name: "发布配置 · #200" });
  await expect(dialog).toContainText("runtime.enabled");
  await expect(dialog).toContainText("发布 ID");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("activation review shows candidate and impact without import access", async ({
  page,
}) => {
  await page.route("**/apiv1/auth/session", (route) =>
    route.fulfill({
      json: {
        ...session,
        admin: false,
        items: [{ ...session.items[0], capabilities: ["read", "activate"] }],
      },
    }),
  );
  await page.route("**/apiv1/config/current", (route) =>
    route.fulfill({
      json: {
        ...config,
        pending: "20",
        proposed: {
          version: "2",
          author: "developer",
          reason: "Move traffic",
          mode: "coordinated",
          compatibility: "compatible",
          structure: [],
          changes: [
            {
              path: "runtime.region",
              kind: "changed",
              before: "west",
              after: "east",
            },
            { path: "db.address", kind: "changed", redacted: true },
          ],
        },
      },
    }),
  );
  await page.route("**/apiv1/config/instances", (route) =>
    route.fulfill({
      json: { items: [{ instance: "worker-3", status: "active" }] },
    }),
  );
  await page.reload();
  await expect(page.getByText("Move traffic")).toBeVisible();
  await expect(page.getByText(/worker-3/)).toBeVisible();
  await page.route("**/apiv1/config/instances", (route) =>
    route.fulfill({
      json: { items: [{ instance: "worker-4", status: "active" }] },
    }),
  );
  await page.getByRole("button", { name: "刷新" }).click();
  await expect(page.getByText(/worker-4/)).toBeVisible({ timeout: 3000 });
  await expect(page.locator(".cm-merge-b .cm-changedLine")).toContainText(
    "east",
  );
  await expect(page.getByText(/内容已脱敏/)).toBeVisible();
  const activate = page.getByRole("button", { name: "激活", exact: true });
  await expect(activate).toBeDisabled();
  await page.getByLabel("确认旧服务和任务已排空").check();
  await activate.click();
  await expect(page.getByRole("alertdialog")).toContainText("Move traffic");
});

test("preview gives field path, size limit and trace", async ({ page }) => {
  await page.route("**/apiv1/config/preview", (route) =>
    route.fulfill({
      status: 422,
      json: {
        error_key: "errors.biz.meridian.set_size",
        field: "runtime",
        trace_id: "trace-example",
      },
    }),
  );
  await page.getByRole("button", { name: "全部展开" }).click();
  await page.getByRole("checkbox", { name: "enabled" }).check();
  await page.getByLabel("变更原因").fill("preview");
  await page.getByRole("button", { name: "预览变更" }).click();
  await expect(page.getByRole("alert")).toContainText(
    /runtime.*256 KiB.*trace-example/,
  );
});

test("project list separates archived projects from frozen projects before paging", async ({
  page,
}) => {
  const projects = Array.from({ length: 13 }, (_, i) => ({
    id: String(i + 1),
    name: "archived-" + (i + 1),
    archived: true,
    enabled: false,
    created: "2026-01-01T00:00:00Z",
  }));
  await page.route("**/apiv1/config/directory", (route) =>
    route.fulfill({
      json: {
        projects: [
          ...projects,
          { ...projects[0], id: "14", name: "frozen", archived: false },
          {
            ...projects[0],
            id: "15",
            name: "live",
            archived: false,
            enabled: true,
          },
        ],
        clusters: [],
        members: [],
        grants: [],
      },
    }),
  );
  await page.getByRole("button", { name: "项目管理" }).click();
  const rows = page.locator("tbody tr");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("冻结");
  const archived = page.getByRole("tab", { name: /已归档/ });
  await expect(archived).toContainText("13");
  await archived.click();
  await expect(rows).toHaveCount(12);
  await page.getByRole("button", { name: "下一页" }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("archived-13");
  const search = page.getByPlaceholder("搜索项目、环境、应用、集群或成员");
  await search.fill("live");
  await expect(page.getByText("没有匹配的记录")).toBeVisible();
  await search.clear();
  await page.getByRole("tab", { name: /未归档/ }).click();
  await expect(rows).toHaveCount(2);
  await archived.click();
  await expect(rows.first()).toContainText("archived-1");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    rows.first().getByRole("button", { name: "恢复归档" }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
});

test("Docker state filter combines with search without fetching", async ({
  page,
}) => {
  const hosts = ["alpha", "beta"].map((name) => ({
    name,
    id: name,
    revision: "1",
    profile: "default",
    address: "10.0.0.1:2376",
  }));
  const containers = ["running", "exited"].map((state, i) => ({
    state,
    id: String(i).repeat(64),
    name: "worker-" + i,
    image: "sample-" + "a".repeat(96),
    actions: i ? ["start", "remove"] : ["stop", "restart"],
  }));
  let reads = 0;
  await page.route("**/apiv1/config/docker", (route) => {
    reads++;
    return route.fulfill({
      json: route.request().postDataJSON().host
        ? { containers }
        : { hosts, profiles: [] },
    });
  });
  await page.getByRole("button", { name: "Docker 管理" }).click();
  const status = page.getByRole("combobox", { name: "容器状态" });
  const search = page.getByPlaceholder("搜索容器、镜像或 ID");
  const rows = page.locator("tbody tr");
  await expect(status).toHaveText("全部状态");
  await expect(rows).toHaveCount(2);
  const initial = reads;
  await choose(page, "容器状态", "已停止");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("worker-1");
  await search.fill("worker-0");
  await expect(page.getByText("没有匹配的容器")).toBeVisible();
  await expect(page.getByText(/容器需带有标签/)).toHaveCount(0);
  await choose(page, "容器状态", "全部状态");
  await expect(rows).toContainText("worker-0");
  await choose(page, "容器状态", "运行中");
  expect(reads).toBe(initial);
  await choose(page, "Docker 服务器", "beta");
  await expect(status).toHaveText("全部状态");
  await expect(search).toHaveValue("");
  await expect(rows).toHaveCount(2);

  await expect(page.locator("#scope")).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await search.evaluate((el) => el.clientWidth)).toBeGreaterThan(225);
  await expect(
    rows.first().getByRole("button", { name: "重启" }),
  ).toBeVisible();
  expect(
    await page
      .locator('[data-slot="table-container"]')
      .evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBe(0);
  await rows
    .first()
    .getByRole("button", { name: /更多操作/ })
    .click();
  await expect(
    page.getByRole("button", { name: "停止", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
});

test("groups start collapsed, batch controls preserve drafts and search restores disclosure", async ({
  page,
}) => {
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const expand = button("全部展开");
  const collapse = button("全部折叠");
  const open = page.locator(".config-set button[aria-expanded=true]");
  const runtime = page.getByRole("button", { name: /runtime/ });
  const field = page.getByRole("checkbox", { name: "enabled" });
  await expect(expand).toBeEnabled();
  await expect(collapse).toBeDisabled();
  await expect(open).toHaveCount(0);
  await runtime.press("Enter");
  await field.check();
  await collapse.click();
  await expect(field).toBeHidden();
  await expect(runtime).toContainText("已修改");
  await expand.click();
  await expect(open).toHaveCount(2);
  await expect(expand).toBeDisabled();
  await expect(field).toBeChecked();
  await runtime.click();
  const search = page.getByPlaceholder("搜索配置集或字段");
  await search.fill("enabled");
  await expect(field).toBeChecked();
  await collapse.click();
  await expect(field).toBeHidden();
  await search.clear();
  await expect(runtime).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByLabel("level")).toBeVisible();
  await page.setViewportSize({ width: 320, height: 700 });
  await collapse.click();
  await expect(open).toHaveCount(0);
  await expand.click();
  await expect(field).toBeChecked();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("compact groups retain edits across disclosure and tablet navigation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const group = page.getByRole("button", { name: /runtime/ });
  const field = page.getByRole("checkbox", { name: "enabled" });
  await expect(page.locator(".config-set [aria-expanded=true]")).toHaveCount(0);
  await expect(group).toHaveAttribute("aria-expanded", "false");
  await group.click();
  await field.check();
  await group.click();
  await expect(field).toBeHidden();
  await group.click();
  await expect(field).toBeChecked();
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.getByRole("button", { name: "切换侧边栏" }).click();
  const drawer = page.locator('[data-slot="sidebar"][data-mobile]');
  await expect(drawer.locator('[aria-current="page"]')).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(field).toBeChecked();
});

test("instance and credential pages identify equal cluster names by project and ID", async ({
  page,
}) => {
  for (const tab of ["instances", "clients"]) {
    await page.route("**/apiv1/config/" + tab, (route) =>
      route.fulfill({ json: { ...config, items: [] } }),
    );
    await page.goto(origin + "?tab=" + tab + "&cluster=11");
    const description = page.locator(".page-description");
    await expect(description).toContainText("alpha / dev / app / default · 集群 ID 11");
    await choose(page, "项目与集群", "beta / dev / app / default");
    await expect(description).toContainText("beta / dev / app / default · 集群 ID 22");
    await expect(description).not.toContainText("alpha");
  }
});

test("credential form keeps actions reachable in portrait and landscape", async ({
  page,
}) => {
  await page.route("**/apiv1/auth/session", (route) =>
    route.fulfill({
      json: {
        ...session,
        items: [{ ...session.items[0], capabilities: ["read", "issue"] }],
      },
    }),
  );
  await page.route("**/apiv1/config/clients", (route) =>
    route.fulfill({ json: { ...config, items: [] } }),
  );
  await page.goto(origin + "?tab=clients");
  const dialog = page.getByRole("dialog");
  for (const [width, height] of [
    [320, 568],
    [667, 375],
    [768, 1024],
  ]) {
    await page.setViewportSize({ width, height });
    await page.getByRole("button", { name: "签发凭据" }).click();
    await expect(dialog).toBeInViewport({ ratio: 0.99 });
    const cancel = dialog.getByRole("button", { name: "取消" });
    await expect(cancel).toBeInViewport({ ratio: 0.99 });
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
      0,
    );
    await cancel.click();
    await expect(dialog).toBeHidden();
  }
});

test("grant scope keeps a normal environment badge on narrow screens", async ({
  page,
}) => {
  await page.route("**/apiv1/config/directory", (route) =>
    route.fulfill({
      json: {
        projects: [],
        members: [{ id: "3", login: "viewer", enabled: true }],
        clusters: [
          {
            ...session.items[0],
            environment: "development",
            application: "monolith",
            enabled: true,
            scope: { cluster: "11", project: "1" },
          },
        ],
        grants: [],
      },
    }),
  );
  await page.getByRole("button", { name: "成员与权限" }).click();
  await page.getByRole("button", { name: "添加授权" }).click();
  const badge = page.locator('#cluster [data-slot="badge"]');
  await expect(badge).toHaveText("development");
  await page.evaluate(() => document.fonts.ready);
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 812 });
    expect(await badge.evaluate((el) => el.offsetHeight)).toBe(20);
  }
});
