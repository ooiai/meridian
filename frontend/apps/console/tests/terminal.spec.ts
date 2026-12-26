import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
const origin = process.env.MERIDIAN_E2E_ORIGIN;
const file = process.env.MERIDIAN_E2E_PASSWORD_FILE;
const name = process.env.MERIDIAN_SSH_FIXTURE;
test.skip(
  !file ||
    origin !== "http://meridian.localhost:18608" ||
    !name?.match(/^openssh-[0-9a-f]{8}$/) ||
    process.env.MERIDIAN_DEPLOYMENT !== "local-test",
);
test("PTY, one-shot ticket, menu persistence, tabs, paste, resize and logout", async ({
  page,
}) => {
  test.setTimeout(85000);
  page.setDefaultTimeout(7500);
  await page.addInitScript(() => {
    const NativeSocket = WebSocket;
    window.WebSocket = class extends NativeSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (String(url).endsWith("/config/terminal"))
          (window as Window & { dropSSH?: () => void }).dropSSH = () =>
            this.close();
      }
    };
  });
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  const shell = page.locator(".xterm:visible .xterm-rows");
  const type = async (line: string) => {
    await page.keyboard.type(line);
    await page.keyboard.press("Enter");
  };
  let sockets = 0;
  let frames = 0,
    cleartext = false;
  let first = "";
  page.on("websocket", (ws) => {
    sockets++;
    for (const event of ["framesent", "framereceived"] as const) {
      const inspect = ({ payload }: { payload: Buffer | string }) => {
        frames++;
        if (
          !Buffer.isBuffer(payload) ||
          [
            "connected",
            "echo ",
            "SECOND_ONLY",
            "PRIVATE KEY",
            "ticket",
            "cols",
            "stty size",
          ].some((marker) => payload.includes(marker))
        )
          cleartext = true;
        if (!first && sockets === 3 && event === "framesent")
          first = Buffer.from(payload).toString("base64");
      };
      if (event === "framesent") ws.on("framesent", inspect);
      else ws.on("framereceived", inspect);
    }
  });
  await page.goto(origin + "/?tab=servers");
  await page.getByLabel("账号", { exact: true }).fill("developer");
  await page
    .getByLabel("密码", { exact: true })
    .fill(readFileSync(file!, "utf8").trim());
  await btn("登录").click();
  await btn("服务器列表").click();
  const row = page.getByText(name!, { exact: true }).locator("../..");
  const open = row.getByRole("button", { name: "终端", exact: true });
  const dialog = page.getByRole("dialog");
  const remember = page.getByRole("checkbox", {
    name: "加密保存并绑定到此服务器",
  });
  const privateKey = readFileSync(process.env.MERIDIAN_SSH_KEY_FILE!, "utf8");
  let leaked = false;
  page.on("request", (req) => {
    if (req.postData()?.includes("PRIVATE KEY")) leaked = true;
  });
  for (const persist of [false, true]) {
    await expect(row).toContainText("临时凭据");
    await open.click();
    await expect(remember).toBeChecked();
    if (!persist) await remember.click();
    await dialog.getByRole("tab", { name: "私钥登录" }).click();
    await page.getByLabel("SSH 私钥", { exact: true }).fill(privateKey);
    const request = page.waitForRequest("**/apiv1/config/terminal");
    await btn("连接").click();
    const grant = (await request).postDataJSON();
    expect(Boolean(grant.sealed)).toBe(!persist);
    expect(Boolean(grant.credential_revision)).toBe(persist);
    await expect(shell).toContainText("$");
    await btn("关闭当前终端").click();
    await btn("确认").click();
    await btn("服务器列表").click();
  }
  expect(leaked).toBe(false);
  await expect(row).toContainText("已绑定凭据");
  await page.reload();
  await expect(row).toContainText("已绑定凭据");
  const started = Date.now();
  const ticket = page.waitForResponse("**/apiv1/config/terminal");
  const wire = page.waitForEvent("websocket");
  await page
    .getByText(name!, { exact: true })
    .locator("../..")
    .getByRole("button", { name: "终端", exact: true })
    .click();
  const issued = await ticket;
  expect(issued.status()).toBe(200);
  expect((await issued.json()).ticket).toBeUndefined();
  expect((await issued.json()).handshake).toMatch(/^[a-f0-9]{224}$/);
  expect(!!issued.request().postDataJSON().sealed).toBe(false);
  await expect(dialog).toHaveCount(0);
  const ws = await wire;
  expect(ws.url()).toBe(
    origin!.replace("http:", "ws:") + "/apiv1/config/terminal",
  );
  await expect(page.getByText("已连接", { exact: true })).toBeVisible();
  await expect(shell).toContainText("$");
  if (process.env.MERIDIAN_SSH_BENCH) {
    console.log("SSH connect ms", Date.now() - started);
    await page.locator(".xterm:visible textarea").focus();
    const samples = [];
    for (let i = 0; i < 35; i++) {
      const start = performance.now();
      await page.keyboard.insertText("echo $((81000+" + i + "))");
      await page.keyboard.press("Enter");
      await page.waitForFunction(
        (t) => document.querySelector(".xterm-rows")?.textContent?.includes(t),
        String(81000 + i),
      );
      if (i >= 5) samples.push(performance.now() - start);
    }
    console.log("SSH echo p95 ms", samples.sort((a, b) => a - b)[28]);
    for (let i = 0; i < 9; i++) {
      const start = performance.now();
      await page.keyboard.insertText(
        "head -c 5242880 /dev/zero | tr '\\0' x; echo; echo $((53200+" +
          i +
          "))",
      );
      await page.keyboard.press("Enter");
      await page.waitForFunction(
        (t) => document.querySelector(".xterm-rows")?.textContent?.includes(t),
        String(53200 + i),
      );
      console.log("SSH 5MiB ms", performance.now() - start);
    }
  }
  const latency = page.getByLabel(/浏览器到 Meridian 往返延迟/);
  await expect(latency).toHaveText(/^[0-9]+ ms$/);
  await expect(btn("左右分屏")).toBeDisabled();
  expect(
    await page.evaluate(
      () =>
        !window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
    ),
  ).toBe(true);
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
            w.send(Uint8Array.from(atob(ticket), (c) => c.charCodeAt(0)));
          w.onmessage = () => resolve(false);
          w.onclose = () => resolve(true);
        }),
      first,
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
  await expect(page.getByLabel("终端输入", { exact: true })).toHaveValue(
    "echo rejected\nexit\n",
  );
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
  await expect(page.getByRole("tab")).toHaveCount(1);
  // Returning to a narrow pane after a search must reveal the next response.
  await page.locator(".xterm:visible textarea").focus();
  await type("echo EARLY_MATCH; seq 1 100; echo $((20+37))");
  await expect(shell).toContainText("100");
  await btn("搜索终端输出").click();
  await page.getByRole("textbox", { name: "搜索终端输出" }).fill("EARLY_MATCH");
  await expect(shell).toContainText("EARLY_MATCH");
  await btn("关闭搜索").click();
  await btn("终端工具").click();
  const second = page.waitForEvent("websocket");
  await btn("新建同主机连接").click();
  let received = 0;
  (await second).on("framereceived", ({ payload }) => {
    if (Buffer.isBuffer(payload)) received += payload.length;
  });
  await expect(page.getByRole("tab")).toHaveCount(2);
  await expect(page.getByText("已连接", { exact: true })).toBeVisible();
  await expect(shell).not.toContainText("20+37");
  await page.getByRole("tab").last().dblclick();
  await page.getByLabel("标签名称", { exact: true }).fill("Logs");
  await btn("保存").click();
  await expect(page.getByRole("tab", { name: "Logs" })).toBeVisible();
  // Switching panes or layouts must not recreate either remote shell.
  const initialSockets = sockets;
  await btn("左右分屏").click();
  await expect(shell).toHaveCount(2);
  const screens = page.locator(".xterm:visible");
  await screens.first().click();
  await type("echo FIRST_ONLY; seq 1 60; echo $((307+208))_END");
  await expect(shell.first()).toContainText("515_END");
  await screens.last().click();
  await type("echo SECOND_ONLY");
  await expect(shell.last()).toContainText("SECOND_ONLY");
  await expect(shell.first()).not.toContainText("SECOND_ONLY");
  await expect(shell.last()).not.toContainText("515_END");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(shell).toHaveCount(1);
  await expect(shell).toContainText("SECOND_ONLY");
  await btn("下一会话").click();
  await expect(shell).toContainText("515_END");
  await btn("会话管理").click();
  const sessions = page.getByRole("dialog");
  await expect(sessions.getByLabel(/往返延迟/)).toHaveCount(2);
  await sessions.getByRole("button", { name: /^Logs/ }).click();
  await expect(shell).toContainText("SECOND_ONLY");
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(shell).toHaveCount(2);
  await btn("退出分屏").click();
  await expect(shell).toHaveCount(1);
  await expect(shell).toContainText("SECOND_ONLY");
  expect(sockets).toEqual(initialSockets);
  await page.locator(".xterm:visible textarea").focus();
  await type("head -c 5242880 /dev/zero | tr '\\0' x; echo; echo $((448+133))");
  await expect(shell).toContainText("581", { timeout: 30000 });
  expect(received).toBeGreaterThanOrEqual(5242880);
  await page.locator(".xterm:visible textarea").focus();
  await page.keyboard.press("Control+Shift+f");
  await page.getByRole("textbox", { name: "搜索终端输出" }).fill("581");
  await expect(page.getByText("无匹配", { exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.locator(".xterm:visible").click({ button: "right" });
  await page.getByRole("menuitem", { name: "编辑命令" }).click();
  await page.getByLabel("终端输入", { exact: true }).fill("echo $((524+275))");
  await btn("发送到终端").click();
  await page.locator(".xterm:visible textarea").focus();
  await page.keyboard.press("Enter");
  await expect(shell).toContainText("799");
  const reconnected = page.waitForEvent("websocket");
  await page.evaluate(() =>
    (window as Window & { dropSSH: () => void }).dropSSH(),
  );
  await expect(page.getByText("网络连接中断")).toBeVisible();
  await reconnected;
  await expect(page.getByText("已连接", { exact: true })).toBeVisible();
  await expect(shell).toContainText("799");
  await page.setViewportSize({ width: 390, height: 844 });
  await btn("全屏").click();
  await expect(btn("Ctrl")).toBeVisible();
  await expect(btn("Alt")).toBeVisible();
  await expect(btn("Ctrl+C")).toBeVisible();
  await btn("Ctrl+C").click();
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(btn("Ctrl+C")).toBeInViewport();
  await expect(btn("→")).toBeInViewport();
  await page.setViewportSize({ width: 390, height: 844 });
  await btn("切换服务器列表").click();
  await expect(page.getByRole("dialog")).toContainText("Logs");
  await page.keyboard.press("Escape");
  await expect(sessions).toBeHidden();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
  await page.locator(".xterm:visible textarea").focus();
  await type("stty size");
  await expect(shell).toContainText(/\d+ [1-5]\d/);
  await type("exit");
  await expect(
    page.locator(".terminal-panel").getByText("会话已结束", { exact: true }),
  ).toBeVisible();
  await btn("重新连接").click();
  await expect(page.getByText("已连接", { exact: true })).toBeVisible();
  await expect(shell).toContainText("799");
  await btn("会话管理").click();
  await btn("关闭会话 Logs").click();
  await btn("取消").click();
  await expect(page.getByRole("tab")).toHaveCount(2);
  await btn("会话管理").click();
  await btn("关闭会话 Logs").click();
  await btn("确认").click();
  await expect(shell).toContainText("515_END");
  await btn("退出全屏").click();
  await page.setViewportSize({ width: 1440, height: 900 });
  expect(frames).toBeGreaterThan(100);
  expect(first.length).toBeGreaterThan(64);
  expect(cleartext).toBe(false);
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

// Only run after the disposable onboarding scenario has bound the demo key.
test("32 simultaneous encrypted PTYs stay isolated across four windows", async ({
  context,
  page,
}) => {
  test.skip(!process.env.MERIDIAN_SSH_BENCH);
  test.setTimeout(120000);
  await page.goto(origin + "/?tab=servers");
  await page.getByLabel("账号", { exact: true }).fill("developer");
  await page
    .getByLabel("密码", { exact: true })
    .fill(readFileSync(file!, "utf8").trim());
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.getByRole("button", { name: "服务器列表", exact: true }).click();
  await expect(page.getByText(name!, { exact: true })).toBeVisible();
  const windows = [
    page,
    ...(await Promise.all(Array.from({ length: 3 }, () => context.newPage()))),
  ];
  let active = 0;
  await Promise.all(
    windows.map(async (p, index) => {
      p.on("websocket", (ws) => {
        active++;
        ws.on("close", () => active--);
      });
      if (index) await p.goto(origin + "/?tab=servers");
      const btn = (name: string) =>
        p.getByRole("button", { name, exact: true });
      for (let i = 0; i < 8; i++) {
        if (!i)
          await p
            .getByText(name!, { exact: true })
            .locator("../..")
            .getByRole("button", { name: "终端", exact: true })
            .click();
        else {
          await btn("终端工具").click();
          await btn("新建同主机连接").click();
        }
        await expect(p.getByRole("tab")).toHaveCount(i + 1);
        const shell = p.locator(".xterm:visible .xterm-rows");
        await expect(shell).toContainText("$");
        await p.locator(".xterm:visible textarea").focus();
        const id = 90000 + index * 8 + i;
        await p.keyboard.insertText(
          "echo $((90000+" + (id - 90000) + "))_SHELL",
        );
        await p.keyboard.press("Enter");
        await expect(shell).toContainText(id + "_SHELL");
      }
    }),
  );
  expect(active).toBe(32);
  await Promise.all(
    windows.map(async (p, index) => {
      const tabs = p.getByRole("tab");
      for (let i = 0; i < 8; i++) {
        await tabs.nth(i).click();
        const shell = p.locator(".xterm:visible .xterm-rows");
        await expect(shell).toContainText(90000 + index * 8 + i + "_SHELL");
        expect((await shell.innerText()).match(/9\d{4}_SHELL/g)).toHaveLength(
          1,
        );
      }
    }),
  );
  expect(active).toBe(32);
  await Promise.all(windows.map((p) => p.close()));
});
