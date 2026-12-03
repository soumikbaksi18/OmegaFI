"use client";

import { useSyncExternalStore } from "react";

/**
 * Two layouts share one store: the phone app (< 1024px, framed on tablets) and the desktop web app (≥ 1024px).
 * The server cannot know the window size, so it renders neither (null) and the client picks one right after hydration.
 */
export type Layout = "desktop" | "mobile";

const QUERY = "(min-width: 1024px)";

function subscribe(onChange: () => void) {
  const mq = window.matchMedia(QUERY);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}

export function useLayout(): Layout | null {
  return useSyncExternalStore<Layout | null>(
    subscribe,
    () => (window.matchMedia(QUERY).matches ? "desktop" : "mobile"),
    () => null,
  );
}

/** Route helper: the phone screen or its desktop counterpart. */
export function Adaptive({ mobile, desktop }: { mobile: React.ReactNode; desktop: React.ReactNode }) {
  const layout = useLayout();
  if (layout === null) return null;
  return <>{layout === "desktop" ? desktop : mobile}</>;
}
