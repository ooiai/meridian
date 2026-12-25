import routes from "./browser-routes.json" with { type: "json" };

export const terminalPath = "/apiv1" + routes.WS[0];

export function canUpgrade(method = "", path = "", upgrade = "") {
  return (
    method === "GET" &&
    path === terminalPath &&
    upgrade.toLowerCase() === "websocket"
  );
}
const postRoutes = new Set(routes.POST.map((path) => "/apiv1" + path));

export function canProxy(method = "", url = "") {
  if (method === "GET")
    return routes.GET.some((path) => url.startsWith("/apiv1" + path + "?"));
  return method === "POST" && postRoutes.has(url);
}
