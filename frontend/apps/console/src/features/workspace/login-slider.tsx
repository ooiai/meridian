import { Check, ChevronsRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/shared/api";
import { Slider } from "@/shared/ui/slider";
import { Spinner } from "@/shared/ui/spinner";
import { cn } from "cn";

export function LoginSlider({
  login,
  zh,
  verified,
  disabled,
  onProof,
}: {
  login: string;
  zh: boolean;
  verified: boolean;
  disabled: boolean;
  onProof: (value: string) => void;
}) {
  const [position, move] = useState(0);
  const [state, setState] = useState<
    "idle" | "checking" | "failed" | "busy" | "expired"
  >("idle");
  const samples = useRef<number[]>([0]);
  const challenge = useRef<Promise<string | undefined> | null>(null);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    if (!verified) return;
    const timer = setTimeout(() => {
      onProof("");
      setState("expired");
      move(0);
    }, 89000);
    return () => clearTimeout(timer);
  }, [verified, onProof]);

  function start() {
    if (challenge.current || disabled || verified || state === "checking")
      return;
    setState("idle");
    challenge.current = api<{ challenge: string }>("auth/slider", { login })
      .then((r) => r.challenge)
      .catch((e) => {
        if (active.current && e instanceof ApiError && e.message === "429")
          setState("busy");
        return undefined;
      });
  }
  async function finish() {
    const positions = samples.current;
    samples.current = [0];
    const pending = challenge.current;
    challenge.current = null;
    move(0);
    if (positions.length < 3 || positions.at(-1) !== 100 || !pending) {
      setState("failed");
      return;
    }
    setState("checking");
    try {
      const nonce = await pending;
      if (!active.current) return;
      if (!nonce) throw Error();
      const { proof } = await api<{ proof: string }>("auth/slider", {
        login,
        challenge: nonce,
        positions,
      });
      if (active.current && proof) {
        onProof(proof);
        setState("idle");
      } else if (active.current) setState("failed");
    } catch (error) {
      if (active.current)
        setState((prev) =>
          prev === "busy" ||
          (error instanceof ApiError && error.message === "429")
            ? "busy"
            : "failed",
        );
    }
  }

  const checking = state === "checking";
  const messages = {
    idle: zh ? "向右滑动完成验证" : "Slide right to verify",
    checking: zh ? "验证中…" : "Checking…",
    expired: zh ? "验证已过期，请重新滑动" : "Expired. Slide again",
    failed: zh ? "验证失败，请重新滑动" : "Try sliding again",
    busy: zh ? "请求过多，请稍后再试" : "Too many attempts. Try later",
    verified: zh ? "验证通过" : "Verified",
  };
  const message = messages[verified ? "verified" : state];
  return (
    <div className="relative">
      <Slider
        className="login-slider"
        thumbLabel={zh ? "滑块验证" : "Slide to verify"}
        thumbIcon={
          verified ? <Check /> : checking ? <Spinner /> : <ChevronsRight />
        }
        value={[verified || checking ? 100 : position]}
        step={1}
        disabled={verified || disabled || checking}
        onPointerDown={(e) => {
          if (!(e.target as Element).closest('[role="slider"]'))
            e.preventDefault();
          else start();
        }}
        onPointerCancel={() => {
          samples.current = [0];
          challenge.current = null;
          move(0);
        }}
        onValueChange={([value]) => {
          start();
          move(value);
          if (samples.current.length < 128) samples.current.push(value);
          else samples.current[127] = value;
        }}
        onPointerUp={() => {
          if (challenge.current) void finish();
        }}
        onKeyUp={() => {
          if (samples.current.at(-1) === 100) void finish();
        }}
      />
      <span
        role="status"
        className={cn(
          "pointer-events-none absolute inset-0 flex items-center justify-center text-sm select-none",
          position > 0 && "invisible",
          verified
            ? "text-primary"
            : state === "idle" || checking
              ? "text-muted-foreground"
              : "text-destructive",
        )}
      >
        {message}
      </span>
    </div>
  );
}
