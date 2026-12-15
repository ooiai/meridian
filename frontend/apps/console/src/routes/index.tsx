import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { Workspace } from "../features/workspace";
const search = z.object({
  cluster: z.coerce.string().optional(),
  tab: z
    .enum(["schema", "current", "history", "instances", "clients", "audit"])
    .default("current"),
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
      select={(cluster, tab) => void navigate({ search: { cluster, tab } })}
    />
  );
}
