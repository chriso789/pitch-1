import React, { useState } from "react";
import { CollapsibleSidebar } from "@/components/ui/collapsible-sidebar";
import Sidebar from "./Sidebar";
import { CLJSearchBar } from "@/components/CLJSearchBar";
import { CompanySwitcher } from "@/components/layout/CompanySwitcher";
import { NotificationCenter } from "@/components/notifications/NotificationCenter";
import { PortalMessageNotifier } from "@/components/portal/PortalMessageNotifier";

import { QuickLocationSwitcher } from "@/components/layout/QuickLocationSwitcher";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { isMobileApp } from "@/utils/mobileDetection";
import { Menu, LayoutDashboard } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useNavigate, useLocation } from "react-router-dom";

interface GlobalLayoutProps {
  children: React.ReactNode;
}

export const GlobalLayout = ({ children }: GlobalLayoutProps) => {
  const isMobile = useIsMobile();
  const [mobileOpen, setMobileOpen] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const isOnDashboard = location.pathname === '/dashboard';

  const DashboardButton = () => (
    <Button
      variant={isOnDashboard ? "default" : "ghost"}
      size="icon"
      className="h-9 w-9 flex-shrink-0"
      onClick={() => navigate('/dashboard')}
      title="Dashboard"
    >
      <LayoutDashboard className="h-5 w-5" />
    </Button>
  );

  return (
    <div className="flex h-screen supports-[height:100dvh]:h-dvh w-full overflow-hidden">
      <PortalMessageNotifier />

      <CollapsibleSidebar mobileOpen={mobileOpen} onMobileOpenChange={setMobileOpen}>
        <Sidebar />
      </CollapsibleSidebar>
      <main
        className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden overscroll-contain"
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
        <div className={cn(
          "border-b glass-heavy sticky top-0 z-40 shadow-[0_1px_3px_hsl(214_100%_25%/0.06),0_4px_12px_hsl(214_100%_25%/0.04)] pt-[env(safe-area-inset-top,0px)]",
          isMobileApp() && "pt-[max(env(safe-area-inset-top,0px),2.5rem)]"
        )}>
          {isMobile ? (
            /* Mobile: Two-row header */
            <div className="flex flex-col">
              {/* Row 1: Menu button, location switcher, dashboard, notifications, company */}
              <div className="flex h-12 items-center gap-1 justify-between px-2">
                <div className="flex items-center gap-1">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-9 w-9 flex-shrink-0"
                    onClick={() => setMobileOpen(true)}
                  >
                    <Menu className="h-5 w-5" />
                  </Button>
                  <QuickLocationSwitcher isCollapsed={false} />
                </div>
                <div className="flex items-center gap-1">
                  <DashboardButton />
                  <NotificationCenter />
                  <CompanySwitcher />
                </div>
              </div>
              {/* Row 2: Full-width search bar */}
              <div className="px-3 pb-2">
                <CLJSearchBar />
              </div>
            </div>
          ) : (
            /* Desktop: Single-row header */
            <div className="flex h-16 items-center gap-4 justify-between px-6">
              <CLJSearchBar />
              <div className="flex items-center gap-2">
                <DashboardButton />
                <NotificationCenter />
                <CompanySwitcher />
              </div>
            </div>
          )}
        </div>
        <div className={cn(
          "p-3 md:p-6",
          "pb-32 md:pb-16"
        )}>
          {children}
        </div>
      </main>
    </div>
  );
};
