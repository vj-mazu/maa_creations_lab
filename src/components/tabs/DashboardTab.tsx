"use client";

import React from "react";
import { AlertCircle, ArrowRight, ClipboardList, FileClock, IndianRupee, Plus, TrendingUp, Users, Wallet } from "lucide-react";
import { Button, Card, ErrorBox, grid, PayStatusBadge, Skeleton, Stat } from "@/components/ui/kit";
import { useNav, useUser } from "@/components/user-context";
import { useApi } from "@/lib/client";
import { formatDay } from "@/lib/dates";
import { fmtMoney, fmtMoneyShort, jobNoLabel } from "@/lib/money";
import { modeLabel } from "./job-shared";

interface DashboardData {
  today: string;
  kpis: {
    customerCount: number;
    todayWork: number;
    todayPages: number;
    todayEntries: number;
    todayReceived: number;
    monthWork: number;
    monthPages: number;
    monthReceived: number;
    monthExpenditure: number;
    monthNetCash: number;
    outstanding: number;
    advance: number;
    unbilled: number;
  };
  recentEntries: {
    id: string;
    jobNo: string;
    entryDate: string;
    customerId: string;
    notes: string | null;
    totalAmount: number;
    paid: number;
    pending: number;
    status: string;
    customer: { name: string };
  }[];
  recentPayments: {
    id: string;
    paymentDate: string;
    amount: number;
    mode: string;
    jobNo: string | null;
    customer: { id: string; name: string };
  }[];
  topDue: { id: string; name: string; phone: string | null; balance: number }[];
}

export function DashboardTab() {
  const { data, error, loading, reload } = useApi<DashboardData>("/api/dashboard");
  const user = useUser();
  const nav = useNav();
  const k = data?.kpis;

  const head = (title: string, tab: string) => (
    <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
      <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
      <button type="button" onClick={() => nav({ tab })} className="text-xs font-semibold text-blue-600 inline-flex items-center gap-1 cursor-pointer">
        View all <ArrowRight className="w-3.5 h-3.5" />
      </button>
    </div>
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-slate-900">Dashboard</h1>
          <p className="text-xs text-slate-500">
            {data ? formatDay(data.today) : ""}
            {user ? ` · Welcome, ${user.name.split(" ")[0]}` : ""}
          </p>
        </div>
        <div className="grid grid-cols-3 sm:flex gap-2">
          <Button onClick={() => nav({ tab: "entries" })}>
            <Plus className="w-4 h-4" /> New job
          </Button>
          <Button variant="success" onClick={() => nav({ tab: "payments" })}>
            <IndianRupee className="w-4 h-4" /> Payment
          </Button>
          <Button variant="secondary" onClick={() => nav({ tab: "balance" })}>
            <Users className="w-4 h-4" /> Accounts
          </Button>
        </div>
      </div>

      <ErrorBox text={error} onRetry={reload} />
      {loading || !k ? (
        <Skeleton rows={4} />
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-3">
            <Stat label="To collect" value={fmtMoneyShort(k.outstanding)} hint={k.advance > 0 ? `advance held ${fmtMoneyShort(k.advance)}` : "from all customers"} tone="amber" icon={<AlertCircle className="w-5 h-5" />} />
            <Stat label="Not yet invoiced" value={fmtMoneyShort(k.unbilled)} hint="jobs without invoice" tone="slate" icon={<FileClock className="w-5 h-5" />} />
            <Stat label="Today's work" value={fmtMoneyShort(k.todayWork)} hint={`${k.todayEntries} jobs · ${k.todayPages} pages`} tone="indigo" icon={<ClipboardList className="w-5 h-5" />} />
            <Stat label="Received today" value={fmtMoneyShort(k.todayReceived)} hint={`${k.customerCount} active customers`} tone="green" icon={<IndianRupee className="w-5 h-5" />} />
            <Stat label="This month work" value={fmtMoneyShort(k.monthWork)} hint={`${k.monthPages.toLocaleString("en-IN")} pages`} tone="indigo" icon={<TrendingUp className="w-5 h-5" />} />
            <Stat label="This month received" value={fmtMoneyShort(k.monthReceived)} tone="green" icon={<Wallet className="w-5 h-5" />} />
            <Stat label="This month expenses" value={fmtMoneyShort(k.monthExpenditure)} tone="red" icon={<Wallet className="w-5 h-5" />} />
            <Stat label="Net cash (month)" value={fmtMoneyShort(k.monthNetCash)} hint="received − expenses" tone={k.monthNetCash >= 0 ? "green" : "red"} icon={<TrendingUp className="w-5 h-5" />} />
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <Card className="overflow-hidden">
              {head("Recent jobs", "entries")}
              {data.recentEntries.length === 0 ? (
                <div className="p-6 text-center text-sm text-slate-500">No jobs yet.</div>
              ) : (
                <div className={grid.wrap}>
                  <table className={grid.table}>
                    <thead>
                      <tr>
                        <th className={`${grid.th} text-left`}>Job No</th>
                        <th className={`${grid.th} text-left`}>Customer</th>
                        <th className={`${grid.th} text-left hidden sm:table-cell`}>Date</th>
                        <th className={`${grid.th} text-right`}>Total</th>
                        <th className={`${grid.th} text-right hidden sm:table-cell`}>Pending</th>
                        <th className={`${grid.th} text-center`}>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.recentEntries.map((e) => (
                        <tr key={e.id} className={`${grid.row} cursor-pointer`} onClick={() => nav({ tab: "balance", customerId: e.customerId })}>
                          <td className={`${grid.td} font-mono text-[11px] font-semibold text-slate-700 whitespace-nowrap`}>{jobNoLabel(e.jobNo)}</td>
                          <td className={`${grid.td} font-medium`}>
                            {e.customer.name}
                            {e.notes && <div className="text-[11px] text-slate-500 truncate max-w-[12rem]">{e.notes}</div>}
                          </td>
                          <td className={`${grid.td} whitespace-nowrap hidden sm:table-cell`}>{formatDay(e.entryDate)}</td>
                          <td className={`${grid.td} ${grid.num} font-semibold`}>{fmtMoney(e.totalAmount)}</td>
                          <td className={`${grid.td} ${grid.num} text-amber-700 hidden sm:table-cell`}>{e.pending > 0 ? fmtMoney(e.pending) : "–"}</td>
                          <td className={`${grid.td} text-center`}>
                            <PayStatusBadge status={e.status} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>

            <Card className="overflow-hidden">
              {head("Recent payments", "payments")}
              {data.recentPayments.length === 0 ? (
                <div className="p-6 text-center text-sm text-slate-500">No payments yet.</div>
              ) : (
                <div className={grid.wrap}>
                  <table className={grid.table}>
                    <thead>
                      <tr>
                        <th className={`${grid.th} text-left`}>Date</th>
                        <th className={`${grid.th} text-left`}>Customer</th>
                        <th className={`${grid.th} text-left hidden sm:table-cell`}>Job No</th>
                        <th className={`${grid.th} text-left hidden sm:table-cell`}>Method</th>
                        <th className={`${grid.th} text-right`}>Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.recentPayments.map((p) => (
                        <tr key={p.id} className={`${grid.row} cursor-pointer`} onClick={() => nav({ tab: "balance", customerId: p.customer.id })}>
                          <td className={`${grid.td} whitespace-nowrap`}>{formatDay(p.paymentDate)}</td>
                          <td className={`${grid.td} font-medium`}>{p.customer.name}</td>
                          <td className={`${grid.td} whitespace-nowrap font-mono text-[11px] font-semibold text-slate-700 hidden sm:table-cell`}>
                            {p.jobNo ? jobNoLabel(p.jobNo) : <span className="font-normal text-slate-400">General</span>}
                          </td>
                          <td className={`${grid.td} hidden sm:table-cell`}>{modeLabel(p.mode)}</td>
                          <td className={`${grid.td} ${grid.num} font-bold !text-emerald-700`}>{fmtMoney(p.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </div>

          {data.topDue.length > 0 && (
            <Card className="overflow-hidden">
              {head("Highest dues", "balance")}
              <div className={grid.wrap}>
                <table className={grid.table}>
                  <thead>
                    <tr>
                      <th className={`${grid.th} text-left`}>Customer</th>
                      <th className={`${grid.th} text-left`}>Phone</th>
                      <th className={`${grid.th} text-right`}>Balance due</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.topDue.map((c) => (
                      <tr key={c.id} className={`${grid.row} cursor-pointer`} onClick={() => nav({ tab: "balance", customerId: c.id })}>
                        <td className={`${grid.td} font-semibold`}>{c.name}</td>
                        <td className={`${grid.td} text-slate-600`}>{c.phone || "–"}</td>
                        <td className={`${grid.td} ${grid.num} font-bold !text-amber-700`}>{fmtMoney(c.balance)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
