"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowUpRight, Menu, Presentation, Search, X } from "lucide-react";
import { Logo, ThemeToggle, Wordmark } from "@/components/ui/primitives";
import { cn } from "@/lib/format";
import { DOCS, pageFor, type DocPage } from "./nav";

/** Three-column docs frame: top bar, grouped sidebar with search, content, and an "On this page" list. */
export function DocsShell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const [drawer, setDrawer] = useState(false);
  const page = pageFor(path);

  // close the mobile drawer on navigation and on Escape
  const [lastPath, setLastPath] = useState(path);
  if (lastPath !== path) {
    setLastPath(path);
    setDrawer(false);
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setDrawer(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="relative min-h-dvh bg-bg text-fg">
      {/* backdrop glow */}
      <div aria-hidden className="pointer-events-none fixed inset-x-0 top-0 -z-0 h-[420px] bg-[radial-gradient(60%_100%_at_50%_0%,rgb(31_107_255/0.18),transparent)] light:bg-[radial-gradient(60%_100%_at_50%_0%,rgb(31_107_255/0.12),transparent)]" />

      <TopBar onMenu={() => setDrawer(true)} />

      <div className="relative mx-auto flex max-w-[1440px] gap-10 px-4 sm:px-6 lg:px-8">
        <aside className="sticky top-16 hidden h-[calc(100dvh-4rem)] w-64 shrink-0 overflow-y-auto py-8 pr-2 lg:block">
          <Sidebar path={path} />
        </aside>

        <main className="min-w-0 flex-1 py-10 lg:py-12">{children}</main>

        <aside className="sticky top-16 hidden h-[calc(100dvh-4rem)] w-56 shrink-0 overflow-y-auto py-12 xl:block">
          {page && <OnThisPage key={page.href} page={page} />}
        </aside>
      </div>

      {/* mobile drawer */}
      <div className={cn("fixed inset-0 z-50 lg:hidden", drawer ? "" : "pointer-events-none")} aria-hidden={!drawer}>
        <div className={cn("absolute inset-0 bg-scrim backdrop-blur-sm transition-opacity", drawer ? "opacity-100" : "opacity-0")} onClick={() => setDrawer(false)} />
        <div
          className={cn(
            "absolute inset-y-0 left-0 w-[300px] max-w-[85vw] overflow-y-auto border-r border-fg/10 bg-surface p-5 shadow-2xl transition-transform duration-300",
            drawer ? "translate-x-0" : "-translate-x-full",
          )}
        >
          <div className="mb-5 flex items-center justify-between">
            <Link href="/docs" className="flex items-center gap-2">
              <Logo size={26} />
              <Wordmark className="text-[17px]" />
            </Link>
            <button onClick={() => setDrawer(false)} className="grid size-9 place-items-center rounded-full text-fg/60 hover:bg-fg/10" aria-label="Close menu">
              <X className="size-5" />
            </button>
          </div>
          <Sidebar path={path} />
        </div>
      </div>
    </div>
  );
}

function TopBar({ onMenu }: { onMenu: () => void }) {
  return (
    <header className="sticky top-0 z-40 border-b border-fg/10 bg-bg/75 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-[1440px] items-center gap-3 px-4 sm:px-6 lg:px-8">
        <button onClick={onMenu} className="grid size-9 place-items-center rounded-full text-fg/70 hover:bg-fg/10 lg:hidden" aria-label="Open menu">
          <Menu className="size-5" />
        </button>
        <Link href="/" className="flex items-center gap-2.5">
          <Logo size={28} />
          <Wordmark className="hidden text-[18px] sm:block" />
        </Link>
        <span className="hidden text-fg/25 sm:inline">/</span>
        <Link href="/docs" className="rounded-full bg-fg/[0.07] px-3 py-1 text-[13px] font-medium text-fg/85">
          Docs
        </Link>

        <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
          <Link href="/slides" className="hidden items-center gap-1.5 rounded-full px-3 py-2 text-[13.5px] text-fg/65 transition hover:bg-fg/[0.07] hover:text-fg sm:flex">
            <Presentation className="size-4" /> Pitch deck
          </Link>
          <a
            href="https://unichain-sepolia.blockscout.com/address/0xCeF26bA42B6f816197933680fff1b878E09f5860"
            target="_blank"
            rel="noreferrer"
            className="hidden items-center gap-1 rounded-full px-3 py-2 text-[13.5px] text-fg/65 transition hover:bg-fg/[0.07] hover:text-fg md:flex"
          >
            Hook on Blockscout <ArrowUpRight className="size-3.5" />
          </a>
          <ThemeToggle />
          <Link href="/home" className="btn-brand whitespace-nowrap rounded-full px-4 py-2 text-[13.5px] font-semibold">
            Open app
          </Link>
        </div>
      </div>
    </header>
  );
}

function Sidebar({ path }: { path: string }) {
  const [q, setQ] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const current = path.replace(/\/$/, "") || "/docs";

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key === "/" && !(t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA"))) {
        e.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const hits = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return null;
    const out: { href: string; title: string; page: string }[] = [];
    for (const g of DOCS)
      for (const p of g.pages) {
        if (p.title.toLowerCase().includes(s) || p.blurb.toLowerCase().includes(s)) out.push({ href: p.href, title: p.title, page: g.label });
        for (const sec of p.sections) if (sec.title.toLowerCase().includes(s)) out.push({ href: `${p.href}#${sec.id}`, title: sec.title, page: p.title });
      }
    return out.slice(0, 20);
  }, [q]);

  return (
    <nav aria-label="Documentation">
      <label className="relative mb-6 block">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg/40" />
        <input
          ref={input}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search docs"
          className="h-10 w-full rounded-xl border border-fg/10 bg-fg/[0.04] pl-9 pr-9 text-[14px] text-fg outline-none placeholder:text-fg/40 focus:border-accent/50 focus:bg-fg/[0.06]"
        />
        <kbd className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md border border-fg/15 px-1.5 font-mono text-[11px] text-fg/40">/</kbd>
      </label>

      {hits ? (
        <ul className="space-y-0.5">
          {hits.length === 0 && <li className="px-3 text-[13.5px] text-fg/45">No matches.</li>}
          {hits.map((h) => (
            <li key={h.href}>
              <Link href={h.href} onClick={() => setQ("")} className="block rounded-lg px-3 py-2 hover:bg-fg/[0.06]">
                <span className="block text-[14px] text-fg/90">{h.title}</span>
                <span className="block text-[12px] text-fg/45">{h.page}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <div className="space-y-7">
          {DOCS.map((g) => (
            <div key={g.label}>
              <p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-[0.16em] text-fg/40">{g.label}</p>
              <ul className="space-y-0.5">
                {g.pages.map((p) => (
                  <SidebarPage key={p.href} page={p} active={p.href === current} />
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </nav>
  );
}

function SidebarPage({ page, active }: { page: DocPage; active: boolean }) {
  return (
    <li>
      <Link
        href={page.href}
        aria-current={active ? "page" : undefined}
        className={cn(
          "relative block rounded-lg px-3 py-2 text-[14px] transition",
          active ? "bg-accent/10 font-medium text-fg" : "text-fg/65 hover:bg-fg/[0.05] hover:text-fg",
        )}
      >
        {active && <span className="absolute inset-y-2 left-0 w-[3px] rounded-full bg-accent" />}
        {page.title}
      </Link>
      {active && page.sections.length > 1 && (
        <ul className="mb-1 ml-3 mt-1 space-y-0.5 border-l border-fg/10 pl-3">
          {page.sections.map((s) => (
            <li key={s.id}>
              <a href={`#${s.id}`} className="block rounded-md px-2 py-1 text-[13px] text-fg/50 transition hover:text-fg">
                {s.title}
              </a>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** Right-hand list of the page's sections, highlighting the one in view. */
function OnThisPage({ page }: { page: DocPage }) {
  const [activeId, setActiveId] = useState(page.sections[0]?.id);

  useEffect(() => {
    const els = page.sections.map((s) => document.getElementById(s.id)).filter((e): e is HTMLElement => !!e);
    if (!els.length) return;
    const io = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]) setActiveId(visible[0].target.id);
      },
      { rootMargin: "-80px 0px -65% 0px" },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [page]);

  return (
    <div>
      <p className="mb-3 text-[11px] font-semibold uppercase tracking-[0.16em] text-fg/40">On this page</p>
      <ul className="space-y-1 border-l border-fg/10">
        {page.sections.map((s) => (
          <li key={s.id}>
            <a
              href={`#${s.id}`}
              className={cn(
                "-ml-px block border-l py-1 pl-3 text-[13px] transition",
                s.id === activeId ? "border-accent text-fg" : "border-transparent text-fg/50 hover:text-fg/80",
              )}
            >
              {s.title}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
