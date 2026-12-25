import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { Workspace } from "../features/workspace";
const search = z.object({
  cluster: z.coerce.string().optional(),
  detail: z.coerce.string().optional(),
  tab: z
    .enum([
      "overview",
      "projects",
      "members",
      "source",
      "schema",
      "current",
      "history",
      "instances",
      "clients",
      "alerts",
      "notifications",
      "servers",
      "ssh",
      "terminal",
      "docker",
      "compose",
      "operations",
      "audit",
    ])
    .default("overview"),
});
export const Route = createFileRoute("/")({
  ssr: false,
  validateSearch: search,
  component: Page,
});
function Page() {
  const context = Route.useSearch(),
    navigate = Route.useNavigate();
  return (
    <Workspace
      {...context}
      select={(cluster, tab, detail) =>
        void navigate({
          search: { cluster: cluster || undefined, tab, detail },
        })
      }
    />
  );
}
