import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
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
    !file ||
    !project,
);

test("configure channels and alert rules with scoped, redacted delivery history", async ({
  page,
}) => {
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  const dialog = page.getByRole("dialog");
  const tab = (name: string) =>
    page.getByRole("tab", { name: new RegExp(name) }).click();
  const kind = async (name: string) => {
    await dialog.getByLabel("渠道类型").click();
    await page.getByRole("option", { name, exact: true }).click();
  };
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
  await click("告警通知");
  await click("添加渠道");
  await expect(dialog.getByLabel("端口")).toHaveValue("465");
  await dialog.getByLabel("加密方式").click();
  await page.getByRole("option", { name: "STARTTLS" }).click();
  await expect(dialog.getByLabel("端口")).toHaveValue("587");
  await kind("钉钉");
  await expect(dialog.getByLabel(/加签密钥/)).toBeVisible();
  await kind("企业微信");
  await expect(dialog.getByLabel(/加签密钥/)).toHaveCount(0);
  await kind("Webhook");
  await dialog.getByLabel("渠道名称").fill("值班组");
  await dialog
    .getByLabel("Webhook 地址")
    .fill("https://hooks.test:18443/hook?token=" + randomUUID());
  await click("保存");
  await expect(
    page.locator('[data-slot="item-title"]').filter({ hasText: "值班组" }),
  ).toBeVisible();
  await page.reload();
  await click("编辑");
  await expect(dialog.getByLabel("Webhook 地址")).toHaveValue("");
  await dialog.getByLabel("渠道名称").fill("运维组");
  await click("保存");
  await expect(
    page.locator('[data-slot="item-title"]').filter({ hasText: "运维组" }),
  ).toBeVisible();
  await click("试发");
  const sent = page.waitForResponse("**/apiv1/config/notify");
  await click("确认");
  expect((await sent).status()).toBe(200);
  await tab("发送记录");
  await expect(page.locator("tbody")).toContainText("运维组");
  await expect(page.locator("tbody")).toContainText(
    process.env.MERIDIAN_E2E_NOTIFY ? "发送成功" : "连接或认证失败",
  );
  await tab("告警规则");
  await click("新建规则");
  await dialog.getByLabel("规则名称").fill("配置异常");
  await click("保存");
  await expect(dialog.getByRole("alert")).toContainText("至少选择");
  await dialog.getByLabel("应用失败").check();
  await dialog.getByLabel("运维组").check();
  await dialog.getByLabel(/重复提醒间隔/).fill("0");
  await click("保存");
  await expect(
    page.locator('[data-slot="item-title"]').filter({ hasText: "配置异常" }),
  ).toBeVisible();
  await expect(page.getByText("正常运行", { exact: true })).toBeVisible();
  await tab("通知渠道");
  await click("编辑");
  await dialog.getByLabel("启用渠道").uncheck();
  await expect(dialog.getByRole("alert")).toContainText(
    "配置异常（将无法发送）",
  );
  await dialog.getByLabel("已了解影响，确认停用").check();
  await click("保存");
  await expect(page.getByText(/以下规则无法发送通知/)).toBeVisible();
  await tab("告警规则");
  await expect(page.getByText("无可用通知渠道", { exact: true })).toBeVisible();
  await click("编辑");
  await click("保存");
  await expect(dialog.getByRole("alert")).toContainText(
    "至少选择一个已启用渠道",
  );
  await expect(dialog.getByLabel("应用失败")).toBeChecked();
  await dialog.getByLabel("启用规则").uncheck();
  await click("保存");
  await expect(page.getByText("已停用", { exact: true })).toBeVisible();
  await tab("通知渠道");
  await expect(
    page.getByRole("button", { name: "删除", exact: true }),
  ).toBeDisabled();
  await page.setViewportSize({ width: 390, height: 844 });
  await tab("告警规则");
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(390);
  await click("删除");
  await click("确认");
  await expect(page.getByText("尚未设置告警规则")).toBeVisible();
  await tab("通知渠道");
  await click("删除");
  await click("确认");
  await expect(page.getByText("尚未添加通知渠道")).toBeVisible();
});
