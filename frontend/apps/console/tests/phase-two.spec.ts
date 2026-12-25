import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import type { Target } from "../src/shared/api";

const {
  MERIDIAN_DEPLOYMENT,
  MERIDIAN_E2E_ORIGIN: origin,
  MERIDIAN_E2E_PHASE_PROJECT: project,
  MERIDIAN_E2E_PASSWORD_FILE: file,
} = process.env;
test.skip(
  MERIDIAN_DEPLOYMENT !== "local-test" ||
    origin !== "http://meridian.localhost:18608" ||
    !project ||
    !file,
);
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const confirm = (page: Page) =>
  page.getByRole("alertdialog").getByRole("button", { name: "确认" }).click();
async function login(page: Page, login = "developer") {
  await page.goto(origin!);
  await page.getByLabel("账号").fill(login);
  await page.getByLabel("密码").fill(readFileSync(file!, "utf8").trim());
  const session = page.waitForResponse(
    (r) => r.url().endsWith("/auth/session") && r.ok(),
  );
  await button(page, "登录").click();
  const items: Target[] = (await (await session).json()).items;
  const target = items.find(
    (t) => t.project === project && t.environment === "staging",
  )!;
  await page.goto(origin + "/?tab=current&cluster=" + target.scope.cluster);
  await expect(button(page, "配置管理")).toBeVisible();
}
test("manage a resource and role template, apply and delete template", async ({
  page,
}) => {
  await login(page);
  await button(page, "项目管理").click();
  await page
    .getByPlaceholder("搜索项目、环境、应用、集群或成员")
    .fill(project!);
  await button(page, "查看集群").click();
  await button(page, "资源管理").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("tab", { name: "应用", exact: true }).click();
  await dialog.getByRole("combobox", { name: "选择资源" }).click();
  await page.getByRole("option", { name: "新增应用" }).click();
  await dialog.getByLabel("资源标识").fill("further");
  await dialog.getByLabel("显示名称").fill("后台任务");
  await button(page, "保存资源").click();
  await expect(dialog).toHaveCount(0);
  await button(page, "资源管理").click();
  await dialog.getByRole("tab", { name: "应用", exact: true }).click();
  await expect(
    dialog.getByRole("combobox", { name: "选择资源" }),
  ).toContainText("后台任务");
  await page.keyboard.press("Escape");
  await button(page, "成员与权限").click();
  await button(page, "角色模板").click();
  await dialog.getByLabel("模板名称").fill("测试审核组");
  await dialog.getByRole("combobox", { name: "角色模板" }).click();
  await page.getByRole("option", { name: "审核人员" }).click();
  await button(page, "保存模板").click();
  await expect(dialog).toHaveCount(0);
  await button(page, "添加授权").click();
  await dialog.getByRole("combobox", { name: "角色模板" }).click();
  await page.getByRole("option", { name: "测试审核组" }).click();
  await expect(
    dialog.getByRole("checkbox", { name: /activate/ }),
  ).toBeChecked();
  await expect(
    dialog.getByRole("checkbox", { name: /publish/ }),
  ).not.toBeChecked();
  await page.keyboard.press("Escape");
  await button(page, "角色模板").click();
  await dialog.getByRole("combobox", { name: "管理模板" }).click();
  await page.getByRole("option", { name: "测试审核组" }).click();
  await button(page, "删除模板").click();
  await confirm(page);
  await expect(dialog).toHaveCount(0);
});
test("selective sync submits for an independent reviewer and records approval", async ({
  page,
  browser,
}) => {
  await login(page);
  await button(page, "跨环境同步").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox").click();
  await page.getByRole("option", { name: "dev / default" }).click();
  await dialog.getByLabel("mail.title").check();
  await expect(dialog).not.toContainText("mail.key");
  await dialog.getByLabel("同步原因").fill("Sync staging");
  await dialog.getByRole("button", { name: /预览同步/ }).click();
  await button(page, "提交审核").click();
  await expect(page.getByText("Sync staging", { exact: true })).toBeVisible();
  await page.getByLabel("审核意见").fill("self");
  await expect(button(page, "审核通过并激活")).toBeDisabled();
  const second = await browser.newPage();
  try {
    await login(second, "observer");
    await second.getByLabel("审核意见").fill("Approved staging");
    await button(second, "审核通过并激活").click();
    await confirm(second);
    await expect(second.getByLabel("审核意见")).toHaveCount(0);
    await page.reload();
    await button(page, "全部展开").click();
    await expect(page.getByLabel("title", { exact: true })).toHaveValue(
      "Before",
    );
    await button(page, "发布历史").click();
    await button(page, "查看详情").first().click();
    await expect(dialog).toContainText("Approved staging");
  } finally {
    await second.close();
  }
});
test("renewal guardrails and incident handling on a narrow screen", async ({
  page,
}) => {
  await login(page);
  await button(page, "接入凭据").click();
  await page.getByRole("button", { name: /自动续期 · 未启用/ }).click();
  await page.getByLabel("到期前自动轮换").check();
  await page.getByLabel("提前小时数").fill("12");
  await page.getByLabel("新凭据有效小时数").fill("4");
  await button(page, "保存策略").click();
  await confirm(page);
  await expect(page.getByRole("dialog")).toContainText("至少为其两倍");
  await page.getByLabel("新凭据有效小时数").fill("72");
  await button(page, "保存策略").click();
  await confirm(page);
  await expect(
    page.getByRole("button", { name: /自动续期 · 已启用/ }),
  ).toBeVisible();
  await button(page, "告警中心").click();
  const row = page
    .locator('[data-slot="item"]')
    .filter({ hasText: "24 小时内到期" })
    .first();
  await row.getByRole("button", { name: "确认处理" }).click();
  await confirm(page);
  await expect(row).toContainText("已确认");
  await row.getByRole("button", { name: /静默 1 小时/ }).click();
  await confirm(page);
  await expect(row).toContainText("静默至");
  await row.getByRole("button", { name: "取消静默" }).click();
  await confirm(page);
  await expect(row).not.toContainText("静默至");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("tab", { name: "恢复记录" }).click();
  await expect(page.getByText("probe", { exact: false }).first()).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(390);
});
