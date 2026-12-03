"use client";

import { motion } from "motion/react";
import { PRICE_SERIES } from "@/lib/mock";
import { num } from "@/lib/format";

/** Price path with the strategy's liquidity range shaded; out-of-range stretches turn red. */
export function RangeChart({ lower, upper, accent }: { lower: number; upper: number; accent: string }) {
  const W = 320;
  const H = 150;
  const data = PRICE_SERIES;
  const lo = Math.min(...data, lower) - 25;
  const hi = Math.max(...data, upper) + 25;
  // Very wide ranges would flatten the chart: clamp the band to the visible window.
  const vLo = Math.max(lo, Math.min(...data) - 120);
  const vHi = Math.min(hi, Math.max(...data) + 120);
  const y = (p: number) => H - ((Math.min(Math.max(p, vLo), vHi) - vLo) / (vHi - vLo)) * H;
  const x = (i: number) => (i / (data.length - 1)) * W;
  const line = data.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(p).toFixed(1)}`).join(" ");
  const last = data[data.length - 1];
  const outIdx = data.map((p, i) => (p < lower || p > upper ? i : -1)).filter((i) => i >= 0);

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-[150px] w-full overflow-visible text-fg">
        <defs>
          <linearGradient id="band" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor={accent} stopOpacity="0.28" />
            <stop offset="1" stopColor={accent} stopOpacity="0.08" />
          </linearGradient>
        </defs>
        <motion.rect
          x={0}
          width={W}
          initial={{ y: y((lower + upper) / 2), height: 0 }}
          animate={{ y: y(upper), height: Math.max(2, y(lower) - y(upper)) }}
          transition={{ duration: 0.9, ease: [0.22, 1, 0.36, 1] }}
          fill="url(#band)"
          rx={6}
        />
        <line x1={0} x2={W} y1={y(upper)} y2={y(upper)} stroke={accent} strokeOpacity="0.6" strokeDasharray="4 4" />
        <line x1={0} x2={W} y1={y(lower)} y2={y(lower)} stroke={accent} strokeOpacity="0.6" strokeDasharray="4 4" />
        {outIdx.map((i) => (
          <rect key={i} x={x(i) - 2} y={0} width={4.4} height={H} fill="#fb7185" opacity={0.07} />
        ))}
        <motion.path
          d={line}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.6}
          strokeLinejoin="round"
          initial={{ pathLength: 0 }}
          animate={{ pathLength: 1 }}
          transition={{ duration: 1.2, ease: "easeOut" }}
        />
        <circle cx={x(data.length - 1)} cy={y(last)} r={4} fill="currentColor" />
        <circle cx={x(data.length - 1)} cy={y(last)} r={9} fill="currentColor" opacity={0.18} />
      </svg>
      <div className="mt-2 flex justify-between text-[11px] text-fg/45 tabular">
        <span>Range {num(lower)} – {num(upper)}</span>
        <span>Now {num(last)}</span>
      </div>
    </div>
  );
}
