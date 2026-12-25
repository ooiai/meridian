import { code, replaceCode } from "./code-editor";
import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { parse } from "yaml";

test("isolated visual structure, dynamic releases, imports, downloads and deletes", async ({
  page,
}) => {
  const {
    MERIDIAN_DEPLOYMENT,
    MERIDIAN_E2E_ORIGIN: origin,
    MERIDIAN_E2E_PASSWORD_FILE: password,
  } = process.env;
  test.skip(
    MERIDIAN_DEPLOYMENT !== "local-test" ||
      process.env.MERIDIAN_ADMIN_BIND !== "127.0.0.1:36621" ||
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
  const release = async () => {
    await publish.click();
    await expect(dialog).toHaveCount(0);
    await expect(button("激活")).toHaveCount(0);
  };
  async function review() {
    await expect(dialog.getByLabel("新契约版本")).toHaveCount(0);
    await dialog.getByLabel("变更原因").fill("Isolated editor check");
    const response = page.waitForResponse(
      (r) => r.url().endsWith("/config/preview"),
      { timeout: 6000 },
    );
    await preview.click();
    const result = await response;
    expect(result.status()).toBe(200);
    const resultBody = await result.json();
    expect(resultBody.mode).toBe("hot");
    expect(result.request().postDataJSON().structure?.version).toBeUndefined();
    await expect(publish).toBeEnabled();
  }
  async function upload(ext: string, body: string) {
    await button("导入配置").click();
    await dialog.getByLabel("选择或拖入配置文件").setInputFiles({
      name: "settings." + ext,
      mimeType: "text/plain",
      buffer: Buffer.from(body),
    });
    await expect.poll(() => code(dialog.getByLabel("配置文本"))).toBe(body);
  }
  await page.goto(origin!);
  await page.getByLabel("账号").fill("developer");
  await page.getByLabel("密码").fill(readFileSync(password!, "utf8").trim());
  await button("登录").click();
  await button("项目管理").click();
  await button("新建项目").click();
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
  await button("配置管理").click();
  await page.getByRole("combobox", { name: /项目与集群/ }).click();
  const option = page.getByRole("option", {
    name: project + " / dev / app / default",
  });
  await option.click();
  await button("配置管理").click();
  await button("全部展开").click();
  await page.getByLabel("label", { exact: true }).fill("first");
  await page.getByPlaceholder("变更原因").fill("Initial form release");
  await button("预览变更").click();
  await release();
  await expect(page.getByLabel("label", { exact: true })).toHaveValue("first");
  await upload("yaml", "runtime:\n  label: hello\n  timeout: 30");
  await expect(
    dialog.getByRole("checkbox", { name: /识别新增字段/ }),
  ).toBeChecked();
  await review();
  await expect(dialog).toContainText("新增 · runtime.timeout");
  await release();
  await expect(page.getByLabel("timeout")).toHaveValue("30");
  for (const ext of ["json", "yaml", "yml"]) {
    await button("导出配置").click();
    await dialog
      .getByRole("tab", { name: ext.toUpperCase(), exact: true })
      .click();
    await expect(
      dialog.getByRole("textbox", { name: "配置文本" }),
    ).toHaveAttribute("aria-readonly", "true");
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
  await page.getByRole("tab", { name: "源码视图" }).click();
  await page.getByRole("tab", { name: "YAML", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "配置文本" });
  await expect.poll(() => code(editor)).toContain("label: final");
  await replaceCode(editor, "runtime:\n  label: x\n  label: y");
  await page.getByLabel("变更原因").fill("Duplicate key");
  await button("预览变更").click();
  await expect(page.getByRole("alert")).toContainText("重复键");
  await button("返回表单").click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "确认" })
    .click();
  await page.getByRole("tab", { name: "源码视图" }).click();
  await page.getByRole("tab", { name: "YAML", exact: true }).click();
  await replaceCode(editor, "runtime:\n  label: source\n  timeout: 30");
  await page.getByLabel("变更原因").fill("Source update");
  await button("预览变更").click();
  await release();
  await page.getByRole("tab", { name: "表单视图" }).click();
  await button("全部展开").click();
  await expect(page.getByLabel("label", { exact: true })).toHaveValue("source");
  await button("新增字段").click();
  await dialog.getByLabel("字段名称").fill("enabled");
  await dialog.getByRole("combobox", { name: "字段类型" }).click();
  await page.getByRole("option", { name: "布尔值" }).click();
  await dialog.getByRole("combobox", { name: "字段值" }).click();
  await page.getByRole("option", { name: "true" }).click();
  await review();
  await release();
  await expect(page.getByRole("checkbox", { name: "enabled" })).toBeChecked();
  await page.getByRole("tab", { name: "字段管理" }).click();
  await button("新增配置集").click();
  await dialog.getByLabel("新配置集名称").fill("worker");
  await dialog.getByLabel("字段名称").fill("name");
  await dialog.getByLabel("字段值").fill("sample");
  await review();
  await release();
  const field = page
    .getByRole("row")
    .filter({ hasText: "worker.name" })
    .getByRole("button", { name: "编辑字段" });
  await field.click();
  await dialog.getByLabel("最多字节").fill("20");
  await dialog.getByRole("checkbox", { name: "可选字段" }).check();
  await review();
  await expect(dialog).toContainText("max 20");
  await release();
  await field.click();
  await dialog.getByRole("combobox", { name: "操作" }).click();
  await page.getByRole("option", { name: /移除值/ }).click();
  await review();
  await publish.click();
  await expect(dialog).toHaveCount(0);
  await field.click();
  await dialog.getByRole("combobox", { name: "操作" }).click();
  await page.getByRole("option", { name: /删除字段定义/ }).click();
  await review();
  await expect(dialog).toContainText("删除 · worker.name");
  await release();
  await page.reload();
  await expect(page.getByRole("table")).toContainText("runtime.timeout");
  await expect(field).toHaveCount(0);
  await button("发布历史").click();
  await button("恢复此版本").first().click();
  await expect(dialog).toContainText("新增 · worker.name");
  await release();
  await button("配置管理").click();
  await page.getByRole("tab", { name: "字段管理" }).click();
  await expect(field).toBeVisible();
  await page.getByRole("tab", { name: "表单视图" }).click();
  await upload(
    "yaml",
    'zeta:\n  second: 2\n  first: 1\nalpha:\n  title: text\n  "9": 9\n  "2": 2',
  );
  await review();
  await release();
  await button("全部展开").click();
  const fields = page.locator("[data-field]");
  const order = () =>
    fields.evaluateAll((rows) =>
      rows.map((row) => row.getAttribute("data-field")),
    );
  const initial = [
    "runtime.label",
    "runtime.timeout",
    "runtime.enabled",
    "worker.name",
    "zeta.second",
    "zeta.first",
    "alpha.title",
    "alpha.9",
    "alpha.2",
  ];
  await expect.poll(order).toEqual(initial);
  await button("调整顺序").click();
  const orderFields = dialog.locator("[data-order-field]");
  const toggle = (name: string) =>
    dialog.getByRole("button", { name: new RegExp("^" + name + " ") });
  await expect(orderFields).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(button("上移 runtime")).toBeDisabled();
  await dialog.getByRole("button", { name: "全部展开" }).click();
  await expect(orderFields).toHaveCount(initial.length);
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await expect(button("下移 zeta.first")).toBeDisabled();
  await dialog.getByRole("button", { name: "全部折叠" }).click();
  await expect(orderFields).toHaveCount(0);
  await expect(button("保存顺序")).toBeDisabled();
  await toggle("zeta").click();
  await button("上移 zeta").click();
  await expect(toggle("zeta")).toHaveAttribute("aria-expanded", "true");
  await button("取消").click();
  await expect.poll(order).toEqual(initial);
  await page.setViewportSize({ width: 1440, height: 900 });
  await button("调整顺序").click();
  const handle = (path: string) =>
    dialog.getByTitle("拖动 " + path, { exact: true });
  await expect(orderFields).toHaveCount(0);
  await toggle("zeta").click();
  await toggle("runtime").click();
  await handle("zeta.second").dragTo(handle("runtime.enabled"));
  await expect(button("保存顺序")).toBeDisabled();
  await dialog.getByRole("button", { name: "全部折叠" }).click();
  await handle("zeta").dragTo(handle("worker"));
  await toggle("zeta").click();
  await handle("zeta.second").dragTo(handle("zeta.first"));
  await toggle("zeta").click();
  await button("保存顺序").click();
  await expect(dialog).toHaveCount(0);
  await page.reload();
  await button("全部展开").click();
  await expect
    .poll(order)
    .toEqual([
      "runtime.label",
      "runtime.timeout",
      "runtime.enabled",
      "zeta.first",
      "zeta.second",
      "worker.name",
      "alpha.title",
      "alpha.9",
      "alpha.2",
    ]);
});
