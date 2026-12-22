import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { tabs } from "../src/features/workspace/navigation";

const {
  MERIDIAN_E2E_ORIGIN: origin,
  MERIDIAN_E2E_PASSWORD_FILE: file,
  MERIDIAN_E2E_SCOPE: scope,
  MERIDIAN_E2E_CLUSTER: cluster,
} = process.env;

test("read-only console navigation through the configured gateway", async ({
  page,
}) => {
  test.skip(!origin || !file || !(scope || cluster));
  test.setTimeout(180000);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const heading = (name: string) =>
    page.getByRole("heading", { name, exact: true, level: 1 });
  const failed: string[] = [];
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  page.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    if (
      path.startsWith("/apiv1/") &&
      !response.ok() &&
      !(path === "/apiv1/auth/session" && response.status() === 401)
    )
      failed.push(path + " " + response.status());
  });
  await page.goto(origin!);
  await page.getByLabel("账号").fill("developer");
  await page.getByLabel("密码").fill(readFileSync(file!, "utf8").trim());
  await button("登录").click();
  await page.getByRole("combobox", { name: /项目与集群/ }).click();
  const option = scope
    ? page.getByRole("option", { name: scope, exact: true })
    : page.locator('[role="option"][data-cluster="' + cluster + '"]');
  await option.click();
  try {
    for (const [id, name] of tabs) {
      await test.step(name, async () => {
        await button(name).click();
        await expect(heading(name)).toBeVisible({ timeout: 15000 });
        if (id === "overview")
          await expect(
            page.getByText("最近发布", { exact: true }),
          ).toBeVisible();
        if (id === "current") {
          for (const label of ["源码视图", "字段管理", "表单视图"]) {
            await page.getByRole("tab", { name: label }).click();
            await expect(
              page.getByRole("tab", { name: label }),
            ).toHaveAttribute("aria-selected", "true");
          }
        }
        if (id === "history" && (await button("版本对比").count())) {
          await button("版本对比").first().click();
          await expect(page.getByRole("dialog")).toContainText(
            /值变更|请选择两个不同版本/,
          );
          await page.keyboard.press("Escape");
        }
        if (id === "instances" || id === "clients") {
          const filter = button(id === "instances" ? "只看异常" : "只看提醒");
          if (await filter.isVisible()) {
            await filter.click();
            await button("显示全部").click();
          } else {
            await button("刷新").click();
          }
        }
        if (id === "alerts")
          await page.getByRole("tab", { name: "恢复记录" }).click();
        if (id === "notifications") {
          await page.getByRole("tab", { name: /告警规则/ }).click();
          await page.getByRole("tab", { name: /发送记录/ }).click();
        }
        if (id === "projects" || id === "members" || id === "audit") {
          await button(
            id === "projects"
              ? "新建项目"
              : id === "members"
                ? "批量权限"
                : "高级筛选",
          ).click();
          await expect(page.getByRole("dialog")).toBeVisible();
          await page.keyboard.press("Escape");
        }
        if (id === "operations") {
          await expect(
            page.getByText("PostgreSQL", { exact: true }),
          ).toBeVisible();
          await expect(
            page.getByText("平均同步延迟", { exact: true }),
          ).toBeVisible();
          await expect(
            page.getByText("凭据轮换请求失败", { exact: true }),
          ).toBeVisible();
          await expect(
            page.getByText("轮换超过 10 分钟未完成", { exact: true }),
          ).toBeVisible();
          await expect(page.getByText(/^[0-9]+ \/ 2048$/)).toBeVisible();
          const updated = page.waitForResponse("**/apiv1/config/operations");
          await button("刷新").click();
          expect((await updated).ok()).toBeTruthy();
          await page.reload();
          await expect(heading(name)).toBeVisible();
        }
        expect(failed).toEqual([]);
      });
    }
    await page.goBack();
    await expect(heading("系统状态")).toBeVisible();
    await button("修改密码").click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "取消" })
      .click();
    await button("EN").click();
    await expect(heading("System status")).toBeVisible();
    await button("中文").click();
    expect(failed).toEqual([]);
  } finally {
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /退出|Sign out/ }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: /确认|Confirm/ })
      .click();
    await expect(page.getByLabel("账号")).toBeVisible();
  }
});
