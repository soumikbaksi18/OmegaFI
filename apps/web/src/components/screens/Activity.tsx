"use client";

import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import {
  ArrowDownLeft,
  ArrowRightLeft,
  ArrowUpRight,
  Bot,
  CircleCheck,
  CircleX,
  RefreshCw,
  ShieldCheck,
  Timer,
  type LucideIcon,
} from "lucide-react";
import { Screen } from "@/components/shell/AppShell";
import { Chip, Glass, ScreenGlow, ThemeToggle } from "@/components/ui/primitives";
import { cn, usd } from "@/lib/format";
import { useStore } from "@/lib/store";
import { txUrl } from "@/lib/chain";
import type { ActivityItem, ActivityKind } from "@/lib/types";

const KIND: Record<ActivityKind, { icon: LucideIcon; tone: string }> = {
  deposit: { icon: ArrowDownLeft, tone: "bg-gain/15 text-gain" },
  withdraw: { icon: ArrowUpRight, tone: "bg-fg/10 text-fg/80" },
  migrate: { icon: ArrowRightLeft, tone: "bg-brand-500/20 text-accent" },
  rebalance: { icon: RefreshCw, tone: "bg-brand-500/20 text-accent" },
  "signal-accepted": { icon: CircleCheck, tone: "bg-violet-500/20 text-ai" },
  "signal-rejected": { icon: CircleX, tone: "bg-loss/15 text-loss" },
  "upgrade-proposed": { icon: Timer, tone: "bg-warn/15 text-warn" },
  "opt-out": { icon: ShieldCheck, tone: "bg-fg/10 text-fg/80" },
  "auto-follow": { icon: Bot, tone: "bg-brand-500/20 text-accent" },
};

const FILTERS = ["All", "Moves", "AI", "Upgrades"] as const;
const matches = (f: (typeof FILTERS)[number], k: ActivityKind) =>
  f === "All" ||
  (f === "Moves" && ["deposit", "withdraw", "migrate", "rebalance", "auto-follow"].includes(k)) ||
  (f === "AI" && k.startsWith("signal")) ||
  (f === "Upgrades" && ["upgrade-proposed", "opt-out"].includes(k));

const shortHash = (h: string) => (h.length === 66 ? `${h.slice(0, 6)}…${h.slice(-4)}` : h);

export function ActivityRow({ item, compact }: { item: ActivityItem; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const k = KIND[item.kind];
  const expandable = !compact && !!item.rationale;
  return (
    <div className="py-3">
      <button disabled={!expandable} onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-3 text-left">
        <span className={cn("grid size-10 shrink-0 place-items-center rounded-2xl", k.tone)}>
          <k.icon size={18} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-medium">{item.title}</span>
          <span className="block truncate text-[12px] text-fg/50">
            {item.time} · {item.detail}
          </span>
        </span>
        {item.amountUsd !== undefined && <span className="shrink-0 text-[13.5px] font-semibold tabular">{usd(item.amountUsd)}</span>}
      </button>
      {!compact && !item.rationale && txUrl(item.txHash) && (
        <a href={txUrl(item.txHash)} target="_blank" rel="noreferrer" className="ml-[52px] mt-1 inline-block font-mono text-[11px] text-accent hover:underline">
          tx {shortHash(item.txHash)} ↗
        </a>
      )}
      <AnimatePresence initial={false}>
        {open && item.rationale && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <div className="ml-[52px] mt-2 rounded-2xl bg-fg/[0.05] p-3 text-[12.5px] leading-relaxed text-fg/70">
              <p className="mb-1 text-[11px] font-medium uppercase tracking-wider text-fg/40">
                {item.kind === "signal-rejected" ? "Why the hook said no" : "Why the AI moved your range"}
              </p>
              {item.rationale}
              {txUrl(item.txHash) ? (
                <a href={txUrl(item.txHash)} target="_blank" rel="noreferrer" className="mt-2 inline-block font-mono text-[11px] text-accent hover:underline">
                  tx {shortHash(item.txHash)} ↗
                </a>
              ) : (
                <p className="mt-2 font-mono text-[11px] text-accent">tx {shortHash(item.txHash)}</p>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function Activity() {
  const { activity, mode, sync } = useStore();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("All");
  const list = activity.filter((a) => matches(filter, a.kind));
  const days = ["Today", "Yesterday", "Earlier"] as const;
  return (
    <Screen>
      <ScreenGlow />
      <div className="on-hero">
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-[28px] font-semibold tracking-tight">Activity</h1>
            <p className="mt-1 text-[13px] text-fg/55">Every move the hook made for you, with proof.</p>
          </div>
          <ThemeToggle />
        </div>
        <div className="no-scrollbar -mx-5 mt-4 flex gap-2 overflow-x-auto px-5">
          {FILTERS.map((f) => (
            <Chip key={f} active={filter === f} onClick={() => setFilter(f)}>
              {f}
            </Chip>
          ))}
        </div>
      </div>
      <div className="mt-5 space-y-5">
        {days.map((d) => {
          const rows = list.filter((a) => a.day === d);
          if (!rows.length) return null;
          return (
            <section key={d}>
              <h2 className="mb-2 px-1 text-[12px] font-medium uppercase tracking-wider text-fg/40">{d}</h2>
              <Glass className="divide-y divide-fg/[0.06] px-3">
                {rows.map((a) => (
                  <motion.div key={a.id} layout initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>
                    <ActivityRow item={a} />
                  </motion.div>
                ))}
              </Glass>
            </section>
          );
        })}
        {!list.length && (
          <p className="pt-10 text-center text-[13px] text-fg/45">
            {mode === "live" && sync === "loading" ? "Reading the chain…" : mode === "live" ? "No on-chain activity in the last few hours yet." : "Nothing here yet."}
          </p>
        )}
      </div>
    </Screen>
  );
}
