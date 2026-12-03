"use client";

import { motion } from "motion/react";
import { useState } from "react";
import { ArrowDownLeft, ArrowRightLeft, CircleCheck, CircleX, ExternalLink, History, RefreshCw } from "lucide-react";
import { Asset, AssetHalo, Chip } from "@/components/ui/primitives";
import { ActivityRow } from "@/components/screens/Activity";
import { useStore } from "@/lib/store";
import { deployment, explorer } from "@/lib/chain";
import type { ActivityKind } from "@/lib/types";
import { fadeUp, PageHeader, Panel, stagger } from "./ui";

const FILTERS = ["All", "Moves", "AI", "Upgrades"] as const;
type Filter = (typeof FILTERS)[number];
const matches = (f: Filter, k: ActivityKind) =>
  f === "All" ||
  (f === "Moves" && ["deposit", "withdraw", "migrate", "rebalance", "auto-follow"].includes(k)) ||
  (f === "AI" && k.startsWith("signal")) ||
  (f === "Upgrades" && ["upgrade-proposed", "opt-out"].includes(k));

const DAYS = ["Today", "Yesterday", "Earlier"] as const;

export function ActivityDesk() {
  const { activity, mode, sync } = useStore();
  const [filter, setFilter] = useState<Filter>("All");
  const list = activity.filter((a) => matches(filter, a.kind));
  const count = (...k: ActivityKind[]) => activity.filter((a) => k.includes(a.kind)).length;
  const stats = [
    { label: "Deposits", value: count("deposit"), icon: ArrowDownLeft, tone: "bg-gain/15 text-gain" },
    { label: "Migrations", value: count("migrate", "auto-follow"), icon: ArrowRightLeft, tone: "bg-brand-500/20 text-accent" },
    { label: "Rebalances", value: count("rebalance"), icon: RefreshCw, tone: "bg-brand-500/20 text-accent" },
    { label: "AI accepted", value: count("signal-accepted"), icon: CircleCheck, tone: "bg-violet-500/20 text-ai" },
    { label: "AI rejected", value: count("signal-rejected"), icon: CircleX, tone: "bg-loss/15 text-loss" },
  ];

  return (
    <div className="space-y-7">
      <PageHeader
        eyebrow={
          <>
            <History size={14} /> Activity
          </>
        }
        title="Every move, with proof"
        sub="Deposits, migrations, rebalances and AI signals the hook accepted or refused. Each one links to its transaction."
        right={
          <div className="flex gap-2">
            {FILTERS.map((f) => (
              <Chip key={f} active={filter === f} onClick={() => setFilter(f)}>
                {f}
              </Chip>
            ))}
          </div>
        }
      />

      <div className="grid grid-cols-12 gap-6">
        <motion.div variants={stagger} initial="initial" animate="animate" className="col-span-12 space-y-5 xl:col-span-8">
          {DAYS.map((d) => {
            const rows = list.filter((a) => a.day === d);
            if (!rows.length) return null;
            return (
              <motion.section key={d} variants={fadeUp}>
                <h2 className="mb-2.5 px-2 text-[12px] font-medium uppercase tracking-[0.14em] text-fg/40">{d}</h2>
                <div className="glass divide-y divide-fg/[0.06] rounded-[26px] px-5">
                  {rows.map((a) => (
                    <ActivityRow key={a.id} item={a} />
                  ))}
                </div>
              </motion.section>
            );
          })}
          {!list.length && (
            <Panel bodyClassName="flex flex-col items-center py-16 text-center">
              <AssetHalo>
                <Asset name="glass-panels" size={110} className="animate-float opacity-90" />
              </AssetHalo>
              <p className="mt-4 text-[15px] font-medium">
                {mode === "live" && sync === "loading" ? "Reading the chain…" : mode === "live" ? "No on-chain activity in the last few hours yet." : "Nothing here yet."}
              </p>
            </Panel>
          )}
        </motion.div>

        <motion.div variants={stagger} initial="initial" animate="animate" className="col-span-12 space-y-6 xl:col-span-4">
          <motion.div variants={fadeUp}>
            <Panel title="Summary" sub={mode === "live" ? "Recent blocks, read from contract events" : "Demo history"}>
              <div className="space-y-2">
                {stats.map((s) => (
                  <div key={s.label} className="flex items-center gap-3 rounded-2xl bg-fg/[0.04] px-3 py-2.5">
                    <span className={`grid size-9 place-items-center rounded-xl ${s.tone}`}>
                      <s.icon size={17} />
                    </span>
                    <span className="flex-1 text-[13.5px] text-fg/75">{s.label}</span>
                    <span className="text-[17px] font-semibold tabular">{s.value}</span>
                  </div>
                ))}
              </div>
            </Panel>
          </motion.div>
          <motion.div variants={fadeUp}>
            <section className="on-hero relative overflow-hidden rounded-[28px] border border-white/15 bg-[linear-gradient(135deg,#2ec2ff_-20%,#1f6bff_40%,#0d2a86)] p-6 shadow-[inset_0_1px_0_rgb(255_255_255/0.3)]">
              <Asset name="glass-eye" size={130} className="absolute -right-6 -top-6 animate-float opacity-90" />
              <p className="relative text-[12px] font-medium uppercase tracking-[0.14em] text-white/75">Verifiable</p>
              <p className="relative mt-1.5 max-w-[230px] text-[19px] font-semibold leading-snug text-white">Nothing here is self-reported</p>
              <p className="relative mt-2 text-[13px] leading-relaxed text-white/75">
                Every row is decoded from CuratorHook and CuratorAutopilot events. Open any transaction to check it yourself.
              </p>
              {deployment && explorer ? (
                <a
                  href={`${explorer}/address/${deployment.hook}`}
                  target="_blank"
                  rel="noreferrer"
                  className="relative mt-4 inline-flex items-center gap-1.5 rounded-xl bg-white px-4 py-2 text-[13px] font-semibold text-[#0d2a86] transition hover:bg-white/90"
                >
                  Hook on Blockscout <ExternalLink size={13} />
                </a>
              ) : (
                <p className="relative mt-4 text-[12px] text-white/60">Explorer links appear once the contracts are on Unichain Sepolia.</p>
              )}
            </section>
          </motion.div>
        </motion.div>
      </div>
    </div>
  );
}
