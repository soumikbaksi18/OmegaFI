"use client";

import { AnimatePresence, motion } from "motion/react";
import { Check, ChevronLeft, CircleAlert, Info, Loader2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/format";
import { useStore } from "@/lib/store";
import { ScreenGlow } from "@/components/ui/primitives";

/** Bottom sheet that lives inside the phone screen (absolute, not fixed). */
export function Sheet({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode }) {
  return (
    <AnimatePresence>
      {open && (
        <div className="absolute inset-0 z-40">
          <motion.div
            className="absolute inset-0 bg-scrim backdrop-blur-[2px]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
          />
          <motion.div
            role="dialog"
            aria-label={title}
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ type: "spring", stiffness: 380, damping: 38 }}
            className="glass-strong absolute inset-x-0 bottom-0 flex max-h-[90%] flex-col rounded-t-[34px] pb-[var(--sab)]"
          >
            <div className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-fg/25" />
            <div className="flex items-center justify-between px-5 pb-2 pt-3">
              <h3 className="text-[17px] font-semibold">{title}</h3>
              <button onClick={onClose} aria-label="Close" className="grid size-8 place-items-center rounded-full bg-fg/10 text-fg/80 hover:bg-fg/15">
                <X size={16} />
              </button>
            </div>
            <div className="no-scrollbar overflow-y-auto px-5 pb-4">{children}</div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

/** Full-screen page pushed in from the right, iOS style. */
export function PushScreen({ open, onBack, title, right, children }: { open: boolean; onBack: () => void; title: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ x: "100%" }}
          animate={{ x: 0 }}
          exit={{ x: "100%" }}
          transition={{ type: "spring", stiffness: 340, damping: 36 }}
          className="absolute inset-0 z-30 isolate overflow-hidden bg-bg shadow-[-20px_0_60px_rgb(0_0_0/0.5)]"
        >
          <div className="no-scrollbar relative isolate h-full overflow-y-auto pb-28">
            <ScreenGlow />
            <div className="on-hero sticky top-0 z-10 flex items-center justify-between bg-gradient-to-b from-bg via-bg/85 to-transparent px-5 pb-3 pt-[var(--sat)] light:from-[#2763ec] light:via-[#2763ec]/80">
              <button onClick={onBack} aria-label="Back" className="glass grid size-10 place-items-center rounded-2xl">
                <ChevronLeft size={20} />
              </button>
              <h2 className="text-[17px] font-semibold">{title}</h2>
              <div className="size-10">{right}</div>
            </div>
            {children}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function Toasts() {
  const { toasts, dismissToast } = useStore();
  return (
    <div className="pointer-events-none absolute inset-x-0 top-[calc(var(--sat)+6px)] z-50 flex flex-col items-center gap-2 px-4">
      <AnimatePresence>
        {toasts.map((t) => (
          <motion.button
            key={t.id}
            layout
            initial={{ opacity: 0, y: -24, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -16, scale: 0.95 }}
            onClick={() => dismissToast(t.id)}
            className="glass-strong pointer-events-auto flex w-full items-center gap-3 rounded-2xl px-3.5 py-3 text-left"
          >
            <span
              className={cn(
                "grid size-8 shrink-0 place-items-center rounded-full",
                t.tone === "ok" && "bg-gain/20 text-gain",
                t.tone === "info" && "bg-brand-500/25 text-accent",
                t.tone === "warn" && "bg-warn/20 text-warn",
              )}
            >
              {t.tone === "ok" ? <Check size={16} /> : t.tone === "warn" ? <CircleAlert size={16} /> : <Info size={16} />}
            </span>
            <span className="min-w-0">
              <span className="block text-[13px] font-semibold">{t.title}</span>
              {t.body && <span className="block truncate text-[12px] text-fg/60">{t.body}</span>}
            </span>
          </motion.button>
        ))}
      </AnimatePresence>
    </div>
  );
}

/** Simulated transaction lifecycle: simulate → sign → confirm. */
/**
 * Step-list state for transaction sheets. Timed (demo): `start()` walks the steps on a timer.
 * Manual (live): the caller moves it with `set(i)` as real wallet / chain events happen.
 */
export function useTxSteps(steps: string[], stepMs = 850, manual = false) {
  const [active, setActive] = useState<number | null>(null);
  const done = active !== null && active >= steps.length;
  useEffect(() => {
    if (manual || active === null || done) return;
    const t = setTimeout(() => setActive((a) => (a === null ? a : a + 1)), stepMs);
    return () => clearTimeout(t);
  }, [active, done, stepMs, manual]);
  return { active, done, start: () => setActive(0), reset: () => setActive(null), set: setActive };
}

export function TxSteps({ steps, active }: { steps: string[]; active: number }) {
  return (
    <ol className="space-y-2.5">
      {steps.map((s, i) => {
        const state = i < active ? "done" : i === active ? "doing" : "todo";
        return (
          <li key={s} className="flex items-center gap-3 text-[14px]">
            <span
              className={cn(
                "grid size-7 place-items-center rounded-full border transition",
                state === "done" && "border-transparent bg-gain/20 text-gain",
                state === "doing" && "border-brand-400/60 bg-brand-500/15 text-accent",
                state === "todo" && "border-fg/15 text-fg/30",
              )}
            >
              {state === "done" ? <Check size={14} /> : state === "doing" ? <Loader2 size={14} className="animate-spin" /> : i + 1}
            </span>
            <span className={cn(state === "todo" ? "text-fg/40" : "text-fg/90")}>{s}</span>
          </li>
        );
      })}
    </ol>
  );
}
