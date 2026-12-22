import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import type { Target } from "../src/shared/api";
const {
  MERIDIAN_DEPLOYMENT,
  MERIDIAN_E2E_ORIGIN: origin,
  MERIDIAN_E2E_PASSWORD_FILE: file,
  MERIDIAN_E2E_OPS_PROJECT: project,
} = process.env;
test.skip(
  MERIDIAN_DEPLOYMENT !== "local-test" ||
    origin !== "http://meridian.localhost:18608" ||
    !project ||
    !file,
);

test("monitor, compare, filter across releases and apply scoped batch grants", async ({
  page,
}) => {
  test.setTimeout(75000);
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  const dialog = page.getByRole("dialog");
  await page.goto(origin!);
  await page.getByLabel("账号").fill("developer");
  await page.getByLabel("密码").fill(readFileSync(file!, "utf8").trim());
  const session = page.waitForResponse(
    (r) => r.url().endsWith("/auth/session") && r.ok(),
  );
  await click("登录");
  const items: Target[] = (await (await session).json()).items;
  const target = items.find(
    (t) => t.project === project && t.cluster === "default",
  )!;
  await page.goto(origin + "/?tab=overview&cluster=" + target.scope.cluster);
  await expect(page.getByText(/凭据到期提醒/)).toBeVisible();
  await expect(page.getByText(/实例异常告警/)).toBeVisible();
  await click("查看凭据");
  await click("只看提醒");
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(page.locator("tbody")).toContainText("7 天内到期");
  await expect(page.locator("tbody")).toContainText("probe-1");
  await click("显示全部");
  await expect(page.locator("tbody tr")).toHaveCount(3);
  await click("运行实例");
  await click("只看异常");
  await expect(page.locator("tbody")).toContainText("probe-1");
  await page
    .getByRole("row")
    .filter({ hasText: "probe-1" })
    .getByRole("button", { name: "查看详情" })
    .click();
  await expect(dialog).toContainText("处理建议");
  await page.keyboard.press("Escape");
  await click("发布历史");
  await page.getByRole("button", { name: "版本对比" }).first().click();
  await expect(dialog).toContainText("mail.title");
  await expect(dialog).toContainText("Before");
  await expect(dialog).toContainText("Compared");
  await expect(dialog).not.toContainText("mail.key");
  await click("交换版本");
  await click("对比");
  await expect(dialog).toContainText("v2 → v1");
  await dialog.getByLabel("目标版本").fill("10000");
  await click("对比");
  await expect(dialog.getByRole("alert")).toContainText("对比失败");
  await page.keyboard.press("Escape");
  await click("审计日志");
  await click("高级筛选");
  await dialog.getByLabel("操作类型").click();
  await page.getByRole("option", { name: "发布配置" }).click();
  await dialog.getByLabel("操作人").fill("developer");
  await dialog.getByLabel("详情关键词").fill("mail.title");
  await click("开始时间日历");
  await page.locator("[data-slot=calendar] button[data-day]").first().click();
  await expect(dialog.getByLabel("开始时间", { exact: true })).toHaveValue(
    /^\d{4}-\d{2}-\d{2} 00:00$/,
  );
  await dialog.getByLabel("开始时间", { exact: true }).fill("2024-01-01 00:00");
  await dialog.getByLabel("结束时间", { exact: true }).fill("2023-01-01 00:00");
  await click("应用筛选");
  await expect(dialog.getByRole("alert")).toContainText("晚于");
  await dialog.getByLabel("结束时间", { exact: true }).fill("2099-01-01 00:00");
  await click("应用筛选");
  await expect(page.locator("tbody tr")).toHaveCount(2);
  await expect(page.locator("tbody")).not.toContainText("批量权限");
  await click("清空筛选");
  await expect(page.locator("tbody")).toContainText("批量权限变更");
  await click("成员与权限");
  for (const mode of ["批量授权", "批量撤销"]) {
    await click("批量权限");
    await dialog.getByRole("tab", { name: mode }).click();
    await expect(dialog.locator("#batch-project")).toContainText(project!);
    for (const name of [
      "observer",
      "dev / sample / default",
      "dev / sample / second",
    ]) {
      await dialog.getByRole("checkbox", { name, exact: true }).check();
    }
    if (mode === "批量授权") {
      await dialog.getByRole("checkbox", { name: /publish/ }).check();
      await expect(
        dialog.getByRole("checkbox", { name: /读取配置.*read/ }),
      ).toBeChecked();
    }
    await click("核对变更 · 2");
    const confirm = page.getByRole("alertdialog");
    await expect(confirm).toContainText("observer");
    await expect(confirm).toContainText(project!);
    await confirm.getByRole("button", { name: "取消" }).click();
    await click("核对变更 · 2");
    const write = page.waitForResponse("**/apiv1/config/provision");
    await confirm.getByRole("button", { name: "确认" }).click();
    expect((await write).status()).toBe(200);
    await expect(dialog).toHaveCount(0);
    await page
      .getByRole("row")
      .filter({ hasText: "observer" })
      .getByRole("button", { name: "权限详情" })
      .click();
    await expect(page.getByRole("heading", { name: "observer" })).toBeVisible();
    await expect(
      page.getByRole("row").filter({ hasText: project }),
    ).toHaveCount(mode === "批量授权" ? 2 : 0);
    await page.goBack();
  }
});
