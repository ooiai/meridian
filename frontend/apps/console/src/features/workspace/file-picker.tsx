import { useRef } from "react";
import { FileUp } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { FieldDescription } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";

export function FilePicker({
  id,
  zh,
  accept,
  disabled,
  fileName,
  onFile,
}: {
  id: string;
  zh: boolean;
  accept?: string;
  disabled?: boolean;
  fileName: string;
  onFile: (file: File) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="flex min-w-0 items-center gap-3">
      <Input
        type="file"
        id={id}
        ref={input}
        hidden
        accept={accept}
        disabled={disabled}
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (file) onFile(file);
        }}
      />
      <Button
        type="button"
        variant="outline"
        disabled={disabled}
        aria-describedby={id + "-name"}
        onClick={() => input.current?.click()}
      >
        <FileUp data-icon="inline-start" />
        {zh ? "选择文件" : "Choose file"}
      </Button>
      <FieldDescription
        id={id + "-name"}
        className="truncate"
        aria-live="polite"
        title={fileName || undefined}
      >
        {fileName || (zh ? "未选择文件" : "No file selected")}
      </FieldDescription>
    </div>
  );
}
