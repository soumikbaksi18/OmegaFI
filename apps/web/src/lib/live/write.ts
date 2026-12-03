// On-chain actions. Each one simulates first (so reverts surface before the wallet prompt), sends, waits for the
// receipt, and reports progress through `onStep` so the sheets can drive their step lists from real events.

import {
  BaseError,
  ContractFunctionRevertedError,
  maxUint256,
  parseEventLogs,
  parseUnits,
  type Abi,
  type Address,
  type Hash,
  type PublicClient,
  type WalletClient,
} from "viem";
import { curatorAutopilotAbi, curatorHookAbi, mockErc20Abi, type Deployment } from "@omegafi/shared";
import type { StrategyId } from "../types";
import type { LiveSnapshot } from "./read";
import { fractionE9, SHARE_UNIT } from "./math";

export interface TxCtx {
  wallet: WalletClient;
  client: PublicClient;
  dep: Deployment;
  account: Address;
}

export type OnStep = (step: number) => void;

const E9 = 1_000_000_000n;
/** Migrate compares value across two pools whose prices can drift apart a little: never quote tighter than this. */
export const MIN_MIGRATE_SLIPPAGE_BPS = 150;

async function send(
  ctx: TxCtx,
  req: { address: Address; abi: Abi; functionName: string; args?: readonly unknown[] },
  hooks: { onSimulated?: () => void; onSigned?: () => void } = {},
): Promise<{ hash: Hash; logs: Parameters<typeof parseEventLogs>[0]["logs"] }> {
  const { request } = await ctx.client.simulateContract({ ...req, account: ctx.account } as Parameters<
    PublicClient["simulateContract"]
  >[0]);
  hooks.onSimulated?.();
  const hash = await ctx.wallet.writeContract({ ...request, chain: ctx.wallet.chain, account: ctx.account } as Parameters<
    WalletClient["writeContract"]
  >[0]);
  hooks.onSigned?.();
  const receipt = await ctx.client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("Transaction reverted");
  return { hash, logs: receipt.logs };
}

async function tokenState(ctx: TxCtx, token: Address) {
  const [balance, allowance] = await Promise.all([
    ctx.client.readContract({ address: token, abi: mockErc20Abi, functionName: "balanceOf", args: [ctx.account] }),
    ctx.client.readContract({ address: token, abi: mockErc20Abi, functionName: "allowance", args: [ctx.account, ctx.dep.hook] }),
  ]);
  return { balance, allowance };
}

/** Token amounts a USD deposit needs: pro-rata to what the strategy holds now (deposits never swap). */
export function quoteDeposit(snap: LiveSnapshot, slug: StrategyId, usd: number) {
  const r = snap.raw[slug];
  let amount0: bigint;
  let amount1: bigint;
  let shares: bigint;
  if (r.supply === 0n) {
    // first deposit into an empty strategy: half and half; the hook takes what fits the range
    const weth = parseUnits((usd / 2 / snap.ethUsd).toFixed(18), 18);
    const usdc = parseUnits((usd / 2).toFixed(6), 6);
    [amount0, amount1] = snap.wethIs0 ? [weth, usdc] : [usdc, weth];
    shares = 0n;
  } else {
    const f = fractionE9(usd, r.tvlUsd);
    amount0 = (r.amount0 * f) / E9;
    amount1 = (r.amount1 * f) / E9;
    shares = (r.supply * f) / E9;
  }
  const [weth, usdc] = snap.wethIs0 ? [amount0, amount1] : [amount1, amount0];
  return { amount0, amount1, weth, usdc, shares, sharesUi: Number(shares) / SHARE_UNIT };
}

/**
 * Steps: 0 test tokens (mints any shortfall: mWETH/mUSDC have a public mint), 1 approvals, 2 deposit.
 */
export async function deposit(ctx: TxCtx, snap: LiveSnapshot, slug: StrategyId, usd: number, onStep: OnStep) {
  const r = snap.raw[slug];
  const q = quoteDeposit(snap, slug, usd);
  const { dep } = ctx;

  onStep(0);
  const [w, u] = await Promise.all([tokenState(ctx, dep.mWETH), tokenState(ctx, dep.mUSDC)]);
  if (w.balance < q.weth) await send(ctx, { address: dep.mWETH, abi: mockErc20Abi, functionName: "mint", args: [ctx.account, q.weth - w.balance] });
  if (u.balance < q.usdc) await send(ctx, { address: dep.mUSDC, abi: mockErc20Abi, functionName: "mint", args: [ctx.account, q.usdc - u.balance] });

  onStep(1);
  if (w.allowance < q.weth) await send(ctx, { address: dep.mWETH, abi: mockErc20Abi, functionName: "approve", args: [dep.hook, maxUint256] });
  if (u.allowance < q.usdc) await send(ctx, { address: dep.mUSDC, abi: mockErc20Abi, functionName: "approve", args: [dep.hook, maxUint256] });

  onStep(2);
  const minShares = (q.shares * 97n) / 100n;
  const { hash, logs } = await send(ctx, {
    address: dep.hook,
    abi: curatorHookAbi,
    functionName: "deposit",
    args: [r.id, q.amount0, q.amount1, minShares],
  });
  const ev = parseEventLogs({ abi: curatorHookAbi, eventName: "Deposit", logs })[0];
  return { hash, shares: ev ? Number(ev.args.shares) / SHARE_UNIT : q.sharesUi };
}

/** Shares `migrate` should mint, valued at each strategy's own pool price. */
export function quoteMigrate(snap: LiveSnapshot, from: StrategyId, to: StrategyId, sharesIn: bigint) {
  const a = snap.raw[from];
  const b = snap.raw[to];
  if (a.supply === 0n || a.tvlUsd <= 0) return { sharesOut: 0n, valueUsd: 0 };
  const valueUsd = (Number(sharesIn) / Number(a.supply)) * a.tvlUsd;
  const sharesOut = b.supply > 0n && b.tvlUsd > 0 ? BigInt(Math.floor((valueUsd / b.tvlUsd) * Number(b.supply))) : 0n;
  return { sharesOut, valueUsd };
}

/**
 * One transaction: hook.migrate(from, to, shares, minSharesOut). No approvals: shares are ERC-6909 balances in the
 * hook and the liquidity never leaves the PoolManager.
 * Steps: 0 simulate, 1 sign, 2 unlock/settle (mined), 3 shares minted.
 */
export async function migrate(
  ctx: TxCtx,
  snap: LiveSnapshot,
  from: StrategyId,
  to: StrategyId,
  fraction: number,
  slippageBps: number,
  onStep: OnStep,
) {
  const a = snap.raw[from];
  const b = snap.raw[to];
  onStep(0);
  const balance = await ctx.client.readContract({
    address: ctx.dep.hook,
    abi: curatorHookAbi,
    functionName: "balanceOf",
    args: [ctx.account, a.id],
  });
  const sharesIn = fraction >= 1 ? balance : (balance * BigInt(Math.round(fraction * 10_000))) / 10_000n;
  if (sharesIn === 0n) throw new Error("You hold no shares in this strategy");
  const { sharesOut } = quoteMigrate(snap, from, to, sharesIn);
  const slip = BigInt(Math.max(slippageBps, MIN_MIGRATE_SLIPPAGE_BPS));
  const minOut = (sharesOut * (10_000n - slip)) / 10_000n;

  const { hash, logs } = await send(
    ctx,
    { address: ctx.dep.hook, abi: curatorHookAbi, functionName: "migrate", args: [a.id, b.id, sharesIn, minOut] },
    { onSimulated: () => onStep(1), onSigned: () => onStep(2) },
  );
  onStep(3);
  const ev = parseEventLogs({ abi: curatorHookAbi, eventName: "Migrate", logs })[0];
  return { hash, sharesOut: Number(ev?.args.sharesOut ?? sharesOut) / SHARE_UNIT };
}

export async function setAutoFollow(ctx: TxCtx, enabled: boolean, minGainBps: number) {
  const bps = Math.max(0, Math.min(65_535, Math.round(minGainBps)));
  return send(ctx, {
    address: ctx.dep.autopilot,
    abi: curatorAutopilotAbi,
    functionName: "setAutoFollow",
    args: [enabled, bps],
  });
}

/** 1 mWETH + 5,000 mUSDC from the test tokens' public mint. */
export async function faucet(ctx: TxCtx) {
  await send(ctx, { address: ctx.dep.mWETH, abi: mockErc20Abi, functionName: "mint", args: [ctx.account, parseUnits("1", 18)] });
  return send(ctx, { address: ctx.dep.mUSDC, abi: mockErc20Abi, functionName: "mint", args: [ctx.account, parseUnits("5000", 6)] });
}

/** Short, human error text from viem / wallet errors. */
export function errMessage(e: unknown): string {
  if (e instanceof BaseError) {
    const revert = e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName;
      if (name) return REVERT_TEXT[name] ?? `Reverted: ${name}`;
    }
    if (/user rejected|denied/i.test(e.message)) return "You rejected the request in your wallet";
    return e.shortMessage;
  }
  return e instanceof Error ? e.message : String(e);
}

const REVERT_TEXT: Record<string, string> = {
  PriceGuard: "Price is too far from the 30-min TWAP: the hook refuses to move liquidity right now",
  Slippage: "Price moved: fewer shares than the minimum. Try again",
  ZeroShares: "Amount too small",
  Cooldown: "Autopilot cooldown: one automatic move per day",
  NoBetterStrategy: "No strategy beats yours by your minimum",
  NotFollowing: "Turn autopilot on first",
};
