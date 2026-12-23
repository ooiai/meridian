// Local synthetic connection test. Seed one distinct credential per simulated instance via test-only SQL.
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { strict as assert } from "node:assert";
import { setTimeout as sleep } from "node:timers/promises";
const env = process.env;
const inline = env.MERIDIAN_INLINE_WAIT === "1";
const minutes = Number(env.MERIDIAN_HEARTBEAT_MINUTES ?? 0);
// Leave room for warmup and the last wait before the 10-minute keys expire.
assert(Number.isInteger(minutes) && minutes >= 0 && minutes <= 8);
assert(env.MERIDIAN_DEPLOYMENT.startsWith("local-test"));
assert.equal(env.MERIDIAN_MACHINE_BIND, "127.0.0.1:36622");
assert.equal(env.MERIDIAN_ADMIN_BIND, "127.0.0.1:36621");
assert(env.MERIDIAN_TEST_POSTGRES);
const binary = env.MERIDIAN_BIN ?? "target/debug/meridian";
const cli = (op, data) =>
  JSON.parse(
    execFileSync(binary, [op, "developer"], { input: JSON.stringify(data) }),
  );
const name = "load-" + randomBytes(4).toString("hex");
const project = JSON.parse(readFileSync("examples/project.json"));
const { scope, contract } = cli("provision", { ...project, project: name });
const cluster_id = scope.cluster;
assert(/^\d+$/.test(cluster_id));
const payload = {
  cluster_id,
  expected_release_id: null,
  request_id: randomUUID(),
  sets: { runtime: { parallelism: 2, label: "one" } },
  reason: "Load fixture",
};
const r = cli("publish", {
  ...payload,
  preview_token: cli("preview", payload).preview_token,
});
if (r.event === "prepared")
  cli("activate", {
    cluster_id,
    expected_release_id: null,
    pending_id: r.release_id,
    drained: true,
    request_id: randomUUID(),
  });
const admin = "http://" + env.MERIDIAN_ADMIN_BIND;
let auth = { Origin: env.MERIDIAN_ORIGIN, "content-type": "application/json" };
const signin = await fetch(admin + "/auth/signin", {
  method: "POST",
  headers: auth,
  body: JSON.stringify({
    login: "developer",
    password: readFileSync(env.MERIDIAN_PASSWORD_FILE, "utf8").trim(),
  }),
});
auth.cookie = signin.headers.get("set-cookie").split(";")[0];
auth["x-csrf-token"] = (await signin.json()).csrf;
async function change(op, v) {
  const r = await fetch(admin + "/config/" + op, {
    method: "POST",
    headers: auth,
    body: JSON.stringify(v),
  });
  assert.equal(r.status, 200);
  return r.json();
}
const clients = Array.from({ length: 1000 }, (_, i) => ({
  instance: "sim-" + i,
  secret: randomBytes(32).toString("hex"),
  run_id: randomBytes(16).toString("hex"),
}));
const values = clients
  .map(
    (c) =>
      "('" +
      c.instance +
      "','" +
      createHash("sha256").update(c.secret).digest("hex") +
      "')",
  )
  .join(",");
execFileSync(
  "docker",
  [
    "exec",
    "-i",
    env.MERIDIAN_TEST_POSTGRES,
    "psql",
    "-Xq",
    "-v",
    "ON_ERROR_STOP=1",
    "-U",
    "postgres",
    "-d",
    "meridian",
  ],
  {
    input:
      "WITH fixture(instance,digest) AS (VALUES " +
      values +
      "), ins AS (INSERT INTO clients(cluster_id,instance_id) SELECT " +
      cluster_id +
      ",instance FROM fixture RETURNING id,instance_id) INSERT INTO client_credentials(public_id,client_id,digest,expires_at) SELECT left(f.digest,16),i.id,f.digest,now()+interval '10 min' FROM ins i JOIN fixture f ON f.instance=i.instance_id;",
  },
);
function post(c, op, state = {}) {
  return fetch(
    "http://" + env.MERIDIAN_MACHINE_BIND + "/internal/v1/config/" + op,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Authorization: "Bearer " + c.secret,
        "X-Meridian-Fields": "dynamic",
        ...(inline && op === "wait" ? { "X-Meridian-Wait": "snapshot-v1" } : {}),
        ...(op === "report" ? { "X-Meridian-Rotation": "v1" } : {}),
      },
      body: JSON.stringify({
        instance: c.instance,
        run_id: c.run_id,
        supported: [contract],
        scope,
        deployment: env.MERIDIAN_DEPLOYMENT,
        build: "synthetic",
        status: "starting",
        ...state,
      }),
      signal: AbortSignal.timeout(40000),
    },
  ).then(async (r) => {
    assert.equal(r.status, 200);
    return r.json();
  });
}
// Keep synchronous CLI, Docker calls and percentile sorting outside the sample.
async function steadyHeartbeats() {
  const { version } = await post(clients[0], "get");
  const samples = [];
  const start = performance.now() + 40_000;
  const end = start + minutes * 60_000;
  let waits = 0;
  async function listen(c) {
    while (performance.now() < end) {
      const reply = await post(c, "wait", { observed: version });
      assert.equal(reply.changed, false);
      if (performance.now() >= start && performance.now() < end) waits++;
    }
  }
  async function beat(c) {
    const state = { observed: version, applied: version, status: "active" };
    while (performance.now() < end) {
      const sent = performance.now();
      const reply = await post(c, "report", state);
      const elapsed = performance.now() - sent;
      assert.equal(reply.version, version);
      if (sent >= start) samples.push(elapsed);
      await sleep(10_000);
    }
  }
  await Promise.all(
    clients.map(async (c, i) => {
      await sleep(Math.floor(i / 20) * 200);
      await Promise.all([listen(c), beat(c)]);
    }),
  );
  assert(waits >= clients.length);
  assert(samples.length >= clients.length * (minutes * 6 - 1));
  samples.sort((a, b) => a - b);
  const ms = (p) => +samples[Math.ceil(samples.length * p) - 1].toFixed(2);
  console.log({
    inline,
    minutes,
    waits,
    reports: samples.length,
    p50: ms(0.5),
    p95: ms(0.95),
    p99: ms(0.99),
    p999: ms(0.999),
  });
}

if (minutes) await steadyHeartbeats();
else for (const n of [100, 1000]) await publishTo(n);

async function publishTo(n) {
  const cohort = clients.slice(0, n);
  const cold = performance.now();
  const initial = await Promise.all(cohort.map((c) => post(c, "get")));
  const coldMs = performance.now() - cold;
  const { version, release_id } = initial[0];
  const report = (c, applied) =>
    post(c, "report", { observed: applied, applied, status: "active" });
  await Promise.all(cohort.map((c) => report(c, version)));
  const metrics = async () =>
    (await change("operations", { deployment: env.MERIDIAN_DEPLOYMENT }))
      .metrics;
  const baseline = await metrics();
  const v = {
    cluster_id,
    expected_release_id: release_id,
    reason: "load",
    request_id: randomUUID(),
    changes: { runtime: { label: "size-" + n } },
  };
  v.preview_token = (await change("preview", v)).preview_token;
  let start;
  const pending = Promise.allSettled(
    cohort.map(async (c) => {
      const result = await post(c, "wait", { observed: version });
      assert.equal(result.changed, true);
      const notified = performance.now() - start;
      assert.equal("snapshot" in result, inline);
      const snap = inline ? result.snapshot : await post(c, "get");
      assert.deepEqual(snap.scope, scope);
      assert.equal(Number(snap.version), Number(version) + 1);
      const fetched = performance.now() - start;
      assert.equal(snap.sets.runtime.label, v.changes.runtime.label);
      await report(c, snap.version);
      return { notified, fetched, done: performance.now() - start };
    }),
  );
  const deadline = performance.now() + 15000;
  while ((await metrics()).long_polls < n && performance.now() < deadline)
    await sleep(100);
  assert.ok((await metrics()).long_polls >= n);
  start = performance.now();
  await change("publish", v);
  const times = (await pending)
    .filter((x) => x.status === "fulfilled")
    .map((x) => x.value);
  assert.equal(times.length, n);
  const percentile = (key, p) =>
    Math.ceil(
      times.map((x) => x[key]).sort((a, b) => a - b)[Math.ceil(n * p) - 1],
    );
  console.log({
    n,
    inline,
    coldMs: Math.round(coldMs),
    ok: times.length,
    notifyP95: percentile("notified", 0.95),
    fetchP95: percentile("fetched", 0.95),
    p95: percentile("done", 0.95),
    p99: percentile("done", 0.99),
    bytes: JSON.stringify(initial[0].sets).length,
  });
  assert.ok(
    (await metrics()).sync_delay_ms_count >= baseline.sync_delay_ms_count + n,
  );
}
