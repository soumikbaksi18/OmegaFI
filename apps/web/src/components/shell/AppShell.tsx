"use client";

import { usePathname } from "next/navigation";
import { StoreProvider } from "@/lib/store";
import { Providers } from "./Providers";
import { PhoneFrame } from "./PhoneFrame";
import { TabBar } from "./TabBar";
import { useLayout } from "./layout";
import { DesktopShell } from "@/components/desktop/DesktopShell";
import { Toasts } from "@/components/ui/overlay";
import { StrategyDetail } from "@/components/overlays/StrategyDetail";
import { DepositSheet } from "@/components/overlays/DepositSheet";
import { MigrateSheet } from "@/components/overlays/MigrateSheet";
import { WithdrawSheet } from "@/components/overlays/WithdrawSheet";

/** Everything that sits above the routed screens: frame, navigation, pushed screens, sheets, toasts. */
export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <Providers>
      <StoreProvider>
        <Frame>{children}</Frame>
      </StoreProvider>
    </Providers>
  );
}

function Overlays() {
  return (
    <>
      <StrategyDetail />
      <DepositSheet />
      <MigrateSheet />
      <WithdrawSheet />
      <Toasts />
    </>
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  const layout = useLayout();
  const path = usePathname();
  // The pitch deck is its own full-screen presenter on every device: no app frame, navigation or overlays.
  if (path === "/slides" || path.startsWith("/slides/") || path === "/docs" || path.startsWith("/docs/")) return <>{children}</>;
  // Server render and the first client pass: just the page colour, no layout guess. The page segment stays
  // in the tree (it renders nothing until <Adaptive> knows the layout) so Next can still validate it.
  if (layout === null) return <div className="min-h-dvh bg-bg">{children}</div>;

  if (layout === "desktop")
    return (
      <>
        {path === "/" ? children : <DesktopShell>{children}</DesktopShell>}
        <Overlays />
      </>
    );

  return (
    <PhoneFrame>
      {children}
      <TabBar />
      <Overlays />
    </PhoneFrame>
  );
}

/** Scrollable screen body used by every phone tab. */
export function Screen({ children }: { children: React.ReactNode }) {
  return (
    <div className="absolute inset-0 isolate">
      <div className="no-scrollbar h-full overflow-y-auto px-5 pb-32 pt-[calc(var(--sat)+8px)]">{children}</div>
    </div>
  );
}
