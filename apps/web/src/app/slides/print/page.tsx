import type { Metadata } from "next";
import { SLIDES } from "@/components/pitch/slides";
import "@/components/pitch/pitch.css";

export const metadata: Metadata = {
  title: "OmegaFI · Pitch deck (print)",
  robots: { index: false },
};

/** Every slide stacked at 1920×1080, one per printed page. Source for the downloadable PDF. */
export default function Page() {
  return (
    <div className="pitch pitch-print">
      <style>{`
        @page { size: 1920px 1080px; margin: 0; }
        html, body { margin: 0; background: #040A1A; }
        .pitch-print section { break-after: page; }
        .pitch-print section:last-child { break-after: auto; }
        .pitch-print, .pitch-print * { animation: none !important; }
      `}</style>
      {SLIDES.map((s) => (
        <div key={s.id} dangerouslySetInnerHTML={{ __html: s.html }} />
      ))}
    </div>
  );
}
