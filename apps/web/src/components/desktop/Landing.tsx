"use client";

import { motion, useScroll, useTransform } from "motion/react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowRight, BadgeCheck, Cpu, Lock, ShieldCheck, Sparkles, Timer, Wallet, Zap } from "lucide-react";
import { Asset, AssetHalo, Logo, Sparkline, ThemeToggle, Wordmark } from "@/components/ui/primitives";
import { cn, pct, usdCompact } from "@/lib/format";
import { useStore } from "@/lib/store";
import type { AssetName } from "@/lib/types";

const ease = [0.22, 1, 0.36, 1] as const;
const rise = (delay: number) => ({
  initial: { opacity: 0, y: 24 },
  animate: { opacity: 1, y: 0 },
  transition: { delay, duration: 0.8, ease },
});
const reveal = {
  initial: { opacity: 0, y: 32 },
  whileInView: { opacity: 1, y: 0 },
  viewport: { once: true, margin: "-80px" },
  transition: { duration: 0.8, ease },
};

/** Desktop landing page: the pitch, live numbers from the store, and the way into the app. */
export function Landing() {
  const router = useRouter();
  const s = useStore();
  const [busy, setBusy] = useState(false);
  const enter = async (withWallet: boolean) => {
    setBusy(true);
    try {
      if (await s.connect(withWallet)) router.push("/home");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="relative min-h-dvh overflow-x-clip bg-bg text-fg">
      <Nav onEnter={enter} busy={busy} />
      <Hero onEnter={enter} busy={busy} />
      <Strip />
      <How />
      <StrategiesPreview onEnter={() => enter(false)} />
      <Safety />
      <Cta onEnter={enter} busy={busy} />
      <Footer />
    </div>
  );
}

type Enter = (withWallet: boolean) => void;

function Nav({ onEnter, busy }: { onEnter: Enter; busy: boolean }) {
  const { scrollY } = useScroll();
  const bg = useTransform(scrollY, [0, 120], [0, 1]);
  return (
    <header className="fixed inset-x-0 top-0 z-40">
      <motion.div style={{ opacity: bg }} className="glass-strong absolute inset-0 rounded-none border-x-0 border-t-0 [box-shadow:0_10px_40px_-20px_rgb(0_0_0/0.6)] light:[background:rgb(39_99_236/0.88)] light:border-white/20" />
      <div className="on-hero relative mx-auto flex h-[76px] max-w-[1280px] items-center gap-10 px-10">
        <a href="#top" className="flex items-center gap-2.5">
          <Logo size={34} />
          <Wordmark className="text-[22px]" />
        </a>
        <nav className="flex items-center gap-7 text-[14px] text-fg/70">
          {[
            ["How it works", "#how"],
            ["Strategies", "#strategies"],
            ["Safety", "#safety"],
          ].map(([l, h]) => (
            <a key={h} href={h} className="transition hover:text-fg">
              {l}
            </a>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-3">
          <ThemeToggle />
          <button onClick={() => onEnter(false)} className="h-10 rounded-2xl px-4 text-[14px] font-medium text-fg/80 transition hover:bg-fg/10 hover:text-fg">
            Explore demo
          </button>
          <button disabled={busy} onClick={() => onEnter(true)} className="btn-brand flex h-10 items-center gap-2 rounded-2xl px-5 text-[14px] font-semibold transition active:scale-[0.98] disabled:opacity-60">
            <Wallet size={16} /> Launch app
          </button>
        </div>
      </div>
    </header>
  );
}

function Hero({ onEnter, busy }: { onEnter: Enter; busy: boolean }) {
  const s = useStore();
  const ranked = [...s.strategies].sort((a, b) => b.scorecard.feeApr - a.scorecard.feeApr);
  const best = ranked[0];
  const tvl = s.strategies.reduce((a, x) => a + x.tvlUsd, 0);
  const rec = s.recommendations[0];
  const recFrom = rec ? s.strategy(rec.from) : ranked[ranked.length - 1];
  const recTo = rec ? s.strategy(rec.to) : best;
  const gain = rec ? rec.expectedGainBps / 100 : best.scorecard.feeApr - recFrom.scorecard.feeApr;
  const { scrollY } = useScroll();
  const drift = useTransform(scrollY, [0, 600], [0, -80]);
  const driftSlow = useTransform(scrollY, [0, 600], [0, -40]);

  return (
    <section
      id="top"
      className="on-hero relative isolate overflow-hidden bg-[linear-gradient(180deg,#0b2f8f_0%,#071c5a_30%,#050f33_62%,var(--bg)_100%)] pb-28 pt-[150px] light:bg-[linear-gradient(180deg,#2763ec_0%,#3a7ef5_40%,#5e96f6_76%,#9fc1f9_91%,var(--bg)_100%)]"
    >
      {/* light + grid */}
      <div aria-hidden className="absolute inset-0 -z-10 bg-[radial-gradient(50%_55%_at_72%_38%,rgb(46_194_255/0.45),transparent_70%),radial-gradient(40%_40%_at_10%_0%,rgb(139_92_246/0.25),transparent_70%)] light:bg-[radial-gradient(50%_55%_at_72%_38%,rgb(255_255_255/0.4),transparent_70%)]" />
      <div aria-hidden className="absolute inset-0 -z-10 [background-image:linear-gradient(rgb(255_255_255/0.05)_1px,transparent_1px),linear-gradient(90deg,rgb(255_255_255/0.05)_1px,transparent_1px)] [background-size:64px_64px] [mask-image:radial-gradient(60%_60%_at_60%_35%,black,transparent)]" />

      <div className="mx-auto grid max-w-[1280px] grid-cols-12 items-center gap-8 px-10">
        <div className="col-span-6">
          <motion.span {...rise(0.05)} className="glass inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-[13px] text-fg/90">
            <Sparkles size={14} /> Self-curating liquidity on Uniswap v4
          </motion.span>
          <motion.h1 {...rise(0.15)} className="mt-6 text-[76px] font-semibold leading-[0.98] tracking-[-0.035em]">
            Liquidity that
            <br />
            <span className="text-chrome">manages itself.</span>
          </motion.h1>
          <motion.p {...rise(0.25)} className="mt-6 max-w-[520px] text-[18px] leading-relaxed text-fg/70">
            OmegaFI is a Uniswap v4 hook that measures every LP strategy on-chain, tells you where your liquidity performs best, and moves it there in one
            transaction, under rules you set and the hook enforces.
          </motion.p>
          <motion.div {...rise(0.35)} className="mt-9 flex items-center gap-3">
            <button disabled={busy} onClick={() => onEnter(true)} className="btn-brand flex h-14 items-center gap-2.5 rounded-2xl px-7 text-[16px] font-semibold transition active:scale-[0.98] disabled:opacity-60">
              <Wallet size={19} /> Connect wallet
            </button>
            <button onClick={() => onEnter(false)} className="glass flex h-14 items-center gap-2 rounded-2xl px-6 text-[16px] font-medium transition hover:bg-fg/10">
              Explore with demo data <ArrowRight size={17} />
            </button>
          </motion.div>
          <motion.p {...rise(0.42)} className="mt-4 flex items-center gap-2 text-[13px] text-fg/50">
            <span className={cn("size-1.5 rounded-full", s.liveAvailable ? "bg-gain" : "bg-warn")} />
            {s.chainName} testnet · {s.liveAvailable ? "live contracts" : "contracts deploying soon, demo data until then"}
          </motion.p>

          <motion.dl {...rise(0.5)} className="mt-12 grid max-w-[520px] grid-cols-3 gap-6 border-t border-fg/15 pt-7">
            {[
              ["Best measured APR", pct(best.scorecard.feeApr)],
              ["Strategies scored", String(s.strategies.length)],
              ["Liquidity curated", usdCompact(tvl)],
            ].map(([k, v]) => (
              <div key={k}>
                <dd className="text-[30px] font-semibold leading-none tracking-tight tabular">{v}</dd>
                <dt className="mt-2 text-[12.5px] text-fg/55">{k}</dt>
              </div>
            ))}
          </motion.dl>
        </div>

        {/* Composition */}
        <div className="relative col-span-6 h-[620px]">
          <div aria-hidden className="absolute left-1/2 top-[58%] h-72 w-[120%] -translate-x-1/2 rounded-[50%] bg-[radial-gradient(closest-side,rgb(111_214_255/0.55),rgb(31_107_255/0.25)_55%,transparent)] blur-lg" />
          <div aria-hidden className="absolute left-1/2 top-[64%] h-40 w-[95%] -translate-x-1/2 rounded-[50%] border-t border-brand-200/50" />
          <div aria-hidden className="absolute left-1/2 top-[70%] h-28 w-[70%] -translate-x-1/2 rounded-[50%] border-t border-brand-200/25" />

          <motion.div style={{ y: drift }} className="absolute left-[4%] top-[2%]">
            <motion.div initial={{ opacity: 0, scale: 0.8, rotate: -14 }} animate={{ opacity: 1, scale: 1, rotate: 0 }} transition={{ delay: 0.3, duration: 1.2, ease }}>
              <Asset name="glass-disc" size={400} priority className="animate-float drop-shadow-[0_30px_60px_rgb(46_194_255/0.35)]" />
            </motion.div>
          </motion.div>
          <motion.div style={{ y: driftSlow }} className="absolute right-[0%] top-[24%]">
            <motion.div initial={{ opacity: 0, scale: 0.8, rotate: 14 }} animate={{ opacity: 1, scale: 1, rotate: 0 }} transition={{ delay: 0.45, duration: 1.2, ease }}>
              <Asset name="glass-ribbon" size={290} priority className="animate-float-slow drop-shadow-[0_30px_60px_rgb(139_92_246/0.35)]" />
            </motion.div>
          </motion.div>
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.8, duration: 1 }} className="absolute bottom-[4%] left-[40%]">
            <Asset name="glass-orbit" size={130} className="animate-float [animation-delay:-3s]" />
          </motion.div>

          {/* floating UI */}
          <motion.div
            initial={{ opacity: 0, x: 30 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ delay: 0.9, duration: 0.9, ease }}
            className="glass-strong off-hero absolute right-[2%] top-[2%] w-[270px] rounded-[22px] p-4"
          >
            <div className="flex items-center gap-1.5 text-[12px] font-medium text-accent">
              <Sparkles size={13} /> Scout found a better home
            </div>
            <p className="mt-1.5 text-[15px] font-semibold">
              {recFrom.name} → {recTo.name}
            </p>
            <div className="mt-2.5 flex items-center justify-between">
              <span className="rounded-full bg-gain/15 px-2 py-0.5 text-[12px] font-semibold text-gain tabular">+{gain.toFixed(1)}% APR</span>
              <span className="text-[11.5px] text-fg/50">1 transaction</span>
            </div>
          </motion.div>
          <motion.div
            initial={{ opacity: 0, x: -30 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ delay: 1.05, duration: 0.9, ease }}
            className="glass-strong off-hero absolute bottom-[20%] left-0 w-[250px] rounded-[22px] p-4"
          >
            <p className="text-[12px] text-fg/55">Fee APR · measured on-chain</p>
            <div className="mt-1 flex items-end justify-between gap-3">
              <p className="text-[28px] font-semibold leading-none tabular">{pct(best.scorecard.feeApr)}</p>
              <Sparkline data={best.history} className="h-9 w-24" stroke={best.accent[0]} strokeLight={best.accent[1]} />
            </div>
            <p className="mt-1.5 text-[11.5px] text-fg/45">{best.name} · {best.scorecard.window}</p>
          </motion.div>
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 1.2, duration: 0.9, ease }}
            className="glass-strong off-hero absolute bottom-[6%] right-[4%] flex items-center gap-3 rounded-[20px] px-4 py-3"
          >
            <span className="grid size-9 place-items-center rounded-xl bg-gain/15 text-gain">
              <ShieldCheck size={18} />
            </span>
            <span>
              <span className="block text-[13px] font-semibold">TWAP guard passed</span>
              <span className="block text-[11.5px] text-fg/50">spot within 500 ticks of 30-min TWAP</span>
            </span>
          </motion.div>
        </div>
      </div>
    </section>
  );
}

function Strip() {
  const items = ["Uniswap v4 hook", "Unichain", "ERC-6909 shares", "EIP-712 signed AI ranges", "48h upgrade timelock"];
  return (
    <div className="relative z-10 mx-auto -mt-10 max-w-[1280px] px-10">
      <div className="glass flex items-center justify-between rounded-[24px] px-8 py-5 text-[14px] text-fg/60">
        {items.map((t, i) => (
          <span key={t} className="flex items-center gap-2.5">
            {i > 0 && <span className="mr-6 h-4 w-px bg-fg/15" />}
            <BadgeCheck size={16} className="text-accent" /> {t}
          </span>
        ))}
      </div>
    </div>
  );
}

const STEPS: { title: string; body: string; asset: AssetName; tag: string }[] = [
  { title: "Measure", body: "On every swap the hook records fees earned, time in range and volatility for each strategy. Scores are on-chain, not marketing.", asset: "glass-panels", tag: "scorecard()" },
  { title: "Suggest", body: "Scout compares your strategy's score with every other one and tells you when moving would earn more, by how much.", asset: "glass-eye", tag: "recommend()" },
  { title: "Migrate", body: "One transaction moves your liquidity between strategies inside the PoolManager. No withdraw, no re-approve, net transfer zero.", asset: "glass-ribbon", tag: "migrate()" },
  { title: "Rebalance", body: "Ranges follow volatility or signed AI signals, and only when spot sits near the hook's own 30-minute TWAP.", asset: "glass-orbit", tag: "rebalance()" },
];

function How() {
  return (
    <section id="how" className="mx-auto max-w-[1280px] scroll-mt-24 px-10 pt-32">
      <motion.div {...reveal} className="max-w-[640px]">
        <p className="text-[13px] font-medium uppercase tracking-[0.16em] text-accent">How it works</p>
        <h2 className="mt-3 text-[48px] font-semibold leading-[1.05] tracking-[-0.03em]">
          Four verbs.
          <br />
          <span className="text-fg/45">One hook does all of them.</span>
        </h2>
      </motion.div>
      <div className="mt-14 grid grid-cols-4 gap-5">
        {STEPS.map((st, i) => (
          <motion.article
            key={st.title}
            {...reveal}
            transition={{ ...reveal.transition, delay: i * 0.08 }}
            whileHover={{ y: -6 }}
            className="glass group relative overflow-hidden rounded-[28px] p-6"
          >
            <div aria-hidden className="absolute -right-12 -top-12 size-48 rounded-full bg-brand-500/15 blur-3xl transition group-hover:bg-brand-500/30" />
            <AssetHalo className="relative mb-6 w-fit">
              <Asset name={st.asset} size={110} className="transition duration-700 group-hover:rotate-6 group-hover:scale-110" />
            </AssetHalo>
            <p className="relative text-[12px] font-semibold text-fg/35 tabular">0{i + 1}</p>
            <h3 className="relative mt-1 text-[22px] font-semibold tracking-tight">{st.title}</h3>
            <p className="relative mt-2 text-[14px] leading-relaxed text-fg/60">{st.body}</p>
            <p className="relative mt-5 inline-block rounded-lg bg-fg/[0.06] px-2.5 py-1 font-mono text-[12px] text-accent">{st.tag}</p>
          </motion.article>
        ))}
      </div>
    </section>
  );
}

function StrategiesPreview({ onEnter }: { onEnter: () => void }) {
  const s = useStore();
  const ranked = [...s.strategies].sort((a, b) => b.scorecard.feeApr - a.scorecard.feeApr);
  return (
    <section id="strategies" className="mx-auto max-w-[1280px] scroll-mt-24 px-10 pt-32">
      <motion.div {...reveal} className="flex items-end justify-between gap-10">
        <div className="max-w-[620px]">
          <p className="text-[13px] font-medium uppercase tracking-[0.16em] text-accent">Strategies</p>
          <h2 className="mt-3 text-[48px] font-semibold leading-[1.05] tracking-[-0.03em]">Ranked by what they actually earned.</h2>
          <p className="mt-4 text-[16px] leading-relaxed text-fg/60">
            Static, volatility-driven and AI-signed ranges compete on the same pools. The hook keeps score, so you never have to trust a back-test.
          </p>
        </div>
        <button onClick={onEnter} className="glass flex h-12 shrink-0 items-center gap-2 rounded-2xl px-5 text-[14.5px] font-medium transition hover:bg-fg/10">
          See the full leaderboard <ArrowRight size={16} />
        </button>
      </motion.div>
      <div className="mt-12 grid grid-cols-4 gap-5">
        {ranked.map((st, i) => (
          <motion.div
            key={st.id}
            {...reveal}
            transition={{ ...reveal.transition, delay: i * 0.08 }}
            style={{ "--a0": st.accent[0], "--a1": st.accent[1] } as React.CSSProperties}
            className="tint-card tint-solid on-hero group relative h-[340px] overflow-hidden rounded-[30px] p-6"
          >
            <Asset name={st.asset} size={220} className="absolute -right-10 -top-10 transition duration-700 group-hover:rotate-6 group-hover:scale-105" />
            <div className="absolute inset-0 bg-[linear-gradient(180deg,transparent_30%,rgb(3_8_25/0.6))] light:bg-[linear-gradient(180deg,transparent_40%,rgb(20_60_170/0.3))]" />
            <div className="relative flex h-full flex-col">
              <div className="flex items-center gap-2">
                <span className="grid size-7 place-items-center rounded-full bg-white text-[12px] font-bold text-ink-900">{i + 1}</span>
                {st.ai && (
                  <span className="flex items-center gap-1 rounded-full bg-black/25 px-2 py-0.5 text-[11px] font-medium text-ai">
                    <Cpu size={11} /> AI
                  </span>
                )}
              </div>
              <div className="mt-auto">
                <p className="text-[20px] font-semibold italic tracking-wide">{st.name}</p>
                <p className="text-[13px] text-fg/65">{st.tagline}</p>
                <p className="mt-4 text-[40px] font-semibold leading-none tracking-tight tabular">{pct(st.scorecard.feeApr)}</p>
                <div className="mt-2 flex items-center justify-between text-[12px] text-fg/65">
                  <span>fee APR · {st.scorecard.timeInRange}% in range</span>
                  <span className="tabular">{usdCompact(st.tvlUsd)}</span>
                </div>
              </div>
            </div>
          </motion.div>
        ))}
      </div>
    </section>
  );
}

const RULES = [
  { icon: ShieldCheck, title: "TWAP price guard", body: "Migrations and rebalances revert while spot is more than 500 ticks from the hook's 30-minute TWAP, so nobody can sandwich your move." },
  { icon: Cpu, title: "Signed, capped AI ranges", body: "The AI agent signs a range. The hook checks the signer, the deadline and the tick bounds before it accepts anything." },
  { icon: Timer, title: "Upgrade timelock", body: "Curators can propose a new policy, but it waits out a timelock. You can leave for free before it lands." },
  { icon: Zap, title: "One-transaction moves", body: "Liquidity never leaves the PoolManager during a migration. One unlock, a minimum-shares bound, and a net ERC-20 transfer of zero." },
];

function Safety() {
  return (
    <section id="safety" className="mx-auto max-w-[1280px] scroll-mt-24 px-10 pt-32">
      <div className="grid grid-cols-12 items-center gap-12">
        <motion.div {...reveal} className="col-span-5">
          <p className="text-[13px] font-medium uppercase tracking-[0.16em] text-accent">Safety</p>
          <h2 className="mt-3 text-[48px] font-semibold leading-[1.05] tracking-[-0.03em]">
            AI suggests.
            <br />
            <span className="text-chrome">Contracts constrain.</span>
          </h2>
          <p className="mt-5 text-[16px] leading-relaxed text-fg/60">
            Nothing in OmegaFI asks you to trust a bot or a curator. Every rule that protects your liquidity is checked by the hook itself, in the same transaction.
          </p>
          <div className="relative mt-10 h-[260px]">
            <div aria-hidden className="absolute left-[30%] top-1/2 size-64 -translate-x-1/2 -translate-y-1/2 rounded-full bg-brand-500/30 blur-3xl" />
            <AssetHalo className="absolute left-[8%] top-0 light:p-4">
              <Asset name="glass-pyramid" size={220} className="animate-float" />
            </AssetHalo>
            <div className="glass-strong absolute bottom-4 right-[6%] flex items-center gap-3 rounded-[20px] px-4 py-3">
              <Lock size={18} className="text-accent" />
              <span className="text-[13px] font-medium">Rules enforced in-hook</span>
            </div>
          </div>
        </motion.div>
        <div className="col-span-7 grid grid-cols-2 gap-5">
          {RULES.map((r, i) => (
            <motion.div key={r.title} {...reveal} transition={{ ...reveal.transition, delay: i * 0.08 }} className="glass rounded-[26px] p-6">
              <span className="grid size-11 place-items-center rounded-2xl bg-brand-600/25 text-accent">
                <r.icon size={21} />
              </span>
              <h3 className="mt-5 text-[18px] font-semibold tracking-tight">{r.title}</h3>
              <p className="mt-2 text-[14px] leading-relaxed text-fg/60">{r.body}</p>
            </motion.div>
          ))}
        </div>
      </div>
    </section>
  );
}

function Cta({ onEnter, busy }: { onEnter: Enter; busy: boolean }) {
  return (
    <section className="mx-auto max-w-[1280px] px-10 pt-32">
      <motion.div
        {...reveal}
        className="on-hero relative overflow-hidden rounded-[40px] border border-white/15 bg-[linear-gradient(120deg,#2ec2ff_-10%,#1f6bff_35%,#1747d1_65%,#0d2a86)] px-16 py-16 shadow-[inset_0_1px_0_rgb(255_255_255/0.35),0_50px_120px_-50px_rgb(31_107_255/0.9)]"
      >
        <div aria-hidden className="absolute inset-0 bg-[radial-gradient(50%_80%_at_0%_0%,rgb(255_255_255/0.25),transparent_60%)]" />
        <Asset name="glass-disc" size={380} className="absolute -right-10 -top-24 animate-float-slow" />
        <Asset name="glass-orbit" size={140} className="absolute bottom-6 right-[360px] animate-float opacity-90 [animation-delay:-2s]" />
        <div className="relative max-w-[560px]">
          <h2 className="text-[46px] font-semibold leading-[1.05] tracking-[-0.03em] text-white">Put your liquidity on autopilot.</h2>
          <p className="mt-4 text-[17px] leading-relaxed text-white/80">Connect a wallet on {`Unichain Sepolia`} and try it with test tokens, or look around with demo data first.</p>
          <div className="mt-8 flex gap-3">
            <button disabled={busy} onClick={() => onEnter(true)} className="flex h-14 items-center gap-2.5 rounded-2xl bg-white px-7 text-[16px] font-semibold text-[#0d2a86] shadow-[0_14px_40px_-12px_rgb(4_10_26/0.6)] transition hover:bg-white/90 active:scale-[0.98] disabled:opacity-60">
              <Wallet size={19} /> Connect wallet
            </button>
            <button onClick={() => onEnter(false)} className="flex h-14 items-center gap-2 rounded-2xl bg-white/15 px-6 text-[16px] font-medium text-white ring-1 ring-white/30 backdrop-blur transition hover:bg-white/25">
              Explore with demo data <ArrowRight size={17} />
            </button>
          </div>
        </div>
      </motion.div>
    </section>
  );
}

function Footer() {
  return (
    <footer className="mx-auto mt-24 flex max-w-[1280px] items-center justify-between border-t border-fg/10 px-10 py-10 text-[13px] text-fg/45">
      <div className="flex items-center gap-2.5">
        <span className="grid place-items-center rounded-lg light:btn-brand light:p-0.5">
          <Logo size={24} />
        </span>
        <Wordmark className="text-[16px] text-fg/80" />
        <span className="ml-3">Self-curating liquidity for Uniswap v4</span>
      </div>
      <span>Built for Uniswap Hook Incubator 11 · testnet only</span>
    </footer>
  );
}
