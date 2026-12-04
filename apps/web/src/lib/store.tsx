"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useConnection, usePublicClient } from "wagmi";
import { connect as wagmiConnect, getConnection, getPublicClient, getWalletClient, switchChain } from "wagmi/actions";
import type { PublicClient, WalletClient } from "viem";
import {
  BLOCK,
  DEMO_ADDRESS,
  ETH_PRICE,
  INITIAL_ACTIVITY,
  INITIAL_AUTOFOLLOW,
  INITIAL_POSITIONS,
  recommend,
  STRATEGIES as MOCK_STRATEGIES,
} from "./mock";
import type { ActivityItem, AutoFollowConfig, Position, Recommendation, Strategy, StrategyId } from "./types";
import { usd } from "./format";
import { chain, CHAIN_ID, deployment, wagmiConfig } from "./chain";
import { fetchActivity, fetchLive, type LiveSnapshot } from "./live/read";
import * as tx from "./live/write";
import { errMessage, type OnStep, type TxCtx } from "./live/write";

export type Sheet =
  | { kind: "deposit"; strategyId?: StrategyId }
  | { kind: "migrate"; from?: StrategyId; to?: StrategyId }
  | { kind: "withdraw"; strategyId?: StrategyId };

export interface Toast {
  id: number;
  title: string;
  body?: string;
  tone: "ok" | "info" | "warn";
  /** transaction this toast is about: shown as a link to the block explorer */
  hash?: string;
}

/** demo: mock data, nothing touches a chain. live: everything is read from and written to the contracts. */
export type Mode = "demo" | "live";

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
  | { type: "withdraw"; strategyId: StrategyId; fraction: number }
  | { type: "autoFollow"; config: AutoFollowConfig; log: boolean }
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

const mockById = (id: StrategyId) => MOCK_STRATEGIES.find((s) => s.id === id)!;

const fakeHash = (n: number) => `0x${(n * 2654435761 >>> 0).toString(16).padStart(8, "0").slice(0, 4)}…${(n * 40503 >>> 0).toString(16).slice(-4)}`;

let seq = 100;
function log(item: Omit<ActivityItem, "id" | "day" | "time" | "txHash">): ActivityItem {
  seq += 1;
  return { ...item, id: `n${seq}`, day: "Today", time: "Just now", txHash: fakeHash(seq) };
}

function upsert(positions: Position[], id: StrategyId, dUsd: number): Position[] {
  const s = mockById(id);
  const existing = positions.find((p) => p.strategyId === id);
  if (!existing) return [...positions, { strategyId: id, valueUsd: dUsd, shares: dUsd / s.sharePrice, pnl7dUsd: 0 }];
  return positions.map((p) =>
    p.strategyId === id ? { ...p, valueUsd: p.valueUsd + dUsd, shares: p.shares + dUsd / s.sharePrice } : p,
  );
}

// Demo-mode state machine. Live mode only uses the UI parts (sheets, toasts, autopilot UI-only fields).
function reducer(state: State, a: Action): State {
  switch (a.type) {
    case "connect":
      return { ...state, address: DEMO_ADDRESS };
    case "deposit": {
      const s = mockById(a.strategyId);
      return {
        ...state,
        positions: upsert(state.positions, a.strategyId, a.usd),
        activity: [log({ kind: "deposit", title: `Deposited into ${s.name}`, detail: `${(a.usd / s.sharePrice).toFixed(1)} shares minted`, amountUsd: a.usd }), ...state.activity],
      };
    }
    case "withdraw": {
      const pos = state.positions.find((p) => p.strategyId === a.strategyId);
      if (!pos) return state;
      const out = pos.valueUsd * a.fraction;
      return {
        ...state,
        positions: state.positions
          .map((p) =>
            p.strategyId === a.strategyId
              ? { ...p, valueUsd: p.valueUsd - out, shares: p.shares * (1 - a.fraction), pnl7dUsd: p.pnl7dUsd * (1 - a.fraction) }
              : p,
          )
          .filter((p) => p.valueUsd > 0.5),
        activity: [
          log({ kind: "withdraw", title: `Withdrew from ${mockById(a.strategyId).name}`, detail: `${(out / mockById(a.strategyId).sharePrice).toFixed(1)} shares burned`, amountUsd: -out }),
          ...state.activity,
        ],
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
            title: `Migrated ${mockById(a.from).name} → ${mockById(a.to).name}`,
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
          a.log && a.config.enabled !== state.autoFollow.enabled
            ? [log({ kind: "auto-follow", title: a.config.enabled ? "Autopilot on" : "Autopilot off", detail: a.config.enabled ? "The hook may move you when your rules pass" : "No automatic moves" }), ...state.activity]
            : state.activity,
      };
    case "optOut":
      return {
        ...state,
        optedOut: [...state.optedOut, a.strategyId],
        activity: [log({ kind: "opt-out", title: `Opted out of ${mockById(a.strategyId).pendingUpgrade?.toLabel ?? "upgrade"}`, detail: "You stay on the current policy, no fee" }), ...state.activity],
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

export interface DepositQuote {
  weth: number;
  usdc: number;
  shares: number;
}

export interface GuardInfo {
  ok: boolean;
  deviation: number;
  max: number;
}

interface Store extends State {
  mode: Mode;
  /** Live data status; "off" in demo mode. */
  sync: "off" | "loading" | "ready" | "error";
  chainName: string;
  /** Contracts are deployed on the target chain, so live mode is possible. */
  liveAvailable: boolean;
  block: number;
  ethUsd: number;
  strategies: Strategy[];
  strategy(id: StrategyId): Strategy;
  /** Per-pool TWAP guard state ("A" | "B"); null in demo mode. */
  guard: Record<"A" | "B", GuardInfo> | null;
  totalUsd: number;
  pnl7dUsd: number;
  recommendations: Recommendation[];
  /** epoch ms when app mounted; null during server render (keeps HTML deterministic) */
  bootedAt: number | null;
  connect(withWallet: boolean): Promise<boolean>;
  quoteDeposit(strategyId: StrategyId, amountUsd: number): DepositQuote;
  /** Demo: instant. Live: real transactions; `onStep` reports progress. Resolves with the shares minted. */
  deposit(strategyId: StrategyId, amountUsd: number, onStep?: OnStep): Promise<{ shares: number; hash?: string }>;
  migrate(from: StrategyId, to: StrategyId, fraction: number, onStep?: OnStep): Promise<{ shares: number; hash?: string }>;
  /** Live: what withdrawing `fraction` of the position would pay right now, after any unvested fees. Null in demo. */
  quoteWithdraw(strategyId: StrategyId, fraction: number): Promise<{ weth: number; usdc: number } | null>;
  withdraw(strategyId: StrategyId, fraction: number, onStep?: OnStep): Promise<{ weth: number; usdc: number; forfeitedUsd: number; hash?: string }>;
  setAutoFollow(config: AutoFollowConfig): Promise<void>;
  faucet(): Promise<void>;
  optOut(strategyId: StrategyId): void;
  toggleHide(): void;
  openStrategy(id: StrategyId | null): void;
  openSheet(sheet: Sheet | null): void;
  toast(title: string, body?: string, tone?: Toast["tone"], hash?: string): void;
  dismissToast(id: number): void;
}

const Ctx = createContext<Store | null>(null);
const MODE_KEY = "omegafi.mode";

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [state, dispatch] = useReducer(reducer, initial);
  const [bootedAt, setBootedAt] = useState<number | null>(null);
  const [mode, setMode] = useState<Mode>("demo");
  const queryClient = useQueryClient();
  const connection = useConnection();
  const publicClient = usePublicClient({ chainId: CHAIN_ID }) as PublicClient | undefined;
  const user = mode === "live" ? connection.address : undefined;

  useEffect(() => {
    // one-time client reads after hydration: clock, and the mode the user chose last time
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setBootedAt(Date.now());
    if (deployment && localStorage.getItem(MODE_KEY) === "live") setMode("live");
  }, []);

  const toast = useCallback((title: string, body?: string, tone: Toast["tone"] = "ok", hash?: string) => {
    const id = Date.now() + Math.random();
    dispatch({ type: "toast", toast: { id, title, body, tone, hash } });
    // a toast with a transaction link stays long enough to click it
    setTimeout(() => dispatch({ type: "dismissToast", id }), hash ? 12_000 : tone === "warn" ? 6000 : 3800);
  }, []);

  const live = useQuery({
    queryKey: ["live", CHAIN_ID, user ?? null],
    queryFn: () => fetchLive(publicClient!, deployment!, user),
    enabled: mode === "live" && !!deployment && !!publicClient,
    refetchInterval: 12_000,
  });
  const snap: LiveSnapshot | undefined = live.data;

  const activity = useQuery({
    queryKey: ["activity", CHAIN_ID, user ?? null, snap?.block ?? 0],
    queryFn: () => fetchActivity(publicClient!, deployment!, snap!, user),
    enabled: mode === "live" && !!snap && !!publicClient,
    staleTime: 30_000,
    placeholderData: (prev) => prev,
  });

  // Mirror the rules stored in CuratorAutopilot into the editable config. All four are enforced on-chain.
  // cooldown === 0 means this wallet has never saved rules: keep the app's defaults until it does.
  const chainFollow = snap?.autoFollow;
  useEffect(() => {
    if (!chainFollow || chainFollow.cooldown === 0) return;
    const next: AutoFollowConfig = {
      enabled: chainFollow.enabled,
      minImprovementBps: chainFollow.minGainBps,
      maxSlippageBps: chainFollow.maxSlippageBps,
      cooldownHours: Math.round(chainFollow.cooldown / 3600),
      allowed: chainFollow.allowed,
    };
    const cur = state.autoFollow;
    const same =
      next.enabled === cur.enabled &&
      next.minImprovementBps === cur.minImprovementBps &&
      next.maxSlippageBps === cur.maxSlippageBps &&
      next.cooldownHours === cur.cooldownHours &&
      [...next.allowed].sort().join() === [...cur.allowed].sort().join();
    if (!same) dispatch({ type: "autoFollow", config: next, log: false });
  }, [chainFollow, state.autoFollow]);

  /** Wallet + clients for a write, connecting and switching to the target chain if needed. */
  const txCtx = useCallback(async (): Promise<TxCtx> => {
    if (!deployment) throw new Error(`OmegaFI is not deployed on ${chain.name} yet`);
    if (getConnection(wagmiConfig).status !== "connected") {
      await wagmiConnect(wagmiConfig, { connector: wagmiConfig.connectors[0], chainId: CHAIN_ID });
    }
    if (getConnection(wagmiConfig).chainId !== CHAIN_ID) await switchChain(wagmiConfig, { chainId: CHAIN_ID });
    const wallet = (await getWalletClient(wagmiConfig, { chainId: CHAIN_ID })) as unknown as WalletClient;
    const client = getPublicClient(wagmiConfig, { chainId: CHAIN_ID }) as unknown as PublicClient;
    return { wallet, client, dep: deployment, account: wallet.account!.address };
  }, []);

  const refresh = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: ["live"] });
    await queryClient.invalidateQueries({ queryKey: ["activity"] });
  }, [queryClient]);

  /** Run a live write with consistent error toasts; rethrows so sheets can reset their step lists. */
  const runTx = useCallback(
    async <T,>(label: string, fn: (ctx: TxCtx, s: LiveSnapshot) => Promise<T>): Promise<T> => {
      try {
        if (!snap) throw new Error("Still loading chain data. Try again in a second");
        const result = await fn(await txCtx(), snap);
        await refresh();
        return result;
      } catch (e) {
        toast(`${label} failed`, errMessage(e), "warn");
        throw e;
      }
    },
    [snap, txCtx, refresh, toast],
  );

  const value = useMemo<Store>(() => {
    const isLive = mode === "live";
    const strategies: Strategy[] = isLive && snap
      ? snap.strategies.map((s) =>
          s.pendingUpgrade?.etaTs && bootedAt !== null
            ? { ...s, pendingUpgrade: { ...s.pendingUpgrade, etaSeconds: s.pendingUpgrade.etaTs - bootedAt / 1000 } }
            : s,
        )
      : MOCK_STRATEGIES;
    const strategy = (id: StrategyId) => strategies.find((s) => s.id === id) ?? mockById(id);
    const positions = isLive ? (snap?.positions ?? []) : state.positions;
    const totalUsd = positions.reduce((s, p) => s + p.valueUsd, 0);
    const pnl7dUsd = positions.reduce((s, p) => s + p.pnl7dUsd, 0);
    const recommendations = isLive
      ? (snap?.recommendations ?? []).filter((r) => r.expectedGainBps >= state.autoFollow.minImprovementBps)
      : recommend(state.positions, state.autoFollow.minImprovementBps);
    const guard = snap
      ? {
          A: { ok: snap.pools.A.guardOk, deviation: snap.pools.A.deviation, max: snap.guard.maxDeviation },
          B: { ok: snap.pools.B.guardOk, deviation: snap.pools.B.deviation, max: snap.guard.maxDeviation },
        }
      : null;

    return {
      ...state,
      positions,
      address: isLive ? (connection.address ?? null) : state.address,
      activity: isLive ? (activity.data ?? []) : state.activity,
      mode,
      sync: !isLive ? "off" : live.isError && !snap ? "error" : snap ? "ready" : "loading",
      chainName: chain.name,
      liveAvailable: !!deployment,
      block: snap?.block ?? BLOCK,
      ethUsd: snap?.ethUsd ?? ETH_PRICE,
      strategies,
      strategy,
      guard: isLive ? guard : null,
      bootedAt,
      totalUsd,
      pnl7dUsd,
      recommendations,

      connect: async (withWallet) => {
        if (!withWallet || !deployment) {
          if (withWallet) toast("Live contracts not deployed yet", `Nothing on ${chain.name} yet. Showing demo data.`, "info");
          localStorage.setItem(MODE_KEY, "demo");
          setMode("demo");
          dispatch({ type: "connect" });
          return true;
        }
        try {
          if (getConnection(wagmiConfig).status !== "connected") {
            await wagmiConnect(wagmiConfig, { connector: wagmiConfig.connectors[0], chainId: CHAIN_ID });
          }
          if (getConnection(wagmiConfig).chainId !== CHAIN_ID) await switchChain(wagmiConfig, { chainId: CHAIN_ID });
          localStorage.setItem(MODE_KEY, "live");
          setMode("live");
          toast("Wallet connected", `${chain.name} · live contracts`, "info");
          return true;
        } catch (e) {
          const msg = /provider not found|ProviderNotFound/i.test(String(e))
            ? "No browser wallet found. Install MetaMask, or explore with demo data."
            : errMessage(e);
          toast("Could not connect", msg, "warn");
          return false;
        }
      },

      quoteDeposit: (strategyId, amountUsd) => {
        if (isLive && snap) {
          const q = tx.quoteDeposit(snap, strategyId, amountUsd);
          return { weth: Number(q.weth) / 1e18, usdc: Number(q.usdc) / 1e6, shares: q.sharesUi };
        }
        return { weth: amountUsd / 2 / ETH_PRICE, usdc: amountUsd / 2, shares: amountUsd / strategy(strategyId).sharePrice };
      },

      deposit: async (strategyId, amountUsd, onStep) => {
        const name = strategy(strategyId).name;
        if (!isLive) {
          dispatch({ type: "deposit", strategyId, usd: amountUsd });
          toast("Deposit confirmed", `${usd(amountUsd)} into ${name}`);
          return { shares: amountUsd / strategy(strategyId).sharePrice };
        }
        const r = await runTx("Deposit", (ctx, s) => tx.deposit(ctx, s, strategyId, amountUsd, onStep ?? (() => {})));
        toast("Deposit confirmed", `${usd(amountUsd)} into ${name}`, "ok", r.hash);
        return { shares: r.shares, hash: r.hash };
      },

      migrate: async (from, to, fraction, onStep) => {
        const label = `${strategy(from).name} → ${strategy(to).name}`;
        if (!isLive) {
          dispatch({ type: "migrate", from, to, fraction });
          toast("Migration complete", `${label} in one transaction`);
          const moved = (state.positions.find((p) => p.strategyId === from)?.valueUsd ?? 0) * fraction;
          return { shares: (moved * (1 - 0.0004)) / strategy(to).sharePrice };
        }
        const r = await runTx("Migration", (ctx, s) =>
          tx.migrate(ctx, s, from, to, fraction, state.autoFollow.maxSlippageBps, onStep ?? (() => {})),
        );
        toast("Migration complete", `${label} in one transaction`, "ok", r.hash);
        return { shares: r.sharesOut, hash: r.hash };
      },

      quoteWithdraw: async (strategyId, fraction) => {
        if (!isLive || !snap) return null;
        const ctx = await txCtx();
        const q = await tx.quoteWithdraw(ctx, snap, strategyId, fraction);
        return { weth: q.weth, usdc: q.usdc };
      },

      withdraw: async (strategyId, fraction, onStep) => {
        const name = strategy(strategyId).name;
        if (!isLive) {
          const out = (state.positions.find((p) => p.strategyId === strategyId)?.valueUsd ?? 0) * fraction;
          dispatch({ type: "withdraw", strategyId, fraction });
          toast("Withdrawal complete", `${name} · back in your wallet`);
          return { weth: out / 2 / (snap?.ethUsd ?? ETH_PRICE), usdc: out / 2, forfeitedUsd: 0 };
        }
        const r = await runTx("Withdrawal", (ctx, s) =>
          tx.withdraw(ctx, s, strategyId, fraction, state.autoFollow.maxSlippageBps, onStep ?? (() => {})),
        );
        toast("Withdrawal complete", `${name} · back in your wallet`, "ok", r.hash);
        return r;
      },

      setAutoFollow: async (config) => {
        if (isLive) {
          const r = await runTx("Autopilot update", (ctx) =>
            tx.setAutoFollow(ctx, {
              enabled: config.enabled,
              minGainBps: config.minImprovementBps,
              maxSlippageBps: config.maxSlippageBps,
              cooldownHours: config.cooldownHours,
              allowed: config.allowed,
            }),
          );
          dispatch({ type: "autoFollow", config, log: false });
          toast("Autopilot rules saved", config.enabled ? "follow() reverts unless every rule holds" : "Autopilot is off", "info", r.hash);
          return;
        }
        dispatch({ type: "autoFollow", config, log: true });
        toast("Autopilot rules saved", config.enabled ? "follow() reverts unless every rule holds" : "Autopilot is off", "info");
      },

      faucet: async () => {
        if (!isLive) {
          toast("Test tokens minted", "1 mWETH + 5,000 mUSDC (demo)");
          return;
        }
        toast("Minting test tokens", "Confirm two transactions in your wallet", "info");
        const r = await runTx("Faucet", (ctx) => tx.faucet(ctx));
        toast("Test tokens minted", "1 mWETH + 5,000 mUSDC", "ok", r.hash);
      },

      optOut: (strategyId) => {
        if (isLive) {
          // On-chain, opting out means leaving before the timelock ends: migrate out, free of protocol fees.
          dispatch({ type: "openSheet", sheet: { kind: "migrate", from: strategyId } });
          return;
        }
        dispatch({ type: "optOut", strategyId });
        toast("Opted out", "You keep the current policy. No fee.", "info");
      },
      toggleHide: () => dispatch({ type: "toggleHide" }),
      openStrategy: (id) => dispatch({ type: "openScreen", id }),
      openSheet: (sheet) => dispatch({ type: "openSheet", sheet }),
      toast,
      dismissToast: (id) => dispatch({ type: "dismissToast", id }),
    };
  }, [state, mode, snap, live.isError, activity.data, connection.address, bootedAt, toast, runTx, txCtx]);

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

export const mmss = (s: number | null) => {
  if (s === null) return "--:--";
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};
