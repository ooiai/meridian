import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";

test("project directory, cluster template, freeze, grant, edit and revoke", async ({
  page,
  browser,
}) => {
  const {
    MERIDIAN_DEPLOYMENT,
    MERIDIAN_E2E_ORIGIN: origin,
    MERIDIAN_E2E_PASSWORD_FILE: file,
  } = process.env;
  test.skip(
    MERIDIAN_DEPLOYMENT !== "local-test" ||
      origin !== "http://meridian.localhost:18608" ||
      !file,
  );
  test.setTimeout(60000);
  const project = "directory-" + Date.now();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const modal = page.getByRole("dialog");
  const confirm = page
    .getByRole("alertdialog")
    .getByRole("button", { name: "确认" });
  const save = async () => {
    await modal.getByRole("button", { name: "确认" }).click();
    await confirm.click();
    await expect(modal).toHaveCount(0);
  };
  await page.goto(origin!);
  await page.getByLabel("账号").fill("developer");
  await page.getByLabel("密码").fill(readFileSync(file!, "utf8").trim());
  await button("登录").click();
  await expect(page.getByRole("heading", { name: "工作台" })).toBeVisible();
  await expect(page.getByText("最近发布", { exact: true })).toBeVisible();
  await button("项目管理").click();
  await button("新建项目").click();
  for (const [key, value] of Object.entries({
    project,
    environment: "dev",
    application: "app",
    cluster: "primary",
    group: "runtime",
    name: "title",
  })) {
    await modal.locator('[name="' + key + '"]').fill(value);
  }
  await save();
  await page.getByPlaceholder("搜索项目、环境、应用、集群或成员").fill(project);
  await button("查看集群").click();
  await button("新增集群").click();
  for (const [key, value] of Object.entries({
    environment: "dev",
    application: "app",
    cluster: "second",
  })) {
    await modal.locator('[name="' + key + '"]').fill(value);
  }
  await expect(modal.getByLabel("复用字段结构")).toContainText("primary");
  await save();
  await expect(page.locator("tbody tr")).toHaveCount(2);
  await page.reload();
  await expect(page.getByRole("heading", { name: project })).toBeVisible();
  await button("冻结项目").click();
  await confirm.click();
  await expect(button("新增集群")).toBeDisabled();
  await button("解冻项目").click();
  await confirm.click();
  await expect(button("新增集群")).toBeEnabled();
  const second = page.getByRole("row").filter({ hasText: "second" });
  await second.getByRole("button", { name: "授权" }).click();
  await modal.getByLabel("成员账号").click();
  await page.getByRole("option", { name: "observer" }).click();
  await modal.getByRole("checkbox", { name: "read" }).check();
  await save();
  await expect(second).toContainText("observer");
  await button("成员与权限").click();
  await page
    .getByRole("row")
    .filter({ hasText: "observer" })
    .getByRole("button", { name: "权限详情" })
    .click();
  const row = page.getByRole("row").filter({ hasText: project });
  await expect(row).toContainText("读取配置");
  await row.getByRole("button", { name: "编辑" }).click();
  await expect(modal.getByRole("checkbox", { name: "read" })).toBeChecked();
  await modal.getByRole("checkbox", { name: "audit" }).check();
  await save();
  await expect(row).toContainText("查看审计");
  const reader = await browser.newPage();
  try {
    await reader.goto(origin!);
    await reader.getByLabel("账号").fill("observer");
    await reader.getByLabel("密码").fill(readFileSync(file!, "utf8").trim());
    await reader.getByRole("button", { name: "登录", exact: true }).click();
    await expect(reader.getByRole("heading", { name: "工作台" })).toBeVisible();
    await expect(reader.getByRole("button", { name: "项目管理" })).toHaveCount(
      0,
    );
    await reader.getByRole("combobox", { name: "项目与集群" }).click();
    await reader
      .getByRole("option", { name: project + " / dev / app / second" })
      .click();
    await reader.getByRole("button", { name: "审计日志" }).click();
    await expect(reader.locator("tbody")).toContainText("成员授权");
    await row.getByRole("button", { name: "撤销" }).click();
    await confirm.click();
    await expect(row).toHaveCount(0);
    await expect(reader.locator("tbody")).toContainText("成员授权");
    const denied = reader.waitForResponse("**/apiv1/config/audit");
    await reader.getByRole("button", { name: "刷新" }).click();
    expect((await denied).status()).toBe(403);
    await expect(reader.getByText(/当前操作权限不足/)).toBeVisible();
    await expect(reader.locator("tbody")).toHaveCount(0);
    await reader.reload();
    await expect(
      reader.getByRole("combobox", { name: "项目与集群" }),
    ).not.toContainText(project);
    await expect(
      reader.getByText("该集群不存在或访问权限已失效"),
    ).toBeVisible();
    await expect(reader.locator("tbody")).toHaveCount(0);
  } finally {
    await reader.close();
  }

  await button("项目管理").click();
  const search = page.getByPlaceholder("搜索项目、环境、应用、集群或成员");
  await search.fill(project);
  await button("查看集群").click();
  await button("资源管理").click();
  await button("归档").click();
  await confirm.click();
  await expect(modal).toHaveCount(0);
  await expect(button("冻结项目")).toHaveCount(0);
  await page.goBack();
  await search.fill(project);
  await expect(page.getByText("没有匹配的记录")).toBeVisible();
  await page.getByRole("tab", { name: /已归档/ }).click();
  await button("恢复归档").click();
  const confirmation = page.getByRole("alertdialog");
  await expect(confirmation).toContainText(project);
  await confirmation.getByRole("button", { name: "取消" }).click();
  await button("恢复归档").click();
  const restored = page.waitForResponse("**/apiv1/config/resource");
  await confirm.click();
  expect((await restored).status()).toBe(200);
  await expect(page.getByText("没有匹配的记录")).toBeVisible();
  await page.getByRole("tab", { name: /未归档/ }).click();
  await expect(
    page.getByRole("row").filter({ hasText: project }),
  ).toContainText("启用");
  await button("工作台").click();
  await page.getByRole("combobox", { name: "项目与集群" }).click();
  await expect(
    page.getByRole("option", { name: project + " / dev / app / primary" }),
  ).toBeVisible();
});
