import { createServer, request } from "node:http";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import handler from "../dist/server/server.js";
import { canProxy, canUpgrade } from "./proxy.ts";
const upstream = new URL(process.env.MERIDIAN_ADMIN || "http://127.0.0.1:6621");
const types = { js: "text/javascript", css: "text/css", woff2: "font/woff2" };
const server = createServer(async (req, res) => {
  try {
    const path = req.url || "/";
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Cache-Control", "no-store");
    if (/^\/assets\/[\w.-]+\.(js|css|woff2)$/.test(path)) {
      const data = await readFile(
        new URL("../dist/client" + path, import.meta.url),
      );
      res.setHeader("Content-Type", types[path.split(".").pop()]);
      res.end(data);
      return;
    }
    let response;
    const allowed = canProxy(req.method, path);
    if (allowed && req.method === "GET") {
      response = await fetch(new URL(path.slice(6), upstream), {
        headers: { cookie: req.headers.cookie || "" },
        redirect: "manual",
        signal: AbortSignal.timeout(15000),
      });
    } else if (allowed) {
      const headers = new Headers();
      for (const name of ["content-type", "cookie", "origin", "x-csrf-token"])
        if (req.headers[name]) headers.set(name, req.headers[name]);
      response = await fetch(new URL(path.slice(6), upstream), {
        method: "POST",
        headers,
        // Forward the explicit session cookie without retrying a streamed POST on 401.
        credentials: "omit",
        body: Readable.toWeb(req),
        duplex: "half",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      });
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
    res.writeHead(502).end();
  }
}).listen(Number(process.env.PORT || 8608), process.env.BIND || "127.0.0.1");

// Only the generated terminal route may switch protocols. Rebuild both
// handshakes, never forwarding arbitrary request headers or upstream URLs.
const terminals = new Set();
server.on("upgrade", (req, socket, head) => {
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
  const proxy = request(new URL(req.url.slice(6), upstream), {
    agent: false,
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
});
function shutdown() {
  for (const socket of terminals) socket.destroy();
  server.close(() => process.exit(0));
  // Leave time for the process to exit before Docker's default 10s deadline.
  setTimeout(() => process.exit(1), 8000).unref();
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
