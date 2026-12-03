"use client";

import { useEffect, useState } from "react";
import { Logo, ThemeToggle, Wordmark } from "@/components/ui/primitives";

const DEVICE_H = 844 + 24; // screen + bezel

/**
 * Desktop: a 390×844 device in the middle of a branded backdrop, zoomed down to fit short windows.
 * Phones (<768px): the frame disappears and the app fills the screen.
 */
export function PhoneFrame({ children }: { children: React.ReactNode }) {
  const zoom = useFitZoom();
  return (
    <div className="relative min-h-dvh w-full overflow-hidden bg-bg">
      {/* Desktop backdrop: the logo's blue gradient, blurred */}
      <div aria-hidden className="absolute inset-0 hidden bg-[url(/assets/brand-backdrop.jpg)] bg-cover bg-center md:block light:md:hidden" />
      <div aria-hidden className="absolute inset-0 hidden bg-[radial-gradient(60%_60%_at_50%_50%,transparent,rgb(2_5_13/0.55))] md:block light:md:hidden" />
      {/* Light backdrop: airy white-to-sky gradient like the reference shots */}
      <div aria-hidden className="absolute inset-0 hidden bg-[radial-gradient(60%_70%_at_75%_10%,rgb(120_170_255/0.55),transparent_70%),radial-gradient(50%_60%_at_10%_90%,rgb(160_200_255/0.5),transparent_70%),linear-gradient(160deg,#f6f9ff,#dfeafe_55%,#c9dcfc)] light:md:block" />
      <div className="absolute right-6 top-6 z-10 hidden md:block">
        <ThemeToggle />
      </div>

      <div className="relative flex min-h-dvh items-center justify-center md:gap-16 lg:gap-24">
        <Pitch />
        <div style={{ zoom }} className="md:py-5">
          <div className="relative md:rounded-[60px] md:bg-[linear-gradient(145deg,#3a3f4a,#0c0e13_35%,#1b1e25_70%,#4a505c)] md:p-[11px] md:shadow-[0_50px_120px_-20px_rgb(0_0_0/0.75),inset_0_0_0_1px_rgb(255_255_255/0.12)]">
            {/* hardware buttons */}
            <span className="absolute -left-[3px] top-[150px] hidden h-9 w-[3px] rounded-l bg-[#2a2e36] md:block" />
            <span className="absolute -left-[3px] top-[205px] hidden h-16 w-[3px] rounded-l bg-[#2a2e36] md:block" />
            <span className="absolute -left-[3px] top-[280px] hidden h-16 w-[3px] rounded-l bg-[#2a2e36] md:block" />
            <span className="absolute -right-[3px] top-[230px] hidden h-24 w-[3px] rounded-r bg-[#2a2e36] md:block" />

            <div className="relative isolate h-dvh w-screen overflow-hidden bg-bg md:h-[844px] md:w-[390px] md:rounded-[49px]">
              <StatusBar />
              {children}
              <div aria-hidden className="pointer-events-none absolute bottom-2 left-1/2 z-[60] hidden h-[5px] w-[134px] -translate-x-1/2 rounded-full bg-fg/70 md:block" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function StatusBar() {
  return (
    <div className="pointer-events-none absolute inset-x-0 top-0 z-[60] hidden h-[50px] items-center justify-between px-8 pt-1 text-[15px] font-semibold text-white md:flex">
      <span className="w-14 text-center tabular">9:41</span>
      <span className="absolute left-1/2 top-[11px] h-[34px] w-[122px] -translate-x-1/2 rounded-full bg-black" />
      <span className="flex items-center gap-1.5">
        <svg width="18" height="12" viewBox="0 0 18 12" fill="white" aria-hidden>
          <rect x="0" y="8" width="3" height="4" rx="1" />
          <rect x="5" y="5.5" width="3" height="6.5" rx="1" />
          <rect x="10" y="3" width="3" height="9" rx="1" />
          <rect x="15" y="0" width="3" height="12" rx="1" />
        </svg>
        <svg width="16" height="12" viewBox="0 0 16 12" fill="white" aria-hidden>
          <path d="M8 2.2c2.3 0 4.4.9 6 2.4l1.2-1.3A10.4 10.4 0 0 0 8 .4 10.4 10.4 0 0 0 .8 3.3L2 4.6a8.6 8.6 0 0 1 6-2.4Zm0 3.6c1.3 0 2.5.5 3.4 1.3l1.3-1.3A6.6 6.6 0 0 0 8 4a6.6 6.6 0 0 0-4.7 1.8l1.3 1.3c.9-.8 2.1-1.3 3.4-1.3Zm0 3.5c-.6 0-1.1.2-1.5.6L8 11.5l1.5-1.6c-.4-.4-.9-.6-1.5-.6Z" />
        </svg>
        <span className="relative ml-0.5 h-[12px] w-[25px] rounded-[4px] border border-white/45 p-[1.5px]">
          <span className="block h-full w-[80%] rounded-[2px] bg-white" />
          <span className="absolute -right-[3px] top-[3.5px] h-[4px] w-[1.5px] rounded-r bg-white/45" />
        </span>
      </span>
    </div>
  );
}

function Pitch() {
  return (
    <aside className="hidden max-w-[400px] flex-col gap-6 lg:flex">
      <div className="flex items-center gap-3">
        <span className="grid place-items-center light:btn-brand light:rounded-2xl light:p-1.5">
          <Logo size={44} />
        </span>
        <Wordmark className="text-[30px]" />
      </div>
      <h1 className="text-[44px] font-semibold leading-[1.05] tracking-tight text-fg">
        Liquidity that
        <br />
        <span className="text-chrome">manages itself.</span>
      </h1>
      <p className="text-[16px] leading-relaxed text-fg/70">
        A self-curating Uniswap v4 hook. It measures every strategy on-chain, tells each LP where their liquidity performs best, and
        moves it there in one transaction, under rules the LP sets and the hook enforces.
      </p>
      <div className="flex flex-wrap gap-2">
        {["Measure", "Suggest", "Migrate", "Rebalance"].map((t) => (
          <span key={t} className="glass rounded-full px-3.5 py-1.5 text-[13px] text-fg/85">
            {t}
          </span>
        ))}
      </div>
      <p className="text-[13px] text-fg/50">AI suggests, contracts constrain. Built for Uniswap Hook Incubator 11.</p>
    </aside>
  );
}

function useFitZoom() {
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const fit = () => {
      const desktop = window.matchMedia("(min-width: 768px)").matches;
      setZoom(desktop ? Math.min(1, (window.innerHeight - 40) / DEVICE_H) : 1);
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
  return zoom;
}
