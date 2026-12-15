// Local synthetic connection test. Seed one distinct credential per simulated instance via test-only SQL.
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { strict as assert } from "node:assert";
import { setTimeout as sleep } from "node:timers/promises";
const env = process.env;
assert(env.MERIDIAN_DEPLOYMENT.startsWith("local-test"));
assert.equal(env.MERIDIAN_MACHINE_BIND, "127.0.0.1:36622");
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
    env.MERIDIAN_TEST_POSTGRES ?? "meridian-local-pg",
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
for (const n of [100, 1000]) {
  const cohort = clients.slice(0, n);
  const cold = performance.now();
  const initial = await Promise.all(cohort.map((c) => post(c, "get")));
  const coldMs = performance.now() - cold;
  const { version, release_id } = initial[0];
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
      await post(c, "wait", { observed: version });
      const snap = await post(c, "get");
      assert.equal(snap.sets.runtime.label, v.changes.runtime.label);
      await post(c, "report", {
        observed: snap.version,
        applied: snap.version,
        status: "active",
      });
      return performance.now() - start;
    }),
  );
  await sleep(1500);
  start = performance.now();
  await change("publish", v);
  const times = (await pending)
    .filter((x) => x.status === "fulfilled")
    .map((x) => x.value)
    .sort((a, b) => a - b);
  console.log({
    n,
    coldMs: Math.round(coldMs),
    ok: times.length,
    p95: Math.ceil(times[Math.ceil(n * 0.95) - 1]),
    p99: Math.ceil(times[Math.ceil(n * 0.99) - 1]),
    bytes: JSON.stringify(initial[0].sets).length,
  });
  assert.equal(times.length, n);
}
