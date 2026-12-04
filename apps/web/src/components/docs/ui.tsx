import Link from "next/link";
import { ArrowLeft, ArrowRight, ArrowUpRight, Hash, Info, ShieldAlert, Sparkles } from "lucide-react";
import { cn } from "@/lib/format";
import { CopyButton } from "./client";
import { neighbours } from "./nav";

export { CodeBlock } from "./client";

const EXPLORER = "https://unichain-sepolia.blockscout.com";

/** Page header: eyebrow, title, lead. */
export function DocHeader({ eyebrow, title, lead }: { eyebrow: string; title: string; lead?: React.ReactNode }) {
  return (
    <header className="mb-10 border-b border-fg/10 pb-8">
      <p className="mb-3 text-[12px] font-semibold uppercase tracking-[0.18em] text-accent">{eyebrow}</p>
      <h1 className="text-[34px] font-semibold leading-[1.1] tracking-[-0.02em] text-fg sm:text-[42px]">{title}</h1>
      {lead && <p className="mt-4 max-w-[62ch] text-[17px] leading-[1.65] text-fg/65">{lead}</p>}
    </header>
  );
}

/** A top-level section. Its id feeds the sidebar and "On this page" (see nav.ts). */
export function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} className="docs-body scroll-mt-24 pb-4 pt-2 [&+section]:mt-10 [&+section]:border-t [&+section]:border-fg/[0.07] [&+section]:pt-10">
      <h2 className="group relative mb-4 text-[24px] font-semibold leading-tight tracking-[-0.01em] text-fg">
        <a href={`#${id}`} className="absolute -left-6 top-1/2 hidden -translate-y-1/2 text-fg/30 opacity-0 transition group-hover:opacity-100 sm:block" aria-label={`Link to ${title}`}>
          <Hash className="size-4" />
        </a>
        {title}
      </h2>
      {children}
    </section>
  );
}

export function H3({ children }: { children: React.ReactNode }) {
  return <h3 className="mb-2 mt-7 text-[17px] font-semibold text-fg">{children}</h3>;
}

/** Inline code. */
export function C({ children }: { children: React.ReactNode }) {
  return <code className="rounded-md border border-fg/10 bg-fg/[0.06] px-1.5 py-[1px] font-mono text-[0.86em] text-fg/90">{children}</code>;
}

const TONES = {
  note: { icon: Info, ring: "border-accent/25 bg-accent/[0.06]", ico: "text-accent" },
  tip: { icon: Sparkles, ring: "border-gain/25 bg-gain/[0.06]", ico: "text-gain" },
  warn: { icon: ShieldAlert, ring: "border-warn/30 bg-warn/[0.07]", ico: "text-warn" },
} as const;

export function Callout({ tone = "note", title, children }: { tone?: keyof typeof TONES; title?: string; children: React.ReactNode }) {
  const t = TONES[tone];
  const Icon = t.icon;
  return (
    <div className={cn("my-6 flex gap-3 rounded-2xl border px-4 py-3.5", t.ring)}>
      <Icon className={cn("mt-0.5 size-[18px] shrink-0", t.ico)} />
      <div className="text-[14.5px] leading-[1.65] text-fg/80 [&_p]:m-0">
        {title && <p className="mb-0.5 font-semibold text-fg">{title}</p>}
        {children}
      </div>
    </div>
  );
}

/** A plain data table that scrolls sideways on narrow screens. */
export function Table({ head, rows, first }: { head: React.ReactNode[]; rows: React.ReactNode[][]; first?: boolean }) {
  return (
    <div className="my-6 overflow-x-auto rounded-2xl border border-fg/10">
      <table className="w-full border-collapse text-left text-[14px]">
        <thead>
          <tr className="border-b border-fg/10 bg-fg/[0.035]">
            {head.map((h, i) => (
              <th key={i} className="whitespace-nowrap px-4 py-3 text-[11.5px] font-semibold uppercase tracking-[0.12em] text-fg/50">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-fg/[0.07] last:border-0">
              {r.map((c, j) => (
                <td key={j} className={cn("px-4 py-3 align-top leading-[1.55] text-fg/75", j === 0 && first !== false && "font-medium text-fg")}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Numbered steps with a connecting rail. */
export function Steps({ items }: { items: { title: string; body: React.ReactNode }[] }) {
  return (
    <ol className="my-6 space-y-0">
      {items.map((s, i) => (
        <li key={s.title} className="relative flex gap-4 pb-6 last:pb-0">
          {i < items.length - 1 && <span aria-hidden className="absolute left-[15px] top-9 bottom-1 w-px bg-fg/10" />}
          <span className="grid size-[31px] shrink-0 place-items-center rounded-full border border-accent/30 bg-accent/10 font-mono text-[12.5px] font-semibold text-accent">
            {String(i + 1).padStart(2, "0")}
          </span>
          <div className="pt-1">
            <p className="font-semibold text-fg">{s.title}</p>
            <div className="mt-1 text-[15px] leading-[1.65] text-fg/70">{s.body}</div>
          </div>
        </li>
      ))}
    </ol>
  );
}

/** Grid of link cards. */
export function Cards({ items }: { items: { href: string; eyebrow: string; title: string; body: string }[] }) {
  return (
    <div className="my-6 grid gap-4 sm:grid-cols-2">
      {items.map((c) => (
        <Link
          key={c.href}
          href={c.href}
          className="glass group relative flex flex-col rounded-2xl p-5 transition hover:-translate-y-0.5 hover:border-accent/30"
        >
          <span className="text-[11px] font-semibold uppercase tracking-[0.16em] text-accent">{c.eyebrow}</span>
          <span className="mt-2 text-[17px] font-semibold text-fg">{c.title}</span>
          <span className="mt-1.5 text-[14px] leading-[1.6] text-fg/60">{c.body}</span>
          <span className="mt-4 flex items-center gap-1 text-[13px] font-medium text-fg/70 transition group-hover:text-accent">
            Read <ArrowRight className="size-3.5 transition group-hover:translate-x-0.5" />
          </span>
        </Link>
      ))}
    </div>
  );
}

/** A contract address: full, copyable, and linked to the explorer. */
export function Addr({ value }: { value: string }) {
  return (
    <span className="inline-flex max-w-full items-center gap-0.5 align-middle">
      <a
        href={`${EXPLORER}/address/${value}`}
        target="_blank"
        rel="noreferrer"
        className="truncate font-mono text-[12.5px] text-fg/80 underline decoration-fg/20 underline-offset-4 transition hover:text-accent hover:decoration-accent/50"
      >
        {value}
      </a>
      <CopyButton text={value} label="Copy address" />
    </span>
  );
}

export function Ext({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5">
      {children}
      <ArrowUpRight className="size-3.5" />
    </a>
  );
}

/** Previous / next page links, from the order in nav.ts. */
export function PrevNext({ href }: { href: string }) {
  const { prev, next } = neighbours(href);
  return (
    <nav className="mt-16 grid gap-3 border-t border-fg/10 pt-8 sm:grid-cols-2" aria-label="Pagination">
      {prev ? (
        <Link href={prev.href} className="group rounded-2xl border border-fg/10 p-4 transition hover:border-accent/30 hover:bg-fg/[0.03]">
          <span className="flex items-center gap-1 text-[12px] text-fg/45">
            <ArrowLeft className="size-3.5" /> Previous
          </span>
          <span className="mt-1 block font-medium text-fg group-hover:text-accent">{prev.title}</span>
        </Link>
      ) : (
        <span />
      )}
      {next && (
        <Link href={next.href} className="group rounded-2xl border border-fg/10 p-4 text-right transition hover:border-accent/30 hover:bg-fg/[0.03]">
          <span className="flex items-center justify-end gap-1 text-[12px] text-fg/45">
            Next <ArrowRight className="size-3.5" />
          </span>
          <span className="mt-1 block font-medium text-fg group-hover:text-accent">{next.title}</span>
        </Link>
      )}
    </nav>
  );
}

/** Wraps every docs page: readable width and previous/next links. */
export function DocArticle({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <article className="mx-auto max-w-[780px]">
      {children}
      <PrevNext href={href} />
      <p className="mt-10 text-center text-[12.5px] text-fg/35">OmegaFI · Built for the Uniswap Hook Incubator, cohort 11 · Test contracts on Unichain Sepolia</p>
    </article>
  );
}
