import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import handler from "../dist/server/server.js";
import { canProxy } from "./proxy.ts";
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

function shutdown() {
  server.close(() => process.exit(0));
  // Leave time for the process to exit before Docker's default 10s deadline.
  setTimeout(() => process.exit(1), 8000).unref();
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
