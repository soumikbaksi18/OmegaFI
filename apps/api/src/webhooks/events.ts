import type { OmegaClient, Unwatch } from "@omegafi/sdk";

import type { WebhookDispatcher, WebhookPayload } from "./dispatcher";
import type { WebhookEvent } from "./store";

type LogMeta = { blockNumber: bigint; transactionHash: string; logIndex: number; args: Record<string, unknown> };

export function toPayload(type: WebhookEvent, chainId: number, strategyIds: readonly bigint[], log: LogMeta): WebhookPayload {
  return {
    id: `${chainId}-${log.transactionHash}-${log.logIndex}`,
    type,
    chainId,
    strategyIds: strategyIds.map(String),
    blockNumber: log.blockNumber,
    transactionHash: log.transactionHash,
    logIndex: log.logIndex,
    data: { ...log.args },
  };
}

/** Feed the chain's OmegaFI events into the dispatcher. Returns the unsubscribe function. */
export function pipeEventsToWebhooks(
  omega: OmegaClient,
  dispatcher: WebhookDispatcher,
  options: { chainId: number; pollingInterval?: number; onError?: (error: unknown) => void },
): Unwatch {
  const { chainId } = options;
  return omega.watch({
    pollingInterval: options.pollingInterval,
    onError: options.onError,
    onOutOfRange: (log) => void dispatcher.dispatch(toPayload("OutOfRange", chainId, [log.args.id], log)),
    onRebalance: (log) => void dispatcher.dispatch(toPayload("Rebalance", chainId, [log.args.id], log)),
    onDeposit: (log) => void dispatcher.dispatch(toPayload("Deposit", chainId, [log.args.id], log)),
    onWithdraw: (log) => void dispatcher.dispatch(toPayload("Withdraw", chainId, [log.args.id], log)),
    onMigrate: (log) => void dispatcher.dispatch(toPayload("Migrate", chainId, [log.args.fromId, log.args.toId], log)),
  });
}
