import { useCallback, useState } from "react";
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
    message: string;
    proceed: () => void;
  }>();
  const dismiss = useCallback(() => setRequest(undefined), []);
  const confirmAction = (message: string, proceed: () => void) =>
    setRequest({ message, proceed });
  const confirmation = request && (
    <AlertDialog open onOpenChange={dismiss}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {zh ? "确认操作" : "Confirm action"}
          </AlertDialogTitle>
          <AlertDialogDescription className="whitespace-pre-line wrap-anywhere">
            {request.message}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{zh ? "取消" : "Cancel"}</AlertDialogCancel>
          <AlertDialogAction onClick={request.proceed}>
            {zh ? "确认" : "Confirm"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  return { confirmAction, confirmation, dismiss };
}
