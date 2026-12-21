import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
test("login, select cluster, edit, preview, publish, verify two replicas, logout", async ({
  page,
}) => {
  test.skip(
    !process.env.MERIDIAN_E2E_PASSWORD_FILE ||
      !process.env.MERIDIAN_E2E_CLUSTER,
  );
  const title = "Test-" + Date.now();
  await page.goto(
    process.env.MERIDIAN_E2E_ORIGIN ?? "http://meridian.localhost:8608",
  );
  await page.getByLabel("账号").fill("developer");
  await page
    .getByLabel("密码")
    .fill(readFileSync(process.env.MERIDIAN_E2E_PASSWORD_FILE!, "utf8").trim());
  await page.getByRole("button", { name: "登录" }).click();
  const scope = page.getByRole("combobox", { name: /项目与集群/ });
  await scope.click();
  await page
    .locator(
      `[role="option"][data-cluster="${process.env.MERIDIAN_E2E_CLUSTER}"]`,
    )
    .click();
  const previous = await page.getByLabel("subject_prefix").inputValue();
  await page.getByLabel("subject_prefix").fill(title);
  await page.getByPlaceholder("变更原因").fill("Isolated console acceptance");
  await page.getByRole("button", { name: "预览变更" }).click();
  const modal = page.getByRole("dialog");
  await expect(modal).toContainText(title);
  await modal.getByRole("button", { name: "确认发布" }).click();
  await expect(modal).toHaveCount(0);
  await page.reload();
  await expect(page.getByLabel("subject_prefix")).toHaveValue(title);
  const v = (await page.locator(".facts b").first().innerText()).slice(1);
  await page.getByRole("button", { name: "运行实例" }).click();
  await expect(page.locator("tbody tr")).toHaveCount(2);
  const index = (await page.locator("th").allTextContents()).indexOf(
    "已应用版本",
  );
  await expect(
    page.locator("tbody tr td:nth-child(" + (index + 1) + ")"),
  ).toHaveText([v, v], { timeout: 20000 });
  await page.getByRole("button", { name: "字段管理" }).click();
  await expect(page.locator("table")).toContainText("messaging.from_name");
  await page.getByRole("button", { name: "发布记录" }).click();
  await page.getByRole("button", { name: "恢复此版本" }).first().click();
  await expect(modal).toContainText(previous);
  await modal.getByRole("button", { name: "确认发布" }).click();
  await expect(modal).toHaveCount(0);
  await page.getByRole("button", { name: "运行配置" }).click();
  await expect(page.getByLabel("subject_prefix")).toHaveValue(previous);
  await page.getByRole("button", { name: "项目管理" }).click();
  const project = "browser-" + Date.now();
  await modal.getByLabel("初始负责人").fill("developer");
  await modal.getByRole("tab", { name: "字段规则 JSON" }).click();
  for (const [name, value] of Object.entries({
    project,
    environment: "dev",
    application: "app",
    cluster: "other",
    schema: JSON.stringify({
      runtime: {
        required: true,
        fields: { title: { kind: "string", mode: "hot", editable: true } },
      },
    }),
  })) {
    await modal.locator('[name="' + name + '"]').fill(value);
  }
  await modal.getByRole("button", { name: "确认" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "确认" })
    .click();
  await expect(modal).toHaveCount(0);
  await scope.click();
  await page
    .getByRole("option", { name: project + " / dev / app / other" })
    .click();
  await expect(page.getByLabel("subject_prefix")).toHaveCount(0);
  await page.goBack();
  await expect(page.getByLabel("subject_prefix")).toHaveValue(previous);
  const other = await page.context().newPage();
  await other.goto(page.url());
  await expect(other.getByLabel("subject_prefix")).toHaveValue(previous);
  await page.getByRole("button", { name: /退出/ }).click();
  await expect(other.getByLabel("账号")).toBeVisible();
  await expect(page.getByLabel("账号")).toBeVisible();
});
