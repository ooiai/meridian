import { type ReactNode, useCallback, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/shared/ui/alert-dialog";

export function useConfirmation(zh: boolean) {
  const [request, setRequest] = useState<{
    message: ReactNode;
    proceed: () => void;
    title?: string;
  }>();
  const dismiss = useCallback(() => setRequest(undefined), []);
  const confirmAction = (
    message: ReactNode,
    proceed: () => void,
    title?: string,
  ) => setRequest({ message, proceed, title });
  const confirmation = request && (
    <Confirmation zh={zh} {...request} dismiss={dismiss} />
  );
  return { confirmAction, confirmation, dismiss };
}

export function Confirmation({
  zh,
  title,
  message,
  proceed,
  dismiss,
}: {
  zh: boolean;
  title?: string;
  message: ReactNode;
  proceed: () => void;
  dismiss: () => void;
}) {
  return (
    <AlertDialog open onOpenChange={dismiss}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {title ?? (zh ? "确认操作" : "Confirm action")}
          </AlertDialogTitle>
          <AlertDialogDescription className="max-h-[55dvh] overflow-y-auto whitespace-pre-line wrap-anywhere">
            {message}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{zh ? "取消" : "Cancel"}</AlertDialogCancel>
          <AlertDialogAction onClick={proceed}>
            {zh ? "确认" : "Confirm"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
