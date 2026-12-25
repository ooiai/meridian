import { replaceCode } from "./code-editor";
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
  await page.getByRole("button", { name: "登录", exact: true }).click();
  const scope = page.getByRole("combobox", { name: /项目与集群/ });
  await scope.click();
  await page
    .locator(
      `[role="option"][data-cluster="${process.env.MERIDIAN_E2E_CLUSTER}"]`,
    )
    .click();
  await page.getByRole("button", { name: "配置管理", exact: true }).click();
  const expand = page.getByRole("button", { name: "全部展开" });
  await expand.click();
  const previous = await page.getByLabel("subject_prefix").inputValue();
  await page.getByLabel("subject_prefix").fill(title);
  await page.getByPlaceholder("变更原因").fill("Isolated console acceptance");
  await page.getByRole("button", { name: "预览变更" }).click();
  const modal = page.getByRole("dialog");
  await expect(modal).toContainText(title);
  const published = page.waitForResponse("**/apiv1/config/publish");
  await modal.getByRole("button", { name: "确认发布" }).click();
  expect((await published).status()).toBe(200);
  await expect(modal).toHaveCount(0);
  await expect(page.getByLabel("subject_prefix")).toHaveValue(title);
  await page.reload();
  await expand.click();
  await expect(page.getByLabel("subject_prefix")).toHaveValue(title);
  const v = (await page.locator(".facts b").first().innerText()).slice(1);
  await page.getByRole("button", { name: "运行实例" }).click();
  await expect(page.locator("tbody tr")).toHaveCount(2);
  const index = (await page.locator("th").allTextContents()).indexOf(
    "已应用版本",
  );
  await expect(async () => {
    await page.getByRole("button", { name: "刷新" }).click();
    await expect(
      page.locator("tbody tr td:nth-child(" + (index + 1) + ")"),
    ).toHaveText([v, v], { timeout: 1500 });
  }).toPass({ timeout: 20000 });
  await page.getByRole("button", { name: "配置管理", exact: true }).click();
  await page.getByRole("tab", { name: "字段管理" }).click();
  await expect(page.locator("table")).toContainText("messaging.from_name");
  await page.getByRole("button", { name: "发布历史" }).click();
  await page.getByRole("button", { name: "恢复此版本" }).first().click();
  await expect(modal).toContainText(previous);
  await modal.getByRole("button", { name: "确认发布" }).click();
  await expect(modal).toHaveCount(0);
  await page.getByRole("button", { name: "配置管理" }).click();
  await expand.click();
  await expect(page.getByLabel("subject_prefix")).toHaveValue(previous);
  await page.getByRole("button", { name: "项目管理" }).click();
  const project = "browser-" + Date.now();
  await page.getByRole("button", { name: "新建项目" }).click();
  await modal.getByRole("tab", { name: "字段规则 JSON" }).click();
  for (const [name, value] of Object.entries({
    project,
    environment: "dev",
    application: "app",
    cluster: "other",
  })) {
    await modal.locator(`[name="${name}"]`).fill(value);
  }
  await replaceCode(
    modal.getByRole("textbox", { name: "字段规则 JSON" }),
    JSON.stringify({
      runtime: {
        required: true,
        fields: { title: { kind: "string", mode: "hot", editable: true } },
      },
    }),
  );
  await modal.getByRole("button", { name: "确认" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "确认" })
    .click();
  await expect(modal).toHaveCount(0);
  await page.getByRole("button", { name: "配置管理" }).click();
  await scope.click();
  await page
    .getByRole("option", { name: project + " / dev / app / other" })
    .click();
  await expand.click();
  await expect(page.getByLabel("subject_prefix")).toHaveCount(0);
  await page.goBack();
  await expand.click();
  await expect(page.getByLabel("subject_prefix")).toHaveValue(previous);
  await page.goBack();
  await expect(page.getByRole("heading", { name: "项目管理" })).toBeVisible();
  await page.goBack();
  await expand.click();
  await expect(page.getByLabel("subject_prefix")).toHaveValue(previous);
  const other = await page.context().newPage();
  await other.goto(page.url());
  await other.getByRole("button", { name: "全部展开" }).click();
  await expect(other.getByLabel("subject_prefix")).toHaveValue(previous);
  await page.getByLabel("subject_prefix").fill("Draft");

  await page.getByRole("button", { name: /退出/ }).click();
  await expect(page.getByRole("alertdialog")).toContainText(
    "未发布的修改将丢失",
  );
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "取消" })
    .click();
  await expect(page.getByLabel("subject_prefix")).toHaveValue("Draft");
  await page.getByRole("button", { name: /退出/ }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "确认" })
    .click();
  await expect(other.getByLabel("账号")).toBeVisible();
  await expect(page.getByLabel("账号")).toBeVisible();
});
