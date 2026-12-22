import routes from "./browser-routes.json" with { type: "json" };

const postRoutes = new Set(routes.POST.map((path) => "/apiv1" + path));

export function canProxy(method = "", url = "") {
  if (method === "GET")
    return routes.GET.some((path) => url.startsWith("/apiv1" + path + "?"));
  return method === "POST" && postRoutes.has(url);
}
