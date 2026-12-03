"use client";

import { motion } from "motion/react";
import { Asset, Logo } from "@/components/ui/primitives";
import { cn } from "@/lib/format";
import type { AssetName, StrategyId } from "@/lib/types";

/**
 * The "connect your tools" hub from the reference, re-cast: the hook's scout sits in the middle,
 * strategies and pools around it, with data flowing in along the wires.
 */
export interface HubNode {
  id: string;
  label: string;
  asset?: AssetName;
  glyph?: string;
  strategy?: StrategyId;
  vision?: boolean; // shown dimmed: off-chain / future integrations
}

const SIZE = 320;
const C = SIZE / 2;
// Node centres around the orb (2 per side, like the reference grid).
const SLOTS: [number, number][] = [
  [92, 34],
  [228, 34],
  [26, 118],
  [294, 118],
  [26, 214],
  [294, 214],
  [92, 292],
  [228, 292],
];

const wire = ([x, y]: [number, number]) => {
  const mx = C + (x - C) * 0.18;
  const my = C + (y - C) * 0.55;
  return `M ${x} ${y} C ${x} ${(y + C) / 2}, ${mx} ${my}, ${C} ${C}`;
};

export function ScoutHub({ nodes, highlight }: { nodes: HubNode[]; highlight?: string[] }) {
  return (
    <div className="relative mx-auto" style={{ width: SIZE, height: SIZE }}>
      {/* grid + rings */}
      <div
        aria-hidden
        className="absolute inset-0 [background-image:linear-gradient(rgb(111_214_255/0.09)_1px,transparent_1px),linear-gradient(90deg,rgb(111_214_255/0.09)_1px,transparent_1px)] [background-size:32px_32px] [mask-image:radial-gradient(closest-side,black,transparent)]"
      />
      <div aria-hidden className="absolute inset-6 rounded-full border border-fg/[0.06]" />
      <div aria-hidden className="absolute inset-16 rounded-full border border-fg/[0.05]" />

      <svg viewBox={`0 0 ${SIZE} ${SIZE}`} className="absolute inset-0 overflow-visible">
        <defs>
          <linearGradient id="wire" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#6fd6ff" stopOpacity="0.15" />
            <stop offset="1" stopColor="#6fd6ff" stopOpacity="0.65" />
          </linearGradient>
          <radialGradient id="spark">
            <stop offset="0" stopColor="#fff" />
            <stop offset="1" stopColor="#6fd6ff" stopOpacity="0" />
          </radialGradient>
        </defs>
        {nodes.map((n, i) => {
          const d = wire(SLOTS[i]);
          const hot = highlight?.includes(n.id);
          return (
            <g key={n.id} opacity={n.vision ? 0.35 : 1}>
              <motion.path
                d={d}
                fill="none"
                stroke={hot ? "#a5e8ff" : "url(#wire)"}
                strokeWidth={hot ? 1.8 : 1.1}
                initial={{ pathLength: 0 }}
                animate={{ pathLength: 1 }}
                transition={{ delay: 0.15 + i * 0.07, duration: 0.9, ease: "easeOut" }}
              />
              {!n.vision && (
                <>
                  <path d={d} fill="none" stroke="#a5e8ff" strokeWidth="1.4" strokeDasharray="3 14" opacity="0.5">
                    <animate attributeName="stroke-dashoffset" from="34" to="0" dur={hot ? "0.9s" : "1.8s"} repeatCount="indefinite" />
                  </path>
                  <circle r={hot ? 4 : 3} fill="url(#spark)">
                    <animateMotion dur={hot ? "1.6s" : "2.6s"} begin={`${i * 0.35}s`} repeatCount="indefinite" path={d} />
                  </circle>
                </>
              )}
            </g>
          );
        })}
      </svg>

      {/* orb */}
      <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2">
        <span className="absolute left-1/2 top-1/2 size-40 -translate-x-1/2 -translate-y-1/2 animate-glow rounded-full bg-brand-500/35 blur-2xl" />
        <motion.span
          aria-hidden
          className="absolute left-1/2 top-1/2 size-[124px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-dashed border-brand-200/35"
          animate={{ rotate: 360 }}
          transition={{ duration: 30, repeat: Infinity, ease: "linear" }}
        />
        <motion.span
          aria-hidden
          className="absolute left-1/2 top-1/2 size-24 -translate-x-1/2 -translate-y-1/2 rounded-full border border-brand-200/50"
          animate={{ scale: [1, 1.7], opacity: [0.6, 0] }}
          transition={{ duration: 2.4, repeat: Infinity, ease: "easeOut" }}
        />
        <motion.div
          initial={{ scale: 0.4, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ type: "spring", stiffness: 160, damping: 14 }}
          className="relative grid size-24 place-items-center rounded-full bg-[radial-gradient(circle_at_34%_28%,#d6f5ff_0%,#6fd6ff_14%,#1f6bff_42%,#0d2a86_72%,#050d26_100%)] shadow-[0_0_50px_rgb(46_194_255/0.75),inset_0_-8px_20px_rgb(0_0_0/0.45),inset_0_6px_14px_rgb(255_255_255/0.35)]"
        >
          <Logo size={46} className="drop-shadow-[0_2px_6px_rgb(0_0_0/0.4)]" />
        </motion.div>
      </div>

      {/* nodes */}
      {nodes.map((n, i) => {
        const [x, y] = SLOTS[i];
        const hot = highlight?.includes(n.id);
        return (
          <motion.div
            key={n.id}
            initial={{ opacity: 0, scale: 0.6 }}
            animate={{ opacity: n.vision ? 0.45 : 1, scale: 1 }}
            transition={{ delay: 0.3 + i * 0.07, type: "spring", stiffness: 260, damping: 18 }}
            className="absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-1"
            style={{ left: x, top: y }}
          >
            <div
              className={cn(
                "glass grid size-12 place-items-center rounded-2xl light:[background:rgb(4_10_26/0.82)] light:[border-color:rgb(255_255_255/0.35)]",
                hot && "border-brand-200/70 shadow-[0_0_24px_rgb(111_214_255/0.55)]",
              )}
            >
              {n.asset ? <Asset name={n.asset} size={40} /> : <span className="text-[13px] font-bold text-fg/85">{n.glyph}</span>}
            </div>
            <span className="whitespace-nowrap text-[10px] font-medium text-fg/65">{n.label}</span>
          </motion.div>
        );
      })}
    </div>
  );
}
