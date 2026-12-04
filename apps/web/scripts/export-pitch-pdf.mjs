// Renders /slides/print to public/pitch/OmegaFI-pitch-deck.pdf with headless Chrome (one 1920×1080 page per slide,
// vector text). Run it with the web app running: `pnpm pdf:pitch` (default http://localhost:3000).
// Override with PITCH_URL=… and CHROME=/path/to/chrome.
import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const base = process.env.PITCH_URL ?? "http://localhost:3000";
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), "../public/pitch/OmegaFI-pitch-deck.pdf");
const candidates = [
  process.env.CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);
const chrome = candidates.find((c) => existsSync(c));
if (!chrome) {
  console.error("Chrome not found; set CHROME=/path/to/chrome");
  process.exit(1);
}

const res = spawnSync(
  chrome,
  [
    "--headless=new",
    "--disable-gpu",
    "--no-pdf-header-footer",
    "--run-all-compositor-stages-before-draw",
    "--virtual-time-budget=8000", // let fonts and images load
    `--print-to-pdf=${out}`,
    `${base}/slides/print`,
  ],
  { stdio: "inherit" },
);
if (res.status !== 0 || !existsSync(out)) process.exit(res.status ?? 1);
console.log(`wrote ${out} (${Math.round(statSync(out).size / 1024)} KB)`);
