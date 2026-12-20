import { expect, test, type Page } from "@playwright/test";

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
  await page.route("**/apiv1/auth/session", (route) =>
    route.fulfill({ json: session }),
  );
  await page.route("**/apiv1/config/current", (route) =>
    route.fulfill({ json: config }),
  );
  await page.goto(origin);
});

test("group filter, typed edits, draft cancellation and read-only project", async ({
  page,
}) => {
  const checked = page.getByRole("checkbox", { name: "enabled" });
  await choose(page, "配置集", "runtime");
  await expect(page.getByLabel("level")).toHaveCount(0);
  await checked.check();
  await choose(page, "fallback", "false");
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
  await choose(page, "fallback", "—");
  await expect(
    page.getByRole("button", { name: /null · 撤销修改/ }),
  ).toBeVisible();
  await choose(page, "项目与集群", "beta / dev / app / default");
  const confirm = page.getByRole("alertdialog");
  await confirm.getByRole("button", { name: "取消" }).click();
  await expect(checked).toBeChecked();
  await expect(
    page.getByRole("combobox", { name: "项目与集群" }),
  ).toContainText("alpha");
  await choose(page, "项目与集群", "beta / dev / app / default");
  await confirm.getByRole("button", { name: "确认" }).click();
  await expect(checked).toBeDisabled();
  await expect(checked).not.toBeChecked();
  await expect(page.getByRole("combobox", { name: "region" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "预览变更" })).toHaveCount(0);
  await page.goBack();
  await expect(checked).toBeEnabled();
  await expect(checked).not.toBeChecked();
});

test("member grants require confirmation and submit only selected permissions", async ({
  page,
}) => {
  const requests: unknown[] = [];
  await page.route("**/apiv1/config/provision", (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: {} });
  });
  await page.getByRole("button", { name: "项目与授权" }).click();
  await page.getByRole("tab", { name: "成员授权" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("成员账号").fill("viewer");
  await dialog.getByRole("checkbox", { name: "read" }).check();
  await dialog.getByRole("checkbox", { name: "audit" }).check();
  await dialog.getByRole("button", { name: "确认" }).click();
  const confirm = page.getByRole("alertdialog");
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
    sidebar.getByRole("button", { name: "运行配置" }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    sidebar.getByRole("button", { name: "审计日志" }),
  ).toBeDisabled();
  await sidebar.getByRole("button", { name: "发布记录" }).hover();
  await expect(page.getByRole("tooltip")).toHaveText("发布记录");
  await sidebar.getByRole("button", { name: "EN" }).click();
  await page.getByRole("button", { name: "Toggle sidebar" }).click();
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  await expect(
    sidebar.getByRole("button", { name: "Projects & grants" }),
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
  await checked.check();
  await toggle.click();
  await drawer.getByRole("button", { name: "配置契约" }).click();
  await expect(drawer).toBeHidden();
  const confirm = page.getByRole("alertdialog");
  await confirm.getByRole("button", { name: "取消" }).click();
  await expect(checked).toBeChecked();
  await toggle.click();
  await drawer.getByRole("button", { name: "配置契约" }).click();
  await confirm.getByRole("button", { name: "确认" }).click();
  await expect(page.getByRole("heading", { name: "配置契约" })).toBeVisible();
  await toggle.click();
  await drawer.getByRole("button", { name: "项目与授权" }).click();
  await expect(drawer).toBeHidden();
  await page
    .getByRole("dialog", { name: "项目与授权" })
    .getByRole("button", { name: "取消" })
    .click();
  await expect(toggle).toBeEnabled();
});
