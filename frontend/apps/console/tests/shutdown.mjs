import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

test(
  "SIGTERM drains a pending console request before exiting",
  {
    timeout: 8000,
  },
  async (t) => {
    const upstream = createServer();
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    t.after(() => upstream.close());
    const slot = createServer();
    slot.listen(0, "127.0.0.1");
    await once(slot, "listening");
    const port = slot.address().port;
    await new Promise((resolve) => slot.close(resolve));
    const proxy = spawn(process.execPath, ["scripts/serve.mjs"], {
      env: {
        ...process.env,
        PORT: String(port),
        BIND: "127.0.0.1",
        MERIDIAN_ADMIN: `http://127.0.0.1:${upstream.address().port}`,
      },
      stdio: "inherit",
    });
    t.after(() => {
      if (proxy.exitCode === null && !proxy.signalCode) proxy.kill("SIGKILL");
    });
    const exited = once(proxy, "exit");
    const url = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 100; i++) {
      if (await fetch(url + "/ready").catch(() => null)) break;
      await delay(30);
    }
    const received = once(upstream, "request");
    const reply = fetch(url + "/apiv1/auth/session", { method: "POST" })
      .then((r) => r.text())
      .catch(() => null);
    const [, res] = await received;
    proxy.kill("SIGTERM");
    await delay(100);
    res.end("completed");
    assert.equal(await reply, "completed");
    assert.deepEqual(await exited, [0, null]);
  },
);
