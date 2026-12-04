"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { cn } from "@/lib/format";

function useCopy() {
  const [done, setDone] = useState(false);
  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setDone(true);
      setTimeout(() => setDone(false), 1400);
    });
  };
  return { done, copy };
}

export function CopyButton({ text, className, label = "Copy" }: { text: string; className?: string; label?: string }) {
  const { done, copy } = useCopy();
  return (
    <button
      type="button"
      onClick={() => copy(text)}
      aria-label={done ? "Copied" : label}
      title={done ? "Copied" : label}
      className={cn("grid size-7 place-items-center rounded-md transition", done ? "text-gain" : "text-fg/45 hover:bg-fg/10 hover:text-fg", className)}
    >
      {done ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
    </button>
  );
}

/** A fenced code block with a language label and a copy button. Always dark, in both themes. */
export function CodeBlock({ code, lang, title }: { code: string; lang?: string; title?: string }) {
  const { done, copy } = useCopy();
  return (
    <div className="my-5 overflow-hidden rounded-2xl border border-white/10 bg-[#070E22] shadow-[inset_0_1px_0_rgb(255_255_255/0.04)]">
      <div className="flex h-10 items-center justify-between border-b border-white/[0.07] px-4">
        <span className="font-mono text-[12px] text-[#7F93BD]">{title ?? lang ?? "code"}</span>
        <button
          type="button"
          onClick={() => copy(code)}
          className={cn("flex items-center gap-1.5 rounded-md px-2 py-1 text-[12px] transition", done ? "text-[#4ADE80]" : "text-[#8FA2C9] hover:bg-white/10 hover:text-white")}
        >
          {done ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          {done ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto p-4 font-mono text-[13px] leading-[1.7] text-[#DCE6FF]">
        <code>{code}</code>
      </pre>
    </div>
  );
}
