import { expect, test } from "@playwright/test";

const origin =
  process.env.MERIDIAN_E2E_ORIGIN ?? "http://meridian.localhost:8608";

test("login errors distinguish credentials, origin, rate limits and service failure", async ({
  page,
}) => {
  await page.route("**/apiv1/auth/session", (route) =>
    route.fulfill({ status: 401 }),
  );
  await page.goto(origin);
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
    await page.getByLabel("密码").fill("fixture");
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText(text);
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
  await expect(page.getByRole("button", { name: "登录", exact: true })).toBeEnabled();
});
