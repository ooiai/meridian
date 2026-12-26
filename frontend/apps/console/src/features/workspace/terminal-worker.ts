// One worker and one WASM memory per connection. The WASI module gets
// randomness from Web Crypto and has no access to files, network or stdio.
import wasm from "./terminal.wasm?url";

type Module = {
  memory: WebAssembly.Memory;
  input(): number;
  output(): number;
  start(n: number): number;
  finish(n: number): number;
  encrypt(n: number): number;
  decrypt(n: number): number;
};
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
let api: Module;
let prefix: Uint8Array | undefined;
const fail = () => {
  throw new Error("terminal encryption failed");
};
function bytes(hex: string) {
  if (!/^([0-9a-f]{2})+$/.test(hex)) return fail();
  return Uint8Array.from(hex.match(/../g)!, (s) => parseInt(s, 16));
}
function call(
  op: "start" | "finish" | "encrypt" | "decrypt",
  data: Uint8Array,
) {
  if (data.length > 65535) return fail();
  const input = api.input();
  new Uint8Array(api.memory.buffer, input, data.length).set(data);
  const n = api[op](data.length);
  return new Uint8Array(api.memory.buffer, api.output(), n).slice();
}
async function init(server: string, host: string) {
  const { instance } = await WebAssembly.instantiate(
    await (await fetch(wasm)).arrayBuffer(),
    {
      wasi_snapshot_preview1: {
        random_get: (ptr: number, n: number) => {
          crypto.getRandomValues(new Uint8Array(api.memory.buffer, ptr, n));
          return 0;
        },
        fd_write: fail,
        proc_exit: fail,
        environ_get: fail,
        environ_sizes_get: fail,
      },
    },
  );
  api = instance.exports as unknown as Module;
  if (server.length !== 64) return fail();
  const start = call(
    "start",
    new Uint8Array([...bytes(server), ...encoder.encode(host)]),
  );
  postMessage({
    handshake: Array.from(start, (b) => b.toString(16).padStart(2, "0")).join(
      "",
    ),
  });
}
function send(data: string | Uint8Array) {
  const block = typeof data === "string" ? encoder.encode(data) : data;
  const plain = new Uint8Array(block.length + 1);
  plain[0] = typeof data === "string" ? 0 : 1;
  plain.set(block, 1);
  const cipher = call("encrypt", plain);
  const packet = prefix ? new Uint8Array([...prefix, ...cipher]) : cipher;
  prefix = undefined;
  postMessage(
    { packet, consumed: block.length },
    { transfer: [packet.buffer] },
  );
}
self.onmessage = ({ data }) => {
  try {
    if (data.server)
      return void init(data.server, data.host).catch(() =>
        postMessage({ error: true }),
      );
    if (data.grant) {
      const ticket = decoder.decode(
        call("finish", bytes(data.grant.handshake)),
      );
      prefix = encoder.encode(data.grant.id);
      if (prefix.length !== 64 || ticket.length !== 64) return fail();
      send(JSON.stringify({ ...data.hello, ticket }));
    } else if (data.packet) {
      const record = call("decrypt", new Uint8Array(data.packet));
      if (record.length < 2 || record[0] > 1) return fail();
      const payload = record.subarray(1);
      if (record[0])
        postMessage({ plain: payload }, { transfer: [record.buffer] });
      else postMessage({ plain: decoder.decode(payload) });
    } else if (data.close) {
      postMessage({ closed: true });
    } else send(data.plain);
  } catch {
    self.onmessage = null;
    postMessage({ error: true });
  }
};
