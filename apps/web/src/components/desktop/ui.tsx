"use client";

import { motion } from "motion/react";
import { Asset } from "@/components/ui/primitives";
import { cn } from "@/lib/format";
import type { Strategy } from "@/lib/types";

/** Glass panel for the desktop grid, with an optional title row. */
export function Panel({
  title,
  sub,
  right,
  className,
  bodyClassName,
  children,
}: {
  title?: React.ReactNode;
  sub?: React.ReactNode;
  right?: React.ReactNode;
  className?: string;
  bodyClassName?: string;
  children: React.ReactNode;
}) {
  return (
    <section className={cn("glass relative rounded-[28px]", className)}>
      {title && (
        <header className="flex items-start justify-between gap-4 px-6 pb-1 pt-5">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold tracking-tight text-fg/95">{title}</h2>
            {sub && <p className="mt-0.5 text-[12.5px] text-fg/50">{sub}</p>}
          </div>
          {right}
        </header>
      )}
      <div className={cn(title ? "px-6 pb-6 pt-3" : "p-6", bodyClassName)}>{children}</div>
    </section>
  );
}

/** Page title block used at the top of every desktop page. */
export function PageHeader({ eyebrow, title, sub, right }: { eyebrow?: React.ReactNode; title: string; sub?: string; right?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-6">
      <div>
        {eyebrow && <div className="mb-2 flex items-center gap-1.5 text-[12.5px] font-medium text-accent">{eyebrow}</div>}
        <h1 className="text-[34px] font-semibold leading-tight tracking-tight">{title}</h1>
        {sub && <p className="mt-1.5 max-w-[620px] text-[14.5px] leading-relaxed text-fg/55">{sub}</p>}
      </div>
      {right}
    </div>
  );
}

/** Strategy glass icon on a dark tile (assets are cut from black, so they need one in light mode too). */
export function StrategyIcon({ s, size = 44, className }: { s: Strategy; size?: number; className?: string }) {
  return (
    <span
      className={cn("relative grid shrink-0 place-items-center overflow-hidden rounded-[14px] bg-ink-900 ring-1 ring-white/10", className)}
      style={{ width: size, height: size, boxShadow: `0 8px 24px -10px ${s.accent[0]}` }}
    >
      <span aria-hidden className="absolute inset-0 opacity-50" style={{ background: `radial-gradient(circle at 50% 30%, ${s.accent[0]}, transparent 70%)` }} />
      <Asset name={s.asset} size={Math.round(size * 0.95)} className="relative" />
    </span>
  );
}

/** Small key/value stat. */
export function Stat({ label, value, hint, className }: { label: string; value: React.ReactNode; hint?: React.ReactNode; className?: string }) {
  return (
    <div className={className}>
      <p className="text-[12px] text-fg/50">{label}</p>
      <p className="mt-1 text-[22px] font-semibold leading-tight tracking-tight tabular">{value}</p>
      {hint && <p className="mt-0.5 text-[12px] text-fg/45">{hint}</p>}
    </div>
  );
}

/** Thin horizontal meter (time in range etc). */
export function Bar({ value, color, className }: { value: number; color?: string; className?: string }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <div className={cn("h-1.5 overflow-hidden rounded-full bg-fg/10", className)}>
      <motion.div
        initial={{ width: 0 }}
        animate={{ width: `${v}%` }}
        transition={{ duration: 0.9, ease: [0.22, 1, 0.36, 1] }}
        className="h-full rounded-full"
        style={{ background: color ?? "linear-gradient(90deg,var(--color-brand-600),var(--color-brand-300))" }}
      />
    </div>
  );
}

/** Status dot with a soft pulse. */
export function LiveDot({ tone = "gain" }: { tone?: "gain" | "warn" | "loss" }) {
  const c = tone === "gain" ? "bg-gain" : tone === "warn" ? "bg-warn" : "bg-loss";
  return (
    <span className="relative flex size-2">
      <span className={cn("absolute inline-flex size-full animate-ping rounded-full opacity-60", c)} />
      <span className={cn("relative inline-flex size-2 rounded-full", c)} />
    </span>
  );
}

export const fadeUp = {
  initial: { opacity: 0, y: 18 },
  animate: { opacity: 1, y: 0, transition: { duration: 0.6, ease: [0.22, 1, 0.36, 1] as const } },
};
export const stagger = { animate: { transition: { staggerChildren: 0.06 } } };
