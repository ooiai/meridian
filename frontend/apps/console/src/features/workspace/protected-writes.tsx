import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { api, type Session } from "@/shared/api";
import { PasswordDialog, VerificationCancelled } from "./password-dialog";

type Write = <T>(path: string, body: unknown) => Promise<T>;
const Writes = createContext<Write | null>(null);
export const useWrite = () => useContext(Writes)!;

export function ProtectedWrites({
  session,
  zh,
  children,
}: {
  session: Session;
  zh: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const review = useRef<((approved: boolean) => void) | null>(null);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      review.current?.(false);
      review.current = null;
    };
  }, []);
  function finish(approved: boolean) {
    review.current?.(approved);
    review.current = null;
    setOpen(false);
  }
  async function write<T>(path: string, body: unknown): Promise<T> {
    try {
      return await api<T>(path, body, session.csrf);
    } catch (e) {
      // Only a precondition failure guarantees that nothing was written.
      if (!(e instanceof Error) || e.message !== "428" || review.current)
        throw e;
      if (!active.current) throw new VerificationCancelled();
      const approved = await new Promise<boolean>((resolve) => {
        review.current = resolve;
        setOpen(true);
      });
      if (!approved) throw new VerificationCancelled();
      return api<T>(path, body, session.csrf);
    }
  }
  return (
    <Writes.Provider value={write}>
      {children}
      {open && (
        <PasswordDialog
          mode="verify"
          passwordKey={session.password_key}
          login={session.login}
          zh={zh}
          close={() => finish(false)}
          save={async (data) => {
            await api(
              "auth/verify",
              { current: data.current },
              session.csrf,
            );
            finish(true);
          }}
        />
      )}
    </Writes.Provider>
  );
}
