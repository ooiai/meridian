import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { parse } from "yaml";

test("isolated visual structure, contract gate, imports, downloads and deletes", async ({
  page,
}) => {
  const {
    MERIDIAN_DEPLOYMENT,
    MERIDIAN_BIN: binary,
    MERIDIAN_E2E_ORIGIN: origin,
    MERIDIAN_E2E_PASSWORD_FILE: password,
  } = process.env;
  test.skip(
    MERIDIAN_DEPLOYMENT !== "local-test" ||
      process.env.MERIDIAN_ADMIN_BIND !== "127.0.0.1:36621" ||
      !binary ||
      origin !== "http://meridian.localhost:18608" ||
      !password,
  );
  test.setTimeout(90000);
  const project = "editor-ui-" + Date.now();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  const preview = dialog.getByRole("button", { name: "预览变更" });
  const publish = button("确认发布");
  const activate = async () => {
    await publish.click();
    await expect(dialog).toHaveCount(0);
    await page
      .getByRole("checkbox", { name: "确认旧服务和任务已排空" })
      .check();
    await button("激活").click();
    await expect(button("激活")).toHaveCount(0);
  };
  async function review(updateInventory = false) {
    await dialog.getByLabel("变更原因").fill("Isolated editor check");
    const response = page.waitForResponse(
      (r) => r.url().endsWith("/config/preview"),
      { timeout: 6000 },
    );
    await preview.click();
    const result = await response;
    expect(result.status()).toBe(200);
    if (updateInventory) {
      const { contract, compatible } = await result.json();
      expect(compatible).toBe(false);
      await expect(publish).toBeDisabled();
      // The synthetic build belongs only to this disposable project.
      execFileSync(binary!, ["provision", "developer"], {
        input: JSON.stringify({
          op: "inventory",
          login: "developer",
          project,
          cluster_id: cluster,
          hours: 1,
          builds: { fixture: [contract] },
        }),
        stdio: ["pipe", "ignore", "ignore"],
      });
      await button("取消").click();
      await preview.click();
    }
    await expect(publish).toBeEnabled();
  }
  async function upload(ext: string, body: string) {
    await button("导入配置").click();
    await dialog.getByLabel("选择或拖入配置文件").setInputFiles({
      name: "settings." + ext,
      mimeType: "text/plain",
      buffer: Buffer.from(body),
    });
    await expect(dialog.getByLabel("配置文本")).toHaveValue(body);
  }
  await page.goto(origin!);
  await page.getByLabel("账号").fill("developer");
  await page.getByLabel("密码").fill(readFileSync(password!, "utf8").trim());
  await button("登录").click();
  await button("项目管理").click();
  await dialog.getByLabel("初始负责人").fill("developer");
  for (const [name, value] of Object.entries({
    project,
    environment: "dev",
    application: "app",
    cluster: "default",
    group: "runtime",
    name: "label",
  })) {
    await dialog.locator('[name="' + name + '"]').fill(value);
  }
  await dialog.getByRole("button", { name: "确认" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "确认" })
    .click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole("combobox", { name: /项目与集群/ }).click();
  const option = page.getByRole("option", {
    name: project + " / dev / app / default",
  });
  const cluster = await option.getAttribute("data-cluster");
  await option.click();
  await page.getByLabel("label", { exact: true }).fill("first");
  await page.getByPlaceholder("变更原因").fill("Initial form release");
  await button("预览变更").click();
  await activate();
  await expect(page.getByLabel("label", { exact: true })).toHaveValue("first");
  await upload("yaml", "runtime:\n  label: hello\n  timeout: 30");
  await dialog.getByRole("checkbox", { name: /识别新增字段/ }).check();
  await review(true);
  await expect(dialog).toContainText("新增 · runtime.timeout");
  await activate();
  await expect(page.getByLabel("timeout")).toHaveValue("30");
  for (const ext of ["json", "yaml", "yml"]) {
    await button("导出配置").click();
    await dialog
      .getByRole("tab", { name: ext.toUpperCase(), exact: true })
      .click();
    const file = page.waitForEvent("download");
    await button("下载文件").click();
    const saved = await file;
    expect(saved.suggestedFilename()).toMatch(new RegExp("[.]" + ext + "$"));
    const text = readFileSync(await saved.path(), "utf8");
    expect(ext === "json" ? JSON.parse(text) : parse(text)).toEqual({
      runtime: { label: "hello", timeout: 30 },
    });
  }
  for (const [format, value] of [
    ["json", '{"runtime":{"label":"next"}}'],
    ["yml", "runtime:\n  label: final"],
  ]) {
    await upload(format, value);
    await review();
    await publish.click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByLabel("timeout")).toHaveValue("30");
  }
  await button("编辑文本").click();
  await dialog.getByRole("tab", { name: "YAML", exact: true }).click();
  await expect(dialog.getByLabel("配置文本")).toHaveValue(/label: final/);
  await dialog.getByLabel("配置文本").fill("runtime:\n  label: x\n  label: y");
  await dialog.getByLabel("变更原因").fill("Duplicate key");
  await preview.click();
  await expect(dialog.getByRole("alert")).toContainText("重复键");
  await button("取消").click();
  await button("新增字段").click();
  await dialog.getByLabel("字段名称").fill("enabled");
  await dialog.getByRole("combobox", { name: "字段类型" }).click();
  await page.getByRole("option", { name: "布尔值" }).click();
  await dialog.getByRole("combobox", { name: "字段值" }).click();
  await page.getByRole("option", { name: "true" }).click();
  await review(true);
  await activate();
  await expect(page.getByRole("checkbox", { name: "enabled" })).toBeChecked();
  await button("配置结构").click();
  await button("新增配置集").click();
  await dialog.getByLabel("新配置集名称").fill("worker");
  await dialog.getByLabel("字段名称").fill("name");
  await dialog.getByLabel("字段值").fill("sample");
  await review(true);
  await activate();
  const field = page
    .getByRole("row")
    .filter({ hasText: "worker.name" })
    .getByRole("button", { name: "编辑字段" });
  await field.click();
  await dialog.getByLabel("最多字节").fill("20");
  await dialog.getByRole("checkbox", { name: "可选字段" }).check();
  await review(true);
  await expect(dialog).toContainText("max 20");
  await activate();
  await field.click();
  await dialog.getByRole("combobox", { name: "操作" }).click();
  await page.getByRole("option", { name: /移除值/ }).click();
  await review();
  await publish.click();
  await expect(dialog).toHaveCount(0);
  await field.click();
  await dialog.getByRole("combobox", { name: "操作" }).click();
  await page.getByRole("option", { name: /删除字段定义/ }).click();
  await review(true);
  await expect(dialog).toContainText("删除 · worker.name");
  await activate();
  await page.reload();
  await expect(page.getByRole("table")).toContainText("runtime.timeout");
  await expect(field).toHaveCount(0);
});
