"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { motion } from "motion/react";
import { Activity, Bot, House, Layers } from "lucide-react";
import { Logo } from "@/components/ui/primitives";
import { cn } from "@/lib/format";
import { useStore } from "@/lib/store";

const TABS = [
  { href: "/home", label: "Home", icon: House },
  { href: "/strategies", label: "Strategies", icon: Layers },
  { href: "/scout", label: "Scout", icon: null },
  { href: "/autopilot", label: "Autopilot", icon: Bot },
  { href: "/activity", label: "Activity", icon: Activity },
] as const;

export function TabBar() {
  const path = usePathname();
  const { openStrategy, openSheet } = useStore();
  if (path === "/") return null;
  const closeOverlays = () => {
    openStrategy(null);
    openSheet(null);
  };
  return (
    <>
      <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-32 bg-gradient-to-t from-bg via-bg/80 to-transparent" />
      <nav className="absolute inset-x-3 bottom-[var(--sab)] z-20">
        <div className="glass-strong relative flex h-[66px] items-center justify-around rounded-[26px] px-2">
          {TABS.map((t) => {
            const active = path === t.href;
            if (!t.icon)
              return (
                <Link key={t.href} href={t.href} onClick={closeOverlays} aria-label="Scout" className="relative -mt-1 grid place-items-center">
                  <span className="absolute size-14 animate-glow rounded-[20px] bg-brand-500/40 blur-xl" />
                  <span
                    className={cn(
                      "btn-brand relative grid size-[52px] place-items-center rounded-[18px] transition active:scale-95",
                      active && "ring-2 ring-white/50",
                    )}
                  >
                    <Logo size={28} />
                  </span>
                </Link>
              );
            const Icon = t.icon;
            return (
              <Link
                key={t.href}
                href={t.href}
                onClick={closeOverlays}
                className={cn("relative flex w-14 flex-col items-center gap-1 py-1 text-[10.5px] font-medium transition", active ? "text-fg" : "text-fg/45 hover:text-fg/75")}
              >
                {active && (
                  <motion.span layoutId="tab-dot" className="absolute -top-1.5 h-[3px] w-6 rounded-full bg-accent shadow-[0_0_12px_var(--color-brand-300)]" />
                )}
                <Icon size={21} strokeWidth={active ? 2.2 : 1.8} />
                {t.label}
              </Link>
            );
          })}
        </div>
      </nav>
    </>
  );
}
