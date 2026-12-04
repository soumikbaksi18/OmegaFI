import type { Metadata } from "next";
import { PitchDeck } from "@/components/pitch/PitchDeck";

export const metadata: Metadata = {
  title: "OmegaFI · Pitch deck",
  description: "OmegaFI, the marketplace for liquidity managers: the UHI11 pitch.",
};

export default function Page() {
  return <PitchDeck />;
}
