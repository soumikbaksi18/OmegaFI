const usdFmt = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const compactFmt = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 1,
});

const numFmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

export const usd = (n: number) => usdFmt.format(n);
export const usdCompact = (n: number) => compactFmt.format(n);
export const num = (n: number) => numFmt.format(n);

/** "$32,680.20" → ["$32,680", ".20"], for the big balance style with dimmed decimals. */
export function usdParts(n: number): [string, string] {
  const s = usd(n);
  const i = s.lastIndexOf(".");
  return i === -1 ? [s, ""] : [s.slice(0, i), s.slice(i)];
}

export const pct = (n: number, digits = 1) => `${n.toFixed(digits)}%`;
export const signedPct = (n: number, digits = 1) => `${n >= 0 ? "+" : ""}${n.toFixed(digits)}%`;
export const bpsToPct = (bps: number, digits = 1) => `${(bps / 100).toFixed(digits)}%`;

export const shortAddr = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export const cn = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");
