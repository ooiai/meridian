import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
const origin = process.env.MERIDIAN_E2E_ORIGIN;
const file = process.env.MERIDIAN_E2E_PASSWORD_FILE;
const name = process.env.MERIDIAN_SSH_FIXTURE;
test.skip(
  !file ||
    origin !== "http://meridian.localhost:18608" ||
    !name?.match(/^remote-[0-9a-f]{8}$/) ||
    process.env.MERIDIAN_DEPLOYMENT !== "local-test",
);

test("encrypted credentials, pinned SSH host and remote install", async ({
  page,
}) => {
  test.setTimeout(100000);
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  const label = (name: string) => page.getByLabel(name, { exact: true });
  const dialog = page.getByRole("dialog");
  const extra = randomBytes(16).toString("hex");
  const password = readFileSync(
    process.env.MERIDIAN_SSH_PASSWORD_FILE!,
    "utf8",
  );
  let leaked = false;
  page.on("request", (r) => {
    if (r.postData()?.includes(extra) || r.postData()?.includes(password))
      leaked = true;
  });
  await page.goto(origin + "/?tab=ssh");
  await label("账号").fill("developer");
  await label("密码").fill(readFileSync(file!, "utf8").trim());
  await btn("登录").click();
  await btn("SSH 凭据").click();
  await btn("新增 SSH 凭据").click();
  await label("凭据名称").fill("Temporary fixture");
  await label("SSH 用户名").fill("fixture");
  await label("SSH 密码").fill(extra);
  await btn("保存").click();
  await expect(dialog).toHaveCount(0);
  expect(leaked).toBe(false);
  await page
    .getByText("Temporary fixture", { exact: true })
    .locator("../..")
    .getByRole("button", { name: "删除" })
    .click();
  await btn("确认").click();
  await expect(
    page.getByText("Temporary fixture", { exact: true }),
  ).toHaveCount(0);
  await btn("服务器列表").click();
  await page.setViewportSize({ width: 390, height: 844 });
  await btn("添加服务器").click();
  await label("服务器名称").fill(name!);
  await label("服务器 IP").fill(process.env.MERIDIAN_SSH_TEST_IP!);
  await label("SSH 端口").fill(process.env.MERIDIAN_SSH_TEST_PORT!);
  await btn("获取主机指纹").click();
  await expect(dialog).toContainText(process.env.MERIDIAN_SSH_TEST_PIN!);
  await expect(btn("一键安装")).toBeDisabled();
  await label("已核对该服务器的主机指纹").click();
  await expect(dialog.getByRole("combobox")).toContainText("加密保存并绑定");
  await dialog.getByRole("combobox").click();
  await page.getByRole("option", { name: name + " · fixture" }).click();
  expect(
    await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
  ).toBeTruthy();
  await btn("测试连接").click();
  await expect(dialog).toContainText("SSH 连接成功");
  for (const step of [
    "网络连接",
    "主机指纹",
    "身份认证",
    "分配 PTY",
    "启动 Shell",
  ])
    await expect(dialog).toContainText("✓ " + step);
  await dialog.getByRole("combobox").click();
  await page.getByRole("option", { name: /新凭据/ }).click();
  await label("SSH 用户名").fill("fixture");
  await label("SSH 密码").fill(password);
  const install = page.waitForRequest(
    (r) => r.url().endsWith("/config/ssh") && r.postDataJSON().op === "install",
  );
  await btn("一键安装").click();
  expect((await install).postDataJSON().save_credential).toBe(true);
  await expect(dialog).toContainText("已完成", { timeout: 65000 });
  await dialog
    .getByRole("button", { name: "关闭", exact: true })
    .last()
    .click();
  await expect(
    page.getByText(name!, { exact: true }).locator("../.."),
  ).toContainText("Agent 在线");
  const server = page.getByText(name!, { exact: true }).locator("../..");
  await expect(server).toContainText("已绑定凭据");
  await server.getByRole("button", { name: "编辑连接" }).click();
  await expect(label("SSH 密码")).toHaveCount(0);
  await expect(dialog.getByRole("combobox")).toContainText("fixture");
  await btn("测试连接").click();
  await expect(dialog).toContainText("SSH 连接成功");
  const save = page.waitForRequest(
    (r) => r.url().endsWith("/config/ssh") && r.postDataJSON().op === "save",
  );
  await btn("保存").click();
  const body = (await save).postDataJSON();
  expect(!!body.credential && !body.sealed && !body.save_credential).toBe(true);
  await expect(dialog).toHaveCount(0);
  expect(leaked).toBe(false);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBeTruthy();
});
