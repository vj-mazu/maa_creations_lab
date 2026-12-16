"use client";

import React, { useState } from "react";
import { Pencil, Plus, RotateCcw, Trash2 } from "lucide-react";
import { Pagination } from "@/components/ui/Pagination";
import { Badge, Button, Card, ErrorBox, ExportButton, Fab, grid, inputCls, labelCls, PageHeader, SearchInput, Sheet, Skeleton, useToast } from "@/components/ui/kit";
import { confirmDialog } from "@/components/ui/dialog";
import { useIsAdmin, useNav } from "@/components/user-context";
import { MONEY_KEYS, mutate, qs, useApi, useDebounced, usePage } from "@/lib/client";
import { formatDay, localToday } from "@/lib/dates";
import { fmtMoney, jobNoLabel } from "@/lib/money";
import { MODES, modeLabel, RecordPaymentSheet } from "./job-shared";

interface PaymentRow {
  id: string;
  paymentDate: string;
  createdAt: string;
  amount: number;
  mode: string;
  reference: string | null;
  notes: string | null;
  jobNo: string | null;
  customer: { id: string; name: string };
}

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });

export function PaymentsTab() {
  const [recordOpen, setRecordOpen] = useState(false);
  return (
    <div className="space-y-4 pb-20 sm:pb-0">
      <PageHeader
        title="Payments"
        subtitle="Record payments and track what is received from each customer."
        action={
          <div className="hidden sm:block">
            <Button onClick={() => setRecordOpen(true)}>
              <Plus className="w-3.5 h-3.5" /> Record Payment
            </Button>
          </div>
        }
      />
      <PaymentsTable />
      <Fab onClick={() => setRecordOpen(true)} label="Pay" icon={<Plus className="w-5 h-5" />} />
      <RecordPaymentSheet open={recordOpen} onClose={() => setRecordOpen(false)} />
    </div>
  );
}

/** The payments list; give `customerId` to show one customer's history. */
export function PaymentsTable({ customerId }: { customerId?: string }) {
  const [search, setSearch] = useState("");
  const [mode, setMode] = useState("");
  const [pageSize, setPageSize] = useState(50);
  const debounced = useDebounced(search, 300);
  const [page, setPage] = usePage([customerId, mode, debounced, pageSize].join("|"));
  const [editing, setEditing] = useState<PaymentRow | null>(null);
  const isAdmin = useIsAdmin();
  const nav = useNav();
  const toast = useToast();

  const { data, error, loading, reload } = useApi<{
    items: PaymentRow[];
    summary: { totalAmount: number };
    total: number;
    totalPages: number;
  }>(`/api/payments?${qs({ page, pageSize, customerId, mode, search: debounced })}`);
  const items = data?.items ?? [];
  const columns = 6 + (customerId ? 0 : 1) + (isAdmin ? 1 : 0);

  async function remove(p: PaymentRow) {
    const ok = await confirmDialog({
      title: "Delete payment?",
      message: `${fmtMoney(p.amount)} from ${p.customer.name} on ${formatDay(p.paymentDate)}. The balance will go up.`,
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    try {
      await mutate("DELETE", `/api/payments/${p.id}`, undefined, MONEY_KEYS);
      toast("Payment deleted");
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  const iconBtn = "inline-flex h-7 w-7 items-center justify-center rounded-md hover:bg-slate-100 cursor-pointer";

  return (
    <>
      <ErrorBox text={error} onRetry={reload} />
      <Card className="overflow-clip">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/70 px-3 py-2">
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <div className="w-full sm:w-64">
              <SearchInput value={search} onChange={setSearch} placeholder="Search customer, job no, remarks…" />
            </div>
            <select value={mode} onChange={(e) => setMode(e.target.value)} className={`${inputCls} sm:!w-40`} aria-label="Method">
              <option value="">All Methods</option>
              {MODES.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setSearch("");
                setMode("");
              }}
            >
              <RotateCcw className="h-3.5 w-3.5" /> Clear Filters
            </Button>
            <ExportButton size="sm" table="payments" params={{ customerId }} />
          </div>
        </div>

        {loading ? (
          <Skeleton rows={5} />
        ) : (
          <div className="relative max-h-[62vh] overflow-auto">
            <table className={`${grid.table} text-left`}>
              <thead className="sticky top-0 z-10">
                <tr>
                  <th className={`${grid.th} w-10 text-center`}>S.No</th>
                  <th className={grid.th}>Job No</th>
                  {!customerId && <th className={grid.th}>Customer</th>}
                  <th className={grid.th}>Payment Date &amp; Time</th>
                  <th className={grid.th}>Amount</th>
                  <th className={grid.th}>Method</th>
                  <th className={grid.th}>Remarks</th>
                  {isAdmin && <th className={grid.th}>Actions</th>}
                </tr>
              </thead>
              <tbody className="bg-white">
                {items.length === 0 ? (
                  <tr>
                    <td colSpan={columns} className="py-10 text-center text-xs text-slate-500">
                      No payments found.
                    </td>
                  </tr>
                ) : (
                  items.map((p, i) => (
                    <tr key={p.id} className={grid.row}>
                      <td className={`${grid.td} text-center text-slate-500 tabular-nums`}>{(page - 1) * pageSize + i + 1}</td>
                      <td className={`${grid.td} whitespace-nowrap`}>
                        <span className="font-mono text-[11px] font-semibold text-slate-700">{p.jobNo ? jobNoLabel(p.jobNo) : "General"}</span>
                      </td>
                      {!customerId && (
                        <td className={`${grid.td} whitespace-nowrap`}>
                          <button
                            type="button"
                            onClick={() => nav({ tab: "balance", customerId: p.customer.id })}
                            className="font-semibold text-blue-600 hover:underline cursor-pointer"
                          >
                            {p.customer.name}
                          </button>
                        </td>
                      )}
                      <td className={`${grid.td} whitespace-nowrap`}>
                        <div>{formatDay(p.paymentDate)}</div>
                        <div className="text-[10px] text-slate-400">{timeOf(p.createdAt)}</div>
                      </td>
                      <td className={`${grid.td} whitespace-nowrap tabular-nums`}>
                        <span className="font-bold text-emerald-700">{fmtMoney(p.amount)}</span>
                      </td>
                      <td className={`${grid.td} whitespace-nowrap`}>
                        <Badge tone="blue">{modeLabel(p.mode).toUpperCase()}</Badge>
                      </td>
                      <td className={grid.td}>
                        <span className="block max-w-[220px] truncate text-slate-500">{p.notes || p.reference || "-"}</span>
                      </td>
                      {isAdmin && (
                        <td className={`${grid.td} whitespace-nowrap`}>
                          <div className="flex items-center gap-1">
                            <button type="button" className={`${iconBtn} text-slate-600`} onClick={() => setEditing(p)} title="Correct payment" aria-label="Correct payment">
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button type="button" className={`${iconBtn} text-red-600`} onClick={() => remove(p)} title="Delete payment" aria-label="Delete payment">
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
              {items.length > 0 && (
                <tfoot>
                  <tr>
                    <td className={grid.foot} colSpan={customerId ? 3 : 4}>
                      Total received
                    </td>
                    <td className={`${grid.foot} tabular-nums text-emerald-700 whitespace-nowrap`}>{fmtMoney(data!.summary.totalAmount)}</td>
                    <td className={grid.foot} colSpan={isAdmin ? 3 : 2} />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
        {data && <Pagination page={page} totalPages={data.totalPages} total={data.total} pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize} />}
      </Card>
      {editing && <CorrectPayment key={editing.id} payment={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function CorrectPayment({ payment, onClose }: { payment: PaymentRow; onClose: () => void }) {
  const toast = useToast();
  const [form, setForm] = useState({
    amount: String(payment.amount),
    paymentDate: payment.paymentDate,
    mode: payment.mode,
    notes: payment.notes ?? "",
  });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const modes: [string, string][] = MODES.some(([v]) => v === payment.mode) ? MODES : [...MODES, [payment.mode, modeLabel(payment.mode)]];

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const amount = Math.round(Number(form.amount) * 100) / 100;
    if (!(amount > 0)) return setErr("Enter an amount greater than 0.");
    setSaving(true);
    try {
      await mutate("PATCH", `/api/payments/${payment.id}`, { ...form, amount, notes: form.notes || null }, MONEY_KEYS);
      toast("Payment corrected");
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet open onClose={onClose} title="Correct Payment" subtitle={`${payment.customer.name}${payment.jobNo ? ` • ${jobNoLabel(payment.jobNo)}` : ""}`}>
      <form onSubmit={save} className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={labelCls}>New Amount (₹) *</label>
            <input type="number" min="0.01" step="0.01" required value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} className={inputCls} />
          </div>
          <div>
            <label className={labelCls}>New Date *</label>
            <input type="date" required max={localToday()} value={form.paymentDate} onChange={(e) => setForm({ ...form, paymentDate: e.target.value })} className={inputCls} />
          </div>
        </div>
        <div>
          <label className={labelCls}>Method *</label>
          <select value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })} className={inputCls}>
            {modes.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelCls}>Remarks</label>
          <input value={form.notes} maxLength={500} onChange={(e) => setForm({ ...form, notes: e.target.value })} className={inputCls} />
        </div>
        <ErrorBox text={err} />
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={saving}>
            Apply Correction
          </Button>
        </div>
      </form>
    </Sheet>
  );
}
