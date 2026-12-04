import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // TS-source workspace package: ABIs and deployed addresses
  transpilePackages: ["@omegafi/shared"],
  cacheComponents: true,
  partialPrefetching: true,
  // Assets are pre-optimised PNGs in /public; skip the image optimiser (no sharp needed).
  images: { unoptimized: true },
  devIndicators: false,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
