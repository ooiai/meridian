import { expect, test } from "@playwright/test";

const origin =
  process.env.MERIDIAN_E2E_ORIGIN ?? "http://meridian.localhost:8608";

test("login errors distinguish credentials, origin, rate limits and service failure", async ({
  page,
}) => {
  await page.route("**/apiv1/auth/session", (route) =>
    route.fulfill({ status: 401 }),
  );
  await page.route("**/apiv1/auth/providers", (route) =>
    route.fulfill({ json: { sso: false, slider: false, legacy: true } }),
  );
  await page.goto(origin);
  await expect(
    page.getByRole("button", { name: "登录", exact: true }),
  ).toBeEnabled();
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  for (const [status, text] of [
    [401, "账号或密码"],
    [403, "地址未获授权"],
    [429, "登录请求过多"],
    [503, "无法连接登录服务"],
  ] as const) {
    await page.route(
      "**/apiv1/auth/signin",
      (route) => route.fulfill({ status }),
      { times: 1 },
    );
    await page.getByLabel("账号").fill("fixture");
    await page.getByLabel("密码").fill("fixture1");
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText(text);
    if (status === 401) {
      const field = page.getByLabel("密码", { exact: true });
      await expect(field).toHaveAttribute("aria-invalid", "true");
      await field.fill("fixture2");
      await expect(page.getByRole("alert")).toHaveCount(0);
    }
  }
});

test("refused local aliases keep the selected cluster on the dedicated host", async ({
  page,
}) => {
  test.skip(new URL(origin).origin !== "http://meridian.localhost:8608");
  for (const host of ["localhost", "127.0.0.1"]) {
    await page.goto(`http://${host}:8608/?cluster=17&tab=current`);
    await expect(page).toHaveURL(
      "http://meridian.localhost:8608/?cluster=%2217%22&tab=current",
    );
    await expect(page.getByLabel("账号")).toBeVisible();
  }
});

test("loopback preview port redirects before credentials are entered", async ({
  page,
}) => {
  test.skip(new URL(origin).origin !== "http://meridian.localhost:8608");
  await page.route("http://localhost:52581/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith("/apiv1/"))
      return route.fulfill({ status: 403 });
    const response = await route.fetch({
      url: origin + url.pathname + url.search,
    });
    await route.fulfill({ response });
  });
  await page.goto("http://localhost:52581/?cluster=%2217%22&tab=current");
  await expect(page).toHaveURL(
    "http://meridian.localhost:8608/?cluster=%2217%22&tab=current",
  );
  await expect(
    page.getByRole("button", { name: "登录", exact: true }),
  ).toBeEnabled();
});

test("missing slider policy blocks sign-in and can be retried", async ({
  page,
}) => {
  await page.route("**/apiv1/auth/session", (route) =>
    route.fulfill({ status: 401 }),
  );
  let first = true;
  await page.route("**/apiv1/auth/providers", (route) => {
    const json = first ? { sso: false } : { sso: false, slider: false };
    first = false;
    return route.fulfill({ json });
  });
  await page.goto(origin);
  const submit = page.getByRole("button", { name: "登录", exact: true });
  await expect(page.getByRole("alert")).toContainText("无法连接登录服务");
  await expect(submit).toBeDisabled();
  await page.getByRole("button", { name: "重新获取登录设置" }).click();
  await expect(submit).toBeEnabled();
  await expect(page.getByRole("slider")).toHaveCount(0);
  await page.getByLabel("账号").fill("fixture");
  await page.getByLabel("密码").fill("short");
  await submit.click();
  await expect(page.getByRole("alert")).toContainText("至少需要 8 位");
});

test("slider submits only the selected sign-in method after verification", async ({
  page,
}) => {
  const attempts: string[] = [];
  await page.route("**/apiv1/auth/session", (route) =>
    route.fulfill({ status: 401 }),
  );
  await page.route("**/apiv1/auth/providers", (route) =>
    route.fulfill({ json: { sso: true, slider: true } }),
  );
  await page.route("**/apiv1/auth/slider", (route) =>
    route.fulfill({
      json: route.request().postDataJSON().challenge
        ? { proof: "fixture-proof" }
        : { challenge: "fixture-challenge" },
    }),
  );
  await page.route(/\/apiv1\/auth\/(start|signin)$/, (route) => {
    attempts.push(new URL(route.request().url()).pathname);
    return route.fulfill({
      status: 422,
      json: { error_key: "slider_invalid" },
    });
  });
  await page.goto(origin);
  const sso = page.getByRole("button", { name: "企业单点登录" });
  const thumb = page.getByRole("slider");
  await sso.click();
  await expect(thumb).toBeVisible();
  expect(attempts).toEqual([]);
  const start = page.waitForRequest("**/apiv1/auth/start");
  await thumb.press("ArrowRight");
  await thumb.press("End");
  expect((await start).postDataJSON()).toEqual({
    login: "",
    proof: "fixture-proof",
  });
  await expect(page.getByRole("alert")).toContainText("滑块验证已失效");
  await expect(thumb).toHaveCount(0);
  await expect(sso).toBeEnabled();
  expect(attempts).toEqual(["/apiv1/auth/start"]);
});
