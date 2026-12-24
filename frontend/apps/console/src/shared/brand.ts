import { Orbit } from "lucide-react";
import { createElement } from "react";

export function brandIcon(color = "currentColor") {
  return createElement(Orbit, { size: 32, strokeWidth: 1.8, color });
}
