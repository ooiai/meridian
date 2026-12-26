import http from "node:http";
import https from "node:https";
import { readFileSync, realpathSync, watch } from "node:fs";
import { readFile } from "node:fs/promises";

import handler from "../dist/server/server.js";
import { canProxy, canUpgrade } from "./proxy.ts";
const upstream = new URL(process.env.MERIDIAN_ADMIN || "http://127.0.0.1:6621");
const tlsDir = process.env.MERIDIAN_TLS_DIR;
if (tlsDir && upstream.origin !== "https://server:7621")
  throw new Error("invalid mTLS upstream");
const protocol = tlsDir ? https : http;
let generation;
let client;
let secure;
function refresh() {
  if (!tlsDir) return;
  const next = realpathSync(tlsDir + "/current");
  if (next === generation) return;
  const read = (name) => readFileSync(next + "/" + name);
  const pair = (name, ca) => ({
    minVersion: "TLSv1.3",
    cert: read(name + ".pem"),
    key: read(name + ".key"),
    ca: read(ca + "-ca.pem"),
  });
  const options = {
    ...pair("ui", "edge"),
    requestCert: true,
    rejectUnauthorized: true,
  };
  if (secure) secure.setSecureContext(options);
  else secure = https.createServer(options, handle);
  client = new https.Agent({ ...pair("console", "services"), keepAlive: true });
  generation = next;
}
function forward(req, path, res) {
  return new Promise((resolve, reject) => {
    refresh();
    const headers = {};
    for (const name of ["content-type", "cookie", "origin", "x-csrf-token"])
      if (req.headers[name]) headers[name] = req.headers[name];
    const proxy = protocol.request(
      new URL(path.slice(6), upstream),
      {
        method: req.method,
        agent: client,
        headers,
        signal: AbortSignal.timeout(15000),
      },
      (up) => {
        for (const name of ["content-type", "location", "set-cookie"])
          if (up.headers[name]) res.setHeader(name, up.headers[name]);
        res.writeHead(up.statusCode);
        up.on("error", reject);
        up.on("end", resolve);
        up.pipe(res);
      },
    );
    proxy.on("error", reject);
    req.on("aborted", () => proxy.destroy());
    req.pipe(proxy);
  });
}
const types = {
  wasm: "application/wasm",
  js: "text/javascript",
  css: "text/css",
  woff2: "font/woff2",
};
async function handle(req, res) {
  try {
    const path = req.url || "/";
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Cache-Control", "no-store");
    if (/^\/assets\/[\w.-]+\.(js|css|woff2|wasm)$/.test(path)) {
      const data = await readFile(
        new URL("../dist/client" + path, import.meta.url),
      );
      res.setHeader("Content-Type", types[path.split(".").pop()]);
      // Only content-hashed public assets may be cached across connections.
      if (/^\/assets\/terminal(?:-worker)?-[\w-]+\.(wasm|js)$/.test(path))
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      res.end(data);
      return;
    }
    let response;
    const allowed = canProxy(req.method, path);
    if (allowed) {
      await forward(req, path, res);
      return;
    } else if (req.method === "GET" && /^\/(\?.*)?$/.test(path)) {
      response = await handler.fetch(
        new Request("http://localhost" + path, {
          headers: { accept: "text/html" },
        }),
      );
    } else {
      res.writeHead(404).end();
      return;
    }
    const cookies = response.headers.getSetCookie();
    if (cookies.length) res.setHeader("set-cookie", cookies);
    for (const h of ["content-type", "location"])
      if (response.headers.has(h)) res.setHeader(h, response.headers.get(h));
    res.writeHead(response.status);
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    if (res.headersSent) res.destroy();
    else res.writeHead(502).end();
  }
}

// Only the generated terminal route may switch protocols. Rebuild both
// handshakes, never forwarding arbitrary request headers or upstream URLs.
const terminals = new Set();
function upgrade(req, socket, head) {
  const h = req.headers;
  if (
    !canUpgrade(req.method, req.url, h.upgrade) ||
    !h.origin ||
    !h.cookie ||
    h["sec-websocket-version"] !== "13" ||
    !h["sec-websocket-key"] ||
    h["content-length"] ||
    h["transfer-encoding"]
  )
    return socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
  try {
    refresh();
  } catch {
    socket.destroy();
    return;
  }
  const proxy = protocol.request(new URL(req.url.slice(6), upstream), {
    agent: client || false,
    headers: {
      connection: "Upgrade",
      upgrade: "websocket",
      origin: h.origin,
      cookie: h.cookie,
      "sec-websocket-key": h["sec-websocket-key"],
      "sec-websocket-version": "13",
    },
  });
  const cancel = () => {
    proxy.destroy();
    socket.destroy();
  };
  proxy.setTimeout(10000, cancel);
  proxy.on("error", cancel);
  socket.on("error", cancel);
  socket.once("close", () => {
    terminals.delete(socket);
    proxy.destroy();
  });
  proxy.on("response", (res) => {
    res.resume();
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
  });
  proxy.on("upgrade", (res, remote, extra) => {
    if (
      socket.destroyed ||
      res.statusCode !== 101 ||
      !res.headers["sec-websocket-accept"]
    ) {
      remote.destroy();
      return cancel();
    }
    terminals.add(socket);
    remote.setTimeout(0);
    socket.setTimeout(0);
    remote.on("error", cancel);
    remote.once("close", () => socket.destroy());
    socket.once("close", () => remote.destroy());
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " +
        res.headers["sec-websocket-accept"] +
        "\r\n\r\n",
    );
    if (head.length) remote.write(head);
    if (extra.length) socket.write(extra);
    remote.pipe(socket).pipe(remote);
  });
  proxy.end();
}
const bind = process.env.BIND || "127.0.0.1";
const servers = [];
if (tlsDir) {
  refresh();
  secure.on("upgrade", upgrade);
  servers.push(secure.listen(9608, bind));
  // The directory bind mount survives atomic replacement of current.
  watch(tlsDir, { persistent: false }, (_event, path) => {
    if (path !== "current") return;
    try {
      refresh();
    } catch {
      console.error("TLS certificate reload failed");
    }
  });
}
if (!tlsDir || process.env.MERIDIAN_TEST_HTTP === "1") {
  const server = http.createServer(handle);
  server.on("upgrade", upgrade);
  servers.push(server.listen(Number(process.env.PORT || 8608), bind));
}
function shutdown() {
  for (const socket of terminals) socket.destroy();
  let remaining = servers.length;
  for (const server of servers)
    server.close(() => {
      if (!--remaining) process.exit(0);
    });
  // Leave time for the process to exit before Docker's default 10s deadline.
  setTimeout(() => process.exit(1), 8000).unref();
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
