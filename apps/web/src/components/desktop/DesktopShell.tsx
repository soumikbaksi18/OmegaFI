"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { motion } from "motion/react";
import { Activity, ArrowRightLeft, Bot, Droplet, ExternalLink, Eye, EyeOff, LayoutDashboard, Layers, Plus, ShieldCheck, ShieldAlert, Sparkles, Wallet } from "lucide-react";
import { IconButton, Logo, ThemeToggle, Wordmark } from "@/components/ui/primitives";
import { cn, shortAddr, usd } from "@/lib/format";
import { useStore } from "@/lib/store";
import { deployment, explorer } from "@/lib/chain";
import { LiveDot } from "./ui";

const NAV = [
  { href: "/home", label: "Overview", icon: LayoutDashboard },
  { href: "/strategies", label: "Strategies", icon: Layers },
  { href: "/scout", label: "Scout", icon: Sparkles },
  { href: "/autopilot", label: "Autopilot", icon: Bot },
  { href: "/activity", label: "Activity", icon: Activity },
] as const;

const SIDEBAR = 264;

/** Desktop web app frame: fixed sidebar, sticky top bar, wide content column over the brand backdrop. */
export function DesktopShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative min-h-dvh bg-bg text-fg">
      <Backdrop />
      <Sidebar />
      <div style={{ paddingLeft: SIDEBAR }} className="relative">
        <TopBar />
        <main className="mx-auto w-full max-w-[1400px] px-10 pb-16 pt-4">{children}</main>
      </div>
    </div>
  );
}

function Backdrop() {
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 overflow-hidden">
      {/* dark: blue light pooling from the top, like the phone screens, widened */}
      <div className="absolute inset-0 bg-[radial-gradient(60%_45%_at_35%_-5%,rgb(31_107_255/0.38),rgb(10_60_200/0.1)_50%,transparent_75%),radial-gradient(35%_35%_at_95%_0%,rgb(46_194_255/0.16),transparent_70%),radial-gradient(40%_40%_at_100%_100%,rgb(139_92_246/0.1),transparent_70%)] light:hidden" />
      <div className="absolute inset-0 [background-image:linear-gradient(rgb(111_214_255/0.045)_1px,transparent_1px),linear-gradient(90deg,rgb(111_214_255/0.045)_1px,transparent_1px)] [background-size:56px_56px] [mask-image:radial-gradient(70%_50%_at_40%_0%,black,transparent)] light:hidden" />
      {/* light: airy sky gradient from the reference shots */}
      <div className="absolute inset-0 hidden bg-[radial-gradient(55%_45%_at_30%_-5%,rgb(39_99_236/0.32),transparent_70%),radial-gradient(45%_50%_at_100%_10%,rgb(120_170_255/0.4),transparent_70%),linear-gradient(170deg,#f4f8ff,#e6effd_50%,#d6e4fb)] light:block" />
    </div>
  );
}

function Sidebar() {
  const path = usePathname();
  const s = useStore();
  return (
    <aside style={{ width: SIDEBAR }} className="fixed inset-y-0 left-0 z-30 flex flex-col p-4">
      <div className="glass-strong flex h-full flex-col rounded-[30px] px-4 pb-4 pt-6 [box-shadow:inset_0_1px_0_rgb(255_255_255/0.08),0_30px_80px_-30px_rgb(0_0_0/0.6)] light:[box-shadow:inset_0_1px_0_#fff,0_30px_70px_-34px_rgb(20_60_160/0.45)]">
        <Link href="/" className="flex items-center gap-2.5 px-2">
          <span className="grid place-items-center rounded-xl light:btn-brand light:p-1">
            <Logo size={32} />
          </span>
          <Wordmark className="text-[21px]" />
        </Link>

        <div className="mt-7 grid grid-cols-2 gap-2">
          <button onClick={() => s.openSheet({ kind: "deposit" })} className="btn-brand flex h-11 items-center justify-center gap-1.5 rounded-2xl text-[13.5px] font-semibold transition active:scale-[0.98]">
            <Plus size={16} /> Deposit
          </button>
          <button onClick={() => s.openSheet({ kind: "migrate" })} className="flex h-11 items-center justify-center gap-1.5 rounded-2xl bg-fg/[0.07] text-[13.5px] font-semibold text-fg/90 transition hover:bg-fg/[0.11] active:scale-[0.98]">
            <ArrowRightLeft size={15} /> Migrate
          </button>
        </div>

        <p className="mb-2 mt-7 px-3 text-[11px] font-medium uppercase tracking-[0.14em] text-fg/35">Menu</p>
        <nav className="space-y-1">
          {NAV.map((n) => {
            const active = path === n.href;
            return (
              <Link
                key={n.href}
                href={n.href}
                onClick={() => {
                  s.openStrategy(null);
                  s.openSheet(null);
                }}
                className={cn(
                  "relative flex h-11 items-center gap-3 rounded-2xl px-3 text-[14px] font-medium transition",
                  active ? "text-fg" : "text-fg/55 hover:bg-fg/[0.04] hover:text-fg/90",
                )}
              >
                {active && (
                  <motion.span
                    layoutId="side-active"
                    transition={{ type: "spring", stiffness: 420, damping: 36 }}
                    className="absolute inset-0 rounded-2xl bg-[linear-gradient(90deg,rgb(31_107_255/0.3),rgb(46_194_255/0.08))] ring-1 ring-brand-300/20 light:bg-[linear-gradient(90deg,rgb(31_107_255/0.16),rgb(46_194_255/0.05))]"
                  />
                )}
                {active && <span className="absolute -left-4 top-1/2 h-6 w-[3px] -translate-y-1/2 rounded-r-full bg-accent shadow-[0_0_14px_var(--color-brand-300)]" />}
                <n.icon size={19} strokeWidth={active ? 2.2 : 1.8} className="relative" />
                <span className="relative">{n.label}</span>
                {n.href === "/scout" && s.recommendations.length > 0 && (
                  <span className="relative ml-auto grid h-5 min-w-5 place-items-center rounded-full bg-gain/20 px-1.5 text-[11px] font-semibold text-gain tabular">
                    {s.recommendations.length}
                  </span>
                )}
                {n.href === "/autopilot" && (
                  <span className={cn("relative ml-auto text-[11px] font-medium", s.autoFollow.enabled ? "text-gain" : "text-fg/35")}>
                    {s.autoFollow.enabled ? "On" : "Off"}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>

        <div className="mt-auto space-y-3">
          <NetworkCard />
          <p className="px-2 text-[11px] leading-relaxed text-fg/35">AI suggests, contracts constrain. Built for Uniswap Hook Incubator 11.</p>
        </div>
      </div>
    </aside>
  );
}

function NetworkCard() {
  const s = useStore();
  const live = s.mode === "live";
  const tone = !live ? "warn" : s.sync === "ready" ? "gain" : s.sync === "error" ? "loss" : "warn";
  return (
    <div className="relative overflow-hidden rounded-[22px] bg-[linear-gradient(140deg,rgb(46_194_255/0.22),rgb(31_107_255/0.3)_50%,rgb(13_42_134/0.55))] p-4 ring-1 ring-white/10 light:bg-[linear-gradient(140deg,#4f95fb,#1f5ee8_60%,#3b2fd0)]">
      <div aria-hidden className="absolute -right-8 -top-8 size-28 rounded-full bg-brand-300/30 blur-2xl" />
      <div className="on-hero relative">
        <div className="flex items-center gap-2 text-[12px] font-medium text-fg/85">
          <LiveDot tone={tone} />
          {live ? (s.sync === "error" ? "RPC unreachable" : "Live contracts") : "Demo data"}
        </div>
        <p className="mt-2 text-[15px] font-semibold">{s.chainName}</p>
        <p className="text-[12px] text-fg/60 tabular">Block #{s.block.toLocaleString("en-US")}</p>
        <div className="mt-3 flex gap-2">
          <button
            onClick={() => void s.faucet().catch(() => {})}
            className="flex items-center gap-1 rounded-xl bg-white/15 px-2.5 py-1.5 text-[12px] font-medium text-white transition hover:bg-white/25"
          >
            <Droplet size={13} /> Faucet
          </button>
          {deployment && explorer && (
            <a
              href={`${explorer}/address/${deployment.hook}`}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1 rounded-xl bg-white/15 px-2.5 py-1.5 text-[12px] font-medium text-white transition hover:bg-white/25"
            >
              Hook <ExternalLink size={12} />
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

const TITLES: Record<string, string> = {
  "/home": "Overview",
  "/strategies": "Strategies",
  "/scout": "Scout",
  "/autopilot": "Autopilot",
  "/activity": "Activity",
};

function TopBar() {
  const s = useStore();
  const path = usePathname();
  const guardOk = s.guard ? s.guard.A.ok && s.guard.B.ok : true;
  return (
    <header className="sticky top-0 z-20 px-10 pb-2 pt-4">
      <div aria-hidden className="absolute inset-0 -z-10 bg-gradient-to-b from-bg via-bg/85 to-transparent backdrop-blur-[2px] [mask-image:linear-gradient(black_70%,transparent)]" />
      <div className="mx-auto flex h-16 max-w-[1400px] items-center gap-3">
        <div className="flex items-center gap-2 text-[13px] text-fg/45">
          <span>OmegaFI</span>
          <span className="text-fg/25">/</span>
          <span className="font-medium text-fg/90">{TITLES[path] ?? ""}</span>
        </div>
        <div className="ml-auto flex items-center gap-2.5">
          <span className="glass flex h-10 items-center gap-2 rounded-2xl px-3.5 text-[13px]">
            <span className="grid size-5 place-items-center rounded-full bg-[linear-gradient(135deg,#a5b4fc,#6366f1)] text-[10px] font-bold text-white">Ξ</span>
            <span className="text-fg/55">mWETH</span>
            <span className="font-semibold tabular">{usd(s.ethUsd)}</span>
          </span>
          <span
            className={cn(
              "glass flex h-10 items-center gap-1.5 rounded-2xl px-3.5 text-[13px] font-medium",
              guardOk ? "text-gain" : "text-warn",
            )}
            title="The hook refuses to move liquidity while spot is too far from its 30-min TWAP"
          >
            {guardOk ? <ShieldCheck size={16} /> : <ShieldAlert size={16} />}
            {s.guard ? `TWAP guard ${guardOk ? "OK" : "tripped"}` : "TWAP guard"}
          </span>
          <IconButton aria-label={s.hideBalance ? "Show balances" : "Hide balances"} onClick={s.toggleHide}>
            {s.hideBalance ? <EyeOff size={18} /> : <Eye size={18} />}
          </IconButton>
          <ThemeToggle />
          <WalletButton />
        </div>
      </div>
    </header>
  );
}

function WalletButton() {
  const s = useStore();
  if (s.mode === "live" && s.address)
    return (
      <span className="glass flex h-10 items-center gap-2.5 rounded-2xl pl-1.5 pr-3.5">
        <span className="grid size-7 place-items-center rounded-full bg-[conic-gradient(from_200deg,#2ec2ff,#1f6bff,#8b5cf6,#2ec2ff)] p-[1.5px]">
          <span className="grid size-full place-items-center rounded-full bg-ink-800 text-[10px] font-semibold uppercase text-white">{s.address.slice(2, 4)}</span>
        </span>
        <span className="text-[13px] font-semibold tabular">{shortAddr(s.address)}</span>
      </span>
    );
  return (
    <button onClick={() => void s.connect(true)} className="btn-brand flex h-10 items-center gap-2 rounded-2xl px-4 text-[13.5px] font-semibold transition active:scale-[0.98]">
      <Wallet size={16} /> Connect wallet
    </button>
  );
}
