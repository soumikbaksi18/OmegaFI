"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { ArrowLeft, ChevronLeft, ChevronRight, Download, Maximize, Minimize, NotebookText } from "lucide-react";
import { SLIDES } from "./slides";
import "./pitch.css";

const W = 1920;
const H = 1080;
/** Pre-rendered from /slides/print by scripts/export-pitch-pdf.mjs; re-run it after editing slides.ts. */
const PDF_URL = "/pitch/OmegaFI-pitch-deck.pdf";
const N = SLIDES.length;

// The slide number lives in the URL hash (#1 … #11), so a link or a reload lands on the same slide.
function subscribeHash(cb: () => void) {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
}
function readIndex() {
  const k = parseInt(window.location.hash.slice(1), 10);
  return k >= 1 && k <= N ? k - 1 : 0;
}

function subscribeFullscreen(cb: () => void) {
  document.addEventListener("fullscreenchange", cb);
  return () => document.removeEventListener("fullscreenchange", cb);
}

/** The OmegaFI pitch deck as a full-screen presenter: keys, clicks or swipes to move, N for speaker notes, F for full screen. */
export function PitchDeck() {
  const idx = useSyncExternalStore(subscribeHash, readIndex, () => 0);
  const full = useSyncExternalStore(subscribeFullscreen, () => !!document.fullscreenElement, () => false);
  const [notes, setNotes] = useState(false);
  const [scale, setScale] = useState(0);
  const stage = useRef<HTMLDivElement>(null);
  const touchX = useRef<number | null>(null);

  const go = useCallback((k: number) => {
    const next = Math.min(N - 1, Math.max(0, k));
    window.location.replace(`#${next + 1}`);
  }, []);

  const toggleFull = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen?.();
  }, []);

  // Fit the 1920×1080 canvas into whatever space the stage has.
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      const { width, height } = e.contentRect;
      setScale(Math.min(width / W, height / H));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      switch (e.key) {
        case "ArrowRight":
        case "ArrowDown":
        case "PageDown":
        case " ":
        case "Enter":
          e.preventDefault();
          go(idx + 1);
          break;
        case "ArrowLeft":
        case "ArrowUp":
        case "PageUp":
        case "Backspace":
          e.preventDefault();
          go(idx - 1);
          break;
        case "Home":
          go(0);
          break;
        case "End":
          go(N - 1);
          break;
        case "n":
        case "N":
          setNotes((v) => !v);
          break;
        case "f":
        case "F":
          toggleFull();
          break;
        case "Escape":
          setNotes(false);
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [idx, go, toggleFull]);

  const slide = SLIDES[idx];

  return (
    <div className="fixed inset-0 z-[100] flex flex-col bg-[#02060F] text-[#EEF3FF] [color-scheme:dark]">
      <div
        ref={stage}
        className="relative min-h-0 flex-1 cursor-pointer overflow-hidden"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          go(e.clientX - r.left < r.width / 3 ? idx - 1 : idx + 1);
        }}
        onTouchStart={(e) => (touchX.current = e.touches[0].clientX)}
        onTouchEnd={(e) => {
          if (touchX.current === null) return;
          const dx = e.changedTouches[0].clientX - touchX.current;
          touchX.current = null;
          if (Math.abs(dx) > 40) go(dx < 0 ? idx + 1 : idx - 1);
        }}
      >
        <div
          className="pitch absolute left-1/2 top-1/2 shadow-[0_30px_120px_rgba(0,0,0,0.6)] transition-opacity duration-300"
          style={{ width: W, height: H, transform: `translate(-50%, -50%) scale(${scale})`, opacity: scale ? 1 : 0 }}
          aria-roledescription="slide"
          aria-label={`${idx + 1} of ${N}: ${slide.title}`}
        >
          {/* keyed so each slide remounts and its entrance animation plays again */}
          <div key={slide.id} dangerouslySetInnerHTML={{ __html: slide.html }} />
        </div>
      </div>

      <p className="hidden shrink-0 pb-2 text-center text-[12px] text-[#6F7FA3] portrait:block sm:portrait:hidden">
        Turn your phone sideways for a bigger slide · swipe to move
      </p>

      {notes && (
        <div className="max-h-[38vh] shrink-0 overflow-y-auto border-t border-white/10 bg-[#071026] px-6 py-4">
          <p className="mb-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-[#6FD6FF]">Speaker notes · {idx + 1}</p>
          <p className="max-w-[90ch] whitespace-pre-line text-[16px] leading-relaxed text-[#C9D6F2]">{slide.notes}</p>
        </div>
      )}

      <div
        className={
          full
            ? "absolute inset-x-0 bottom-0 z-10 opacity-0 transition-opacity duration-200 hover:opacity-100 focus-within:opacity-100"
            : "relative shrink-0"
        }
      >
        <Controls idx={idx} go={go} notes={notes} setNotes={setNotes} full={full} toggleFull={toggleFull} />
      </div>
    </div>
  );
}

function Controls({
  idx,
  go,
  notes,
  setNotes,
  full,
  toggleFull,
}: {
  idx: number;
  go: (k: number) => void;
  notes: boolean;
  setNotes: (fn: (v: boolean) => boolean) => void;
  full: boolean;
  toggleFull: () => void;
}) {
  const btn =
    "grid size-9 place-items-center rounded-full text-[#A9B8D6] transition hover:bg-white/10 hover:text-white disabled:opacity-30 disabled:hover:bg-transparent";
  return (
    <div className="flex h-14 items-center gap-1 bg-[#02060F]/90 px-2 backdrop-blur sm:gap-3 sm:px-5">
      <Link
        href="/"
        className="hidden items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] text-[#A9B8D6] transition hover:bg-white/10 hover:text-white sm:flex"
      >
        <ArrowLeft className="size-4" /> OmegaFI app
      </Link>

      <div className="flex flex-1 items-center justify-center gap-1 sm:gap-2">
        <button className={btn} onClick={() => go(idx - 1)} disabled={idx === 0} aria-label="Previous slide">
          <ChevronLeft className="size-5" />
        </button>
        <div className="hidden items-center gap-1 sm:flex" role="tablist" aria-label="Slides">
          {SLIDES.map((s, k) => (
            <button
              key={s.id}
              role="tab"
              aria-selected={k === idx}
              aria-label={`Slide ${k + 1}: ${s.title}`}
              title={`${k + 1}. ${s.title}`}
              onClick={() => go(k)}
              className="group grid h-6 place-items-center px-[3px]"
            >
              <span
                className={`block h-1 rounded-full transition-all ${
                  k === idx ? "w-7 bg-[#6FD6FF]" : k < idx ? "w-3 bg-[#3B5BA8] group-hover:bg-[#6F8FD8]" : "w-3 bg-white/15 group-hover:bg-white/35"
                }`}
              />
            </button>
          ))}
        </div>
        <button className={btn} onClick={() => go(idx + 1)} disabled={idx === N - 1} aria-label="Next slide">
          <ChevronRight className="size-5" />
        </button>
        <span className="ml-1 w-14 text-center font-mono text-[12px] tabular-nums text-[#6F7FA3]">
          {String(idx + 1).padStart(2, "0")} / {String(N).padStart(2, "0")}
        </span>
      </div>

      <div className="flex items-center gap-1">
        <a
          href={PDF_URL}
          download="OmegaFI-pitch-deck.pdf"
          className="flex h-9 items-center gap-1.5 rounded-full px-2.5 text-[13px] text-[#A9B8D6] transition hover:bg-white/10 hover:text-white sm:px-3"
          aria-label="Download PDF"
          title="Download PDF"
        >
          <Download className="size-[18px]" />
          <span className="hidden sm:inline">PDF</span>
        </a>
        <button
          className={`${btn} ${notes ? "bg-white/10 text-white" : ""}`}
          onClick={() => setNotes((v) => !v)}
          aria-pressed={notes}
          aria-label="Speaker notes (N)"
          title="Speaker notes (N)"
        >
          <NotebookText className="size-[18px]" />
        </button>
        <button className={btn} onClick={toggleFull} aria-label={full ? "Exit full screen (F)" : "Full screen (F)"} title="Full screen (F)">
          {full ? <Minimize className="size-[18px]" /> : <Maximize className="size-[18px]" />}
        </button>
      </div>
    </div>
  );
}
