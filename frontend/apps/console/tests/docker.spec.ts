import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";

const origin = process.env.MERIDIAN_E2E_ORIGIN;
const passwordFile = process.env.MERIDIAN_E2E_PASSWORD_FILE;
const fixture = process.env.MERIDIAN_DOCKER_FIXTURE;
test.skip(
  process.env.MERIDIAN_DEPLOYMENT !== "local-test" ||
    origin !== "http://meridian.localhost:18608" ||
    !passwordFile ||
    !fixture?.match(/^fleet-[a-f0-9]{12}$/),
);

test("two isolated Docker hosts, guarded lifecycle and non-admin access", async ({
  page,
}) => {
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  async function login(user: string) {
    await page.goto(origin! + "/?tab=docker");
    await page.getByLabel("账号").fill(user);
    await page
      .getByLabel("密码", { exact: true })
      .fill(readFileSync(passwordFile!, "utf8").trim());
    await btn("登录").click();
    await btn("工作台").waitFor();
    const response = await page.request.post(origin + "/apiv1/auth/session", {
      headers: { Origin: origin! },
      data: {},
    });
    return (await response.json()).csrf as string;
  }
  const csrf = await login("developer");
  const call = (route: string, data: object, token = csrf) =>
    page.request.post(origin + "/apiv1/config/" + route, {
      headers: { Origin: origin!, "X-CSRF-Token": token },
      data: { deployment: "local-test", ...data },
    });
  await btn("Docker 管理").click();
  const first = fixture + "-a",
    second = fixture + "-b";
  const server = page.getByRole("combobox", { name: "Docker 服务器" });
  const row = page.getByRole("row").filter({ hasText: first });
  await expect(row).toContainText("运行中");
  await expect(btn("清除")).toHaveCount(0);
  const search = page.getByPlaceholder("搜索容器、镜像或 ID");
  await search.fill("non-matching");
  await expect(page.getByText("没有匹配的容器")).toBeVisible();
  await search.clear();
  await expect(row).toBeVisible();
  const { hosts } = await (await call("docker", {})).json();
  const [a, b, offline] = hosts;
  expect(hosts.map((h: { name: string }) => h.name)).toEqual([
    "node-a",
    "node-b",
    "node-offline",
  ]);
  const target = { host: a.id, revision: a.revision };
  const result = await call("docker", target);
  const [container] = (await result.json()).containers;
  expect(container.name).toBe(first);
  expect(Object.keys(container).sort()).toEqual([
    "actions",
    "id",
    "image",
    "name",
    "state",
  ]);
  const action = { ...container, action: "remove", ...target };
  expect((await call("dockeraction", action)).status()).toBe(409);
  expect(
    (
      await call("dockeraction", {
        ...action,
        action: "restart",
        host: b.id,
        revision: b.revision,
      })
    ).status(),
  ).toBe(409);
  expect(
    (
      await call("dockeraction", { ...action, action: "stop", state: "exited" })
    ).status(),
  ).toBe(409);
  expect(
    (await call("dockeraction", { ...action, action: "prune" })).status(),
  ).toBe(422);
  expect(
    (await call("docker", { host: "http://127.0.0.1:2375" })).status(),
  ).toBe(422);
  expect((await call("docker", { deployment: "elsewhere" })).status()).toBe(
    403,
  );
  expect((await call("dockeraction", action, "")).status()).toBe(403);
  await server.click();
  await page.getByRole("option", { name: "node-b" }).click();
  await expect(page.getByRole("row").filter({ hasText: second })).toContainText(
    "运行中",
  );
  await expect(row).toHaveCount(0);
  await server.click();
  await page.getByRole("option", { name: "node-offline" }).click();
  await expect(page.getByText(/读取容器失败/)).toBeVisible();
  await expect(page.getByRole("row")).toHaveCount(0);
  await btn("测试连接").click();
  await expect(page.getByText(/连接失败，请核对/)).toBeVisible();
  const alert = page.getByRole("alertdialog");
  await btn("删除服务器").click();
  await alert.getByRole("button", { name: "取消" }).click();
  await expect(server).toContainText(offline.name);
  await btn("删除服务器").click();
  await alert.getByRole("button", { name: "确认" }).click();
  await expect(server).toContainText(a.name);
  await server.click();
  await page.getByRole("option", { name: b.name }).click();
  await btn("删除服务器").click();
  await alert.getByRole("button", { name: "确认" }).click();
  await expect(server).toContainText(a.name);
  const form = page.getByRole("dialog");
  await btn("添加服务器").click();
  await btn("使用 Docker 证书").click();
  await form.getByLabel("服务器名称").fill("worker");
  const [ip, port] = b.address.split(":");
  await form.getByLabel("内网 IPv4 地址").fill(ip);
  await form.getByLabel("端口").fill(port);
  await form.getByRole("combobox").click();
  await page.getByRole("option", { name: b.profile, exact: true }).click();
  await form.getByRole("button", { name: "测试连接" }).click();
  await expect(form).toContainText("连接成功，受管容器 1 个");
  expect((await (await call("docker", {})).json()).hosts).toHaveLength(1);
  await btn("保存").click();
  await expect(server).toContainText("worker");
  await expect(page.getByRole("row").filter({ hasText: second })).toContainText(
    "运行中",
  );
  const worker = (await (await call("docker", {})).json()).hosts[1];
  await btn("编辑服务器").click();
  await form.getByLabel("服务器名称").fill("worker-b");
  await form.getByLabel("端口").fill(offline.address.split(":")[1]);
  await form.getByRole("button", { name: "测试连接" }).click();
  await expect(form).toContainText("连接失败");
  await form.getByLabel("端口").fill(port);
  await expect(form.getByText(/连接失败/)).toHaveCount(0);
  await btn("保存").click();
  await expect(server).toContainText("worker-b");
  expect(
    (
      await call("dockerhost", {
        op: "delete",
        host: worker.id,
        revision: worker.revision,
      })
    ).status(),
  ).toBe(409);
  const item = { name: "worker-b", address: b.address, profile: b.profile };
  expect((await call("dockerhost", { op: "create", item })).status()).toBe(409);
  expect(
    (
      await call("dockerhost", {
        op: "test",
        item: { ...item, address: "169.254.169.254:80" },
      })
    ).status(),
  ).toBe(422);
  expect(
    (
      await call("dockerhost", {
        op: "test",
        item: { ...item, profile: "../bad" },
      })
    ).status(),
  ).toBe(422);
  await btn("测试连接").click();
  await expect(page.getByText(/连接成功，受管容器 1 个/)).toBeVisible();
  await page.reload();
  await expect(row).toContainText("运行中");
  await server.click();
  await expect(page.getByRole("option", { name: "worker-b" })).toBeVisible();
  await page.keyboard.press("Escape");
  const dialog = page.getByRole("alertdialog");
  await row.getByRole("button", { name: "停止" }).click();
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(row).toContainText("运行中");
  for (const [label, state] of [
    ["重启", "运行中"],
    ["停止", "已停止"],
    ["启动", "运行中"],
    ["停止", "已停止"],
    ["清除", ""],
  ]) {
    await row.getByRole("button", { name: label, exact: true }).click();
    await expect(dialog).toContainText(first);
    const pending = page.waitForResponse("**/config/dockeraction");
    await dialog.getByRole("button", { name: "确认" }).click();
    expect((await pending).status()).toBe(200);
    if (state) await expect(row).toContainText(state);
    else await expect(page.getByText("暂无受管容器")).toBeVisible();
  }
  await btn("刷新").click();
  await expect(row).toHaveCount(0);
  await page.getByRole("button", { name: /退出/ }).click();
  await dialog.getByRole("button", { name: "确认" }).click();
  await page.getByLabel("账号").waitFor();
  const other = await login("observer");
  await expect(btn("Docker 管理")).toHaveCount(0);
  expect((await call("dockerhost", { op: "test", item }, other)).status()).toBe(
    403,
  );
  expect(
    (await call("dockerhost", { op: "delete", ...target }, other)).status(),
  ).toBe(403);
  expect((await call("docker", {}, other)).status()).toBe(403);
  expect((await call("dockeraction", action, other)).status()).toBe(403);
});
