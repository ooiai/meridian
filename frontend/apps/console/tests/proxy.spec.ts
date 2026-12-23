import { expect, test } from "@playwright/test";
import routes from "../scripts/browser-routes.json" with { type: "json" };

const origin =
  process.env.MERIDIAN_E2E_ORIGIN ?? "http://meridian.localhost:8608";
const api = origin + "/apiv1/";
const options = { headers: { Origin: origin }, data: {}, maxRedirects: 0 };

test("console routes reach management authentication without a session", async ({
  request,
}) => {
  test.setTimeout(120000);
  const providers = await request.post(api + "auth/providers", options);
  expect(providers.status()).toBe(200);
  for (const path of routes.POST) {
    // Login and SSO initiation are public and can create sessions.
    if (["/auth/providers", "/auth/slider", "/auth/signin", "/auth/start"].includes(path))
      continue;
    const response = await request.post(origin + "/apiv1" + path, options);
    expect.soft(response.status(), path).toBe(401);
  }
});

test("machine, raw credential, import and unknown routes stay outside the proxy", async ({
  request,
}) => {
  for (const path of [
    "internal/v1/config/get",
    "internal/v1/config/enroll",
    "config/enroll",
    "metrics",
    "ready",
    "config/credential",
    "config/issue",
    "config/import",
    "config/secret",
    "config/unknown",
    "auth/unknown",
    "config/current/extra",
    "config/current?extra=1",
  ]) {
    const response = await request.post(api + path, options);
    expect.soft(response.status(), path).toBe(404);
  }
  const denied = await request.post(api + "config/operations", {
    ...options,
    headers: { Origin: "https://example.invalid" },
  });
  expect(denied.status()).toBe(403);
  const get = await request.get(api + "config/operations");
  expect([404, 405]).toContain(get.status());
});
