import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { canProxy, canUpgrade } from "../scripts/proxy.ts";
import manifest from "../scripts/browser-routes.json" with { type: "json" };

test("console manifest and proxy match the compiled Rust router", () => {
  const expected = JSON.parse(
    execFileSync("sh", ["scripts/generate-routes.sh", "--print"], {
      encoding: "utf8",
    }),
  );
  assert.deepEqual(manifest, expected);
  assert.deepEqual(expected.GET, ["/auth/callback"]);
  for (const path of expected.POST) {
    const url = "/apiv1" + path;
    assert.equal(canProxy("POST", url), true, path);
    assert.equal(canProxy("POST", url + "?extra=1"), false);
    assert.equal(canProxy("GET", url), false);
  }
  assert.equal(canProxy("GET", "/apiv1/auth/callback?state=test"), true);
});

test("internal, secret and unregistered operations are never proxied", () => {
  for (const path of [
    "metrics",
    "ready",
    "internal/v1/config/get",
    "internal/v1/compose/install",
    "internal/v1/compose/binary",
    "internal/v1/compose/register",
    "internal/v1/compose/next",
    "internal/v1/compose/finish",
    "config/bind-agent",
    "internal/v1/config/enroll",
    "config/enroll",
    "internal/v1/config/report",
    "config/credential",
    "config/issue",
    "config/secret",
    "config/import",
    "config/unknown",
    "config/current/extra",
    "config/%63urrent",
    "auth/unknown",
    "auth/callback",
    "auth/callback/extra?state=test",
  ]) {
    for (const method of ["POST", "GET"])
      assert.equal(canProxy(method, "/apiv1/" + path), false, path);
  }
  assert.equal(canProxy("POST", "/apiv1/auth/callback?state=test"), false);
  assert.equal(canProxy("PUT", "/apiv1/config/current"), false);
});

test("only the explicit terminal upgrade reaches management", () => {
  const path = "/apiv1/config/terminal";
  assert.deepEqual(manifest.WS, ["/config/terminal"]);
  assert.equal(canUpgrade("GET", path, "websocket"), true);
  for (const url of [
    path + "/",
    path + "?token=x",
    "/apiv1/config/ssh",
    "/internal/v1/compose/next",
    "/apiv1/config/../config/terminal",
  ])
    assert.equal(canUpgrade("GET", url, "websocket"), false);
  assert.equal(canUpgrade("POST", path, "websocket"), false);
  assert.equal(canUpgrade("GET", path, "h2c"), false);
});
