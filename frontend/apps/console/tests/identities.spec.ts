import { test, expect, type Page } from "@playwright/test";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Session } from "../src/shared/api";

const {
  MERIDIAN_DEPLOYMENT: deployment,
  MERIDIAN_E2E_ORIGIN: origin,
  MERIDIAN_E2E_PASSWORD_FILE: file,
  MERIDIAN_E2E_CLUSTER: cluster,
  MERIDIAN_MACHINE_BIND: machine,
} = process.env;
test.skip(
  deployment !== "local-test" ||
    origin !== "http://meridian.localhost:18608" ||
    machine !== "127.0.0.1:36622" ||
    !file ||
    !cluster,
);
async function signIn(page: Page, login: string, password: string) {
  await page.goto(origin!);
  await page.getByLabel("账号").fill(login);
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "工作台" })).toBeVisible();
}

test("create a member, sign in without grants and add read access", async ({
  page,
  browser,
}) => {
  await signIn(page, "developer", readFileSync(file!, "utf8").trim());
  const login = "reader-" + Date.now(),
    password = randomBytes(24).toString("hex");
  await page.getByRole("button", { name: "成员与权限" }).click();
  await page.getByRole("button", { name: "新建成员" }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("成员账号").fill(login);
  await form.getByLabel("登录密码").fill("short");
  await form.getByLabel("确认密码").fill("short");
  await expect(form.getByText("弱密码")).toBeVisible();
  await form.getByRole("button", { name: "创建成员" }).click();
  await expect(form.getByRole("alert")).toContainText("8 至 72");
  await form.getByLabel("登录密码").fill(randomBytes(8).toString("hex") + "A1z");
  await expect(form.getByText("强密码")).toBeVisible();
  await form.getByLabel("登录密码").fill(password);
  await form.getByLabel("确认密码").fill(randomBytes(24).toString("hex"));
  await form.getByRole("button", { name: "创建成员" }).click();
  await expect(form.getByRole("alert")).toContainText("不一致");
  await form.getByLabel("确认密码").fill(password);
  const result = page.waitForResponse("**/apiv1/auth/member");
  await form.getByRole("button", { name: "创建成员" }).click();
  expect(Object.keys(await (await result).json()).sort()).toEqual([
    "id",
    "login",
  ]);
  await expect(page.getByRole("heading", { name: login })).toBeVisible();
  await expect(page.getByText("尚未分配集群权限")).toBeVisible();
  const reader = await browser.newPage();
  try {
    await signIn(reader, login, password);
    await expect(
      reader.getByRole("combobox", { name: "项目与集群" }),
    ).toBeDisabled();
    await expect(
      reader.getByRole("button", { name: "成员与权限" }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "添加授权" }).click();
    await form.getByRole("checkbox", { name: "read" }).check();
    await form.getByRole("button", { name: "确认" }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "确认" })
      .click();
    await expect(page.locator("tbody")).toContainText("读取配置");
    await reader.reload();
    await reader.getByRole("button", { name: "接入凭据" }).click();
    await expect(
      reader.getByRole("heading", { name: "接入凭据" }),
    ).toBeVisible();
    for (const name of ["签发凭据", "轮换", "撤销", "自动注册"])
      await expect(reader.getByRole("button", { name })).toHaveCount(0);
  } finally {
    await reader.close();
  }
});

test("download once, rotate, verify both files on the machine API, then revoke the old key", async ({
  page,
}) => {
  await signIn(page, "developer", readFileSync(file!, "utf8").trim());
  const instance = "console-" + Date.now();
  // The overview can still be fetching its expiry summary during navigation.
  const listing = page.waitForResponse((response) => {
    if (!response.url().endsWith("/apiv1/config/clients")) return false;
    const request = response.request().postDataJSON();
    return request.cluster_id === cluster && !request.summary;
  });
  await page.goto(origin + "/?tab=clients&cluster=" + cluster);
  const { contract } = await (await listing).json();
  const dialog = page.getByRole("dialog");
  const confirm = page
    .getByRole("alertdialog")
    .getByRole("button", { name: "确认" });
  const rows = page.getByRole("row").filter({ hasText: instance });
  async function download() {
    const file = page.waitForEvent("download");
    const response = page.waitForResponse("**/apiv1/config/register");
    await confirm.click();
    const result = await response;
    expect(result.status()).toBe(200);
    const meta = await result.json();
    expect(Object.keys(meta)).toEqual(["public_id"]);
    const request = result.request().postDataJSON();
    const artifact = await file;
    expect(artifact.suggestedFilename()).toBe(
      instance + "-" + meta.public_id + ".secret",
    );
    const secret = readFileSync(await artifact.path(), "utf8");
    await artifact.delete();
    expect(/^[a-f0-9]{64}$/.test(secret)).toBe(true);
    expect(
      request.digest === createHash("sha256").update(secret).digest("hex"),
    ).toBe(true);
    expect(JSON.stringify(request).includes(secret)).toBe(false);
    expect((await page.content()).includes(secret)).toBe(false);
    expect(
      (
        await page.evaluate(() =>
          JSON.stringify([localStorage, sessionStorage]),
        )
      ).includes(secret),
    ).toBe(false);
    return {
      id: meta.public_id,
      status: async () => {
        // Run in the Node test process. The console never proxies machine requests.
        const response = await fetch(
          "http://" + machine + "/internal/v1/config/get",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: "Bearer " + secret,
              "X-Meridian-Fields": "dynamic",
            },
            body: JSON.stringify({
              deployment,
              scope: request.scope,
              instance,
              supported: [contract],
              build: "console-test",
              status: "starting",
              run_id: randomBytes(16).toString("hex"),
            }),
          },
        );
        await response.body?.cancel();
        return response.status;
      },
    };
  }
  await page.getByRole("button", { name: "签发凭据" }).click();
  await dialog.getByLabel("实例标识").fill(instance);
  await dialog.getByLabel("有效期（小时）").fill("2");
  await dialog.getByRole("button", { name: "签发并下载" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "取消" })
    .click();
  await expect(rows).toHaveCount(0);
  await dialog.getByRole("button", { name: "签发并下载" }).click();
  const first = await download();
  expect(await first.status()).toBe(200);
  await rows.getByRole("button", { name: "轮换" }).click();
  await expect(dialog.getByLabel("实例标识")).not.toBeEditable();
  await dialog.getByRole("button", { name: "轮换并下载" }).click();
  const second = await download();
  await expect(rows).toHaveCount(2);
  await expect(rows.getByRole("button", { name: "轮换" })).toHaveCount(0);
  expect(await first.status()).toBe(200);
  expect(await second.status()).toBe(200);
  await rows
    .filter({ hasText: first.id })
    .getByRole("button", { name: "撤销" })
    .click();
  await confirm.click();
  await expect(rows.filter({ hasText: first.id })).toContainText("已撤销");
  expect(await first.status()).toBe(401);
  expect(await second.status()).toBe(200);
  await page.getByRole("button", { name: "审计日志" }).click();
  await page.getByPlaceholder("筛选当前页").fill(instance);
  for (const action of ["签发凭据", "轮换凭据", "撤销凭据"])
    await expect(page.locator("tbody")).toContainText(action);
});

test("online StackLoom switches credentials without a download or manual revoke", async ({
  page,
}) => {
  test.setTimeout(50000);
  await signIn(page, "developer", readFileSync(file!, "utf8").trim());
  let downloaded = false;
  page.on("download", () => {
    downloaded = true;
  });
  await page.goto(origin + "/?tab=clients&cluster=" + cluster);
  const rows = page.getByRole("row").filter({ hasText: "dev-1" });
  await rows
    .getByRole("button", { name: "自动轮换" })
    .click({ timeout: 15000 });
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("无需下载");
  await dialog.getByRole("button", { name: "开始自动轮换" }).click();
  const response = page.waitForResponse("**/apiv1/config/rotate");
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "确认" })
    .click();
  const result = await response;
  expect(result.status()).toBe(200);
  const body = result.request().postDataJSON();
  expect(Object.keys(body).sort()).toEqual([
    "deployment",
    "hours",
    "instance",
    "public_id",
    "scope",
  ]);
  const meta = await result.json();
  expect(Object.keys(meta)).toEqual(["public_id"]);
  await expect(async () => {
    await page.getByRole("button", { name: "刷新" }).click();
    await expect(page.getByText(/自动轮换完成/)).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout: 25000 });
  await expect(rows.filter({ hasText: body.public_id })).toContainText(
    "已撤销",
  );
  await expect(rows.filter({ hasText: meta.public_id })).toContainText("有效");
  expect(downloaded).toBe(false);
  await page.getByRole("button", { name: "运行实例" }).click();
  await rows.getByRole("button", { name: "查看详情" }).click();
  await expect(dialog).toContainText(meta.public_id);
});

test("reauthentication preserves input, account controls invalidate prior sessions", async ({
  page,
  browser,
}) => {
  test.setTimeout(55000);
  const rootPassword = readFileSync(file!, "utf8").trim();
  await signIn(page, "developer", rootPassword);
  const account = "managed-" + Date.now();
  const password = randomBytes(24).toString("hex");
  const changed = randomBytes(24).toString("hex");
  const reset = randomBytes(24).toString("hex");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  await button("成员与权限").click();
  await button("新建成员").click();
  await dialog.getByLabel("成员账号").fill(account);
  await dialog.getByLabel("登录密码").fill(password);
  await dialog.getByLabel("确认密码").fill(password);
  // Exercise both cancellation and one explicit retry without waiting 15 minutes.
  await page.route(
    "**/apiv1/auth/member",
    (route) => route.fulfill({ status: 428, json: {} }),
    { times: 2 },
  );
  const verify = page.getByRole("dialog", { name: "验证身份" });
  await button("创建成员").click();
  await verify.getByRole("button", { name: "取消" }).click();
  await expect(dialog.getByLabel("成员账号")).toHaveValue(account);
  await button("创建成员").click();
  await verify.getByLabel("当前密码").fill(randomBytes(24).toString("hex"));
  await button("验证并继续").click();
  await expect(verify.getByRole("alert")).toContainText("当前密码不正确");
  await verify.getByLabel("当前密码").fill(rootPassword);
  await button("验证并继续").click();
  await expect(page.getByRole("heading", { name: account })).toBeVisible();
  const user = await browser.newPage();
  try {
    await signIn(user, account, password);
    await user.getByRole("button", { name: "修改密码" }).click();
    await user.getByLabel("当前密码").fill(password);
    await user.getByLabel("新密码", { exact: true }).fill(changed);
    await user.getByLabel("确认密码").fill(changed);
    await user.getByRole("button", { name: "保存新密码" }).click();
    await expect(user.getByText("密码已修改，其他会话已失效。")).toBeVisible();
    await button("刷新").click();
    await expect(button("刷新")).toBeEnabled();
    const confirm = page
      .getByRole("alertdialog")
      .getByRole("button", { name: "确认" });
    await button("停用账号").click();
    await confirm.click();
    await expect(button("启用账号")).toBeVisible();
    await user.reload();
    await expect(user.getByLabel("账号")).toBeVisible();
    await button("启用账号").click();
    await confirm.click();
    await expect(button("停用账号")).toBeVisible();
    await signIn(user, account, changed);
    await button("重置密码").click();
    await dialog.getByLabel("新密码", { exact: true }).fill(reset);
    await dialog.getByLabel("确认密码").fill(reset);
    await button("确认重置").click();
    await expect(dialog).toHaveCount(0);
    await user.reload();
    await expect(user.getByLabel("账号")).toBeVisible();
    await signIn(user, account, reset);
    await button("账号操作记录").click();
    await expect(dialog).toContainText("本人修改密码");
    await expect(dialog).toContainText("重置密码");
    await expect(dialog).toContainText("停用账号");
    await expect(dialog).toContainText("developer");
  } finally {
    await user.close();
  }
});

test("enrollment downloads a shared profile and a separate one-time token", async ({
  page,
}) => {
  await signIn(page, "developer", readFileSync(file!, "utf8").trim());
  const session = page.waitForResponse("**/apiv1/auth/session");
  await page.goto(origin + "/?tab=clients&cluster=" + cluster);
  const { items }: Session = await (await session).json();
  const target = items.find((item) => item.scope.cluster === cluster)!;
  await page.getByRole("button", { name: "自动注册", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const confirm = page
    .getByRole("alertdialog")
    .getByRole("button", { name: "确认" });
  const field = dialog.getByLabel("机器 API 地址");
  await field.fill("http://machine.example.com");
  const profileButton = dialog.getByRole("button", {
    name: "下载共享启动配置",
  });
  await profileButton.click();
  await expect(dialog.getByRole("alert")).toContainText("HTTPS");
  await field.fill("https://machine.test:38621");
  const [profile] = await Promise.all([
    page.waitForEvent("download"),
    profileButton.click(),
  ]);
  const doc = JSON.parse(readFileSync(await profile.path(), "utf8"));
  expect(doc.enrollment.scope).toEqual(target.scope);
  expect(doc.enrollment.contract.display).toEqual({
    deployment,
    scope: target.scope,
    names: {
      project: target.project,
      environment: target.environment,
      application: target.application,
      cluster: target.cluster,
    },
  });
  expect(doc.enrollment.deployment).toBe(deployment);
  expect(doc.enrollment.token_file).toBe("/run/secrets/meridian.secret");
  await profile.delete();
  await dialog.getByRole("button", { name: "签发注册令牌" }).click();
  const [download, response] = await Promise.all([
    page.waitForEvent("download"),
    page.waitForResponse("**/apiv1/config/enrollment"),
    confirm.click(),
  ]);
  expect(response.status()).toBe(200);
  const token = readFileSync(await download.path(), "utf8");
  await download.delete();
  expect(/^mrj_[a-f0-9]{64}$/.test(token)).toBe(true);
  const body = response.request().postDataJSON();
  expect(body.digest === createHash("sha256").update(token).digest("hex")).toBe(
    true,
  );
  expect(
    JSON.stringify([
      doc,
      body,
      await response.json(),
      await page.content(),
      await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
    ]).includes(token),
  ).toBe(false);
  await expect(dialog.getByText("已注册 0 / 5")).toBeVisible();
  await dialog.getByRole("button", { name: "撤销注册令牌" }).click();
  await confirm.click();
  await expect(dialog.getByText("已撤销")).toBeVisible();
});
