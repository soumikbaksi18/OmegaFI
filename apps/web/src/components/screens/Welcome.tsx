"use client";

import { motion } from "motion/react";
import { useRouter } from "next/navigation";
import { Sparkles, Wallet } from "lucide-react";
import { Asset, Logo, PrimaryButton, ThemeToggle, Wordmark } from "@/components/ui/primitives";
import { useStore } from "@/lib/store";

const rise = (delay: number) => ({
  initial: { opacity: 0, y: 18 },
  animate: { opacity: 1, y: 0 },
  transition: { delay, duration: 0.7, ease: [0.22, 1, 0.36, 1] as const },
});

export function Welcome() {
  const router = useRouter();
  const { connect } = useStore();

  const { liveAvailable, chainName } = useStore();
  const enter = async (withWallet: boolean) => {
    if (await connect(withWallet)) router.push("/home");
  };

  return (
    <div className="absolute inset-0 isolate flex flex-col overflow-hidden bg-[linear-gradient(180deg,#1b5fe6_0%,#0b2c8c_30%,#050d26_62%,#03060f_100%)] light:bg-[linear-gradient(180deg,#2763ec_0%,#3a7ef5_32%,#78aaf7_60%,#cfe0fc_82%,#eaf1fd_100%)]">
      <ThemeToggle className="absolute right-5 top-[calc(var(--sat)+14px)] z-20" />
      {/* Top: brand + headline */}
      <div className="on-hero relative z-10 flex flex-col items-center px-6 pt-[calc(var(--sat)+28px)] text-center">
        <motion.div {...rise(0.05)} className="flex items-center gap-2">
          <Logo size={30} />
          <Wordmark className="text-[22px]" />
        </motion.div>
        <motion.span {...rise(0.15)} className="glass mt-5 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] text-fg/85">
          <Sparkles size={12} /> Self-curating liquidity on Uniswap v4
        </motion.span>
        <motion.h1 {...rise(0.25)} className="text-chrome mt-4 text-[32px] font-semibold uppercase leading-[1.08] tracking-tight">
          Liquidity that
          <br />
          manages itself
        </motion.h1>
        <motion.p {...rise(0.35)} className="mt-2 text-[13px] text-fg/65">
          Measure · Suggest · Migrate · Rebalance
        </motion.p>
      </div>

      {/* Hero: floating glass objects over a light cone */}
      <div className="on-hero relative flex-1">
        <div className="absolute left-1/2 top-[38%] h-56 w-[130%] -translate-x-1/2 rounded-[50%] bg-[radial-gradient(closest-side,rgb(111_214_255/0.55),rgb(31_107_255/0.25)_55%,transparent)] blur-md" />
        <div className="absolute left-1/2 top-[44%] h-24 w-[95%] -translate-x-1/2 rounded-[50%] border-t border-brand-200/40" />
        <motion.div
          initial={{ opacity: 0, scale: 0.8, rotate: -12 }}
          animate={{ opacity: 1, scale: 1, rotate: 0 }}
          transition={{ delay: 0.3, duration: 1.1, ease: [0.22, 1, 0.36, 1] }}
          className="absolute left-[8%] top-[6%]"
        >
          <Asset name="glass-disc" size={190} priority className="animate-float drop-shadow-[0_20px_40px_rgb(46_194_255/0.35)]" />
        </motion.div>
        <motion.div
          initial={{ opacity: 0, scale: 0.8, rotate: 14 }}
          animate={{ opacity: 1, scale: 1, rotate: 0 }}
          transition={{ delay: 0.45, duration: 1.1, ease: [0.22, 1, 0.36, 1] }}
          className="absolute right-[4%] top-[18%]"
        >
          <Asset name="glass-ribbon" size={160} priority className="animate-float-slow drop-shadow-[0_20px_40px_rgb(139_92_246/0.35)]" />
        </motion.div>
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.7, duration: 1 }} className="absolute bottom-[6%] left-[38%]">
          <Asset name="glass-orbit" size={84} className="animate-float opacity-90 [animation-delay:-3s]" />
        </motion.div>
      </div>

      {/* Bottom: glass panel with the CTA */}
      <motion.div
        initial={{ y: 80, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ delay: 0.5, duration: 0.8, ease: [0.22, 1, 0.36, 1] }}
        className="glass-strong relative z-10 rounded-t-[36px] px-6 pb-[calc(var(--sab)+18px)] pt-6"
      >
        <div aria-hidden className="absolute inset-x-12 -top-px h-px bg-gradient-to-r from-transparent via-brand-200/80 to-transparent" />
        <p className="text-center text-[15px] text-fg/85">Put your liquidity on autopilot</p>
        <p className="mt-1 text-center text-[12px] leading-relaxed text-fg/50">
          Scores proven on-chain · migrate in one transaction · AI suggests, the hook decides
        </p>
        <PrimaryButton className="mt-5" onClick={() => enter(true)}>
          <Wallet size={18} /> Connect wallet
        </PrimaryButton>
        <button onClick={() => enter(false)} className="mt-3 w-full py-2 text-center text-[13px] text-fg/60 hover:text-fg">
          Explore with demo data →
        </button>
        <p className="mt-1 text-center text-[11px] text-fg/35">
          {chainName} testnet · {liveAvailable ? "live contracts" : "contracts deploying soon"}
        </p>
      </motion.div>
    </div>
  );
}
