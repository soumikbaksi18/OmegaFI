"use client";

import { StoreProvider } from "@/lib/store";
import { Providers } from "./Providers";
import { PhoneFrame } from "./PhoneFrame";
import { TabBar } from "./TabBar";
import { Toasts } from "@/components/ui/overlay";
import { StrategyDetail } from "@/components/overlays/StrategyDetail";
import { DepositSheet } from "@/components/overlays/DepositSheet";
import { MigrateSheet } from "@/components/overlays/MigrateSheet";

/** Everything that sits above the routed screens: frame, tab bar, pushed screens, sheets, toasts. */
export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <Providers>
      <StoreProvider>
        <PhoneFrame>
          {children}
          <TabBar />
          <StrategyDetail />
          <DepositSheet />
          <MigrateSheet />
          <Toasts />
        </PhoneFrame>
      </StoreProvider>
    </Providers>
  );
}

/** Scrollable screen body used by every tab. */
export function Screen({ children }: { children: React.ReactNode }) {
  return (
    <div className="absolute inset-0 isolate">
      <div className="no-scrollbar h-full overflow-y-auto px-5 pb-32 pt-[calc(var(--sat)+8px)]">{children}</div>
    </div>
  );
}
