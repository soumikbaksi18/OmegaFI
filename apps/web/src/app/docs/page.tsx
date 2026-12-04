import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, BookOpen, Boxes, Code2, LineChart, Repeat2, ShieldCheck, Users, Wallet } from "lucide-react";
import { Cards, DocArticle, Section, Table } from "@/components/docs/ui";

export const metadata: Metadata = { title: { absolute: "OmegaFI Docs" } };

export default function Page() {
  return (
    <DocArticle href="/docs">
      {/* hero */}
      <header className="relative mb-14">
        <span className="inline-flex items-center gap-2 rounded-full border border-accent/25 bg-accent/[0.08] px-3 py-1 text-[12px] font-medium text-accent">
          <span className="size-1.5 rounded-full bg-gain shadow-[0_0_10px_var(--gain)]" /> Live on Unichain Sepolia
        </span>
        <h1 className="mt-5 text-[40px] font-semibold leading-[1.05] tracking-[-0.03em] text-fg sm:text-[54px]">
          OmegaFI <span className="bg-gradient-to-r from-accent to-[#1f6bff] bg-clip-text text-transparent light:to-[#5b8cff]">documentation</span>
        </h1>
        <p className="mt-5 max-w-[60ch] text-[18px] leading-[1.6] text-fg/65">
          A marketplace for liquidity managers, built on a Uniswap v4 hook. Managers compete to grow LPs’ money. The contracts measure who is really winning,
          on-chain. LPs can move between managers in one transaction, without withdrawing.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link href="/docs/lps" className="btn-brand inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-[14.5px] font-semibold">
            Start as an LP <ArrowRight className="size-4" />
          </Link>
          <Link
            href="/docs/managers"
            className="inline-flex items-center gap-2 rounded-full border border-fg/15 px-5 py-2.5 text-[14.5px] font-semibold text-fg transition hover:border-accent/40 hover:bg-fg/[0.04]"
          >
            Build a strategy <Code2 className="size-4" />
          </Link>
        </div>

        <div className="mt-10 grid grid-cols-3 gap-3">
          {[
            { k: "Strategies live", v: "5", s: "across 2 pools" },
            { k: "Switching", v: "1 tx", s: "no withdrawal" },
            { k: "Ranked by", v: "Alpha", s: "versus just holding" },
          ].map((m) => (
            <div key={m.k} className="glass rounded-2xl px-4 py-4">
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-fg/45">{m.k}</p>
              <p className="mt-1.5 text-[24px] font-semibold tracking-tight text-fg sm:text-[28px]">{m.v}</p>
              <p className="text-[12.5px] text-fg/50">{m.s}</p>
            </div>
          ))}
        </div>
      </header>

      <Section id="overview" title="Overview">
        <p>
          OmegaFI is <strong>one shared layer that holds all the liquidity</strong>, with <strong>many managers running strategies on top of it</strong>.
          Managers send decisions. They never hold LP money. The shared layer checks every decision and measures every result. LPs pick, compare and switch.
        </p>
        <LayerDiagram />
      </Section>

      <Section id="who-its-for" title="Who it’s for">
        <p>
          A Uniswap pool has two kinds of participants. <strong>Traders</strong> swap one token for another. <strong>Liquidity providers (LPs)</strong>{" "}
          deposit the tokens that traders swap against, and earn a fee on every swap. OmegaFI serves two groups:
        </p>
        <div className="my-6 grid gap-4 sm:grid-cols-2">
          <Persona
            icon={<Wallet className="size-5" />}
            who="LPs · main customer"
            desc="People and funds who deposit tokens to earn trading fees."
            gets="Their money is actively managed, they see honest performance numbers, and they can switch managers in one click."
          />
          <Persona
            icon={<Users className="size-5" />}
            who="Managers"
            desc="Quants, trading teams, AI agents and existing LP managers."
            gets="LP capital without building a vault, a track record nobody can fake, and fees for real results."
          />
        </div>
        <p>
          <strong>Traders are not OmegaFI users.</strong> They swap on Uniswap as usual, and benefit indirectly: well-placed liquidity gives them better
          prices and less slippage. Their swaps are what pay LPs.
        </p>
      </Section>

      <Section id="the-problem" title="The problem">
        <blockquote className="my-6 rounded-2xl border-l-[3px] border-accent bg-accent/[0.05] px-5 py-4 text-[17px] font-medium leading-[1.6] text-fg">
          LPs can’t tell which liquidity manager is actually making them money, and once they’ve chosen one, leaving is expensive.
        </blockquote>
        <p>
          Since Uniswap v3, LPs choose a <strong>price range</strong>. A narrow range earns far more fees per dollar, but only while the price stays inside
          it. That creates four problems:
        </p>
        <div className="my-6 grid gap-3 sm:grid-cols-2">
          {[
            ["Ranges need constant care", "Positions drift out of range and earn nothing. Studies of Uniswap v3 found roughly half of LPs would have done better just holding."],
            ["Managers can’t be verified", "Managers such as Arrakis or Gamma run strategies privately and report their own performance numbers."],
            ["Switching is expensive", "Withdraw, swap, re-deposit, and pay gas and slippage each time. So people stay with bad managers."],
            ["Good strategists have no way in", "A quant with a strong model has to build and secure an entire vault before anyone can deposit."],
          ].map(([t, b], i) => (
            <div key={t} className="rounded-2xl border border-fg/10 p-4">
              <p className="font-mono text-[12px] text-loss">0{i + 1}</p>
              <p className="mt-1 font-semibold text-fg">{t}</p>
              <p className="mt-1 text-[14px] leading-[1.6] text-fg/60">{b}</p>
            </div>
          ))}
        </div>
      </Section>

      <Section id="the-solution" title="The solution">
        <p>OmegaFI fixes both halves of the pain point: <strong>verified performance</strong>, and <strong>switching in one transaction</strong>.</p>
        <Table
          head={["", "Arrakis / Gamma", "OmegaFI"]}
          rows={[
            ["Who manages", "One company", "Many managers competing"],
            ["Performance numbers", "Reported by the manager", "Measured on-chain, versus just holding"],
            ["Switching managers", "Withdraw everything and redeposit", "One transaction, no withdrawal"],
            ["Automated switching", "No", "Auto-follow, only on strong evidence"],
          ]}
        />
        <div className="my-6 grid gap-3 sm:grid-cols-3">
          <Pillar icon={<LineChart className="size-5" />} title="Proof of Alpha" body="Ranked by whether a strategy beats just holding, computed on-chain." />
          <Pillar icon={<Repeat2 className="size-5" />} title="Free switching" body="Migrate in one transaction. Nothing is withdrawn." />
          <Pillar icon={<ShieldCheck className="size-5" />} title="Public limits" body="Every manager range is checked by the vault before it applies." />
        </div>
      </Section>

      <Section id="explore" title="Explore the docs">
        <Cards
          items={[
            { href: "/docs/lps", eyebrow: "Using OmegaFI", title: "For LPs", body: "Deposit, compare, switch, automate and leave. Plus fee vesting and v3 import." },
            { href: "/docs/managers", eyebrow: "Using OmegaFI", title: "For managers", body: "List a strategy, sign ranges, get paid on alpha. A full bot in ~40 lines." },
            { href: "/docs/architecture", eyebrow: "Protocol", title: "Architecture", body: "The contracts, OmegaLens, the four hook callbacks and the v4 features used." },
            { href: "/docs/deployments", eyebrow: "Network", title: "Deployments", body: "Every address on Unichain Sepolia, the two pools and the five strategies." },
          ]}
        />
        <div className="mt-6 flex flex-wrap gap-2">
          {[
            { href: "/docs/concepts", label: "Core concepts", icon: BookOpen },
            { href: "/docs/safety", label: "Safety", icon: ShieldCheck },
            { href: "/docs/developers", label: "Developer guide", icon: Code2 },
            { href: "/docs/api", label: "API and relayer", icon: Boxes },
          ].map(({ href, label, icon: Icon }) => (
            <Link key={href} href={href} className="inline-flex items-center gap-2 rounded-full border border-fg/10 px-3.5 py-1.5 text-[13.5px] text-fg/70 transition hover:border-accent/30 hover:text-fg">
              <Icon className="size-3.5 text-accent" /> {label}
            </Link>
          ))}
        </div>
      </Section>
    </DocArticle>
  );
}

function Persona({ icon, who, desc, gets }: { icon: React.ReactNode; who: string; desc: string; gets: string }) {
  return (
    <div className="glass rounded-2xl p-5">
      <div className="flex items-center gap-3">
        <span className="grid size-10 place-items-center rounded-xl bg-accent/10 text-accent">{icon}</span>
        <p className="font-semibold text-fg">{who}</p>
      </div>
      <p className="mt-3 text-[14px] text-fg/55">{desc}</p>
      <p className="mt-2 text-[14.5px] leading-[1.6] text-fg/80">{gets}</p>
    </div>
  );
}

function Pillar({ icon, title, body }: { icon: React.ReactNode; title: string; body: string }) {
  return (
    <div className="rounded-2xl border border-fg/10 bg-fg/[0.02] p-4">
      <span className="text-accent">{icon}</span>
      <p className="mt-2 font-semibold text-fg">{title}</p>
      <p className="mt-1 text-[13.5px] leading-[1.55] text-fg/60">{body}</p>
    </div>
  );
}

/** The shared-layer picture from the README, drawn as boxes. */
function LayerDiagram() {
  return (
    <figure className="my-8 rounded-3xl border border-fg/10 bg-fg/[0.02] p-5 sm:p-7" aria-label="OmegaFI architecture">
      <div className="mx-auto w-fit rounded-full border border-fg/15 px-4 py-1.5 text-[13px] font-medium text-fg/80">LPs deposit once</div>
      <Arrow />
      <div className="rounded-2xl border border-accent/30 bg-accent/[0.07] p-4 text-center shadow-[0_0_40px_-12px_var(--accent)]">
        <p className="font-semibold text-fg">OmegaFI shared layer · vault + hook</p>
        <p className="mt-1 text-[13px] text-fg/60">holds all funds · measures performance · checks every manager action · moves LPs</p>
      </div>
      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        {["A", "B", "C"].map((s) => (
          <div key={s} className="flex flex-col items-center">
            <Arrow />
            <div className="w-full rounded-xl border border-fg/12 bg-surface/60 px-2 py-2.5 text-center">
              <p className="text-[13.5px] font-medium text-fg">Strategy {s}</p>
              <p className="text-[11.5px] text-fg/45">its own manager</p>
            </div>
            <Arrow />
          </div>
        ))}
      </div>
      <div className="rounded-2xl border border-fg/12 bg-fg/[0.03] p-3.5 text-center">
        <p className="font-medium text-fg">Uniswap v4 pools</p>
        <p className="text-[12.5px] text-fg/50">one singleton PoolManager</p>
      </div>
    </figure>
  );
}

function Arrow() {
  return (
    <div className="flex h-7 justify-center" aria-hidden>
      <span className="relative w-px bg-gradient-to-b from-fg/10 to-accent/60">
        <span className="absolute -bottom-0.5 left-1/2 size-1.5 -translate-x-1/2 rotate-45 border-b border-r border-accent/70" />
      </span>
    </div>
  );
}
