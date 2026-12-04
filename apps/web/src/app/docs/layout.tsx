import type { Metadata } from "next";
import { DocsShell } from "@/components/docs/DocsShell";
import "@/components/docs/docs.css";

export const metadata: Metadata = {
  title: { default: "OmegaFI Docs", template: "%s · OmegaFI Docs" },
  description: "Documentation for OmegaFI, the marketplace for liquidity managers built on a Uniswap v4 hook.",
};

export default function DocsLayout({ children }: { children: React.ReactNode }) {
  return <DocsShell>{children}</DocsShell>;
}
