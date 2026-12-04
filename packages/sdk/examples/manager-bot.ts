// A complete signal-strategy manager. Run: RPC_URL=... MANAGER_PRIVATE_KEY=0x... STRATEGY_ID=4 pnpm example:bot
// The key must be the strategy's signer (autopilot.signerOf(id)) and, here, also pays gas. To pay no gas,
// replace `submitRange` with a POST to a relayer (see apps/api).
import { createPublicClient, createWalletClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { DEFAULT_CHAIN_ID, getDeployment } from "@omegafi/shared";
import { centeredRange, createOmegaClient, type MarketView, type TickRange } from "@omegafi/sdk";

const { RPC_URL, MANAGER_PRIVATE_KEY, STRATEGY_ID, CHAIN_ID } = process.env;
if (!RPC_URL || !MANAGER_PRIVATE_KEY || !STRATEGY_ID) throw new Error("set RPC_URL, MANAGER_PRIVATE_KEY and STRATEGY_ID");
const deployment = getDeployment(Number(CHAIN_ID ?? DEFAULT_CHAIN_ID));
if (!deployment) throw new Error("no OmegaFI deployment known for this chain");

const id = BigInt(STRATEGY_ID);
const publicClient = createPublicClient({ transport: http(RPC_URL) });
const walletClient = createWalletClient({ account: privateKeyToAccount(MANAGER_PRIVATE_KEY as Hex), transport: http(RPC_URL) });
const omega = createOmegaClient({ publicClient, walletClient, deployment });

/** Your edge goes here. This one: half width of 30x recent volatility, re-centred once the TWAP nears an edge. */
function chooseRange(m: MarketView, current: TickRange, spacing: number, maxDeviation: number): TickRange | undefined {
  const quarter = (current.tickUpper - current.tickLower) / 4;
  const comfortable = m.twapTick - current.tickLower > quarter && current.tickUpper - m.twapTick > quarter;
  if (comfortable) return undefined; // still well inside: every rebalance costs LPs a swap
  return centeredRange(m.twapTick, Math.max(300, m.volTicks * 30), spacing, { maxDeviation });
}

let busy = false;
async function run(why: string) {
  if (busy) return;
  busy = true;
  try {
    const [strategy, raw, guard] = await Promise.all([omega.strategy(id), omega.vaultStrategy(id), omega.guard()]);
    const market = await omega.market(strategy.poolId);
    const range = chooseRange(market, strategy, raw.key.tickSpacing, guard.maxDeviation);
    if (!range) return;
    const verdict = await omega.wouldAccept(id, range.tickLower, range.tickUpper);
    if (!verdict.ok) return console.log(`[${why}] vault would refuse [${range.tickLower}, ${range.tickUpper}): ${verdict.reason}`);
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
    const signature = await omega.signRange({ id, ...range, deadline });
    const hash = await omega.submitRange({ id, ...range, deadline, signature });
    console.log(`[${why}] moved to [${range.tickLower}, ${range.tickUpper}) in ${hash}`);
  } catch (error) {
    console.error(`[${why}] failed:`, error instanceof Error ? error.message : error);
  } finally {
    busy = false;
  }
}

omega.watch({ id, onOutOfRange: (log) => run(`out of range at tick ${log.args.tick}`) });
setInterval(() => run("timer"), 5 * 60_000);
void run("start");
