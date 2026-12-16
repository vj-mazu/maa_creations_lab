"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  ClipboardPlus,
  IndianRupee,
  KeyRound,
  LayoutDashboard,
  Layers,
  LogOut,
  MoreHorizontal,
  ReceiptIndianRupee,
  UserCog,
  Users,
  Wallet,
} from "lucide-react";
import { AuthUser } from "./LoginView";
import { DashboardTab } from "./tabs/DashboardTab";
import { MasterCreationTab } from "./tabs/MasterCreationTab";
import { CustomersTab } from "./tabs/CustomersTab";
import { DataEntryTab } from "./tabs/DataEntryTab";
import { CustomerBalanceTab } from "./tabs/CustomerBalanceTab";
import { PaymentsTab } from "./tabs/PaymentsTab";
import { ExpenditureTab } from "./tabs/ExpenditureTab";
import { UsersTab } from "./tabs/UsersTab";
import { leaveLayers, Sheet, ToastProvider } from "./ui/kit";
import { DialogHost } from "./ui/dialog";
import { ChangePasswordView } from "./ChangePasswordView";
import { NavContext, NavTarget, TabVisibleContext, UserContext } from "./user-context";

type TabKey = "dashboard" | "entries" | "balance" | "payments" | "customers" | "masters" | "expenditure" | "users";

interface NavItem {
  key: TabKey;
  label: string;
  short: string;
  icon: React.ComponentType<{ className?: string }>;
  adminOnly?: boolean;
}

const NAV: NavItem[] = [
  { key: "dashboard", label: "Dashboard", short: "Home", icon: LayoutDashboard },
  { key: "entries", label: "Data Entry", short: "Entry", icon: ClipboardPlus },
  { key: "balance", label: "Customer Accounts", short: "Accounts", icon: ReceiptIndianRupee },
  { key: "payments", label: "Payments", short: "Payments", icon: IndianRupee },
  { key: "customers", label: "Customers & Rates", short: "Customers", icon: Users },
  { key: "masters", label: "Master Items", short: "Items", icon: Layers },
  { key: "expenditure", label: "Expenditure", short: "Expenses", icon: Wallet },
  { key: "users", label: "Users & Activity", short: "Users", icon: UserCog, adminOnly: true },
];
const BOTTOM: TabKey[] = ["dashboard", "entries", "balance", "payments"];

function tabFromHash(): TabKey {
  if (typeof window === "undefined") return "dashboard";
  const h = window.location.hash.replace("#", "") as TabKey;
  return NAV.some((n) => n.key === h) ? h : "dashboard";
}

export function AppShell({ user, onLogout }: { user: AuthUser; onLogout: () => void }) {
  // AppShell renders only on the client (after the login check), so reading the hash here is safe.
  const [active, setActive] = useState<TabKey>(tabFromHash);
  const [visited, setVisited] = useState<Set<TabKey>>(() => new Set([tabFromHash()]));
  const [moreOpen, setMoreOpen] = useState(false);
  const [changingPw, setChangingPw] = useState(false);
  const [openCustomer, setOpenCustomer] = useState<{ id: string | null; nonce: number }>({ id: null, nonce: 0 });

  const visible = NAV.filter((n) => !n.adminOnly || user.role === "ADMIN");

  const go = useCallback((key: TabKey, push = true) => {
    setActive(key);
    setVisited((v) => (v.has(key) ? v : new Set(v).add(key)));
    setMoreOpen(false);
    if (push && window.location.hash !== `#${key}`) window.history.pushState(null, "", `#${key}`);
    window.scrollTo({ top: 0 });
  }, []);

  useEffect(() => {
    const onPop = () => go(tabFromHash(), false);
    const onUnauthorized = () => onLogout();
    window.addEventListener("popstate", onPop);
    window.addEventListener("smc:unauthorized", onUnauthorized);
    return () => {
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("smc:unauthorized", onUnauthorized);
    };
  }, [go, onLogout]);

  const nav = useCallback(
    (t: NavTarget) => {
      setMoreOpen(false);
      leaveLayers(() => {
        if (t.tab === "balance") setOpenCustomer((o) => ({ id: t.customerId ?? null, nonce: o.nonce + 1 }));
        go(t.tab as TabKey);
      });
    },
    [go]
  );

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    onLogout();
  }

  const current = NAV.find((n) => n.key === active)!;

  const panel = (key: TabKey, node: React.ReactNode) =>
    visited.has(key) ? (
      <div key={key} hidden={active !== key}>
        <TabVisibleContext.Provider value={active === key}>{node}</TabVisibleContext.Provider>
      </div>
    ) : null;

  return (
    <UserContext.Provider value={user}>
      <NavContext.Provider value={nav}>
        <ToastProvider>
          <div className="min-h-dvh lg:flex">
            {/* Desktop sidebar */}
            <aside className="hidden lg:flex sticky top-0 h-dvh w-60 shrink-0 bg-[#0a1628] text-slate-100 flex-col justify-between">
              <div>
                <div className="px-4 py-5 border-b border-white/10 flex flex-col items-center text-center gap-2">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src="/logo.png" alt="SMC Digital Press" className="w-16 h-16 rounded-full object-cover bg-white ring-2 ring-white/20" />
                  <div>
                    <div className="font-bold text-[15px] tracking-wide text-white">SREE MAA DIGI PRESS</div>
                    <div className="text-[11px] text-slate-400">Billing &amp; Accounts</div>
                  </div>
                </div>
                <nav className="p-3 space-y-1">
                  {visible.map((item) => {
                    const Icon = item.icon;
                    const on = active === item.key;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => nav({ tab: item.key })}
                        className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-md text-[13px] font-medium transition cursor-pointer ${
                          on ? "bg-blue-600 text-white shadow-sm" : "text-slate-300 hover:bg-white/10 hover:text-white"
                        }`}
                      >
                        <Icon className="w-4 h-4 shrink-0" />
                        <span className="truncate">{item.label}</span>
                      </button>
                    );
                  })}
                </nav>
              </div>
              <div className="p-3 border-t border-white/10 space-y-2">
                <div className="rounded-md bg-white/5 px-3 py-2.5">
                  <div className="text-[10px] uppercase tracking-wider text-slate-400">Signed in as</div>
                  <div className="text-[13px] font-semibold text-white truncate">{user.name}</div>
                  <div className="text-[11px] text-slate-400 truncate">{user.role}</div>
                </div>
                <button
                  type="button"
                  onClick={() => setChangingPw(true)}
                  className="w-full flex items-center gap-3 px-3 py-2 rounded-md text-[13px] font-medium text-slate-300 hover:bg-white/10 hover:text-white cursor-pointer"
                >
                  <KeyRound className="w-4 h-4" /> Change password
                </button>
                <button
                  type="button"
                  onClick={logout}
                  className="w-full flex items-center gap-3 px-3 py-2 rounded-md text-[13px] font-medium text-red-400 hover:bg-red-500/10 hover:text-red-300 cursor-pointer"
                >
                  <LogOut className="w-4 h-4" /> Logout
                </button>
              </div>
            </aside>

            <div className="flex-1 min-w-0">
              {/* Phone / tablet top bar */}
              <header className="lg:hidden sticky top-0 z-30 bg-[#0a1628] text-white border-b border-white/10 pt-[env(safe-area-inset-top)]">
                <div className="h-14 px-4 flex items-center justify-between">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src="/logo.png" alt="SMC Digital Press" className="w-8 h-8 rounded-full object-cover bg-white shrink-0" />
                    <div className="min-w-0">
                      <div className="font-bold text-sm text-white truncate leading-tight">{current.label}</div>
                      <div className="text-[11px] text-slate-400 leading-tight">Sree Maa Digi Press</div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setMoreOpen(true)}
                    className="w-9 h-9 rounded-full bg-blue-600 text-white font-bold text-sm flex items-center justify-center cursor-pointer"
                    aria-label="Account menu"
                  >
                    {user.name.charAt(0).toUpperCase()}
                  </button>
                </div>
              </header>

              <main className="p-3 sm:p-5 lg:p-6 w-full pb-[calc(88px+env(safe-area-inset-bottom))] lg:pb-8">
                {panel("dashboard", <DashboardTab />)}
                {panel("entries", <DataEntryTab />)}
                {panel("balance", <CustomerBalanceTab key={openCustomer.nonce} openCustomerId={openCustomer.id} />)}
                {panel("payments", <PaymentsTab />)}
                {panel("customers", <CustomersTab />)}
                {panel("masters", <MasterCreationTab />)}
                {panel("expenditure", <ExpenditureTab />)}
                {user.role === "ADMIN" && panel("users", <UsersTab />)}
              </main>
            </div>

            {/* Phone bottom tab bar */}
            <nav className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur border-t border-slate-200 pb-[env(safe-area-inset-bottom)]">
              <div className="grid grid-cols-5 h-16">
                {BOTTOM.map((key) => {
                  const item = NAV.find((n) => n.key === key)!;
                  const Icon = item.icon;
                  const on = active === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => nav({ tab: key })}
                      className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold cursor-pointer ${
                        on ? "text-blue-600" : "text-slate-500"
                      }`}
                    >
                      <span className={`px-4 py-1 rounded-full transition ${on ? "bg-blue-100" : ""}`}>
                        <Icon className="w-5 h-5" />
                      </span>
                      {item.short}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setMoreOpen(true)}
                  className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold cursor-pointer ${
                    BOTTOM.includes(active) ? "text-slate-500" : "text-blue-600"
                  }`}
                >
                  <span className={`px-4 py-1 rounded-full ${BOTTOM.includes(active) ? "" : "bg-blue-100"}`}>
                    <MoreHorizontal className="w-5 h-5" />
                  </span>
                  More
                </button>
              </div>
            </nav>

            <Sheet open={moreOpen} onClose={() => setMoreOpen(false)} title={user.name} subtitle={`${user.email} · ${user.role}`}>
              <div className="grid grid-cols-3 gap-2">
                {visible.map((item) => {
                  const Icon = item.icon;
                  const on = active === item.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => nav({ tab: item.key })}
                      className={`flex flex-col items-center gap-1.5 p-3 rounded-lg text-xs font-semibold cursor-pointer ${
                        on ? "bg-blue-50 text-blue-700" : "bg-slate-50 text-slate-700 active:bg-slate-100"
                      }`}
                    >
                      <Icon className="w-6 h-6" />
                      <span className="text-center leading-tight">{item.label}</span>
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  setChangingPw(true);
                }}
                className="mt-4 w-full h-12 rounded-xl bg-slate-100 text-slate-700 font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer"
              >
                <KeyRound className="w-4 h-4" /> Change password
              </button>
              <button
                type="button"
                onClick={logout}
                className="mt-2 w-full h-12 rounded-xl bg-rose-50 text-rose-700 font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer"
              >
                <LogOut className="w-4 h-4" /> Sign out
              </button>
            </Sheet>
          </div>
          {changingPw && (
            <div className="fixed inset-0 z-[80]">
              <ChangePasswordView user={user} onDone={() => setChangingPw(false)} onLogout={onLogout} onCancel={() => setChangingPw(false)} />
            </div>
          )}
          <DialogHost />
        </ToastProvider>
      </NavContext.Provider>
    </UserContext.Provider>
  );
}
