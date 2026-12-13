"use client";

import React, { useState } from "react";
import { AlertTriangle, ClipboardList, CreditCard, FileDown, FileText, IndianRupee, Loader2, Pencil, Plus, RotateCcw, Trash2, Wallet } from "lucide-react";
import { Pagination } from "@/components/ui/Pagination";
import {
  Button,
  Card,
  Chips,
  CustomerPicker,
  Empty,
  ErrorBox,
  ExportButton,
  Fab,
  grid,
  inputCls,
  labelCls,
  PageHeader,
  PayStatusBadge,
  SearchInput,
  Sheet,
  Skeleton,
  Stat,
  useToast,
} from "@/components/ui/kit";
import { confirmDialog } from "@/components/ui/dialog";
import { useNav } from "@/components/user-context";
import { RecordPaymentSheet, useJobInvoice } from "./job-shared";
import { MONEY_KEYS, mutate, qs, useApi, useDebounced, usePage } from "@/lib/client";
import { formatDay, formatDayShort, localToday } from "@/lib/dates";
import { billNoLabel, jobNoLabel, fmtMoney, fmtMoneyShort, toPaise } from "@/lib/money";
import { downloadBillPdf, type BillPdfData } from "@/lib/pdf-invoice";

interface MasterItem {
  id: string;
  category: "SHEET" | "COVER_PAGE" | "SPECIAL_SHEET";
  name: string;
}

export interface EntryRow {
  id: string;
  entryDate: string;
  customerId: string;
  sheetId: string | null;
  sheetName: string | null;
  sheetPages: number;
  sheetRate: number;
  sheetAmount: number;
  coverPageId: string | null;
  coverPageName: string | null;
  coverPageQty: number;
  coverPageRate: number;
  coverPageAmount: number;
  specialSheetId: string | null;
  specialSheetName: string | null;
  specialSheetQty: number;
  specialSheetRate: number;
  specialSheetAmount: number;
  totalAmount: number;
  notes: string | null;
  jobNo: string;
  advance: number;
  billId: string | null;
  customer: { id: string; name: string };
  bill: { id: string; billNo: number } | null;
  createdBy: { name: string } | null;
}

interface EntriesResponse {
  items: (EntryRow & { paid: number; pending: number; status: "PAID" | "PARTIAL" | "PENDING" })[];
  summary: { count: number; totalAmount: number; sheetPages: number; coverPageQty: number; specialSheetQty: number };
  total: number;
  capped?: boolean;
  totalPages: number;
}
type JobItem = EntriesResponse["items"][number];

function monthStart() {
  return `${localToday().slice(0, 8)}01`;
}

export function DataEntryTab() {
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(localToday);
  const [customerId, setCustomerId] = useState("");
  const [status, setStatus] = useState("");
  const [billed, setBilled] = useState("");
  const [search, setSearch] = useState("");
  const [pageSize, setPageSize] = useState(50);
  const debounced = useDebounced(search, 300);
  const [page, setPage] = usePage([from, to, customerId, status, billed, debounced, pageSize].join("|"));

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<EntryRow | null>(null);
  const [lastSaved, setLastSaved] = useState<{ customerId: string; entryDate: string } | null>(null);
  const [payJob, setPayJob] = useState<JobItem | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [billingSelected, setBillingSelected] = useState(false);
  const invoice = useJobInvoice();
  const nav = useNav();
  const toast = useToast();

  const url = `/api/entries?${qs({ page, pageSize, from, to, customerId, status, billed, search: debounced })}`;
  const { data, error, loading, refreshing, reload } = useApi<EntriesResponse>(url);
  const items = data?.items ?? [];
  const pageTotals = items.reduce(
    (t, e) => ({ total: t.total + toPaise(e.totalAmount), paid: t.paid + toPaise(e.paid), pending: t.pending + toPaise(e.pending) }),
    { total: 0, paid: 0, pending: 0 }
  );
  const filtered = !!(customerId || status || billed || search || from || to);

  function clearFilters() {
    setFrom("");
    setTo("");
    setCustomerId("");
    setStatus("");
    setBilled("");
    setSearch("");
    setSelectedIds([]);
  }

  const selectedJobs = items.filter((e) => selectedIds.includes(e.id));
  const selectedCustomerId = selectedJobs[0]?.customerId ?? "";
  const selectedTotal = selectedJobs.reduce((sum, e) => sum + e.totalAmount, 0);

  function toggleSelect(job: JobItem) {
    if (job.billId) return;
    setSelectedIds((prev) =>
      prev.includes(job.id)
        ? prev.filter((id) => id !== job.id)
        : !selectedCustomerId || selectedCustomerId === job.customerId
          ? [...prev, job.id]
          : prev
    );
  }

  async function billSelectedJobs() {
    if (selectedJobs.length === 0 || !selectedCustomerId) return;
    setBillingSelected(true);
    try {
      const created = await mutate<{ item?: { id: string }; id?: string }>(
        "POST",
        "/api/bills",
        { customerId: selectedCustomerId, entryIds: selectedJobs.map((j) => j.id) },
        MONEY_KEYS
      );
      const billId = created?.item?.id ?? created?.id;
      if (billId) {
        const bRes = await fetch(`/api/bills/${billId}`);
        const bJson = await bRes.json();
        if (bRes.ok && bJson.item) {
          await downloadBillPdf(bJson.item as BillPdfData);
        }
      }
      toast(`Invoice created for ${selectedJobs.length} job(s)`);
      setSelectedIds([]);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to create combined bill", "error");
    } finally {
      setBillingSelected(false);
    }
  }
  function openCreate() {
    setEditing(null);
    setFormOpen(true);
  }
  function openEdit(e: EntryRow) {
    if (e.billId) {
      toast(`Locked in invoice ${billNoLabel(e.bill?.billNo ?? 0)}. Cancel the invoice to change it.`, "error");
      return;
    }
    setEditing(e);
    setFormOpen(true);
  }
  async function remove(e: EntryRow) {
    const adv = e.advance > 0 ? `\n\nThe ${fmtMoney(e.advance)} paid for this job is NOT deleted — it stays in the customer's account as a general payment.` : "";
    if (!(await confirmDialog({ title: `Delete ${jobNoLabel(e.jobNo)}?`, message: `${e.customer.name} · ${fmtMoney(e.totalAmount)}${adv}`, confirmLabel: "Delete", danger: true }))) return;
    try {
      await mutate("DELETE", `/api/entries/${e.id}`, undefined, MONEY_KEYS);
      toast(`${jobNoLabel(e.jobNo)} deleted`);
    } catch (err) {
      toast((err as Error).message, "error");
    }
  }
  const openCustomer = (id: string) => nav({ tab: "balance", customerId: id });

  const s = data?.summary;

  return (
    <div className="space-y-4 pb-20 sm:pb-0">
      <PageHeader
        title="Data Entry"
        subtitle="One job = one album. Enter the job, take advance, collect payment and print the invoice."
        action={
          <div className="hidden sm:block">
          <Button onClick={openCreate}>
              <Plus className="w-4 h-4" /> New job
            </Button>
          </div>
        }
      />

      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <Stat label="Jobs" value={s?.count ?? "–"} hint={s ? `${s.sheetPages.toLocaleString("en-IN")} pages` : ""} icon={<ClipboardList className="w-5 h-5" />} tone="indigo" />
        <Stat label="Total amount" value={s ? fmtMoneyShort(s.totalAmount) : "–"} hint={from || to ? rangeText(from, to) : "All dates"} icon={<IndianRupee className="w-5 h-5" />} tone="slate" />
        <Stat
          label="Pending (this page)"
          value={data ? fmtMoneyShort(pageTotals.pending / 100) : "–"}
          hint={data ? `paid ${fmtMoneyShort(pageTotals.paid / 100)}` : ""}
          icon={<Wallet className="w-5 h-5" />}
          tone="amber"
        />
      </div>

      <ErrorBox text={error} onRetry={reload} />

      <Card className="overflow-clip">
        {/* Toolbar */}
        <div className="px-3 py-2 border-b border-slate-200 bg-slate-50/70 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-full sm:w-52">
              <SearchInput value={search} onChange={setSearch} placeholder="Search job, customer, album…" />
            </div>
            <div className="w-full sm:w-48">
              <CustomerPicker value={customerId} onChange={setCustomerId} allowAll />
            </div>
            <select value={status} onChange={(e) => setStatus(e.target.value)} className={`${inputCls} !w-[calc(50%-0.25rem)] sm:!w-32`} aria-label="Payment status">
              <option value="">All status</option>
              <option value="PENDING">Pending</option>
              <option value="PARTIAL">Part paid</option>
              <option value="PAID">Paid</option>
            </select>
            <select value={billed} onChange={(e) => setBilled(e.target.value)} className={`${inputCls} !w-[calc(50%-0.25rem)] sm:!w-32`} aria-label="Invoice">
              <option value="">All jobs</option>
              <option value="unbilled">Not invoiced</option>
              <option value="billed">Invoiced</option>
            </select>
            <label className="flex items-center gap-1.5 text-xs text-slate-500 w-full sm:w-auto">
              <span className="w-8 sm:w-auto">From</span>
              <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className={`${inputCls} flex-1 sm:flex-none sm:!w-36`} />
            </label>
            <label className="flex items-center gap-1.5 text-xs text-slate-500 w-full sm:w-auto">
              <span className="w-8 sm:w-auto">To</span>
              <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className={`${inputCls} flex-1 sm:flex-none sm:!w-36`} />
            </label>
            <div className="flex items-center gap-2 sm:ml-auto">
              {selectedJobs.length > 0 && (
                <Button size="sm" variant="primary" loading={billingSelected} onClick={billSelectedJobs}>
                  <FileDown className="w-3.5 h-3.5" />
                  Bill Selected ({selectedJobs.length}) · {fmtMoneyShort(selectedTotal)}
                </Button>
              )}
              {filtered && (
                <Button size="sm" variant="ghost" onClick={clearFilters}>
                  <RotateCcw className="w-3.5 h-3.5" /> Clear Filters
                </Button>
              )}
              <ExportButton size="sm" table="entries" params={{ from, to, customerId, search: debounced }} />
            </div>
          </div>
          {refreshing && !loading && <div className="text-[11px] text-blue-600">updating…</div>}
        </div>

        {loading ? (
          <Skeleton rows={5} />
        ) : items.length === 0 ? (
          <Empty
            icon={<ClipboardList className="w-6 h-6" />}
            title="No jobs"
            hint={filtered ? "Nothing matches these filters." : "No jobs entered yet."}
            action={
              <Button onClick={openCreate}>
                <Plus className="w-4 h-4" /> New job
              </Button>
            }
          />
        ) : (
          <>
            {/* Phone: one card per job */}
            <div className="sm:hidden divide-y divide-slate-200">
              {items.map((e) => (
                <div key={e.id} className="px-3 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <button type="button" onClick={() => openEdit(e)} className="min-w-0 text-left cursor-pointer">
                      <div className="font-semibold text-slate-900 truncate">
                        <span className="text-blue-700 mr-1.5">{jobNoLabel(e.jobNo)}</span>
                        {e.customer.name}
                      </div>
                      <div className="text-xs text-slate-500">
                        {formatDayShort(e.entryDate)}
                        {e.notes && ` · ${e.notes}`}
                      </div>
                      <div className="text-xs text-slate-500 mt-0.5 space-y-0.5">
                        {describe(e).map((d) => (
                          <div key={d}>{d}</div>
                        ))}
                      </div>
                    </button>
                    <div className="text-right shrink-0">
                      <div className="font-bold tabular-nums text-slate-900">{fmtMoney(e.totalAmount)}</div>
                      {e.paid > 0 && <div className="text-[11px] text-emerald-700 tabular-nums">paid {fmtMoney(e.paid)}</div>}
                      {e.pending > 0 && <div className="text-[11px] text-amber-700 font-semibold tabular-nums">due {fmtMoney(e.pending)}</div>}
                      <div className="mt-1">
                        <PayStatusBadge status={e.status} />
                      </div>
                    </div>
                  </div>
                  <div className="mt-2 flex gap-2">
                    {e.pending > 0 && (
                      <Button size="sm" variant="success" className="flex-1" onClick={() => setPayJob(e)}>
                        <IndianRupee className="w-3.5 h-3.5" /> Pay
                      </Button>
                    )}
                    <Button size="sm" variant="secondary" className="flex-1" loading={invoice.busy === e.id} onClick={() => invoice.run(e)}>
                      <FileText className="w-3.5 h-3.5" /> {e.bill ? billNoLabel(e.bill.billNo) : "Invoice"}
                    </Button>
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop: Excel-style table (same style as the reference design) */}
            <div className="hidden sm:block relative max-h-[62vh] overflow-auto">
              <table className={`${grid.table} text-left`}>
                <thead className="sticky top-0 z-10 shadow-[inset_0_-1px_0_#1d4ed8]">
                  <tr>
                    <th className={`${grid.th} w-8 text-center`}>✓</th>
                    <th className={`${grid.th} w-10 text-center`}>S.No</th>
                    <th className={grid.th}>Job No</th>
                    <th className={grid.th}>Customer Name</th>
                    <th className={grid.th}>Album Name</th>
                    <th className={grid.th}>Entry Date</th>
                    <th className={grid.th}>Work / Items</th>
                    <th className={`${grid.th} text-right`}>Pages × Rate</th>
                    <th className={`${grid.th} text-right`}>Total</th>
                    <th className={`${grid.th} text-right`}>Paid</th>
                    <th className={`${grid.th} text-right`}>Pending</th>
                    <th className={grid.th}>Status &amp; Pay</th>
                  </tr>
                </thead>
                <tbody className="bg-white">
                  {items.map((e, i) => {
                    const addOns = [
                      e.coverPageQty > 0 ? `${e.coverPageName} × ${e.coverPageQty}` : "",
                      e.specialSheetQty > 0 ? `${e.specialSheetName} × ${e.specialSheetQty}` : "",
                    ].filter(Boolean);
                    return (
                      <tr key={e.id} className="hover:bg-blue-50/40">
                        <td className={`${grid.td} text-center`}>
                          {!e.billId ? (
                            <input
                              type="checkbox"
                              checked={selectedIds.includes(e.id)}
                              disabled={!!selectedCustomerId && selectedCustomerId !== e.customerId}
                              onChange={() => toggleSelect(e)}
                              title={
                                selectedCustomerId && selectedCustomerId !== e.customerId
                                  ? "Select jobs from the same customer"
                                  : "Select job for combined invoice"
                              }
                              className="rounded border-slate-300 cursor-pointer disabled:opacity-40"
                            />
                          ) : (
                            <span className="text-[10px] text-slate-400">–</span>
                          )}
                        </td>
                        <td className={`${grid.td} text-center text-slate-500 tabular-nums whitespace-nowrap`}>{(page - 1) * pageSize + i + 1}</td>
                        <td className={`${grid.td} whitespace-nowrap`}>
                          <span className="font-mono text-[11px] font-semibold text-slate-700">{jobNoLabel(e.jobNo)}</span>
                        </td>
                        <td className={`${grid.td} whitespace-nowrap`}>
                          <button type="button" onClick={() => openCustomer(e.customerId)} className="font-semibold text-blue-600 hover:underline cursor-pointer text-left">
                            {e.customer.name}
                          </button>
                        </td>
                        <td className={`${grid.td} whitespace-nowrap`}>
                          <span className="font-medium text-slate-700 block max-w-[150px] truncate" title={e.notes ?? ""}>{e.notes || "-"}</span>
                        </td>
                        <td className={`${grid.td} whitespace-nowrap`}>
                          <div>{formatDay(e.entryDate)}</div>
                          {e.createdBy && <div className="text-[10px] text-slate-400">by {e.createdBy.name}</div>}
                        </td>
                        <td className={`${grid.td} whitespace-nowrap`}>
                          <span className="font-medium text-slate-800">{e.sheetPages > 0 ? e.sheetName : addOns.length ? "" : "-"}</span>
                          {addOns.length > 0 && <div className="text-[10px] text-blue-600">+ {addOns.join(", ")}</div>}
                        </td>
                        <td className={`${grid.td} text-right tabular-nums whitespace-nowrap`}>
                          {e.sheetPages > 0 ? (
                            <>
                              {e.sheetPages} × <span className="font-medium">{fmtMoneyShort(e.sheetRate)}</span>
                            </>
                          ) : (
                            "-"
                          )}
                        </td>
                        <td className={`${grid.td} text-right tabular-nums whitespace-nowrap`}>
                          <span className="font-bold text-slate-900">{fmtMoney(e.totalAmount)}</span>
                        </td>
                        <td className={`${grid.td} text-right tabular-nums whitespace-nowrap`}>
                          <span className="font-medium text-emerald-700">{fmtMoney(e.paid)}</span>
                        </td>
                        <td className={`${grid.td} text-right tabular-nums whitespace-nowrap`}>
                          <span className="font-semibold text-amber-700">{fmtMoney(e.pending)}</span>
                        </td>
                        <td className={`${grid.td} whitespace-nowrap`}>
                          <div className="flex items-center gap-1.5">
                            <PayStatusBadge status={e.status} />
                            {!e.billId && <RowBtn onClick={() => openEdit(e)} icon={<Pencil className="h-3 w-3 text-slate-700" />} label="Edit" />}
                            {e.pending > 0 && <RowBtn onClick={() => setPayJob(e)} icon={<CreditCard className="h-3 w-3 text-blue-600" />} label="Pay" />}
                            <RowBtn onClick={() => invoice.run(e)} busy={invoice.busy === e.id} icon={<FileDown className="h-3 w-3 text-slate-700" />} label={e.bill ? billNoLabel(e.bill.billNo) : "Invoice"} />
                            {!e.billId && <RowBtn onClick={() => remove(e)} icon={<Trash2 className="h-3 w-3 text-red-600" />} label="Delete" />}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot className="bg-slate-100 font-bold text-slate-900">
                  <tr>
                    <td colSpan={8} className={grid.foot}>
                      Page total · {items.length} job{items.length === 1 ? "" : "s"}
                    </td>
                    <td className={`${grid.foot} text-right tabular-nums`}>{fmtMoney(pageTotals.total / 100)}</td>
                    <td className={`${grid.foot} text-right tabular-nums text-emerald-700`}>{fmtMoney(pageTotals.paid / 100)}</td>
                    <td className={`${grid.foot} text-right tabular-nums text-amber-700`}>{fmtMoney(pageTotals.pending / 100)}</td>
                    <td className={grid.foot} />
                  </tr>
                </tfoot>
              </table>
            </div>
          </>
        )}
        {data?.capped && (
          <div className="px-3 py-2 text-xs bg-amber-50 border-t border-amber-200 text-amber-800">
            Showing the newest 5,000 jobs only for this Paid / Pending filter. Narrow the dates or pick a customer to see older jobs.
          </div>
        )}
        {data && (
          <Pagination page={page} totalPages={data.totalPages} total={data.total} pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize} />
        )}
      </Card>

      <Fab onClick={openCreate} label="Job" icon={<Plus className="w-5 h-5" />} />

      <EntryForm
        open={formOpen}
        editing={editing}
        defaultCustomerId={customerId}
        lastSaved={lastSaved}
        onSaved={setLastSaved}
        onClose={() => setFormOpen(false)}
        onDelete={editing ? () => { setFormOpen(false); remove(editing); } : undefined}
      />
      <RecordPaymentSheet open={!!payJob} job={payJob} onClose={() => setPayJob(null)} />
    </div>
  );
}

function rangeText(from: string, to: string) {
  if (from && to) return `${formatDayShort(from)} – ${formatDayShort(to)}`;
  if (from) return `from ${formatDayShort(from)}`;
  return `up to ${formatDayShort(to)}`;
}

function RowBtn({ onClick, icon, label, busy }: { onClick: () => void; icon: React.ReactNode; label: string; busy?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      title={label}
      className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md border border-slate-300 bg-white text-xs font-medium text-slate-700 shadow-sm hover:bg-slate-50 cursor-pointer disabled:opacity-50"
    >
      {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : icon}
      {label}
    </button>
  );
}

function describe(e: EntryRow) {
  const out: string[] = [];
  if (e.sheetPages > 0) out.push(`${e.sheetName} · ${e.sheetPages} pg × ${fmtMoneyShort(e.sheetRate)}`);
  if (e.coverPageQty > 0) out.push(`${e.coverPageName} · ${e.coverPageQty} × ${fmtMoneyShort(e.coverPageRate)}`);
  if (e.specialSheetQty > 0) out.push(`${e.specialSheetName} · ${e.specialSheetQty} × ${fmtMoneyShort(e.specialSheetRate)}`);
  return out;
}

/* ================================================================ form */

const SLOTS = [
  { key: "sheet", category: "SHEET", idField: "sheetId", qtyField: "sheetPages", label: "Sheet", unit: "pages", per: "page" },
  { key: "coverPage", category: "COVER_PAGE", idField: "coverPageId", qtyField: "coverPageQty", label: "Cover page", unit: "qty", per: "pc" },
  { key: "specialSheet", category: "SPECIAL_SHEET", idField: "specialSheetId", qtyField: "specialSheetQty", label: "Special sheet", unit: "qty", per: "pc" },
] as const;

type FormState = {
  jobNo: string;
  customerId: string;
  entryDate: string;
  sheetId: string;
  sheetPages: string;
  coverPageId: string;
  coverPageQty: string;
  specialSheetId: string;
  specialSheetQty: string;
  notes: string;
  advance: string;
  advMode: string;
  advRef: string;
};

const ADV_MODES: [string, string][] = [
  ["CASH", "Cash"],
  ["PHONEPE", "PhonePe"],
  ["GPAY", "GPay"],
  ["BANK_TRANSFER", "Bank"],
  ["CHEQUE", "Cheque"],
  ["OTHER", "Other"],
];

function emptyForm(customerId = "", entryDate = localToday()): FormState {
  return {
    jobNo: "",
    customerId,
    entryDate,
    sheetId: "",
    sheetPages: "",
    coverPageId: "",
    coverPageQty: "",
    specialSheetId: "",
    specialSheetQty: "",
    notes: "",
    advance: "",
    advMode: "CASH",
    advRef: "",
  };
}

function EntryForm(props: {
  open: boolean;
  editing: EntryRow | null;
  defaultCustomerId: string;
  lastSaved: { customerId: string; entryDate: string } | null;
  onSaved: (v: { customerId: string; entryDate: string }) => void;
  onClose: () => void;
  onDelete?: () => void;
}) {
  if (!props.open) return null;
  return <EntryFormBody key={props.editing?.id ?? "new"} {...props} />;
}

function EntryFormBody({
  open,
  editing,
  defaultCustomerId,
  lastSaved,
  onSaved,
  onClose,
  onDelete,
}: {
  open: boolean;
  editing: EntryRow | null;
  defaultCustomerId: string;
  lastSaved: { customerId: string; entryDate: string } | null;
  onSaved: (v: { customerId: string; entryDate: string }) => void;
  onClose: () => void;
  onDelete?: () => void;
}) {
  const toast = useToast();
  const [form, setForm] = useState<FormState>(() =>
    editing
      ? {
          jobNo: editing.jobNo,
          customerId: editing.customerId,
          entryDate: editing.entryDate,
          sheetId: editing.sheetId ?? "",
          sheetPages: editing.sheetPages ? String(editing.sheetPages) : "",
          coverPageId: editing.coverPageId ?? "",
          coverPageQty: editing.coverPageQty ? String(editing.coverPageQty) : "",
          specialSheetId: editing.specialSheetId ?? "",
          specialSheetQty: editing.specialSheetQty ? String(editing.specialSheetQty) : "",
          notes: editing.notes ?? "",
          advance: "",
          advMode: "CASH",
          advRef: "",
        }
      : emptyForm(lastSaved?.customerId || defaultCustomerId, lastSaved?.entryDate || localToday())
  );
  const [reprice, setReprice] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  const { data: mastersData } = useApi<{ items: MasterItem[] }>(open ? "/api/masters?all=true" : null);
  const masters = mastersData?.items ?? [];
  const { data: ratesRaw, current: ratesCurrent } = useApi<{ rates: Record<string, { rate: number; effectiveFrom: string }> }>(
    open && form.customerId && form.entryDate
      ? `/api/rates/resolve?${qs({ customerId: form.customerId, date: form.entryDate })}`
      : null
  );

  const ratesData = ratesCurrent ? ratesRaw : undefined;
  const ratesLoading = !!form.customerId && !ratesCurrent;
  const sameContext = !!editing && editing.customerId === form.customerId && editing.entryDate === form.entryDate;

  const calc = SLOTS.map((slot) => {
    const id = form[slot.idField];
    const qty = Math.max(0, Number.parseInt(form[slot.qtyField], 10) || 0);
    const resolved = id ? ratesData?.rates[id] : undefined;
    const savedRate = editing ? (editing[`${slot.key}Rate` as keyof EntryRow] as number) : undefined;
    const keepSaved = sameContext && !!editing && editing[slot.idField] === id && !!id && !reprice;
    const rate = !id ? 0 : keepSaved ? savedRate! : resolved?.rate;
    const amountPaise = rate !== undefined ? qty * toPaise(rate) : 0;
    const differs = keepSaved && resolved !== undefined && resolved.rate !== savedRate;
    return { slot, id, qty, rate, resolved, keepSaved, savedRate, differs, amountPaise, missing: !!id && rate === undefined && !ratesLoading };
  });
  const totalPaise = calc.reduce((s, c) => s + c.amountPaise, 0);
  const anyDiffers = calc.some((c) => c.differs);
  const missing = calc.filter((c) => c.missing);
  const noQty = calc.filter((c) => c.id && c.qty <= 0);
  const nothing = calc.every((c) => !c.id);
  const advAmt = Math.round((Number(form.advance) || 0) * 100);
  const duePaise = totalPaise - advAmt - (editing ? toPaise(editing.advance) : 0);

  function itemOptions(category: string, currentId: string, currentName: string | null) {
    const list = masters.filter((m) => m.category === category);
    if (currentId && !list.some((m) => m.id === currentId)) {
      list.push({ id: currentId, category: category as MasterItem["category"], name: `${currentName ?? "Item"} (inactive)` });
    }
    return list;
  }

  async function save(addAnother: boolean) {
    setErr("");
    if (!form.customerId) return setErr("Select a customer.");
    if (!form.jobNo.trim()) return setErr("Enter the job number.");
    if (nothing) return setErr("Select at least one item.");
    if (noQty.length) return setErr(`Enter ${noQty[0].slot.unit} for ${noQty[0].slot.label.toLowerCase()}.`);
    if (advAmt < 0 || (form.advance !== "" && !(advAmt > 0))) return setErr("Advance must be more than 0, or leave it empty.");
    if (missing.length) return setErr(`No rate set for ${missing[0].slot.label.toLowerCase()} on this date. Add it in Customers & Rates.`);
    setSaving(true);
    try {
      const payload = {
        jobNo: form.jobNo.trim(),
        entryDate: form.entryDate,
        customerId: form.customerId,
        sheetId: form.sheetId || null,
        sheetPages: form.sheetId ? Number.parseInt(form.sheetPages, 10) || 0 : 0,
        coverPageId: form.coverPageId || null,
        coverPageQty: form.coverPageId ? Number.parseInt(form.coverPageQty, 10) || 0 : 0,
        specialSheetId: form.specialSheetId || null,
        specialSheetQty: form.specialSheetId ? Number.parseInt(form.specialSheetQty, 10) || 0 : 0,
        notes: form.notes || null,
        ...(editing ? { reprice } : {}),
        ...(!editing && advAmt > 0
          ? { advance: { amount: advAmt / 100, mode: form.advMode, reference: form.advRef || null } }
          : {}),
      };
      const res = await mutate<{ item: EntryRow }>(
        editing ? "PATCH" : "POST",
        editing ? `/api/entries/${editing.id}` : "/api/entries",
        payload,
        MONEY_KEYS
      );
      toast(`${editing ? "Updated" : "Saved"} ${jobNoLabel(res.item.jobNo)} · ${res.item.customer.name} · ${fmtMoney(res.item.totalAmount)}${advAmt > 0 && !editing ? ` · advance ${fmtMoney(advAmt / 100)}` : ""}`);
      onSaved({ customerId: form.customerId, entryDate: form.entryDate });
      if (addAnother && !editing) {
        setForm(emptyForm(form.customerId, form.entryDate));
      } else {
        onClose();
      }
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      size="lg"
      title={editing ? "Edit job" : "New job (album)"}
      subtitle={editing ? `${jobNoLabel(editing.jobNo)} · ${editing.customer.name} · ${formatDay(editing.entryDate)}` : "Amount is calculated from the customer's rate on this date"}
      footer={
        <div className="space-y-2">
          <div className="rounded-lg bg-[#0a1628] text-white px-4 py-3 flex items-center justify-between gap-3">
            <div>
              <div className="text-[11px] text-slate-400">Grand Total</div>
              <div className="text-xl font-bold tabular-nums">{fmtMoney(totalPaise / 100)}</div>
            </div>
            <div className="text-right">
              <div className="text-[11px] text-slate-400">
                {advAmt > 0 || (editing?.advance ?? 0) > 0 ? `Advance ${fmtMoney(advAmt / 100 + (editing?.advance ?? 0))} · ` : ""}
                {duePaise >= 0 ? "Pending Balance" : "Extra advance"}
              </div>
              <div className={`text-xl font-bold tabular-nums ${duePaise > 0 ? "text-amber-300" : "text-emerald-300"}`}>
                {fmtMoney(Math.abs(duePaise) / 100)}
              </div>
            </div>
          </div>
          <div className="flex gap-2">
            {editing && onDelete && (
              <Button variant="secondary" className="!text-rose-600" onClick={onDelete} aria-label="Delete entry">
                <Trash2 className="w-4 h-4" />
              </Button>
            )}
            {!editing && (
              <Button variant="secondary" className="flex-1" loading={saving} onClick={() => save(true)}>
                Save & add another
              </Button>
            )}
            <Button className="flex-1" loading={saving} onClick={() => save(false)} disabled={missing.length > 0}>
              {editing ? "Save changes" : "Save"}
            </Button>
          </div>
        </div>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save(false);
        }}
      >
        <div className="grid grid-cols-1 sm:grid-cols-[8rem_1fr_10rem] gap-3">
          <div>
            <label className={labelCls}>Job No *</label>
            <input
              type="text"
              required
              autoFocus={!editing}
              maxLength={40}
              value={form.jobNo}
              onChange={(e) => setForm({ ...form, jobNo: e.target.value })}
              className={`${inputCls} font-semibold`}
              placeholder="e.g. 125"
            />
          </div>
          <div>
            <label className={labelCls}>Customer</label>
            <CustomerPicker value={form.customerId} onChange={(id) => setForm({ ...form, customerId: id })} />
          </div>
          <div>
            <label className={labelCls}>Date</label>
            <input
              type="date"
              required
              value={form.entryDate}
              max={localToday()}
              onChange={(e) => setForm({ ...form, entryDate: e.target.value })}
              className={inputCls}
            />
          </div>
        </div>

        {calc.map(({ slot, id, rate, resolved, keepSaved, amountPaise, missing: miss, qty }) => {
          const currentName = editing ? (editing[`${slot.key}Name` as keyof EntryRow] as string | null) : null;
          return (
            <div
              key={slot.key}
              className={`rounded-lg border p-3 space-y-2 ${id ? "border-blue-200 bg-blue-50/40" : "border-slate-200 bg-slate-50/60"}`}
            >
              <div className="flex items-center justify-between text-xs font-semibold">
                <span className="text-slate-700">{slot.label}</span>
                {id && (
                  <span className="text-slate-500 tabular-nums">
                    {miss ? (
                      <span className="text-rose-600">No rate</span>
                    ) : rate !== undefined ? (
                      <>
                        {fmtMoneyShort(rate)}/{slot.per}
                        {qty > 0 && <span className="text-slate-900"> = {fmtMoney(amountPaise / 100)}</span>}
                      </>
                    ) : (
                      "…"
                    )}
                  </span>
                )}
              </div>
              <div className="grid grid-cols-[1fr_6.5rem] gap-2">
                <select
                  value={id}
                  onChange={(e) => setForm({ ...form, [slot.idField]: e.target.value })}
                  className={inputCls}
                >
                  <option value="">— None —</option>
                  {itemOptions(slot.category, id, currentName).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  inputMode="numeric"
                  min="0"
                  step="1"
                  placeholder={slot.unit}
                  disabled={!id}
                  value={form[slot.qtyField]}
                  onChange={(e) => setForm({ ...form, [slot.qtyField]: e.target.value })}
                  className={`${inputCls} text-right tabular-nums`}
                />
              </div>
              {miss && (
                <div className="text-xs text-rose-600 flex items-start gap-1">
                  <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                  No rate set for this customer on {formatDay(form.entryDate)}. Add it in Customers &amp; Rates.
                </div>
              )}
              {id && !miss && keepSaved && (
                <div className="text-[11px] text-slate-500">Saved rate kept (rates changed later do not alter this entry).</div>
              )}
              {id && !miss && !keepSaved && resolved && resolved.effectiveFrom !== "2000-01-01" && (
                <div className="text-[11px] text-slate-500">Rate effective from {formatDay(resolved.effectiveFrom)}.</div>
              )}
            </div>
          );
        })}

        {editing && anyDiffers && (
          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-900 cursor-pointer">
            <input type="checkbox" className="mt-0.5 w-4 h-4" checked={reprice} onChange={(e) => setReprice(e.target.checked)} />
            <span>
              The customer&apos;s rate for {formatDay(form.entryDate)} is different from the rate saved on this entry.
              <b> Tick to re-price</b> with the current rate list. Leave unticked to keep the saved amount.
            </span>
          </label>
        )}

        <div>
          <label className={labelCls}>Album / job name (optional)</label>
          <input
            type="text"
            value={form.notes}
            maxLength={500}
            onChange={(e) => setForm({ ...form, notes: e.target.value })}
            className={inputCls}
            placeholder="e.g. Ravi wedding album, 12x36"
          />
        </div>

        {editing ? (
          editing.advance > 0 && (
            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-900">
              Advance / paid for this job: <b>{fmtMoney(editing.advance)}</b>. To change it, use the Payments page.
            </div>
          )
        ) : (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50/40 p-3 space-y-2">
            <div className="text-xs font-semibold text-slate-700">Initial payment / advance (optional)</div>
            <div className="grid grid-cols-[1fr_1fr] gap-2">
              <div className="relative">
                <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-sm">₹</span>
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="0.01"
                  value={form.advance}
                  onChange={(e) => setForm({ ...form, advance: e.target.value })}
                  className={`${inputCls} pl-6 text-right tabular-nums`}
                  placeholder="0"
                  aria-label="Advance amount"
                />
              </div>
              <input
                type="text"
                value={form.advRef}
                maxLength={120}
                onChange={(e) => setForm({ ...form, advRef: e.target.value })}
                className={inputCls}
                placeholder="Reference (optional)"
                disabled={advAmt <= 0}
              />
            </div>
            {advAmt > 0 && (
              <Chips value={form.advMode} onChange={(m) => setForm({ ...form, advMode: m })} options={ADV_MODES.map(([value, label]) => ({ value, label }))} />
            )}
          </div>
        )}

        <ErrorBox text={err} />
        <button type="submit" className="hidden" />
      </form>
    </Sheet>
  );
}
