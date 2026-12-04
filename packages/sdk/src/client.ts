import { erc20Abi, maxUint256, type Account, type Address, type Hex } from "viem";
import { curatorAutopilotAbi, curatorHookAbi, omegaLensAbi, omegaVaultAbi } from "@omegafi/shared";

import { decodeRevert, revertName } from "./errors";
import { centeredRange, type TickRange } from "./range";
import type {
  AcceptResult,
  AutoFollowInput,
  DepositInput,
  DepositPreview,
  Evidence,
  FollowTarget,
  Guard,
  IdLike,
  MarketView,
  MigrateInput,
  OmegaAddresses,
  OmegaClientConfig,
  PositionView,
  ProposeInput,
  ProposeResult,
  Scorecard,
  SignRangeInput,
  StrategyView,
  SubmitRangeInput,
  Unwatch,
  VaultStrategy,
  WatchHandlers,
  WithdrawInput,
  WithdrawPreview,
} from "./types";

function toUint(value: IdLike, name: string): bigint {
  if (typeof value === "number" && !Number.isSafeInteger(value)) {
    throw new RangeError(`${name} must be a safe integer or a bigint, got ${value}`);
  }
  const v = BigInt(value);
  if (v < 0n) throw new RangeError(`${name} must not be negative, got ${v}`);
  return v;
}

const INT24_MIN = -(2 ** 23);
const INT24_MAX = 2 ** 23 - 1;

function toTick(value: number, name: string): number {
  if (!Number.isInteger(value) || value < INT24_MIN || value > INT24_MAX) {
    throw new RangeError(`${name} must be an int24 tick, got ${value}`);
  }
  return value;
}

/**
 * The OmegaFI client. Reads go through OmegaLens, CuratorAutopilot and CuratorHook; writes go to the vault and
 * the autopilot. Everything is built on the viem clients you pass in, and every ABI comes from @omegafi/shared.
 */
export function createOmegaClient(config: OmegaClientConfig) {
  const { publicClient, walletClient } = config;
  const addresses: OmegaAddresses = {
    hook: config.deployment.hook,
    vault: config.deployment.vault,
    autopilot: config.deployment.autopilot,
    lens: config.deployment.lens,
  };
  for (const [name, address] of Object.entries(addresses)) {
    if (typeof address !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(address)) {
      throw new Error(`createOmegaClient: deployment.${name} is not an address`);
    }
  }

  const lens = { address: addresses.lens, abi: omegaLensAbi } as const;
  const vault = { address: addresses.vault, abi: omegaVaultAbi } as const;
  const autopilot = { address: addresses.autopilot, abi: curatorAutopilotAbi } as const;
  const hook = { address: addresses.hook, abi: curatorHookAbi } as const;

  function wallet() {
    if (!walletClient) throw new Error("this action needs a walletClient: pass one to createOmegaClient");
    const account = walletClient.account;
    if (!account) throw new Error("the walletClient has no account: create it with `account`");
    return { client: walletClient, account, chain: walletClient.chain };
  }

  /** The account previews are run as: an explicit one, else the wallet's, else none (the zero address). */
  function previewAccount(account?: Account | Address): Account | Address | undefined {
    return account ?? walletClient?.account;
  }

  // ================================================================ reads: OmegaLens

  /** Every strategy with its scorecard, in one call. */
  function leaderboard(): Promise<readonly StrategyView[]> {
    return publicClient.readContract({ ...lens, functionName: "leaderboard" });
  }

  function strategy(id: IdLike): Promise<StrategyView> {
    return publicClient.readContract({ ...lens, functionName: "strategy", args: [toUint(id, "id")] });
  }

  /** Every strategy `user` holds shares in, with token amounts and value in token1. */
  function positions(user: Address): Promise<readonly PositionView[]> {
    return publicClient.readContract({ ...lens, functionName: "positions", args: [user] });
  }

  /** Spot tick, TWAP tick, volatility, fee, and whether the price guard is open, for a pool. */
  function market(poolId: Hex): Promise<MarketView> {
    return publicClient.readContract({ ...lens, functionName: "market", args: [poolId] });
  }

  /** The range a strategy's on-chain rule would pick right now (what `vault.rebalance(id)` would apply). */
  async function targetRange(id: IdLike): Promise<TickRange> {
    const [tickLower, tickUpper] = await publicClient.readContract({
      ...lens,
      functionName: "targetRange",
      args: [toUint(id, "id")],
    });
    return { tickLower, tickUpper };
  }

  // ================================================================ reads: CuratorAutopilot

  /** A strategy's Proof of Alpha scorecard. */
  function scorecard(id: IdLike): Promise<Scorecard> {
    return publicClient.readContract({ ...autopilot, functionName: "scorecard", args: [toUint(id, "id")] });
  }

  /** The sequential test behind auto-follow: has `toId` kept beating `fromId` by `minEdgeBps` a year? */
  async function evidence(fromId: IdLike, toId: IdLike, minEdgeBps: number): Promise<Evidence> {
    const [edgeBps, llrE4, samples, confirmed] = await publicClient.readContract({
      ...autopilot,
      functionName: "evidence",
      args: [toUint(fromId, "fromId"), toUint(toId, "toId"), minEdgeBps],
    });
    return { edgeBps, llrE4, samples, confirmed };
  }

  /** Where auto-follow would move `user` out of `fromId` right now. `toId` is 0n when nowhere. */
  async function followTarget(user: Address, fromId: IdLike): Promise<FollowTarget> {
    const [toId, edgeBps, llrE4] = await publicClient.readContract({
      ...autopilot,
      functionName: "followTarget",
      args: [user, toUint(fromId, "fromId")],
    });
    return { toId, edgeBps, llrE4 };
  }

  /** The key allowed to sign ranges for a strategy. The zero address when it has none. */
  function signerOf(id: IdLike): Promise<Address> {
    return publicClient.readContract({ ...autopilot, functionName: "signerOf", args: [toUint(id, "id")] });
  }

  /** Signals applied to a strategy so far. Part of the signed hash, so each signature works once. */
  function signalNonce(id: IdLike): Promise<bigint> {
    return publicClient.readContract({ ...autopilot, functionName: "signalNonce", args: [toUint(id, "id")] });
  }

  /** The hash to sign for a range, read from the autopilot so chain id, address and nonce are the contract's own. */
  function signalHash(input: { id: IdLike; tickLower: number; tickUpper: number; deadline: IdLike }): Promise<Hex> {
    return publicClient.readContract({
      ...autopilot,
      functionName: "signalHash",
      args: [
        toUint(input.id, "id"),
        toTick(input.tickLower, "tickLower"),
        toTick(input.tickUpper, "tickUpper"),
        toUint(input.deadline, "deadline"),
      ],
    });
  }

  // ================================================================ reads: CuratorHook and OmegaVault

  /**
   * Token1 volume traded in `count` consecutive price bands starting at `firstBand`, over today and yesterday.
   * Band b covers ticks [b * tickSpacing, (b + 1) * tickSpacing).
   */
  function volumeMap(poolId: Hex, firstBand: number, count: IdLike): Promise<readonly bigint[]> {
    return publicClient.readContract({
      ...hook,
      functionName: "volumeMap",
      args: [poolId, toTick(firstBand, "firstBand"), toUint(count, "count")],
    });
  }

  /** The vault's price guard and cooldown. */
  async function guard(): Promise<Guard> {
    const [twapWindow, maxDeviation, cooldown] = await publicClient.readContract({ ...vault, functionName: "guard" });
    return { twapWindow, maxDeviation, cooldown };
  }

  /** The vault's own record of a strategy, including its pool key (and so its tick spacing). */
  function vaultStrategy(id: IdLike): Promise<VaultStrategy> {
    return publicClient.readContract({ ...vault, functionName: "getStrategy", args: [toUint(id, "id")] });
  }

  /** A user's shares in a strategy (ERC-6909 balance on the vault). */
  function sharesOf(user: Address, id: IdLike): Promise<bigint> {
    return publicClient.readContract({ ...vault, functionName: "balanceOf", args: [user, toUint(id, "id")] });
  }

  /**
   * A valid signed range for a strategy, centred on its pool's current TWAP: reads the tick spacing, the TWAP
   * and the guard, then calls `centeredRange`. A starting point for a bot; confirm with `wouldAccept`.
   */
  async function centeredRangeFor(id: IdLike, halfWidthTicks: number): Promise<TickRange> {
    const [view, raw, g] = await Promise.all([strategy(id), vaultStrategy(id), guard()]);
    const m = await market(view.poolId);
    return centeredRange(m.twapTick, halfWidthTicks, raw.key.tickSpacing, { maxDeviation: g.maxDeviation });
  }

  // ================================================================ previews (eth_call, not view)

  /**
   * Shares and tokens a deposit of up to (amount0Max, amount1Max) would produce. Needs no approval.
   * The quote is for `account` (default: the wallet's): a strategy's first deposit must come from its curator.
   */
  async function previewDeposit(
    id: IdLike,
    amount0Max: bigint,
    amount1Max: bigint,
    account?: Account | Address,
  ): Promise<DepositPreview> {
    const { result } = await publicClient.simulateContract({
      ...lens,
      functionName: "previewDeposit",
      args: [toUint(id, "id"), amount0Max, amount1Max],
      account: previewAccount(account),
    });
    const [shares, amount0, amount1] = result;
    return { shares, amount0, amount1 };
  }

  /** Tokens `user` would receive for burning `shares` of a strategy. */
  async function previewWithdraw(id: IdLike, user: Address, shares: bigint): Promise<WithdrawPreview> {
    const { result } = await publicClient.simulateContract({
      ...lens,
      functionName: "previewWithdraw",
      args: [toUint(id, "id"), user, shares],
      account: previewAccount(),
    });
    const [amount0, amount1] = result;
    return { amount0, amount1 };
  }

  /** Shares of `toId` that `user` would receive for migrating `shares` of `fromId`. */
  async function previewMigrate(user: Address, fromId: IdLike, toId: IdLike, shares: bigint): Promise<bigint> {
    const { result } = await publicClient.simulateContract({
      ...lens,
      functionName: "previewMigrate",
      args: [user, toUint(fromId, "fromId"), toUint(toId, "toId"), shares],
      account: previewAccount(),
    });
    return result;
  }

  /**
   * Would the vault accept this signed range right now? Runs the vault's own rebalance code and rolls it back,
   * so it covers the range rules, the price guard and the cooldown. It does not check the signature or the
   * deadline: those are the autopilot's.
   */
  async function wouldAccept(id: IdLike, tickLower: number, tickUpper: number): Promise<AcceptResult> {
    const { result } = await publicClient.simulateContract({
      ...lens,
      functionName: "wouldAccept",
      args: [toUint(id, "id"), toTick(tickLower, "tickLower"), toTick(tickUpper, "tickUpper")],
      account: previewAccount(),
    });
    const [ok, data] = result;
    if (ok) return { ok: true, data: "0x" };
    const decoded = decodeRevert(data);
    return decoded && decoded.args.length > 0
      ? { ok: false, reason: revertName(data), args: decoded.args, data }
      : { ok: false, reason: revertName(data), data };
  }

  /** Would a rule rebalance (`vault.rebalance(id)`) go through right now? Does not check who may call it. */
  async function wouldRebalance(id: IdLike): Promise<AcceptResult> {
    const { result } = await publicClient.simulateContract({
      ...lens,
      functionName: "wouldRebalance",
      args: [toUint(id, "id")],
      account: previewAccount(),
    });
    const [ok, data] = result;
    if (ok) return { ok: true, data: "0x" };
    const decoded = decodeRevert(data);
    return decoded && decoded.args.length > 0
      ? { ok: false, reason: revertName(data), args: decoded.args, data }
      : { ok: false, reason: revertName(data), data };
  }

  // ================================================================ manager actions

  /**
   * Sign a range for a strategy. The digest is `autopilot.signalHash(id, tickLower, tickUpper, deadline)`,
   * read from the contract, and signed with personal_sign (EIP-191). No transaction is sent and no gas is
   * needed: hand the signature to `submitRange`, or to any relayer.
   */
  async function signRange(input: SignRangeInput): Promise<Hex> {
    if (!walletClient) throw new Error("signRange needs a walletClient: pass one to createOmegaClient");
    const account = input.account ?? walletClient.account;
    if (!account) throw new Error("signRange needs an account: pass `account` or give the walletClient one");
    const hash = await signalHash(input);
    return walletClient.signMessage({ account, message: { raw: hash } });
  }

  /**
   * Send a signed range to the autopilot (`rebalanceWithSignal`). Anyone may do this: the sender only pays
   * gas. The call is simulated first, so a signal the contracts would refuse costs nothing.
   */
  async function submitRange(input: SubmitRangeInput): Promise<Hex> {
    const w = wallet();
    const call = {
      ...autopilot,
      functionName: "rebalanceWithSignal",
      args: [
        toUint(input.id, "id"),
        toTick(input.tickLower, "tickLower"),
        toTick(input.tickUpper, "tickUpper"),
        toUint(input.deadline, "deadline"),
        input.signature,
      ],
    } as const;
    await publicClient.simulateContract({ ...call, account: w.account });
    return w.client.writeContract({ ...call, account: w.account, chain: w.chain });
  }

  /**
   * Dry-run a range with the vault, and if it would be accepted, sign and submit it. Returns the vault's
   * reason instead of sending anything when it would not.
   */
  async function proposeAndSubmit(input: ProposeInput): Promise<ProposeResult> {
    const verdict = await wouldAccept(input.id, input.tickLower, input.tickUpper);
    if (!verdict.ok) {
      return { ok: false, reason: verdict.reason ?? "Unknown", args: verdict.args, data: verdict.data };
    }
    let deadline: bigint;
    if (input.deadline !== undefined) {
      deadline = toUint(input.deadline, "deadline");
    } else {
      const block = await publicClient.getBlock();
      deadline = block.timestamp + BigInt(input.ttlSeconds ?? 600);
    }
    const range = { id: input.id, tickLower: input.tickLower, tickUpper: input.tickUpper, deadline };
    const signature = await signRange(range);
    const hash = await submitRange({ ...range, signature });
    return { ok: true, hash, signature, deadline };
  }

  // ================================================================ LP actions

  /** How much of `token` the vault may pull from `owner`. */
  function allowance(token: Address, owner: Address): Promise<bigint> {
    return publicClient.readContract({
      address: token,
      abi: erc20Abi,
      functionName: "allowance",
      args: [owner, addresses.vault],
    });
  }

  /** Approve the VAULT (not the hook) to pull `amount` of `token`. Default: unlimited. */
  async function approveVault(token: Address, amount: bigint = maxUint256): Promise<Hex> {
    const w = wallet();
    const call = { address: token, abi: erc20Abi, functionName: "approve", args: [addresses.vault, amount] } as const;
    return w.client.writeContract({ ...call, account: w.account, chain: w.chain });
  }

  /**
   * Approve the vault for `amount` of `token` unless the allowance already covers it, and wait for the
   * approval to be mined. Returns the approval's hash, or undefined when none was needed.
   */
  async function ensureAllowance(token: Address, amount: bigint): Promise<Hex | undefined> {
    const w = wallet();
    if ((await allowance(token, w.account.address)) >= amount) return undefined;
    const hash = await approveVault(token, amount);
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`approval ${hash} reverted`);
    return hash;
  }

  /**
   * Deposit up to (amount0Max, amount1Max) into a strategy, pro-rata to what it holds. With `approve: true`
   * the vault is first approved for whatever allowance is missing.
   */
  async function deposit(input: DepositInput): Promise<Hex> {
    const w = wallet();
    const id = toUint(input.id, "id");
    if (input.approve) {
      const view = await strategy(id);
      await ensureAllowance(view.currency0, input.amount0Max);
      await ensureAllowance(view.currency1, input.amount1Max);
    }
    const call = {
      ...vault,
      functionName: "deposit",
      args: [id, input.amount0Max, input.amount1Max, input.minShares],
    } as const;
    await publicClient.simulateContract({ ...call, account: w.account });
    return w.client.writeContract({ ...call, account: w.account, chain: w.chain });
  }

  /** Burn shares for a pro-rata slice of a strategy. Never blocked by the price guard. */
  async function withdraw(input: WithdrawInput): Promise<Hex> {
    const w = wallet();
    const call = {
      ...vault,
      functionName: "withdraw",
      args: [
        toUint(input.id, "id"),
        input.shares,
        input.amount0Min ?? 0n,
        input.amount1Min ?? 0n,
        input.to ?? w.account.address,
      ],
    } as const;
    await publicClient.simulateContract({ ...call, account: w.account });
    return w.client.writeContract({ ...call, account: w.account, chain: w.chain });
  }

  /** Move shares from one strategy to another in one transaction, without withdrawing. */
  async function migrate(input: MigrateInput): Promise<Hex> {
    const w = wallet();
    const call = {
      ...vault,
      functionName: "migrate",
      args: [toUint(input.fromId, "fromId"), toUint(input.toId, "toId"), input.shares, input.minSharesOut],
    } as const;
    await publicClient.simulateContract({ ...call, account: w.account });
    return w.client.writeContract({ ...call, account: w.account, chain: w.chain });
  }

  /** Opt in to (or out of) auto-follow for the wallet's account. */
  async function setAutoFollow(input: AutoFollowInput): Promise<Hex> {
    const w = wallet();
    const call = {
      ...autopilot,
      functionName: "setAutoFollow",
      args: [input.enabled, input.minEdgeBps, input.maxLossBps],
    } as const;
    await publicClient.simulateContract({ ...call, account: w.account });
    return w.client.writeContract({ ...call, account: w.account, chain: w.chain });
  }

  /** Keeper entry point: move an opted-in `user` out of `fromId` if the evidence test has confirmed a better strategy. */
  async function follow(input: { user: Address; fromId: IdLike }): Promise<Hex> {
    const w = wallet();
    const call = {
      ...autopilot,
      functionName: "follow",
      args: [input.user, toUint(input.fromId, "fromId")],
    } as const;
    await publicClient.simulateContract({ ...call, account: w.account });
    return w.client.writeContract({ ...call, account: w.account, chain: w.chain });
  }

  // ================================================================ events

  /**
   * Subscribe to OmegaFI events. Only the handlers you pass are subscribed. Returns a function that stops
   * all of them. `OutOfRange` comes from the hook, `Rebalance` / `Deposit` / `Withdraw` / `Migrate` from the
   * vault and `CheckpointWritten` from the autopilot.
   */
  function watch(handlers: WatchHandlers): Unwatch {
    const onError = handlers.onError ?? ((error: unknown) => console.error("[omegafi] watch error", error));
    const id = handlers.id === undefined ? undefined : toUint(handlers.id, "id");
    const byId = id === undefined ? undefined : { id };
    const pollingInterval = handlers.pollingInterval;

    function each<T>(handler: (log: T) => void | Promise<void>, keep?: (log: T) => boolean) {
      return (logs: readonly T[]) => {
        for (const log of logs) {
          if (keep && !keep(log)) continue;
          // a handler that throws must not stop the subscription or the logs after it
          Promise.resolve()
            .then(() => handler(log))
            .catch(onError);
        }
      };
    }

    const stops: Unwatch[] = [];
    if (handlers.onOutOfRange) {
      stops.push(
        publicClient.watchContractEvent({
          ...hook,
          eventName: "OutOfRange",
          args: byId,
          strict: true,
          pollingInterval,
          onLogs: each(handlers.onOutOfRange),
          onError,
        }),
      );
    }
    if (handlers.onRebalance) {
      stops.push(
        publicClient.watchContractEvent({
          ...vault,
          eventName: "Rebalance",
          args: byId,
          strict: true,
          pollingInterval,
          onLogs: each(handlers.onRebalance),
          onError,
        }),
      );
    }
    if (handlers.onDeposit) {
      stops.push(
        publicClient.watchContractEvent({
          ...vault,
          eventName: "Deposit",
          args: byId,
          strict: true,
          pollingInterval,
          onLogs: each(handlers.onDeposit),
          onError,
        }),
      );
    }
    if (handlers.onWithdraw) {
      stops.push(
        publicClient.watchContractEvent({
          ...vault,
          eventName: "Withdraw",
          args: byId,
          strict: true,
          pollingInterval,
          onLogs: each(handlers.onWithdraw),
          onError,
        }),
      );
    }
    if (handlers.onMigrate) {
      stops.push(
        publicClient.watchContractEvent({
          ...vault,
          eventName: "Migrate",
          strict: true,
          pollingInterval,
          // a migration names two strategies, so "this strategy" cannot be one topic filter
          onLogs: each(
            handlers.onMigrate,
            id === undefined ? undefined : (log) => log.args.fromId === id || log.args.toId === id,
          ),
          onError,
        }),
      );
    }
    if (handlers.onCheckpoint) {
      stops.push(
        publicClient.watchContractEvent({
          ...autopilot,
          eventName: "CheckpointWritten",
          args: byId,
          strict: true,
          pollingInterval,
          onLogs: each(handlers.onCheckpoint),
          onError,
        }),
      );
    }

    let stopped = false;
    return () => {
      if (stopped) return;
      stopped = true;
      for (const stop of stops) stop();
    };
  }

  /** Wait for a transaction sent by one of the actions above. */
  function waitForReceipt(hash: Hex) {
    return publicClient.waitForTransactionReceipt({ hash });
  }

  return {
    addresses,
    publicClient,
    walletClient,
    // reads
    leaderboard,
    strategy,
    positions,
    market,
    targetRange,
    scorecard,
    evidence,
    followTarget,
    volumeMap,
    signerOf,
    signalNonce,
    signalHash,
    guard,
    vaultStrategy,
    sharesOf,
    centeredRangeFor,
    // previews
    previewDeposit,
    previewWithdraw,
    previewMigrate,
    wouldAccept,
    wouldRebalance,
    // manager actions
    signRange,
    submitRange,
    proposeAndSubmit,
    // LP actions
    allowance,
    approveVault,
    ensureAllowance,
    deposit,
    withdraw,
    migrate,
    setAutoFollow,
    follow,
    // events
    watch,
    waitForReceipt,
  };
}

export type OmegaClient = ReturnType<typeof createOmegaClient>;
