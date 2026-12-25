import { test, expect } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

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
  test.setTimeout(120000);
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
  await expect(page.getByRole("combobox", { name: "Compose 项目" })).toHaveText(
    project!,
  );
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
  expect(host.projects).toEqual([project]);
  const ctx = { host: host.id, revision: host.revision, project };
  expect(
    (await call("compose", { ...ctx, deployment: "elsewhere" })).status(),
  ).toBe(403);
  expect((await call("compose", { ...ctx, revision: "0" })).status()).toBe(409);
  expect(
    (await call("compose", { ...ctx, project: "not-allowed" })).status(),
  ).toBe(409);
  expect((await call("composeaction", ctx, "")).status()).toBe(403);
  const status = async () => await (await call("compose", ctx)).json();
  const old = await status();
  if (!old.base) await btn("只读接管").click();
  else {
    await btn("重新接管").click();
    await btn("确认").click();
  }
  const yaml = page.getByRole("textbox", { name: "compose.yml", exact: true });
  await expect(yaml).toBeVisible({ timeout: 18000 });
  await expect(btn("重新接管")).toBeEnabled();
  const before = await status();
  const source = await yaml.inputValue();
  expect(JSON.stringify(before).includes("LOCAL_TOKEN")).toBe(false);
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
  await yaml.fill(source.replace("MODE:", "EXTRA: changed\n      MODE:"));
  await page.getByRole("tab", { name: ".env", exact: true }).click();
  const env = page.getByRole("textbox", { name: ".env", exact: true });
  await expect(env).toHaveValue("MODE=base\n");
  await env.fill("MODE=updated\n");
  await expect(btn("部署")).toBeDisabled();
  await btn("校验并预览").click();
  await expect(btn("部署")).toBeEnabled({ timeout: 18000 });
  await expect(
    page.getByRole("textbox", { name: "当前文件 .env", exact: true }),
  ).toHaveValue("MODE=base\n");
  await expect(env).toHaveValue("MODE=updated\n");
  expect((await status()).history[0].services).toEqual(["cache"]);
  expect(inspect("cache")).toBe(cache);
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
  await expect(yaml).toHaveValue(source);
  await expect(yaml).toHaveAttribute("readonly", "");
  await btn("执行回滚").click();
  await btn("确认").click();
  await waitJob();
  expect(mode()).toBe("base");
  expect(inspect("unchanged")).toBe(unchanged);
  const after = await status();
  expect(after.document).toEqual(before.document);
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
      document: { ...after.document, files: [{ name: "compose.yml", text }] },
    });
  expect(
    (await preview(source.replace("image:", "privileged: true\n    image:")))
      .detail,
  ).toBe("invalid");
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
  const other = await page.request.post(origin + "/apiv1/auth/signin", {
    headers: { Origin: origin! },
    data: { login: "observer", password: readFileSync(file!, "utf8").trim() },
  });
  expect(other.status()).toBe(200);
  const observer = (await other.json()).csrf;
  expect((await call("compose", ctx, observer)).status()).toBe(403);
  expect(
    (await call("composeaction", { ...ctx, op: "import" }, observer)).status(),
  ).toBe(403);
});
