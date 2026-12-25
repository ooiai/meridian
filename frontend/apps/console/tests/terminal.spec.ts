import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
const origin = process.env.MERIDIAN_E2E_ORIGIN;
const file = process.env.MERIDIAN_E2E_PASSWORD_FILE;
const name = process.env.MERIDIAN_SSH_FIXTURE;
test.skip(
  !file ||
    origin !== "http://meridian.localhost:18608" ||
    !name?.match(/^remote-[0-9a-f]{8}$/) ||
    process.env.MERIDIAN_DEPLOYMENT !== "local-test",
);
test("PTY, one-shot ticket, menu persistence, tabs, paste, resize and logout", async ({
  page,
}) => {
  test.setTimeout(85000);
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  const shell = page.locator(".xterm:visible .xterm-rows");
  const type = async (line: string) => {
    await page.keyboard.type(line);
    await page.keyboard.press("Enter");
  };
  await page.goto(origin + "/?tab=servers");
  await page.getByLabel("账号", { exact: true }).fill("developer");
  await page
    .getByLabel("密码", { exact: true })
    .fill(readFileSync(file!, "utf8").trim());
  await btn("登录").click();
  await btn("服务器列表").click();
  const ticket = page.waitForResponse("**/apiv1/config/terminal");
  const wire = page.waitForEvent("websocket");
  await page
    .getByText(name!, { exact: true })
    .locator("../..")
    .getByRole("button", { name: "终端", exact: true })
    .click();
  const issued = await ticket;
  expect(issued.status()).toBe(200);
  const ws = await wire;
  expect(ws.url()).toBe(
    origin!.replace("http:", "ws:") + "/apiv1/config/terminal",
  );
  await expect(page.getByText("已连接", { exact: true })).toBeVisible();
  await expect(shell).toContainText("$");
  await type("echo $((20+37))");
  await expect(shell).toContainText("57");
  expect(
    await page.evaluate(
      async (ticket) =>
        new Promise((resolve) => {
          const w = new WebSocket(
            location.origin.replace("http:", "ws:") + "/apiv1/config/terminal",
          );
          w.onopen = () =>
            w.send(JSON.stringify({ ticket, size: { cols: 72, rows: 20 } }));
          w.onmessage = () => resolve(false);
          w.onclose = () => resolve(true);
        }),
      (await issued.json()).ticket,
    ),
  ).toBe(true);
  await page.locator(".xterm-helper-textarea").evaluate((e) => {
    const data = new DataTransfer();
    data.setData("text/plain", "echo rejected\nexit\n");
    e.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await btn("取消").click();
  await expect(shell).not.toContainText("rejected");
  await btn("服务器列表").click();
  await expect(shell).toHaveCount(0);
  await btn("SSH 终端").click();
  await expect(shell).toContainText("57");
  await page
    .getByRole("button", { name: new RegExp(name!) })
    .first()
    .click();
  await expect(page.getByRole("tab")).toHaveCount(2);
  await expect(page.getByText("已连接", { exact: true })).toBeVisible();
  await expect(shell).not.toContainText("57");
  await page.setViewportSize({ width: 390, height: 844 });
  await btn("全屏").click();
  await expect(btn("Ctrl")).toBeVisible();
  await expect(btn("Alt")).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
  await page.locator(".xterm:visible textarea").focus();
  await type("stty size");
  await expect(shell).toContainText(/\d+ [1-5]\d/);
  await type("exit");
  await expect(page.getByText("会话已结束", { exact: true })).toBeVisible();
  await btn("重新连接").click();
  await expect(page.getByText("已连接", { exact: true })).toBeVisible();
  await btn("关闭当前终端").click();
  await btn("确认").click();
  await expect(shell).toContainText("57");
  await btn("退出全屏").click();
  await page.setViewportSize({ width: 1440, height: 900 });
  const closed = ws.waitForEvent("close");
  const logout = await page.evaluate(async () => {
    const post = (path: string, csrf = "") =>
      fetch("/apiv1/auth/" + path, {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": csrf },
        body: "{}",
      });
    const session = await (await post("session")).json();
    return (await post("logout", session.csrf)).status;
  });
  expect(logout).toBe(200);
  await closed;
  await expect(page.getByText("授权已失效", { exact: true })).toBeVisible();
});
