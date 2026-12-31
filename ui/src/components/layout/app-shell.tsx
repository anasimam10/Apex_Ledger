"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Activity,
  ArrowLeftRight,
  BarChart3,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  FileCheck2,
  Landmark,
  LayoutDashboard,
  LogOut,
  Menu,
  Search,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Users,
  X,
} from "lucide-react";
import { useAuth } from "@/components/layout/auth-context";
import { useToast } from "@/components/layout/toast-context";
import { Badge } from "@/components/ui/badge";
import type { RoleName } from "@/lib/types";
import { cn } from "@/lib/utils";

interface NavItem {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  roles: RoleName[];
}

const ALL_NAV_ITEMS: NavItem[] = [
  {
    href: "/",
    label: "Overview",
    icon: LayoutDashboard,
    roles: ["CUSTOMER", "TELLER", "ADMIN", "COMPLIANCE_OFFICER", "AUDITOR"],
  },
  {
    href: "/accounts",
    label: "Accounts",
    icon: CreditCard,
    roles: ["CUSTOMER", "TELLER", "ADMIN", "COMPLIANCE_OFFICER"],
  },
  {
    href: "/transfers",
    label: "Transfers",
    icon: ArrowLeftRight,
    roles: ["CUSTOMER"],
  },
  {
    href: "/deposits",
    label: "Deposits",
    icon: Landmark,
    roles: ["TELLER", "ADMIN"],
  },
  {
    href: "/transactions",
    label: "Transactions",
    icon: Activity,
    roles: ["CUSTOMER", "TELLER", "ADMIN", "COMPLIANCE_OFFICER"],
  },
  {
    href: "/risk-monitor",
    label: "Risk Monitor",
    icon: ShieldAlert,
    roles: ["COMPLIANCE_OFFICER"],
  },
  {
    href: "/audit-trail",
    label: "Audit Trail",
    icon: FileCheck2,
    roles: ["AUDITOR"],
  },
  {
    href: "/reports",
    label: "Reports",
    icon: BarChart3,
    roles: ["ADMIN", "COMPLIANCE_OFFICER"],
  },
  {
    href: "/fraud-rules",
    label: "Fraud Rules",
    icon: SlidersHorizontal,
    roles: ["ADMIN"],
  },
  {
    href: "/users",
    label: "Users",
    icon: Users,
    roles: ["ADMIN"],
  },
];

function getInitials(name: string | null, email: string): string {
  if (name && name.trim()) {
    const parts = name.trim().split(/\s+/);
    return ((parts[0]?.[0] || "") + (parts[1]?.[0] || parts[0]?.[1] || "")).toUpperCase();
  }
  return email.slice(0, 2).toUpperCase();
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, isLoading, logout, hasAnyRole, primaryRole } = useAuth();
  const { toast } = useToast();

  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [loggingOut, setLoggingOut] = useState(false);

  const navItems = useMemo(() => {
    if (!user) return [];
    return ALL_NAV_ITEMS.filter((item) => item.roles.some((r) => user.roles.includes(r)));
  }, [user]);

  const canSearchTransactions = hasAnyRole("CUSTOMER", "TELLER", "ADMIN", "COMPLIANCE_OFFICER");

  // Public auth routes render cleanly outside the authenticated operations shell
  if (pathname === "/login" || pathname === "/register") {
    return <>{children}</>;
  }

  if (isLoading || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#080B16] text-[#F3F5FC]">
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-[#1E2642] bg-[#101426] px-8 py-6">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-[#4169FF] to-[#876BFF] shadow-[0_0_24px_rgba(65,105,255,0.4)]">
            <ShieldCheck className="h-5 w-5 text-white" />
          </div>
          <div className="text-xs font-medium text-[#929BB5]">Verifying authenticated session...</div>
        </div>
      </div>
    );
  }

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSearchTransactions) return;
    const q = searchQuery.trim();
    if (q) {
      router.push(`/transactions?search=${encodeURIComponent(q)}`);
    } else {
      router.push("/transactions");
    }
    setMobileOpen(false);
  };

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await logout();
      toast({ kind: "info", title: "Signed out", description: "Session cookie cleared cleanly." });
    } finally {
      setLoggingOut(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col text-[#F3F5FC]">
      {/* Top Dark Fintech Navigation Bar */}
      <header className="sticky top-0 z-40 border-b border-[#1D2540] bg-[#0B0F1E]/95 backdrop-blur-md">
        <div className="flex h-14 items-center justify-between gap-3 px-4 lg:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileOpen((v) => !v)}
              aria-label="Toggle navigation drawer"
              className="rounded-lg p-1.5 text-[#929BB5] hover:bg-[#151B32] hover:text-white lg:hidden cursor-pointer"
            >
              {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>

            <Link href="/" className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-[#4169FF] to-[#876BFF] shadow-[0_0_18px_rgba(65,105,255,0.35)]">
                <Landmark className="h-4 w-4 text-white" />
              </div>
              <div className="leading-tight">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold tracking-tight text-[#F3F5FC]">
                    ApexLedger
                  </span>
                  <span className="hidden rounded-md border border-[#4169FF]/35 bg-[#4169FF]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#7DA0FF] sm:inline">
                    Core Banking v3.4
                  </span>
                </div>
                <div className="hidden text-[10px] text-[#929BB5] md:block">
                  Double-Entry PostgreSQL Ledger & Risk Control
                </div>
              </div>
            </Link>
          </div>

          <div className="flex items-center gap-2.5">
            {canSearchTransactions && (
              <form onSubmit={handleSearch} className="hidden sm:block">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#647093]" />
                  <input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search ref, UUID, account..."
                    className="h-8 w-52 rounded-xl border border-[#222B4A] bg-[#101426] pl-8 pr-3 text-xs text-[#F3F5FC] placeholder:text-[#647093] focus:border-[#4169FF] focus:outline-none md:w-64"
                  />
                </div>
              </form>
            )}

            {/* Authenticated User Profile */}
            <div className="flex items-center gap-2.5 rounded-xl border border-[#202948] bg-[#12172B] px-2.5 py-1.5">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-[#4169FF]/30 to-[#876BFF]/30 font-mono text-[11px] font-semibold text-[#9EB7FF]">
                {getInitials(user.full_name, user.email)}
              </div>
              <div className="hidden min-w-0 leading-tight sm:block">
                <div className="max-w-[140px] truncate text-xs font-medium text-[#F3F5FC]">
                  {user.full_name || user.email.split("@")[0]}
                </div>
                <div className="max-w-[140px] truncate text-[10px] text-[#929BB5]">
                  {user.email}
                </div>
              </div>
              {primaryRole && (
                <Badge variant="violet" className="hidden md:inline-flex">
                  {primaryRole}
                </Badge>
              )}
              <button
                type="button"
                onClick={handleLogout}
                disabled={loggingOut}
                title="Sign out"
                aria-label="Sign out"
                className="ml-1 inline-flex items-center gap-1 rounded-lg border border-[#263156] bg-[#151B32] px-2 py-1 text-[11px] font-medium text-[#CBD3EC] transition-colors hover:border-[#E45B68]/40 hover:bg-[#E45B68]/15 hover:text-[#F48791] cursor-pointer"
              >
                <LogOut className="h-3 w-3" />
                <span className="hidden md:inline">Sign out</span>
              </button>
            </div>
          </div>
        </div>
      </header>

      <div className="flex flex-1">
        {/* Desktop Collapsible Sidebar */}
        <aside
          className={cn(
            "hidden border-r border-[#1B223B] bg-[#0B0F1E]/80 transition-all duration-200 lg:flex lg:flex-col",
            collapsed ? "w-[68px]" : "w-60"
          )}
        >
          <div className="flex items-center justify-between px-3 py-3">
            {!collapsed && (
              <span className="px-2 text-[10px] font-semibold uppercase tracking-wider text-[#647093]">
                {primaryRole?.replace("_", " ")} Workspace
              </span>
            )}
            <button
              type="button"
              onClick={() => setCollapsed((v) => !v)}
              aria-label="Toggle sidebar width"
              className="rounded-lg p-1 text-[#647093] hover:bg-[#151B32] hover:text-[#F3F5FC] cursor-pointer"
            >
              {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
            </button>
          </div>

          <nav className="flex-1 space-y-1 px-2.5">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active =
                item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  title={collapsed ? item.label : undefined}
                  className={cn(
                    "flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-xs font-medium transition-all",
                    active
                      ? "border border-[#4169FF]/35 bg-gradient-to-r from-[#4169FF]/20 to-[#876BFF]/10 text-[#F3F5FC] shadow-[0_4px_16px_rgba(65,105,255,0.12)]"
                      : "border border-transparent text-[#929BB5] hover:bg-[#151B32]/80 hover:text-[#F3F5FC]"
                  )}
                >
                  <Icon
                    className={cn("h-4 w-4 shrink-0", active ? "text-[#4169FF]" : "text-[#647093]")}
                  />
                  {!collapsed && <span>{item.label}</span>}
                </Link>
              );
            })}
          </nav>

          {!collapsed && (
            <div className="m-3 rounded-xl border border-[#1E2642] bg-[#101426] p-3 text-[11px] text-[#929BB5]">
              <div className="flex items-center gap-1.5 font-medium text-[#F3F5FC]">
                <ShieldCheck className="h-3.5 w-3.5 text-[#16C784]" />
                PostgreSQL 16 Enforced
              </div>
              <p className="mt-1 leading-relaxed text-[#7E88A6]">
                Signed HttpOnly session verified against live DB roles on each call.
              </p>
            </div>
          )}
        </aside>

        {/* Mobile Drawer */}
        {mobileOpen && (
          <div className="fixed inset-0 z-50 lg:hidden">
            <div
              className="fixed inset-0 bg-black/70 backdrop-blur-xs"
              onClick={() => setMobileOpen(false)}
            />
            <aside className="relative z-10 flex h-full w-64 flex-col border-r border-[#1E2642] bg-[#0B0F1E] p-4 shadow-2xl">
              <div className="mb-4 flex items-center justify-between">
                <span className="text-sm font-semibold text-[#F3F5FC]">ApexLedger</span>
                <button
                  type="button"
                  onClick={() => setMobileOpen(false)}
                  aria-label="Close drawer"
                  className="rounded-lg p-1 text-[#929BB5] hover:bg-[#151B32]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <nav className="space-y-1">
                {navItems.map((item) => {
                  const Icon = item.icon;
                  const active =
                    item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={() => setMobileOpen(false)}
                      className={cn(
                        "flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-xs font-medium",
                        active
                          ? "border border-[#4169FF]/35 bg-[#4169FF]/15 text-[#F3F5FC]"
                          : "text-[#929BB5] hover:bg-[#151B32]"
                      )}
                    >
                      <Icon
                        className={cn("h-4 w-4", active ? "text-[#4169FF]" : "text-[#647093]")}
                      />
                      <span>{item.label}</span>
                    </Link>
                  );
                })}
              </nav>
              <div className="mt-auto border-t border-[#1E2642] pt-3">
                <div className="text-xs font-medium text-[#F3F5FC]">{user.email}</div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {user.roles.map((r) => (
                    <Badge key={r} variant="violet">
                      {r}
                    </Badge>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-xl border border-[#E45B68]/35 bg-[#E45B68]/15 px-3 py-2 text-xs font-medium text-[#F48791]"
                >
                  <LogOut className="h-3.5 w-3.5" /> Sign out
                </button>
              </div>
            </aside>
          </div>
        )}

        {/* Main Workspace */}
        <main className="min-w-0 flex-1 p-4 lg:p-6">
          <div className="mx-auto max-w-[1440px]">{children}</div>
        </main>
      </div>
    </div>
  );
}
