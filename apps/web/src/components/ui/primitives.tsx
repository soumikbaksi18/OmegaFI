"use client";

import Image from "next/image";
import { animate, motion, useMotionValue, useTransform } from "motion/react";
import { useEffect } from "react";
import { Moon, Sun } from "lucide-react";
import { useTheme } from "@/lib/theme";
import { cn, usdParts } from "@/lib/format";
import type { AssetName } from "@/lib/types";

export function Asset({ name, size, className, priority }: { name: AssetName; size: number; className?: string; priority?: boolean }) {
  return (
    <Image
      src={`/assets/${name}.png`}
      alt=""
      width={size}
      height={size}
      priority={priority}
      draggable={false}
      className={cn("pointer-events-none select-none", className)}
    />
  );
}

export function Logo({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <Image
      src="/assets/omega-logo.png"
      alt="OmegaFI"
      width={size}
      height={size}
      priority
      draggable={false}
      className={cn("select-none", className)}
    />
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("font-semibold tracking-tight", className)}>
      Omega<span className="text-accent">FI</span>
    </span>
  );
}

export function Glass({ className, children, ...rest }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn("glass rounded-[26px]", className)} {...rest}>
      {children}
    </div>
  );
}

export function SectionTitle({ title, action, onAction }: { title: string; action?: string; onAction?: () => void }) {
  return (
    <div className="mb-3 flex items-center justify-between px-1">
      <h2 className="text-[15px] font-medium text-fg/90">{title}</h2>
      {action && (
        <button onClick={onAction} className="text-[13px] font-medium text-accent hover:text-accent/80">
          {action}
        </button>
      )}
    </div>
  );
}

/** Big balance: "$32,680" bright + ".20" dimmed, counting up on change. */
export function BigUsd({ value, hidden, className }: { value: number; hidden?: boolean; className?: string }) {
  const mv = useMotionValue(value);
  const whole = useTransform(mv, (v) => usdParts(v)[0]);
  const cents = useTransform(mv, (v) => usdParts(v)[1]);
  useEffect(() => {
    const c = animate(mv, value, { duration: 0.9, ease: [0.22, 1, 0.36, 1] });
    return () => c.stop();
  }, [mv, value]);
  if (hidden) return <span className={cn("tabular tracking-tight", className)}>$••••••</span>;
  return (
    <span className={cn("tabular tracking-tight", className)}>
      <motion.span>{whole}</motion.span>
      <motion.span className="text-fg/35">{cents}</motion.span>
    </span>
  );
}

export function Pill({ children, tone = "neutral", className }: { children: React.ReactNode; tone?: "gain" | "loss" | "brand" | "neutral" | "warn"; className?: string }) {
  const tones = {
    gain: "bg-gain/15 text-gain",
    loss: "bg-loss/15 text-loss",
    brand: "bg-brand-500/20 text-accent",
    warn: "bg-warn/15 text-warn",
    neutral: "bg-fg/8 text-fg/70",
  } as const;
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium tabular", tones[tone], className)}>
      {children}
    </span>
  );
}

/** Progress bar in the style of the reference "This Month Uses" tiles. */
export function Meter({ value, label }: { value: number; label?: string }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <div className="relative pt-6">
      <motion.div
        initial={{ left: "0%" }}
        animate={{ left: `${v}%` }}
        transition={{ duration: 1, ease: [0.22, 1, 0.36, 1] }}
        className="absolute top-0 -translate-x-1/2 rounded-md bg-brand-600 px-1.5 py-0.5 text-[10px] font-semibold tabular shadow-[0_4px_14px_rgb(31_107_255/0.6)]"
      >
        {label ?? `${Math.round(v)}%`}
      </motion.div>
      <div className="h-1.5 overflow-hidden rounded-full bg-fg/10">
        <motion.div
          initial={{ width: 0 }}
          animate={{ width: `${v}%` }}
          transition={{ duration: 1, ease: [0.22, 1, 0.36, 1] }}
          className="h-full rounded-full bg-[linear-gradient(90deg,var(--color-brand-600),var(--color-brand-300)_80%,#fff3b0)]"
        />
      </div>
    </div>
  );
}

export function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={cn(
        "relative h-8 w-14 shrink-0 rounded-full transition-colors duration-300",
        on ? "btn-brand" : "bg-fg/12",
      )}
    >
      <motion.span
        layout
        transition={{ type: "spring", stiffness: 500, damping: 32 }}
        className={cn("absolute top-1 size-6 rounded-full bg-white shadow-md", on ? "right-1" : "left-1")}
      />
    </button>
  );
}

export function Chip({ active, onClick, children }: { active?: boolean; onClick?: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "shrink-0 rounded-full px-3.5 py-1.5 text-[13px] font-medium transition",
        active ? "bg-fg text-fg-inv" : "glass text-fg/75 hover:text-fg",
      )}
    >
      {children}
    </button>
  );
}

export function Sparkline({
  data,
  className,
  stroke = "var(--color-brand-300)",
  strokeLight,
}: {
  data: number[];
  className?: string;
  stroke?: string;
  /** darker stroke for light mode, where pale accents disappear */
  strokeLight?: string;
}) {
  const w = 100;
  const h = 32;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const pts = data.map((d, i) => [(i / (data.length - 1)) * w, h - ((d - min) / (max - min || 1)) * (h - 4) - 2]);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  const id = `sp-${data.length}-${Math.round(data[0] * 10)}-${Math.round(data[data.length - 1] * 10)}`;
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      className={cn("[--sc:var(--s0)] light:[--sc:var(--s1)]", className)}
      style={{ "--s0": stroke, "--s1": strokeLight ?? stroke } as React.CSSProperties}
    >
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" style={{ stopColor: "var(--sc)", stopOpacity: 0.35 }} />
          <stop offset="1" style={{ stopColor: "var(--sc)", stopOpacity: 0 }} />
        </linearGradient>
      </defs>
      <path d={`${line} L${w} ${h} L0 ${h} Z`} fill={`url(#${id})`} />
      <path d={line} fill="none" style={{ stroke: "var(--sc)" }} strokeWidth="1.6" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

export function PrimaryButton({ className, children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      className={cn(
        "btn-brand flex h-13 w-full items-center justify-center gap-2 rounded-2xl text-[15px] font-semibold text-white transition active:scale-[0.98] disabled:opacity-40",
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

export function GhostButton({ className, children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      className={cn(
        "glass flex h-11 items-center justify-center gap-2 rounded-2xl px-4 text-[14px] font-medium text-fg/90 transition hover:bg-fg/10 active:scale-[0.98]",
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

export function IconButton({ className, children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      className={cn("glass grid size-10 place-items-center rounded-2xl text-fg/85 transition hover:text-fg active:scale-95", className)}
      {...rest}
    >
      {children}
    </button>
  );
}

/** Blue light pooling at the top of every screen. Light mode: a vivid blue header that fades into the pale body. */
export function ScreenGlow({ tall }: { tall?: boolean }) {
  return (
    <div aria-hidden className={cn("pointer-events-none absolute inset-x-0 top-0 -z-10", tall ? "h-[700px]" : "h-[470px]")}>
      <div className="absolute inset-0 bg-[radial-gradient(120%_70%_at_50%_0%,rgb(31_107_255/0.55),rgb(10_60_200/0.18)_45%,transparent_75%)] light:hidden" />
      <div className="absolute -top-24 left-1/2 h-64 w-64 -translate-x-1/2 rounded-full bg-brand-400/25 blur-3xl light:hidden" />
      <div className="absolute inset-0 hidden bg-[linear-gradient(180deg,#2763ec_0%,#3a7ef5_26%,#6fa4f7_52%,#b5d0fa_76%,rgb(234_241_253/0)_100%)] light:block" />
      <div className="absolute inset-0 hidden bg-[radial-gradient(70%_40%_at_10%_6%,rgb(255_255_255/0.38),transparent_70%),radial-gradient(60%_35%_at_95%_25%,rgb(166_210_255/0.45),transparent_70%)] light:block" />
    </div>
  );
}

/** Sun / moon switch for the light and dark themes. */
export function ThemeToggle({ className }: { className?: string }) {
  const { theme, toggle } = useTheme();
  const light = theme === "light";
  return (
    <IconButton aria-label={light ? "Switch to dark mode" : "Switch to light mode"} onClick={toggle} className={cn("overflow-hidden", className)}>
      <motion.span key={theme} initial={{ rotate: -90, scale: 0.4, opacity: 0 }} animate={{ rotate: 0, scale: 1, opacity: 1 }} transition={{ type: "spring", stiffness: 300, damping: 18 }}>
        {light ? <Moon size={18} /> : <Sun size={18} />}
      </motion.span>
    </IconButton>
  );
}

/** Glass assets are cut out of a black background, so on white they sit in a dark glossy tile to read. */
export function AssetHalo({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "grid place-items-center light:rounded-[30%] light:bg-[radial-gradient(circle_at_50%_35%,#16306e,#040a1a_75%)] light:p-2 light:shadow-[0_18px_40px_-14px_rgb(13_42_134/0.6),inset_0_1px_0_rgb(255_255_255/0.15)]",
        className,
      )}
    >
      {children}
    </div>
  );
}
