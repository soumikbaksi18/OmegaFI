/** The docs map: drives the sidebar, the "On this page" list, search and previous/next links. Section ids must
 * match the `id` of each <Section> on the page. */

export type DocSection = { id: string; title: string };
export type DocPage = { href: string; title: string; blurb: string; sections: DocSection[] };
export type DocGroup = { label: string; pages: DocPage[] };

export const DOCS: DocGroup[] = [
  {
    label: "Start here",
    pages: [
      {
        href: "/docs",
        title: "What OmegaFI is",
        blurb: "A marketplace for liquidity managers, built on a Uniswap v4 hook.",
        sections: [
          { id: "overview", title: "Overview" },
          { id: "who-its-for", title: "Who it’s for" },
          { id: "the-problem", title: "The problem" },
          { id: "the-solution", title: "The solution" },
          { id: "explore", title: "Explore the docs" },
        ],
      },
    ],
  },
  {
    label: "Using OmegaFI",
    pages: [
      {
        href: "/docs/lps",
        title: "For LPs",
        blurb: "Deposit once, compare honestly, switch in one transaction.",
        sections: [
          { id: "journey", title: "The LP journey" },
          { id: "deposit", title: "Deposit" },
          { id: "compare", title: "Compare" },
          { id: "switch", title: "Switch strategies" },
          { id: "automate", title: "Automate with auto-follow" },
          { id: "leave", title: "Leave any time" },
          { id: "fee-vesting", title: "Fee vesting" },
          { id: "v3-import", title: "Bring a v3 position" },
          { id: "trust", title: "Why you can trust strategies you can’t see" },
        ],
      },
      {
        href: "/docs/managers",
        title: "For managers",
        blurb: "Bring a strategy, not a vault.",
        sections: [
          { id: "two-kinds", title: "Signal and rule strategies" },
          { id: "listing", title: "Listing a strategy" },
          { id: "getting-paid", title: "Getting paid" },
          { id: "signed-ranges", title: "Signed ranges" },
          { id: "manager-bot", title: "A manager bot in ~40 lines" },
          { id: "integration", title: "Integration points" },
        ],
      },
      {
        href: "/docs/concepts",
        title: "Core concepts",
        blurb: "Proof of Alpha, free switching, the volume map, sleeves, dynamic fees.",
        sections: [
          { id: "proof-of-alpha", title: "Proof of Alpha" },
          { id: "free-switching", title: "Free switching" },
          { id: "volume-map", title: "The volume map" },
          { id: "scout-sleeve", title: "Scout sleeve" },
          { id: "dynamic-fees", title: "Dynamic fees" },
          { id: "comparison", title: "How OmegaFI compares" },
        ],
      },
    ],
  },
  {
    label: "Protocol",
    pages: [
      {
        href: "/docs/architecture",
        title: "Architecture",
        blurb: "The contracts, the lens, and the Uniswap v4 features behind them.",
        sections: [
          { id: "contracts", title: "Contracts" },
          { id: "lens", title: "OmegaLens" },
          { id: "hook-callbacks", title: "Hook callbacks" },
          { id: "v4-features", title: "v4 core features" },
          { id: "gas", title: "Gas cost" },
        ],
      },
      {
        href: "/docs/safety",
        title: "Safety",
        blurb: "Managers choose. The vault decides.",
        sections: [
          { id: "rules", title: "On-chain rules" },
          { id: "review", title: "Independent review" },
          { id: "known-limits", title: "Known limits" },
        ],
      },
    ],
  },
  {
    label: "Network",
    pages: [
      {
        href: "/docs/deployments",
        title: "Deployments",
        blurb: "Live on Unichain Sepolia: addresses, pools and strategies.",
        sections: [
          { id: "network", title: "Network" },
          { id: "addresses", title: "Contract addresses" },
          { id: "pools", title: "Pools" },
          { id: "strategies", title: "Strategies" },
          { id: "not-deployed", title: "Not deployed yet" },
          { id: "try-it", title: "Try it" },
          { id: "status", title: "Status" },
        ],
      },
    ],
  },
  {
    label: "Build",
    pages: [
      {
        href: "/docs/developers",
        title: "Developer guide",
        blurb: "Repository, tests, local chain, SDK and web deploys.",
        sections: [
          { id: "repository", title: "Repository" },
          { id: "tests", title: "Run the tests" },
          { id: "local-chain", title: "Local end to end" },
          { id: "sdk", title: "The SDK" },
          { id: "web-app", title: "Deploy the web app" },
        ],
      },
      {
        href: "/docs/api",
        title: "API and relayer",
        blurb: "Gasless relaying, webhooks, read endpoints and a keeper.",
        sections: [
          { id: "what-it-is", title: "What the API is" },
          { id: "cannot-alter", title: "The relayer can’t alter a decision" },
          { id: "run", title: "Run it" },
          { id: "relay", title: "POST /signals" },
          { id: "reads", title: "Read endpoints" },
          { id: "webhooks", title: "Webhooks" },
          { id: "keeper", title: "Keeper" },
          { id: "errors", title: "Errors" },
        ],
      },
    ],
  },
  {
    label: "Reference",
    pages: [
      {
        href: "/docs/glossary",
        title: "Glossary",
        blurb: "The terms used across OmegaFI.",
        sections: [{ id: "terms", title: "Terms" }],
      },
    ],
  },
];

export const ALL_PAGES: DocPage[] = DOCS.flatMap((g) => g.pages);

export function pageFor(href: string): DocPage | undefined {
  const clean = href.replace(/\/$/, "") || "/docs";
  return ALL_PAGES.find((p) => p.href === clean);
}

export function neighbours(href: string): { prev?: DocPage; next?: DocPage } {
  const i = ALL_PAGES.findIndex((p) => p.href === (href.replace(/\/$/, "") || "/docs"));
  return { prev: i > 0 ? ALL_PAGES[i - 1] : undefined, next: i >= 0 ? ALL_PAGES[i + 1] : undefined };
}
