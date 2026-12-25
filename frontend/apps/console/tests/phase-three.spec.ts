import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
const {
  MERIDIAN_DEPLOYMENT,
  MERIDIAN_E2E_ORIGIN: origin,
  MERIDIAN_E2E_CLUSTER: cluster,
  MERIDIAN_E2E_PASSWORD_FILE: file,
  MERIDIAN_E2E_OPERATIONS: ops,
} = process.env;
test.skip(
  MERIDIAN_DEPLOYMENT !== "local-test" ||
    origin !== "http://meridian.localhost:18608" ||
    !cluster ||
    !file ||
    !ops,
);
test("enterprise sign-in, health and verified backup on mobile", async ({
  page,
}) => {
  test.setTimeout(45000);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await page.goto(origin!);
  await button("企业单点登录").click();
  await expect(page.getByRole("heading", { name: "工作台" })).toBeVisible();
  await button("系统状态").click();
  await expect(page.getByText("PostgreSQL", { exact: true })).toBeVisible();
  await button("备份并验证").click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "确认" })
    .click();
  await expect(async () => {
    await button("刷新").click();
    await expect(page.getByText("恢复验证通过", { exact: true })).toHaveCount(
      2,
      {
        timeout: 1500,
      },
    );
  }).toPass({ timeout: 32000 });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(390);
});
test("select one canary, check status, cancel to a higher version and cancel a schedule", async ({
  page,
}) => {
  test.setTimeout(55000);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  await page.goto(origin!);
  await page.getByLabel("账号").fill("developer");
  await page.getByLabel("密码").fill(readFileSync(file!, "utf8").trim());
  await button("登录").click();
  await expect(button("配置管理")).toBeVisible();
  await page.goto(origin + "/?tab=current&cluster=" + cluster);
  await button("全部展开").click();
  const prefix = page.getByLabel("subject_prefix");
  const previous = await prefix.inputValue();
  for (const kind of ["灰度发布", "定时发布"]) {
    await prefix.fill("Trial-" + Date.now());
    await page.getByPlaceholder("变更原因").fill("Isolated delivery");
    await button("预览变更").click();
    await dialog.getByRole("combobox", { name: "发布方式" }).click();
    await page.getByRole("option", { name: kind }).click();
    if (kind === "灰度发布") {
      await dialog.getByLabel("dev-1").check();
    } else {
      const date = new Date(Date.now() + 3600000);
      const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 16);
      await dialog.getByLabel(/发布时间/).fill(local);
    }
    await button("核对发布计划").click();
    await expect(dialog.getByText("已核对发布计划")).toBeVisible();
    await button(kind === "灰度发布" ? "开始灰度" : "确认定时发布").click();
    await expect(dialog).toHaveCount(0);
    if (kind === "灰度发布") {
      await expect(async () => {
        await button("刷新").click();
        await expect(page.getByText(/已应用 1 \/ 1/)).toBeVisible({
          timeout: 1500,
        });
      }).toPass({ timeout: 23000 });
      await button("撤回灰度").click();
    } else {
      await button("取消计划").click();
    }
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "确认" })
      .click();
    await expect(
      page.getByText("Isolated delivery", { exact: true }),
    ).toHaveCount(0);
    await expect(prefix).toHaveValue(previous);
  }
});
