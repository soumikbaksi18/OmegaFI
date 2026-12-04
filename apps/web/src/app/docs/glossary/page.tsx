import type { Metadata } from "next";
import { DocArticle, DocHeader, Section } from "@/components/docs/ui";

export const metadata: Metadata = { title: "Glossary" };

const TERMS: [string, string][] = [
  ["Alpha", "How much a strategy beat (or lost to) simply holding the same tokens."],
  ["Auto-follow", "An optional rule that moves an LP to a better strategy, only when a statistical test over on-chain history confirms it keeps winning."],
  ["Curator", "The manager who lists a strategy, posts its bond and seeds it with the first deposit."],
  ["Hook", "A contract attached to a Uniswap v4 pool that runs custom logic around swaps and liquidity changes."],
  ["Lens", "A read-only contract that previews what an action would do, without sending a transaction."],
  ["LP (liquidity provider)", "Someone who deposits tokens into a pool and earns trading fees."],
  ["Migrate", "Move from one strategy to another inside OmegaFI, without withdrawing."],
  ["Price guard", "The rule that refuses deposits, migrations and rebalances while the price is more than 1% from the 30-minute TWAP."],
  ["Range", "The price band where an LP’s money is active and earning."],
  ["Rule strategy", "A strategy whose logic is a small public contract on-chain."],
  ["Scout sleeve", "Up to 20% of a strategy’s funds placed in another strategy of the same pair, with a time limit and a stop-loss."],
  ["Signal strategy", "A strategy whose logic runs off-chain; only signed ranges go on-chain."],
  ["Strategy", "A set of rules for where to place liquidity, run by a manager."],
  ["TWAP", "Time-weighted average price: the pool’s average price over a recent window."],
  ["Vault", "The contract that holds LPs’ funds and issues their shares."],
  ["Volume map", "How much traded in each price band over the last 24 to 48 hours, recorded by the hook."],
];

export default function Page() {
  return (
    <DocArticle href="/docs/glossary">
      <DocHeader eyebrow="Reference" title="Glossary" lead="The terms used across OmegaFI, in one place." />
      <Section id="terms" title="Terms">
        <dl className="my-4 divide-y divide-fg/[0.07] rounded-2xl border border-fg/10">
          {TERMS.map(([t, d]) => (
            <div key={t} className="grid gap-1 px-5 py-4 sm:grid-cols-[200px_1fr] sm:gap-6">
              <dt className="font-semibold text-fg">{t}</dt>
              <dd className="text-[15px] leading-[1.6] text-fg/65">{d}</dd>
            </div>
          ))}
        </dl>
      </Section>
    </DocArticle>
  );
}
