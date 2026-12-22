import MD5 from "crypto-js/md5";
import { Check, Eye, EyeOff, LockKeyhole, X } from "lucide-react";
import { useState, type ComponentProps } from "react";
import { cn } from "cn";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/shared/ui/input-group";
import { Progress } from "@/shared/ui/progress";

// Matches @ooiai/stackloom-auth/password. Treat the result like a password.
export function hashAuthPassword(password: string) {
  return { stackloom: MD5(MD5(password).toString()).toString() };
}

// Load sealed-box support only while this deployment needs password migration.
export async function currentPassword(
  password: string,
  publicKey?: string | null,
) {
  const digest = hashAuthPassword(password);
  if (!publicKey) return digest;
  const { default: sodium } = await import("libsodium-wrappers");
  await sodium.ready;
  const sealed = sodium.crypto_box_seal(password, sodium.from_hex(publicKey));
  return { ...digest, sealed: sodium.to_hex(sealed) };
}

export function PasswordInput({
  zh,
  strength,
  login,
  id,
  ...props
}: ComponentProps<typeof InputGroupInput> & {
  zh: boolean;
  strength?: boolean;
  login?: boolean;
  id: string;
}) {
  const [visible, show] = useState(false);
  const [checks, setChecks] = useState<boolean[]>([]);
  const score = checks.filter(Boolean).length;
  const labels = zh
    ? ["至少 8 个字符", "数字", "小写字母", "大写字母"]
    : ["8+ characters", "Number", "Lowercase", "Uppercase"];
  const levels = zh
    ? ["弱密码", "中等密码", "强密码"]
    : ["Weak", "Medium", "Strong"];
  const level = levels[Math.max(0, score - 2)];
  return (
    <>
      <InputGroup>
        <InputGroupInput
          {...props}
          id={id}
          type={visible ? "text" : "password"}
          aria-describedby={
            checks.length ? id + "-strength" : props["aria-describedby"]
          }
          onChange={(event) => {
            props.onChange?.(event);
            if (!strength) return;
            const v = event.target.value;
            setChecks(
              v
                ? [
                    v.length >= 8,
                    /[0-9]/.test(v),
                    /[a-z]/.test(v),
                    /[A-Z]/.test(v),
                  ]
                : [],
            );
          }}
        />
        {login && (
          <InputGroupAddon>
            <LockKeyhole />
          </InputGroupAddon>
        )}
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-sm"
            title={
              visible
                ? zh
                  ? "隐藏密码"
                  : "Hide password"
                : zh
                  ? "显示密码"
                  : "Show password"
            }
            aria-controls={id}
            aria-pressed={visible}
            disabled={props.disabled}
            onClick={() => show(!visible)}
          >
            {visible ? <EyeOff /> : <Eye />}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      {checks.length > 0 && (
        <div id={id + "-strength"} className="grid gap-2 text-xs">
          <div className="flex items-center gap-3">
            <Progress
              aria-label={zh ? "密码强度" : "Password strength"}
              value={score * 25}
              className={cn(
                score < 3 && "[&>div]:bg-destructive",
                score === 3 && "[&>div]:bg-muted-foreground",
              )}
            />
            <span className="shrink-0" aria-live="polite">
              {level}
            </span>
          </div>
          <ul className="grid grid-cols-2 gap-1">
            {labels.map((label, i) => {
              const Icon = checks[i] ? Check : X;
              return (
                <li
                  key={label}
                  className={cn(
                    "flex items-center gap-1",
                    checks[i] ? "text-primary" : "text-muted-foreground",
                  )}
                >
                  <Icon className="size-3.5" />
                  <span className="sr-only">
                    {checks[i]
                      ? zh
                        ? "已满足"
                        : "Met"
                      : zh
                        ? "未满足"
                        : "Unmet"}
                  </span>
                  {label}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </>
  );
}
