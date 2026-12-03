"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useState } from "react";
import {
  DEMO_ADDRESS,
  INITIAL_ACTIVITY,
  INITIAL_AUTOFOLLOW,
  INITIAL_POSITIONS,
  recommend,
  strategyById,
} from "./mock";
import type { ActivityItem, AutoFollowConfig, Position, Recommendation, StrategyId } from "./types";
import { usd } from "./format";

export type Sheet =
  | { kind: "deposit"; strategyId?: StrategyId }
  | { kind: "migrate"; from?: StrategyId; to?: StrategyId };

export interface Toast {
  id: number;
  title: string;
  body?: string;
  tone: "ok" | "info" | "warn";
}

interface State {
  address: string | null;
  positions: Position[];
  activity: ActivityItem[];
  autoFollow: AutoFollowConfig;
  optedOut: StrategyId[];
  hideBalance: boolean;
  screen: StrategyId | null; // pushed strategy-detail screen
  sheet: Sheet | null;
  toasts: Toast[];
}

type Action =
  | { type: "connect" }
  | { type: "deposit"; strategyId: StrategyId; usd: number }
  | { type: "migrate"; from: StrategyId; to: StrategyId; fraction: number }
  | { type: "autoFollow"; config: AutoFollowConfig }
  | { type: "optOut"; strategyId: StrategyId }
  | { type: "toggleHide" }
  | { type: "openScreen"; id: StrategyId | null }
  | { type: "openSheet"; sheet: Sheet | null }
  | { type: "toast"; toast: Toast }
  | { type: "dismissToast"; id: number };

const initial: State = {
  address: null,
  positions: INITIAL_POSITIONS,
  activity: INITIAL_ACTIVITY,
  autoFollow: INITIAL_AUTOFOLLOW,
  optedOut: [],
  hideBalance: false,
  screen: null,
  sheet: null,
  toasts: [],
};

const fakeHash = (n: number) => `0x${(n * 2654435761 >>> 0).toString(16).padStart(8, "0").slice(0, 4)}…${(n * 40503 >>> 0).toString(16).slice(-4)}`;

let seq = 100;
function log(item: Omit<ActivityItem, "id" | "day" | "time" | "txHash">): ActivityItem {
  seq += 1;
  return { ...item, id: `n${seq}`, day: "Today", time: "Just now", txHash: fakeHash(seq) };
}

function upsert(positions: Position[], id: StrategyId, dUsd: number): Position[] {
  const s = strategyById(id);
  const existing = positions.find((p) => p.strategyId === id);
  if (!existing) return [...positions, { strategyId: id, valueUsd: dUsd, shares: dUsd / s.sharePrice, pnl7dUsd: 0 }];
  return positions.map((p) =>
    p.strategyId === id ? { ...p, valueUsd: p.valueUsd + dUsd, shares: p.shares + dUsd / s.sharePrice } : p,
  );
}

function reducer(state: State, a: Action): State {
  switch (a.type) {
    case "connect":
      return { ...state, address: DEMO_ADDRESS };
    case "deposit": {
      const s = strategyById(a.strategyId);
      return {
        ...state,
        positions: upsert(state.positions, a.strategyId, a.usd),
        activity: [log({ kind: "deposit", title: `Deposited into ${s.name}`, detail: `${(a.usd / s.sharePrice).toFixed(1)} shares minted`, amountUsd: a.usd }), ...state.activity],
      };
    }
    case "migrate": {
      const src = state.positions.find((p) => p.strategyId === a.from);
      if (!src) return state;
      const moved = src.valueUsd * a.fraction;
      const received = moved * (1 - 0.0004); // pool fee on the tiny ratio-fix swap
      const positions = upsert(
        state.positions
          .map((p) =>
            p.strategyId === a.from
              ? { ...p, valueUsd: p.valueUsd - moved, shares: p.shares * (1 - a.fraction), pnl7dUsd: p.pnl7dUsd * (1 - a.fraction) }
              : p,
          )
          .filter((p) => p.valueUsd > 0.5),
        a.to,
        received,
      );
      return {
        ...state,
        positions,
        activity: [
          log({
            kind: "migrate",
            title: `Migrated ${strategyById(a.from).name} → ${strategyById(a.to).name}`,
            detail: "One unlock() · net ERC-20 transfer: 0",
            amountUsd: moved,
          }),
          ...state.activity,
        ],
      };
    }
    case "autoFollow":
      return {
        ...state,
        autoFollow: a.config,
        activity:
          a.config.enabled !== state.autoFollow.enabled
            ? [log({ kind: "auto-follow", title: a.config.enabled ? "Autopilot on" : "Autopilot off", detail: a.config.enabled ? "The hook may move you when your rules pass" : "No automatic moves" }), ...state.activity]
            : state.activity,
      };
    case "optOut":
      return {
        ...state,
        optedOut: [...state.optedOut, a.strategyId],
        activity: [log({ kind: "opt-out", title: `Opted out of ${strategyById(a.strategyId).pendingUpgrade?.toLabel ?? "upgrade"}`, detail: "You stay on the current policy, no fee" }), ...state.activity],
      };
    case "toggleHide":
      return { ...state, hideBalance: !state.hideBalance };
    case "openScreen":
      return { ...state, screen: a.id };
    case "openSheet":
      return { ...state, sheet: a.sheet };
    case "toast":
      return { ...state, toasts: [...state.toasts.slice(-2), a.toast] };
    case "dismissToast":
      return { ...state, toasts: state.toasts.filter((t) => t.id !== a.id) };
  }
}

interface Store extends State {
  totalUsd: number;
  pnl7dUsd: number;
  recommendations: Recommendation[];
  /** epoch ms when app mounted; null during server render (keeps HTML deterministic) */
  bootedAt: number | null;
  connect(): void;
  deposit(strategyId: StrategyId, amountUsd: number): void;
  migrate(from: StrategyId, to: StrategyId, fraction: number): void;
  setAutoFollow(config: AutoFollowConfig): void;
  optOut(strategyId: StrategyId): void;
  toggleHide(): void;
  openStrategy(id: StrategyId | null): void;
  openSheet(sheet: Sheet | null): void;
  toast(title: string, body?: string, tone?: Toast["tone"]): void;
  dismissToast(id: number): void;
}

const Ctx = createContext<Store | null>(null);

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [state, dispatch] = useReducer(reducer, initial);
  const [bootedAt, setBootedAt] = useState<number | null>(null);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time client clock read after hydration
  useEffect(() => setBootedAt(Date.now()), []);

  const toast = useCallback((title: string, body?: string, tone: Toast["tone"] = "ok") => {
    const id = Date.now() + Math.random();
    dispatch({ type: "toast", toast: { id, title, body, tone } });
    setTimeout(() => dispatch({ type: "dismissToast", id }), 3800);
  }, []);

  const value = useMemo<Store>(() => {
    const totalUsd = state.positions.reduce((s, p) => s + p.valueUsd, 0);
    const pnl7dUsd = state.positions.reduce((s, p) => s + p.pnl7dUsd, 0);
    return {
      ...state,
      bootedAt,
      totalUsd,
      pnl7dUsd,
      recommendations: recommend(state.positions, state.autoFollow.minImprovementBps),
      connect: () => dispatch({ type: "connect" }),
      deposit: (strategyId, amountUsd) => {
        dispatch({ type: "deposit", strategyId, usd: amountUsd });
        toast("Deposit confirmed", `${usd(amountUsd)} into ${strategyById(strategyId).name}`);
      },
      migrate: (from, to, fraction) => {
        dispatch({ type: "migrate", from, to, fraction });
        toast("Migration complete", `${strategyById(from).name} → ${strategyById(to).name} in one transaction`);
      },
      setAutoFollow: (config) => {
        dispatch({ type: "autoFollow", config });
        toast("Autopilot rules saved", config.enabled ? "The hook enforces these on every move" : "Autopilot is off", "info");
      },
      optOut: (strategyId) => {
        dispatch({ type: "optOut", strategyId });
        toast("Opted out", "You keep the current policy. No fee.", "info");
      },
      toggleHide: () => dispatch({ type: "toggleHide" }),
      openStrategy: (id) => dispatch({ type: "openScreen", id }),
      openSheet: (sheet) => dispatch({ type: "openSheet", sheet }),
      toast,
      dismissToast: (id) => dispatch({ type: "dismissToast", id }),
    };
  }, [state, bootedAt, toast]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStore() {
  const s = useContext(Ctx);
  if (!s) throw new Error("useStore must be used inside <StoreProvider>");
  return s;
}

/** Seconds left until `bootedAt + seconds`, ticking every second on the client. */
export function useCountdown(seconds: number | undefined) {
  const { bootedAt } = useStore();
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  if (seconds === undefined || bootedAt === null) return null;
  const left = Math.max(0, Math.round((bootedAt + seconds * 1000 - (now ?? bootedAt)) / 1000));
  return left;
}

export const mmss = (s: number | null) =>
  s === null ? "--:--" : `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
