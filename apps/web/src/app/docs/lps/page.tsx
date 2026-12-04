import type { Metadata } from "next";
import { C, Callout, DocArticle, DocHeader, Section, Steps, Table } from "@/components/docs/ui";

export const metadata: Metadata = { title: "For LPs" };

export default function Page() {
  return (
    <DocArticle href="/docs/lps">
      <DocHeader
        eyebrow="Using OmegaFI"
        title="For LPs"
        lead="Deposit once. Compare strategies on numbers the contracts compute themselves. Switch in one transaction, and leave whenever you like."
      />

      <Section id="journey" title="The LP journey">
        <Steps
          items={[
            { title: "Deposit", body: "Into any strategy, and receive shares." },
            { title: "Compare", body: "Every strategy on an honest scoreboard, measured on-chain." },
            { title: "Switch", body: <>Move to another strategy in one transaction (<C>migrate</C>). Nothing is withdrawn.</> },
            { title: "Automate", body: "Optionally, let auto-follow move you when the evidence is strong." },
            { title: "Leave", body: "At any time. Your principal is never locked." },
          ]}
        />
      </Section>

      <Section id="deposit" title="Deposit">
        <p>
          Deposit into any strategy and receive shares. LP shares are ERC-6909 tokens issued by the vault, with one token id per strategy. Each strategy is
          first seeded by its curator, so no outside LP is ever the first one into an empty pool.
        </p>
        <p>
          Before you sign, the app shows a preview from <C>OmegaLens.previewDeposit</C>: the shares you would get and the tokens you would pay. No approval is
          needed to preview.
        </p>
        <Callout tone="tip" title="Quotes match execution exactly">
          A preview runs the vault’s real code and rolls it back. The number you see is what the same transaction gives you, to the wei, as long as nothing
          changes in between.
        </Callout>
      </Section>

      <Section id="compare" title="Compare">
        <p>
          Compare strategies on an honest scoreboard. Every number is computed on-chain from the pool’s own swaps and the vault’s own balances, not reported
          by the manager. Strategies are ranked by <strong>alpha</strong>: how much they beat (or lost to) simply holding the same tokens. Scorecards show
          alpha after the manager’s performance fee.
        </p>
        <Table
          head={["Scorecard field", "What it tells you"]}
          rows={[
            ["Alpha", "Value versus just holding the same tokens. Fees, impermanent loss and rebalancing costs all land in this one number."],
            ["Fee APR", "What the position earns in trading fees. High fees alone can still lose money as prices move."],
            ["Time in range", "How much of the time the strategy’s range held the price and earned."],
            ["TVL", "How much is deposited in the strategy."],
          ]}
        />
      </Section>

      <Section id="switch" title="Switch strategies">
        <p>
          Switch to another strategy in one transaction with <C>migrate</C>. Nothing is withdrawn and no tokens leave the system.
        </p>
        <ul>
          <li>The part of your position that already matches the new strategy’s token mix moves for free.</li>
          <li>Only the part that has to change mix pays the normal pool fee, and that fee goes to the LPs already in the strategy you join.</li>
          <li>Switching keeps your fee-vesting clock running and forfeits nothing.</li>
        </ul>
        <p>
          Migrations are refused while the price is unsettled (more than 1% from the 30-minute TWAP), so nobody can push the price and switch you at a bad
          rate.
        </p>
      </Section>

      <Section id="automate" title="Automate with auto-follow">
        <p>
          Auto-follow is optional. You set a rule such as <em>“move me if another strategy beats mine by 2% a year, and the move costs me at most 0.5%”</em>.
        </p>
        <p>
          OmegaFI moves you only when a statistical test over the on-chain history confirms the other strategy keeps winning. The switch needs at least four
          intervals of shared history and a likelihood-ratio test that a single outlier cannot pass, however large. One lucky day never moves anyone.
        </p>
        <Callout title="Built-in protections">
          The cost limit you set is checked at the TWAP, on the value going in and the value coming out. Strategies with a pending policy or signer change
          are never follow targets, and auto-follow never moves you into a strategy smaller than your own position.
        </Callout>
      </Section>

      <Section id="leave" title="Leave any time">
        <p>
          Your principal is never locked. Withdrawals are pro-rata in kind and are never blocked, not even by the price guard or by a sleeve being out. If a
          strategy has part of its funds in a sleeve, your share of it comes out with you.
        </p>
      </Section>

      <Section id="fee-vesting" title="Fee vesting">
        <p>
          The fees you earn unlock over <strong>7 days</strong>, counted from when you entered OmegaFI. If you withdraw before then, the part still locked
          stays in the strategy for the LPs who remain.
        </p>
        <ul>
          <li>Switching strategies inside OmegaFI keeps your clock running and forfeits nothing.</li>
          <li>Only fees are ever at stake: a withdrawal always returns your principal.</li>
          <li>Transferring shares carries the clock too, so it is not a way around vesting.</li>
        </ul>
        <p>You’re free to move inside OmegaFI, and rewarded for staying in it.</p>
      </Section>

      <Section id="v3-import" title="Bring a v3 position">
        <p>
          The <C>V3Importer</C> moves a Uniswap v3 position into a strategy in one transaction: it empties the position, deposits what fits the strategy’s
          token mix, and refunds the rest. It has no privileges.
        </p>
        <Callout tone="warn" title="Not on Unichain Sepolia yet">
          The importer is built and tested against a stand-in for v3’s position manager, but it is not part of the current deployment.
        </Callout>
      </Section>

      <Section id="trust" title="Why you can trust strategies you can’t see">
        <p>You don’t need to read a manager’s code. You rely on three things:</p>
        <Steps
          items={[
            {
              title: "Public limits",
              body: "Every range a manager sends is checked by the vault: aligned, within a maximum width, and holding the pool’s average price at least a quarter of the width from either edge. The price must be calm, and a strategy can only move once per cooldown.",
            },
            { title: "Public results", body: "Performance is measured on-chain by OmegaFI’s contracts, not reported by the manager." },
            { title: "Free exit", body: "Strategy changes are announced 2 days ahead, and you can always leave or switch." },
          ]}
        />
      </Section>
    </DocArticle>
  );
}
