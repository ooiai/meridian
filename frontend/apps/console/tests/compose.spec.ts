import { test, expect } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

import { code, replaceCode } from "./code-editor";
const project = process.env.MERIDIAN_COMPOSE_FIXTURE;
const origin = process.env.MERIDIAN_E2E_ORIGIN;
const file = process.env.MERIDIAN_E2E_PASSWORD_FILE;
test.skip(
  process.env.MERIDIAN_DEPLOYMENT !== "local-test" ||
    origin !== "http://meridian.localhost:18608" ||
    !file ||
    !project?.match(/^mdnphase1[a-f0-9]+$/),
);

test("adopt without recreation, edit, deploy one service and roll back", async ({
  page,
}) => {
  test.setTimeout(180000);
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  const docker = (...args: string[]) =>
    execFileSync("docker", args, { encoding: "utf8" }).trim();
  const inspect = (service: string) =>
    docker(
      "inspect",
      "--format",
      "{{.Id}} {{.State.StartedAt}} {{.State.Status}}",
      project + "-" + service + "-1",
    );
  const mode = () => docker("exec", project + "-cache-1", "printenv", "MODE");
  const dir = process.env.MERIDIAN_COMPOSE_DIR!;
  expect(dir).toMatch(/^\/tmp\/meridian-[a-zA-Z0-9.-]+\/sample$/);
  expect(
    docker(
      "inspect",
      "--format",
      '{{index .Config.Labels "com.docker.compose.project.working_dir"}}',
      project + "-cache-1",
    ),
  ).toBe(dir);
  const envPath = dir + "/.env";
  const original = readFileSync(envPath, "utf8");
  const cache = inspect("cache"),
    unchanged = inspect("unchanged");
  expect(mode()).toBe("base");
  await page.goto(origin! + "/?tab=compose");
  await page.getByLabel("账号").fill("developer");
  await page
    .getByLabel("密码", { exact: true })
    .fill(readFileSync(file!, "utf8").trim());
  await btn("登录").click();
  await btn("Compose 编排").click();
  const row = page
    .getByRole("row")
    .filter({ has: page.getByRole("cell", { name: project!, exact: true }) });
  const action = (name: string) =>
    row.getByRole("button", { name, exact: true });
  await expect(row).toBeVisible();
  await btn("重新发现").click();
  await expect(btn("重新发现")).toBeEnabled({ timeout: 15000 });
  const session = await page.request.post(origin + "/apiv1/auth/session", {
    headers: { Origin: origin! },
    data: {},
  });
  const csrf = (await session.json()).csrf;
  const call = (path: string, data: object, token = csrf) =>
    page.request.post(origin + "/apiv1/config/" + path, {
      headers: { Origin: origin!, "X-CSRF-Token": token },
      data: { deployment: "local-test", ...data },
    });
  const { hosts } = await (await call("compose", {})).json();
  const host = hosts[0];
  expect(host.projects[project!].total).toBe(2);
  const ctx = {
    host: host.id,
    revision: host.revision,
    key: host.projects[project!].key,
    project,
  };
  expect(
    (await call("compose", { ...ctx, deployment: "elsewhere" })).status(),
  ).toBe(403);
  expect((await call("compose", { ...ctx, revision: "0" })).status()).toBe(409);
  expect(
    (await call("compose", { ...ctx, project: "not-allowed" })).status(),
  ).toBe(409);
  expect((await call("composeaction", ctx, "")).status()).toBe(403);
  const status = async () => await (await call("compose", ctx)).json();
  const release = async () => {
    await action("解除接管").click();
    await btn("确认").click();
    await expect(action("接管")).toBeVisible();
    expect((await status()).document).toBeNull();
    expect((await status()).history).toEqual([]);
  };
  await expect
    .poll(async () => !!(await status()).base, { timeout: 15000 })
    .toBe(true);
  await btn("重新发现").click();
  await expect(action("解除接管")).toBeEnabled({ timeout: 15000 });
  await release();
  await action("接管").click();
  await btn("确认").click();
  const yaml = page.getByRole("textbox", { name: "compose.yml", exact: true });
  await expect(yaml).toBeVisible({ timeout: 18000 });
  await expect(btn("重新接管")).toBeEnabled();
  const before = await status();
  const source = await code(yaml);
  const oldValue = original.split("LOCAL_TOKEN=")[1].split("\n")[0];
  expect(before.document.secrets).toEqual(["LOCAL_TOKEN", "REMOVE_TOKEN"]);
  expect(JSON.stringify(before).includes(oldValue)).toBe(false);
  expect(inspect("cache")).toBe(cache);
  expect(inspect("unchanged")).toBe(unchanged);
  expect(
    (
      await call("composeaction", {
        ...ctx,
        op: "deploy",
        base: before.base,
        preview: before.base,
      })
    ).status(),
  ).toBe(409);
  await btn("管理服务").click();
  await btn("添加服务").click();
  await page.getByLabel("服务名称").fill("worker");
  await page.getByLabel("镜像", { exact: true }).fill("redis:7-alpine");
  await btn("应用到草稿").click();
  await expect.poll(() => code(yaml)).toContain("worker:");
  await btn("管理服务").click();
  await btn("编辑服务 worker").click();
  await page.getByLabel("镜像", { exact: true }).fill("redis:7");
  await btn("应用到草稿").click();
  await expect.poll(() => code(yaml)).toContain("image: redis:7\n");
  await btn("管理服务").click();
  await btn("删除服务 worker").click();
  await btn("应用到草稿").click();
  await expect.poll(() => code(yaml)).not.toContain("worker:");
  await replaceCode(
    yaml,
    source.replace("MODE:", "EXTRA: changed\n      MODE:"),
  );
  await page.getByRole("tab", { name: ".env", exact: true }).click();
  const env = page.getByRole("textbox", { name: ".env", exact: true });
  await expect.poll(() => code(env)).toBe("MODE=base\n");
  await replaceCode(env, "MODE=updated\n");
  const tab = (name: string) => page.getByRole("tab", { name, exact: true });
  const keyRow = (name: string) =>
    page
      .getByRole("row")
      .filter({ has: page.getByRole("cell", { name, exact: true }) });
  await tab("挂载目录").click();
  await keyRow("/fixtures").getByRole("button", { name: "编辑" }).click();
  const parent = dir.slice(0, dir.lastIndexOf("/"));
  const external = parent + "/outside";
  await btn("浏览服务器").click();
  const path = page.getByRole("textbox", { name: "服务器路径", exact: true });
  await expect(path).toHaveValue(dir, { timeout: 16000 });
  await btn("上一级").click();
  await expect(path).toHaveValue(parent);
  const search = page.getByRole("searchbox", { name: "搜索当前目录" });
  await search.fill("OUTSIDE");
  await btn("搜索").click();
  await btn("outside").click();
  await expect(path).toHaveValue(external);
  await btn("新建目录").click();
  await page.getByLabel("新目录名", { exact: true }).fill("chosen");
  await btn("确认创建").click();
  await expect(path).toHaveValue(external + "/chosen", { timeout: 16000 });
  expect(existsSync(external + "/chosen")).toBe(true);
  await path.fill(external + "/next");
  await btn("前往").click();
  await expect(btn("选择此目录")).toBeEnabled();
  await btn("刷新目录").click();
  await btn("选择此目录").click();
  await expect(page.getByLabel("主机目录", { exact: true })).toHaveValue(
    external + "/next",
  );

  await btn("保存挂载").click();
  await btn("新增挂载").click();
  await page
    .getByLabel("主机目录", { exact: true })
    .fill(external + "/created");
  await page.getByLabel("容器路径", { exact: true }).fill("/created");
  await page
    .getByRole("checkbox", { name: "部署时创建缺失的末级目录" })
    .check();
  await btn("保存挂载").click();
  await keyRow("/remove-me").getByRole("button", { name: "移除" }).click();
  await btn("新增挂载").click();
  await page.getByRole("combobox", { name: "挂载类型" }).click();
  await page.getByRole("option", { name: "命名卷" }).click();
  await page.getByLabel("卷名", { exact: true }).fill("scratch");
  await page.getByLabel("容器路径", { exact: true }).fill("/named");
  await btn("保存挂载").click();
  expect((await status()).history).toEqual(before.history);
  const browse = {
    ...ctx,
    base: before.base,
    op: "directory",
    request: { path: external },
  };
  for (const bad of [
    "/etc",
    "/proc",
    "/var/lib/docker",
    "/data/../etc",
    "relative",
  ]) {
    expect(
      (
        await call("composeaction", { ...browse, request: { path: bad } })
      ).status(),
    ).toBe(422);
  }
  expect(
    (
      await call("composeaction", {
        ...browse,
        request: { path: external, create: "../child" },
      })
    ).status(),
  ).toBe(422);
  expect(
    (await call("composeaction", { ...browse, key: "wrong" })).status(),
  ).toBe(409);
  expect((await call("composeaction", { ...browse, base: "0" })).status()).toBe(
    409,
  );
  expect((await call("composeaction", browse, "")).status()).toBe(403);
  expect(
    (
      await (
        await call("composeaction", {
          ...browse,
          request: { path: external + "/link" },
        })
      ).json()
    ).detail,
  ).toBe("mount");
  expect(
    (
      await (
        await call("composeaction", {
          ...browse,
          request: { path: external, create: "chosen" },
        })
      ).json()
    ).detail,
  ).toBe("exists");
  await tab("敏感变量").click();
  const newValue = randomBytes(23).toString("hex") + " # $literal";
  const extra = randomBytes(12).toString("hex");
  let leaked = false;
  page.on("request", (r) => {
    if (
      r.url().includes("/apiv1/config/compose") &&
      [newValue, extra].some((secret) => r.postData()?.includes(secret))
    )
      leaked = true;
  });
  await keyRow("LOCAL_TOKEN").getByRole("button", { name: "更新" }).click();
  await page.getByLabel("新值", { exact: true }).fill(newValue);
  await btn("加密暂存").click();
  await btn("新增敏感变量").click();
  await page.getByLabel("变量名", { exact: true }).fill("CUSTOM");
  await page.getByLabel("新值", { exact: true }).fill(extra);
  await btn("加密暂存").click();
  await keyRow("REMOVE_TOKEN").getByRole("button", { name: "删除" }).click();
  await tab(".env").click();
  await expect(btn("部署")).toBeDisabled();
  await btn("校验并预览").click();
  await expect(btn("部署")).toBeEnabled({ timeout: 18000 });
  await tab(".env").click();
  const previewBox = (name: string) =>
    page.getByRole("textbox", { name, exact: true });
  await expect
    .poll(() => code(previewBox("当前文件 .env")))
    .toBe("MODE=base\n");
  await expect
    .poll(() => code(previewBox("待部署文件 .env")))
    .toBe("MODE=updated\n");
  await expect(
    page.locator(".cm-merge-a .cm-changedText").first(),
  ).toBeVisible();
  await expect(
    page.locator(".cm-merge-b .cm-changedText").first(),
  ).toBeVisible();
  await btn("单栏对比").click();
  await expect(page.locator(".cm-deletedChunk")).toContainText("MODE=base");
  await expect(page.locator(".cm-changedLine")).toContainText("MODE=updated");
  await btn("双栏对比").click();
  expect((await status()).history[0].services).toEqual(["cache"]);
  expect(inspect("cache")).toBe(cache);
  const previewState = await status();
  expect(leaked).toBe(false);
  expect(previewState.review.updated).toEqual(["LOCAL_TOKEN"]);
  expect(previewState.review.secrets).toEqual(["CUSTOM", "LOCAL_TOKEN"]);
  expect(
    [newValue, extra, oldValue].some((v) =>
      JSON.stringify(previewState).includes(v),
    ),
  ).toBe(false);
  expect(existsSync(external + "/created")).toBe(false);
  expect(readFileSync(envPath, "utf8") === original).toBe(true);
  await btn("部署").click();
  await btn("确认").click();
  async function waitJob() {
    await expect
      .poll(
        async () => {
          const job = (await status()).history[0];
          return job.state + ":" + job.detail;
        },
        { timeout: 55000 },
      )
      .toBe("ok:applied");
    await btn("刷新记录").click();
    await expect(btn("重新接管")).toBeEnabled();
  }
  await waitJob();
  expect(mode()).toBe("updated");
  const destinations = () =>
    docker(
      "inspect",
      "--format",
      "{{range .Mounts}}{{println .Destination}}{{end}}",
      project + "-cache-1",
    ).split("\n");
  expect(destinations()).toContain("/named");
  expect(destinations()).not.toContain("/remove-me");
  expect(docker("exec", project + "-cache-1", "cat", "/fixtures/check")).toBe(
    "new",
  );
  expect(existsSync(external + "/created")).toBe(true);
  expect(
    docker("exec", project + "-cache-1", "printenv", "LOCAL_TOKEN") ===
      newValue,
  ).toBe(true);
  expect(readFileSync(envPath, "utf8").includes(extra)).toBe(true);
  expect(readFileSync(envPath, "utf8").includes("REMOVE_TOKEN")).toBe(false);
  const deployed = await status();
  expect(
    [newValue, extra, oldValue].some((v) =>
      JSON.stringify(deployed).includes(v),
    ),
  ).toBe(false);
  expect(docker("exec", project + "-cache-1", "printenv", "EXTRA")).toBe(
    "changed",
  );
  expect(inspect("unchanged")).toBe(unchanged);
  expect(
    (
      await call("composeaction", { ...ctx, op: "import", base: before.base })
    ).status(),
  ).toBe(409);
  await page
    .getByRole("row")
    .filter({
      has: page
        .getByRole("cell", { name: "#" + before.base, exact: true })
        .first(),
    })
    .filter({ hasText: "接管" })
    .first()
    .getByRole("button", { name: "预览回滚" })
    .click();
  await expect(btn("执行回滚")).toBeEnabled({ timeout: 18000 });
  const rollback = page.getByRole("textbox", {
    name: /回滚版本 #.*compose.yml/,
  });
  await expect.poll(() => code(rollback)).toBe(source);
  await expect(rollback).toHaveAttribute("aria-readonly", "true");
  await btn("执行回滚").click();
  await btn("确认").click();
  await waitJob();
  expect(mode()).toBe("base");
  expect(inspect("unchanged")).toBe(unchanged);
  const after = await status();
  expect(destinations()).toContain("/remove-me");
  expect(destinations()).not.toContain("/named");
  expect(after.document.files).toEqual(before.document.files);
  expect(after.document.secrets).toEqual(before.document.secrets);
  expect(docker("exec", project + "-cache-1", "cat", "/fixtures/check")).toBe(
    "old",
  );
  expect(
    docker("exec", project + "-cache-1", "printenv", "LOCAL_TOKEN") ===
      oldValue,
  ).toBe(true);
  expect(existsSync(external + "/created")).toBe(true);
  expect(after.history[0].action).toBe("rollback");
  expect(after.history[0].target).toBe(before.base);
  expect(readFileSync(envPath, "utf8") === original).toBe(true);

  const request = async (data: object) => {
    const r = await call("composeaction", {
      ...ctx,
      base: after.base,
      ...data,
    });
    expect(r.status()).toBe(200);
    const { id } = await r.json();
    await expect
      .poll(
        async () => {
          const job = (await status()).history[0];
          return job.id === id && ["ok", "failed"].includes(job.state);
        },
        { timeout: 55000 },
      )
      .toBe(true);
    return (await status()).history[0];
  };
  const preview = (text: string) =>
    request({
      op: "preview",
      document: {
        env: after.document.env,
        files: [{ name: "compose.yml", text }],
      },
    });
  expect(
    (await preview(source.replace("image:", "privileged: true\n    image:")))
      .detail,
  ).toBe("invalid");
  expect((await preview(source.replace("./data", "./other"))).detail).toBe(
    "mount",
  );
  for (const payload of [
    { document: { files: after.document.files, env: "LOCAL_TOKEN=blocked" } },
    { secrets: { LOCAL_TOKEN: "not-sealed" } },
    {
      document: {
        files: after.document.files,
        env: "",
        private_env: { source: "" },
      },
    },
  ]) {
    expect(
      (
        await call("composeaction", {
          ...ctx,
          op: "preview",
          base: after.base,
          document: { files: after.document.files, env: after.document.env },
          ...payload,
        })
      ).status(),
    ).toBe(422);
  }
  expect((await preview(source.replace("./data", "/tmp"))).detail).toBe(
    "mount",
  );
  for (const denied of ["/etc", external + "/link", external + "/../sample"]) {
    expect((await preview(source.replace("./data", denied))).detail).toBe(
      "mount",
    );
  }
  const staged = await preview(source + "\n# update\n");
  expect(staged.detail).toBe("unchanged");
  const concurrent = original + "# external edit\n";
  try {
    writeFileSync(envPath, concurrent);
    expect((await request({ op: "deploy", preview: staged.id })).detail).toBe(
      "drift",
    );
    expect(readFileSync(envPath, "utf8") === concurrent).toBe(true);
  } finally {
    writeFileSync(envPath, original);
  }
  const missing = await preview(
    source.replace("redis:7-alpine", "meridian-fixture-missing:" + project),
  );
  expect(missing.detail).toBe("validated");
  expect((await request({ op: "deploy", preview: missing.id })).detail).toBe(
    "restored",
  );
  expect((await status()).base).toBe(after.base);
  expect(readFileSync(dir + "/compose.yml", "utf8") === source).toBe(true);
  expect(mode()).toBe("base");
  expect(inspect("unchanged")).toBe(unchanged);
  const race = await Promise.all(
    [1, 2].map(() =>
      call("composeaction", { ...ctx, base: after.base, op: "import" }),
    ),
  );
  const codes = race.map((r) => r.status()).sort();
  expect(codes[0]).toBe(200);
  expect([409, 429]).toContain(codes[1]);
  await expect.poll(async () => (await status()).base).not.toBe(after.base);
  const baseline = (await status()).base;
  const stable = inspect("cache");
  const add = await request({
    op: "preview",
    base: baseline,
    document: {
      env: after.document.env,
      files: [
        {
          name: "compose.yml",
          text: source + "\n  worker:\n    image: redis:7-alpine\n",
        },
      ],
    },
  });
  expect(add.changes).toEqual({ added: ["worker"], updated: [], removed: [] });
  expect(
    (await request({ op: "deploy", base: baseline, preview: add.id })).detail,
  ).toBe("applied");
  expect(inspect("worker")).toBeTruthy();
  expect(inspect("cache")).toBe(stable);
  const resized = (await status()).base;
  const remove = await request({
    op: "preview",
    base: resized,
    target: baseline,
  });
  expect(remove.changes).toEqual({
    added: [],
    updated: [],
    removed: ["worker"],
  });
  expect(
    (await request({ op: "deploy", base: resized, preview: remove.id })).detail,
  ).toBe("applied");
  expect(
    docker("ps", "-a", "--filter", "name=^/" + project + "-worker-1$", "-q"),
  ).toBe("");
  expect(readFileSync(dir + "/compose.yml", "utf8")).toBe(source);
  expect(inspect("cache")).toBe(stable);
  await btn("返回项目列表").click();
  await release();
  expect(inspect("cache")).toBe(stable);
  expect(inspect("unchanged")).toBe(unchanged);
  expect(readFileSync(envPath, "utf8") === original).toBe(true);
  const other = await page.request.post(origin + "/apiv1/auth/signin", {
    headers: { Origin: origin! },
    data: { login: "observer", password: readFileSync(file!, "utf8").trim() },
  });
  expect(other.status()).toBe(200);
  const observer = (await other.json()).csrf;
  expect((await call("composeaction", browse, observer)).status()).toBe(403);
  expect((await call("compose", ctx, observer)).status()).toBe(403);
  expect(
    (await call("composeaction", { ...ctx, op: "import" }, observer)).status(),
  ).toBe(403);
});

test("create a project, import existing files and protect existing resources", async ({
  page,
}) => {
  test.setTimeout(120000);
  const root = process.env.MERIDIAN_COMPOSE_DIR!.replace(/\/sample$/, "");
  expect(root).toMatch(/^\/tmp\/meridian-compose\.[a-zA-Z0-9]+$/);
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  const input = (name: string) =>
    page.getByRole("textbox", { name, exact: true });
  const tab = (name: string) => page.getByRole("tab", { name, exact: true });
  const yaml = readFileSync(root + "/imported/compose.yml", "utf8");
  const source = readFileSync(root + "/imported/.env", "utf8");
  const docker = (...args: string[]) =>
    execFileSync("docker", args, { encoding: "utf8" }).trim();
  const original = docker(
    "inspect",
    "--format",
    "{{.Id}} {{.State.StartedAt}}",
    project + "-cache-1",
  );
  await page.goto(origin! + "/?tab=compose");
  await page.getByLabel("账号").fill("developer");
  await page
    .getByLabel("密码", { exact: true })
    .fill(readFileSync(file!, "utf8").trim());
  await btn("登录").click();
  await btn("Compose 编排").click();
  await page.setViewportSize({ width: 375, height: 812 });
  const hostSelector = page.getByRole("combobox", {
    name: "服务器",
    exact: true,
  });
  await expect(hostSelector).toBeVisible();
  await btn("添加服务器").click();
  await page.getByLabel("服务器名称").fill("Wizard");
  const url = page.getByLabel("Meridian 接入地址");
  await url.fill("http://10.0.0.1");
  await expect(btn("生成安装命令")).toBeDisabled();
  await url.fill("https://10.0.0.1:443");
  await btn("生成安装命令").click();
  await expect(btn("复制注册码")).toBeVisible();
  await expect(page.getByRole("dialog").locator("code")).toContainText(
    "https://10.0.0.1/internal/v1/compose/install",
  );
  await btn("完成并刷新").click();
  await expect(hostSelector).toContainText("Wizard");
  await expect(btn("安装 Agent")).toBeVisible();
  await hostSelector.click();
  await page.getByRole("option", { name: /Fixture/ }).click();
  expect(await hostSelector.evaluate((el) => el.clientWidth)).toBeGreaterThan(
    170,
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  async function form(suffix: string) {
    await btn("新建项目").click();
    await input("项目名称").fill(project + "-" + suffix);
    await input("项目目录").fill(root + "/" + suffix);
  }
  async function submit(label: string) {
    const pending = page.waitForResponse(
      (r) =>
        r.url().endsWith("/composeaction") &&
        r.request().postDataJSON()?.op === "launch",
    );
    await btn(label).click();
    const res = await pending;
    expect(res.status()).toBe(200);
    const result = await res.json();
    if (["queued", "running"].includes(result.state)) {
      await expect(async () => {
        if (await btn("刷新结果").isVisible()) await btn("刷新结果").click();
        await expect(btn("刷新结果")).toHaveCount(0, { timeout: 1000 });
      }).toPass({ timeout: 45000 });
    }
  }
  const validate = async () => {
    await btn("校验并预览").click();
    await expect(page.getByText(/校验通过，将启动服务/)).toBeVisible({
      timeout: 15000,
    });
  };
  const noWrite = () => {
    expect(
      readFileSync(root + "/imported/.env", "utf8") === source,
    ).toBeTruthy();
    expect(readFileSync(root + "/imported/compose.yml", "utf8")).toBe(yaml);
  };
  const replacement = randomBytes(22).toString("hex");
  let leaked = false;
  page.on("request", (req) => {
    if (
      req.url().endsWith("/composeaction") &&
      req.postData()?.includes(replacement)
    )
      leaked = true;
  });
  for (const suffix of ["new", "imported"]) {
    await form(suffix);
    if (suffix === "new") {
      await btn("管理服务").click();
      await btn("添加服务").click();
      await page.getByLabel("服务名称").fill("first");
      await page.getByLabel("镜像", { exact: true }).fill("redis:7-alpine");
      await btn("应用到草稿").click();
      await expect.poll(() => code(input("compose.yml"))).toContain("first:");
      await btn("全屏").click();
      await replaceCode(input("compose.yml"), "services: [");
      await expect(
        page.locator(".cm-lint-marker-error").first(),
      ).toBeAttached();
      await btn("退出全屏").click();
      await expect.poll(() => code(input("compose.yml"))).toBe("services: [");
      await replaceCode(
        input("compose.yml"),
        yaml +
          "    volumes:\n      - type: bind\n        source: ./created\n        target: /sample\n        bind:\n          create_host_path: true\n",
      );
      await tab(".env").click();
      await replaceCode(input(".env"), "MODE=new");
      await input("项目目录").fill(root + "/imported");
      await btn("校验并预览").click();
      await expect(page.getByText(/数据卷已存在/)).toBeVisible();
      await input("项目目录").fill(root + "/new");
      await btn("校验并预览").click();
      await expect(page.getByText(/校验通过，将启动服务/)).toBeVisible({
        timeout: 15000,
      });
      expect(existsSync(root + "/new/compose.yml")).toBeFalsy();
      expect(existsSync(root + "/new/created")).toBeFalsy();
      await submit("创建并部署");
      await expect.poll(() => existsSync(root + "/new/created")).toBeTruthy();
    } else {
      await tab("从已有目录导入").click();
      const response = page.waitForResponse((r) =>
        r.url().endsWith("/composeaction"),
      );
      await btn("读取配置").click();
      expect(
        (await (await response).text()).includes(
          source.split("LOCAL_TOKEN=")[1].trim(),
        ),
      ).toBeFalsy();
      await expect.poll(() => code(input("compose.yml"))).toBe(yaml);
      await expect(input("compose.yml")).toBeEditable();
      await expect(btn("导入并部署")).toHaveCount(0);
      await validate();
      await btn("继续编辑").click();
      await expect(btn("导入并部署")).toHaveCount(0);
      await validate();
      writeFileSync(root + "/imported/.env", source + "# drift\n");
      await submit("导入并部署");
      await expect(page.getByText(/文件或项目已变化/)).toBeVisible();
      expect(
        readFileSync(root + "/imported/.env", "utf8") === source + "# drift\n",
      ).toBeTruthy();
      writeFileSync(root + "/imported/.env", source);
      await btn("读取配置").click();
      await expect(input("compose.yml")).toBeEditable();
      const edited = yaml.replace(
        "MODE:",
        "LOCAL_TOKEN: ${LOCAL_TOKEN}\n      MODE:",
      );
      await replaceCode(input("compose.yml"), edited);
      await tab(".env").click();
      await replaceCode(input(".env"), "MODE=modified\n");
      await tab("敏感变量").click();
      await page
        .getByRole("row")
        .filter({ hasText: "LOCAL_TOKEN" })
        .getByRole("button", { name: "更新" })
        .click();
      await page.getByLabel("新值", { exact: true }).fill(replacement);
      await btn("加密暂存").click();
      await tab("挂载目录").click();
      await btn("新增挂载").click();
      await page
        .getByLabel("主机目录", { exact: true })
        .fill(root + "/outside/next");
      await page.getByLabel("容器路径", { exact: true }).fill("/sample");
      await btn("保存挂载").click();
      await tab("compose.yml").click();
      const candidate = await code(input("compose.yml"));
      await replaceCode(
        input("compose.yml"),
        candidate.replace(
          "image:",
          'command: ["sh","-c","exit 1"]\n    image:',
        ) +
          "      - " +
          root +
          "/outside/next:/data:ro\n",
      );
      await validate();
      noWrite();
      await submit("导入并部署");
      await expect(page.getByText(/已恢复原始配置/)).toBeVisible({
        timeout: 15000,
      });
      noWrite();
      expect(
        docker(
          "ps",
          "-aq",
          "--filter",
          "label=com.docker.compose.project=" + project + "-imported",
        ),
      ).toBe("");
      await replaceCode(input("compose.yml"), candidate);
      const checked = page.waitForResponse(
        (r) =>
          r.url().endsWith("/composeaction") &&
          r.request().postDataJSON()?.op === "validate",
      );
      await validate();
      const res = await checked;
      const proof = await res.json();
      expect(JSON.stringify(proof).includes(replacement)).toBeFalsy();
      const payload = res.request().postDataJSON();
      const csrf = res.request().headers()["x-csrf-token"];
      const post = (body: object) =>
        page.request.post(res.url(), {
          headers: { Origin: origin!, "X-CSRF-Token": csrf },
          data: body,
        });
      expect((await post({ ...payload, op: "launch" })).status()).toBe(422);
      expect(
        (
          await post({
            ...payload,
            op: "launch",
            approval: proof.approval,
            document: { ...payload.document, env: "MODE=other" },
          })
        ).status(),
      ).toBe(409);
      await expect.poll(() => code(input("原始文件 compose.yml"))).toBe(yaml);
      await expect
        .poll(() => code(input("待部署文件 compose.yml")))
        .toBe(candidate);
      await expect(page.getByText(/更新敏感变量/)).toBeVisible();
      await expect(page.getByText(/新增挂载/)).toBeVisible();
      await tab(".env").click();
      await expect
        .poll(() => code(input("原始文件 .env")))
        .toBe("MODE=imported\n");
      await expect
        .poll(() => code(input("待部署文件 .env")))
        .toBe("MODE=modified\n");
      await page.setViewportSize({ width: 375, height: 812 });
      const alert = page.getByRole("alert").filter({ hasText: /校验通过/ });
      await expect(
        alert.locator('[data-slot="alert-description"]'),
      ).toHaveCount(1);
      expect(
        await alert
          .locator('[data-slot="alert-description"]')
          .evaluate((el) => el.clientWidth / el.parentElement!.clientWidth),
      ).toBeGreaterThan(0.7);
      await expect(page.locator(".cm-deletedChunk")).toContainText(
        "MODE=imported",
      );
      await expect(page.locator(".cm-changedLine")).toContainText(
        "MODE=modified",
      );
      await expect(btn("双栏对比")).toHaveCount(0);
      await btn("下一处变更").click();
      await btn("上一处变更").click();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBeTruthy();
      await page.setViewportSize({ width: 1440, height: 900 });
      noWrite();
      await submit("导入并部署");
      expect(leaked).toBeFalsy();
    }
    await expect(page.getByText(/部署成功，已接管/)).toBeVisible({
      timeout: 15000,
    });
    const row = page
      .getByRole("row")
      .filter({ hasText: project + "-" + suffix });
    await expect(
      row.getByRole("button", { name: "管理", exact: true }),
    ).toBeEnabled();
    expect(
      docker("exec", project + "-" + suffix + "-cache-1", "printenv", "MODE"),
    ).toBe(suffix === "new" ? "new" : "modified");
  }
  expect(
    docker("exec", project + "-imported-cache-1", "printenv", "LOCAL_TOKEN") ===
      replacement,
  ).toBeTruthy();
  expect(
    docker("exec", project + "-imported-cache-1", "cat", "/sample/check"),
  ).toBe("new");
  await form("failed");
  await replaceCode(
    input("compose.yml"),
    yaml +
      '    command: ["sh","-c","exit 1"]\n    volumes:\n      - ' +
      root +
      "/outside/next:/data:ro\n",
  );
  await validate();
  expect(existsSync(root + "/failed")).toBeFalsy();
  await submit("创建并部署");
  await expect(page.getByText(/启动失败，已清理/)).toBeVisible({
    timeout: 15000,
  });
  expect(existsSync(root + "/failed/compose.yml")).toBeFalsy();
  expect(existsSync(root + "/failed/.env")).toBeFalsy();
  expect(
    docker(
      "ps",
      "-aq",
      "--filter",
      "label=com.docker.compose.project=" + project + "-failed",
    ),
  ).toBe("");
  expect(
    docker(
      "inspect",
      "--format",
      "{{.Id}} {{.State.StartedAt}}",
      project + "-cache-1",
    ),
  ).toBe(original);
});
