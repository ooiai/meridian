import { lazy, Suspense } from "react";
import { Skeleton } from "@/shared/ui/skeleton";

const Mirror = lazy(() => import("./mirror"));

export type CodeProps = {
  zh: boolean;
  name: string;
  format: "json" | "yaml" | "yml" | "env";
  text: string;
  hint?: string;
  readOnly?: boolean;
  original?: string;
  labels?: [string, string];
  onChange?: (text: string) => void;
};

export function CodeEditor(props: CodeProps) {
  return (
    <Suspense fallback={<Skeleton className="h-72" />}>
      <Mirror {...props} />
    </Suspense>
  );
}
