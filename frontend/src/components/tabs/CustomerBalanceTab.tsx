"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ClipboardList,
  Ban,
  Download,
  FileText,
  IndianRupee,
  MessageCircle,
  Phone,
  Plus,
  ReceiptIndianRupee,
  Share2,
  Wallet,
} from "lucide-react";
import { Pagination } from "@/components/ui/Pagination";
import {
  Badge,
  Button,
  Card,
  Chips,
  DateRange,
  DateRangeBar,
  Empty,
  ErrorBox,
  catHead,
  ExportButton,
  grid,
  inputCls,
  labelCls,
  PageHeader,
  PayStatusBadge,
  rangeFor,
  rangeLabel,
  SearchInput,
  Sheet,
  Skeleton,
  Stat,
  useBackLayer,
  useToast,
} from "@/components/ui/kit";
import { promptDialog } from "@/components/ui/dialog";
import { useIsAdmin, useTabVisible } from "@/components/user-context";
import { MONEY_KEYS, mutate, qs, useApi, useDebounced, usePage } from "@/lib/client";
import { formatDay, localToday } from "@/lib/dates";
import { amountInWords, billNoLabel, fmtMoney, fmtMoneyShort, jobNoLabel } from "@/lib/money";
import { JobPayRow, RecordPaymentSheet, useJobInvoice } from "./job-shared";
import { PaymentsTable } from "./PaymentsTab";
import {
  BillPdfData,
  downloadBillPdf,
  downloadStatementPdf,
  sharePdf,
  StatementPdfData,
} from "@/lib/pdf-invoice";

/* ------------------------------------------------------------------ types */

interface CustomerRow {
  id: string;
  name: string;
  phone: string | null;
  isActive: boolean;
  totalPages: number;
  totalBilled: number;
  totalPaid: number;
  balance: number;
  unbilledAmount: number;
  entryCount: number;
  lastEntry: string | null;
  lastPayment: string | null;
}
interface ListResponse {
  items: CustomerRow[];
  summary: { outstanding: number; advance: number; unbilled: number; pendingCount: number };
  total: number;
  totalPages: number;
}
interface CustomerDetail {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  gstNumber: string | null;
  isActive: boolean;
  totalBilled: number;
  totalPaid: number;
  balance: number;
  totalPages: number;
  unbilledAmount: number;
  unbilledCount: number;
  billCount: number;
}
interface BillRow {
  id: string;
  billNo: number;
  billDate: string;
  fromDate: string;
  toDate: string;
  totalAmount: number;
  totalPages: number;
  entryCount: number;
  status: "ACTIVE" | "CANCELLED";
  payStatus: string;
  paid: number;
  due: number;
  jobAdvance: number;
  cancelReason: string | null;
}
type BillDetail = BillRow & BillPdfData & { jobAdvance: number } & { createdByName: string | null; customerUnbilled: number; customer: BillPdfData["customer"] & { id: string } };

function BalanceText({ value, className = "" }: { value: number; className?: string }) {
  if (value > 0) return <span className={`text-rose-600 ${className}`}>{fmtMoney(value)}</span>;
  if (value < 0) return <span className={`text-emerald-600 ${className}`}>{fmtMoney(-value)} adv</span>;
  return <span className={`text-slate-500 ${className}`}>Settled</span>;
}

function waLink(phone: string | null | undefined, text: string) {
  const digits = (phone ?? "").replace(/\D/g, "");
  const num = digits.length === 10 ? `91${digits}` : digits;
  return `https://wa.me/${num}?text=${encodeURIComponent(text)}`;
}

/* =================================================================== tab */

export function CustomerBalanceTab({ openCustomerId }: { openCustomerId?: string | null }) {
  // The shell remounts this tab (new key) when it navigates to a customer.
  const [selected, setSelected] = useState<string | null>(openCustomerId ?? null);

  return selected ? (
    <CustomerAccount id={selected} onBack={() => setSelected(null)} />
  ) : (
    <CustomerList onOpen={setSelected} />
  );
}

/* ------------------------------------------------------------ list view */

function CustomerList({ onOpen }: { onOpen: (id: string) => void }) {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"all" | "pending" | "advance" | "settled">("pending");
  const [sort, setSort] = useState<"balance" | "name" | "recent">("balance");
  const debounced = useDebounced(search, 300);
  const [page, setPage] = usePage([debounced, status, sort].join("|"));
  const pageSize = 25;


  const { data, error, loading, reload } = useApi<ListResponse>(
    `/api/customers?${qs({ page, pageSize, search: debounced, status, sort })}`
  );
  const s = data?.summary;

  return (
    <div className="space-y-4">
      <PageHeader
        title="Customer Accounts"
        subtitle="Open a customer to see their jobs, invoices, payments and balance."
        action={<ExportButton table="customers" params={{ search: debounced }} />}
      />

      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <Stat label="To collect" value={s ? fmtMoneyShort(s.outstanding) : "–"} hint={s ? `${s.pendingCount} customer${s.pendingCount === 1 ? "" : "s"}` : ""} tone="red" />
        <Stat label="Advance held" value={s ? fmtMoneyShort(s.advance) : "–"} tone="green" />
        <Stat label="Not yet billed" value={s ? fmtMoneyShort(s.unbilled) : "–"} tone="amber" />
      </div>

      <Card className="p-3 sm:p-4 space-y-3">
        <SearchInput value={search} onChange={setSearch} placeholder="Search customer name or phone…" />
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <Chips
            value={status}
            onChange={setStatus}
            options={[
              { value: "pending", label: "Pending" },
              { value: "advance", label: "Advance" },
              { value: "settled", label: "Settled" },
              { value: "all", label: "All" },
            ]}
          />
          <select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} className={`${inputCls} sm:w-48`}>
            <option value="balance">Highest due first</option>
            <option value="name">Name A–Z</option>
            <option value="recent">Recent activity</option>
          </select>
        </div>
      </Card>

      <ErrorBox text={error} onRetry={reload} />

      <Card className="overflow-hidden">
        {loading ? (
          <Skeleton />
        ) : !data || data.items.length === 0 ? (
          <Empty icon={<ReceiptIndianRupee className="w-6 h-6" />} title="No customers here" hint="Try another filter." />
        ) : (
          <div className={grid.wrap}>
            <table className={grid.table}>
              <thead>
                <tr>
                  <th className={`${grid.th} w-10`}>#</th>
                  <th className={`${grid.th} text-left`}>Customer</th>
                  <th className={`${grid.th} hidden sm:table-cell text-left`}>Phone</th>
                  <th className={`${grid.th} hidden sm:table-cell text-right`}>Total work</th>
                  <th className={`${grid.th} hidden sm:table-cell text-right`}>Paid</th>
                  <th className={`${grid.th} text-right`}>Not billed</th>
                  <th className={`${grid.th} text-right`}>Balance</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((c, i) => (
                  <tr key={c.id} onClick={() => onOpen(c.id)} className={`${grid.row} cursor-pointer`}>
                    <td className={grid.idx}>{(page - 1) * pageSize + i + 1}</td>
                    <td className={`${grid.td} font-semibold`}>
                      {c.name}
                      {!c.isActive && <span className="ml-1.5 text-xs text-slate-400 font-normal">(inactive)</span>}
                    </td>
                    <td className={`${grid.td} hidden sm:table-cell text-slate-600`}>
                      {c.phone || "–"}
                      {c.lastPayment && <div className="text-[11px] text-slate-400">last paid {formatDay(c.lastPayment)}</div>}
                    </td>
                    <td className={`${grid.td} ${grid.num} hidden sm:table-cell`}>{fmtMoney(c.totalBilled)}</td>
                    <td className={`${grid.td} ${grid.num} hidden sm:table-cell`}>{fmtMoney(c.totalPaid)}</td>
                    <td className={`${grid.td} ${grid.num} text-amber-700`}>{c.unbilledAmount > 0 ? fmtMoney(c.unbilledAmount) : "–"}</td>
                    <td className={`${grid.td} ${grid.num}`}>
                      <BalanceText value={c.balance} className="font-bold" />
                    </td>
                  </tr>
                ))}
              </tbody>
              {s && (
                <tfoot>
                  <tr>
                    <td className={grid.foot} colSpan={2}>All customers</td>
                    <td className={`${grid.foot} hidden sm:table-cell`} />
                    <td className={`${grid.foot} hidden sm:table-cell`} />
                    <td className={`${grid.foot} hidden sm:table-cell`} />
                    <td className={`${grid.foot} text-right tabular-nums`}>{fmtMoney(s.unbilled)}</td>
                    <td className={`${grid.foot} text-right tabular-nums`}>{fmtMoney(s.outstanding - s.advance)}</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
        {data && <Pagination page={page} totalPages={data.totalPages} total={data.total} pageSize={pageSize} onPageChange={setPage} />}
      </Card>
    </div>
  );
}

/* --------------------------------------------------------- account view */

function CustomerAccount({ id, onBack }: { id: string; onBack: () => void }) {
  const [tab, setTab] = useState<"bills" | "payments" | "statement">("bills");
  const [payOpen, setPayOpen] = useState(false);
  const [payJob, setPayJob] = useState<JobPayRow | null>(null);
  const [billOpen, setBillOpen] = useState(false);
  const [viewBill, setViewBill] = useState<string | null>(null);
  const { data, error, loading, reload } = useApi<{ item: CustomerDetail }>(`/api/customers/${id}`);
  const { data: jobsData, loading: jobsLoading } = useApi<{ items: JobPayRow[]; total: number }>(
    `/api/entries?${qs({ customerId: id, pageSize: 200 })}`
  );
  const invoice = useJobInvoice();
  const c = data?.item;
  const jobs = jobsData?.items ?? [];
  const jt = jobs.reduce(
    (t, j) => ({ total: t.total + Math.round(j.totalAmount * 100), paid: t.paid + Math.round(j.paid * 100), pending: t.pending + Math.round(j.pending * 100) }),
    { total: 0, paid: 0, pending: 0 }
  );

  useBackLayer(useTabVisible(), onBack); // phone Back returns to the list

  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [id]);

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center gap-3">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <Button variant="secondary" size="sm" onClick={onBack} aria-label="Back">
            <ArrowLeft className="w-4 h-4" /> <span className="hidden sm:inline">Back</span>
          </Button>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-bold text-slate-900 truncate">{c?.name ?? "…"}</h1>
              {c && (c.balance > 0 ? <Badge tone="amber">BALANCE DUE</Badge> : c.balance < 0 ? <Badge tone="green">ADVANCE</Badge> : <Badge tone="green">ALL SETTLED</Badge>)}
            </div>
            {c && (
              <div className="text-xs text-slate-500 flex items-center gap-3">
                {c.phone && (
                  <a href={`tel:${c.phone}`} className="inline-flex items-center gap-1 text-blue-600 font-medium">
                    <Phone className="w-3 h-3" /> {c.phone}
                  </a>
                )}
                {c.gstNumber && <span>GSTIN {c.gstNumber}</span>}
                {c.address && <span className="hidden sm:inline truncate">{c.address}</span>}
              </div>
            )}
          </div>
        </div>
        {c && (
          <div className="grid grid-cols-2 sm:flex gap-2">
            <Button variant="success" onClick={() => setPayOpen(true)}>
              <IndianRupee className="w-4 h-4" /> Receive payment
            </Button>
            <Button onClick={() => setBillOpen(true)} disabled={c.unbilledCount === 0}>
              <Plus className="w-4 h-4" /> Create invoice
            </Button>
            {c.phone && (
              <a
                href={waLink(
                  c.phone,
                  `Hello ${c.name},\nYour account with Sree Maa Digi Press: ${
                    c.balance > 0 ? `balance due ${fmtMoney(c.balance)}` : c.balance < 0 ? `advance ${fmtMoney(-c.balance)}` : "fully settled"
                  }.\nThank you.`
                )}
                target="_blank"
                rel="noreferrer"
                className="col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-1.5 h-11 sm:h-10 px-4 rounded-md text-sm font-semibold bg-white border border-slate-300 text-slate-800 hover:bg-slate-50"
              >
                <MessageCircle className="w-4 h-4 text-emerald-600" /> WhatsApp
              </a>
            )}
          </div>
        )}
      </div>

      <ErrorBox text={error} onRetry={reload} />
      {loading || !c ? (
        <Skeleton rows={3} />
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-3">
            <Stat label="Total jobs (albums)" value={jobsData ? jobsData.total : "–"} hint={`${c.totalPages.toLocaleString("en-IN")} pages`} icon={<ClipboardList className="w-5 h-5" />} tone="indigo" />
            <Stat label="Total amount" value={fmtMoney(c.totalBilled)} hint={c.unbilledCount > 0 ? `${c.unbilledCount} job${c.unbilledCount === 1 ? "" : "s"} not invoiced` : "all invoiced"} icon={<ReceiptIndianRupee className="w-5 h-5" />} tone="slate" />
            <Stat label="Total paid" value={fmtMoney(c.totalPaid)} icon={<Wallet className="w-5 h-5" />} tone="green" />
            <Stat
              label={c.balance < 0 ? "Advance with us" : "Total pending"}
              value={fmtMoney(Math.abs(c.balance))}
              icon={<IndianRupee className="w-5 h-5" />}
              tone={c.balance > 0 ? "amber" : "green"}
            />
          </div>

          {/* Job-wise payment summary */}
          <Card className="overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Job-wise payment summary</h3>
                <p className="text-xs text-slate-500">Each album with what is paid and what is still pending.</p>
              </div>
              <ExportButton size="sm" table="entries" params={{ customerId: id }} />
            </div>
            {jobsLoading ? (
              <Skeleton rows={3} />
            ) : jobs.length === 0 ? (
              <Empty icon={<ClipboardList className="w-6 h-6" />} title="No jobs yet" hint="Add jobs in Data Entry." />
            ) : (
              <div className={grid.wrap}>
                <table className={grid.table}>
                  <thead>
                    <tr>
                      <th className={`${grid.th} w-10`}>#</th>
                      <th className={`${grid.th} text-left`}>Job No</th>
                      <th className={`${grid.th} text-left hidden sm:table-cell`}>Album / Name</th>
                      <th className={`${grid.th} text-left hidden sm:table-cell`}>Date</th>
                      <th className={`${grid.th} text-right ${catHead.money}`}>Total</th>
                      <th className={`${grid.th} text-right hidden sm:table-cell`}>Paid</th>
                      <th className={`${grid.th} text-right`}>Pending</th>
                      <th className={`${grid.th} text-center hidden sm:table-cell`}>Status</th>
                      <th className={`${grid.th} text-center`}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {jobs.map((j, i) => (
                      <tr key={j.id} className={grid.row}>
                        <td className={grid.idx}>{i + 1}</td>
                        <td className={`${grid.td} font-mono text-[11px] font-semibold text-slate-700 whitespace-nowrap`}>
                          {jobNoLabel(j.jobNo)}
                          <div className="sm:hidden text-[11px] font-normal text-slate-500">{formatDay(j.entryDate)}</div>
                        </td>
                        <td className={`${grid.td} hidden sm:table-cell text-slate-700`}>{j.notes || "–"}</td>
                        <td className={`${grid.td} hidden sm:table-cell whitespace-nowrap`}>{formatDay(j.entryDate)}</td>
                        <td className={`${grid.td} ${grid.num} font-semibold`}>{fmtMoney(j.totalAmount)}</td>
                        <td className={`${grid.td} ${grid.num} text-emerald-700 hidden sm:table-cell`}>{j.paid > 0 ? fmtMoney(j.paid) : "–"}</td>
                        <td className={`${grid.td} ${grid.num} !text-amber-700 font-semibold`}>{j.pending > 0 ? fmtMoney(j.pending) : "–"}</td>
                        <td className={`${grid.td} text-center hidden sm:table-cell`}>
                          <PayStatusBadge status={j.status} />
                        </td>
                        <td className={`${grid.td} text-center !p-1 whitespace-nowrap`}>
                          <div className="flex gap-1 justify-center">
                            {j.pending > 0 && (
                              <Button size="sm" variant="success" className="!h-7 !px-2" onClick={() => setPayJob(j)}>
                                Pay
                              </Button>
                            )}
                            <Button size="sm" variant="secondary" className="!h-7 !px-2" loading={invoice.busy === j.id} onClick={() => invoice.run(j)}>
                              <FileText className="w-3.5 h-3.5" /> <span className="hidden sm:inline">{j.bill ? billNoLabel(j.bill.billNo) : "Invoice"}</span>
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td className={grid.foot} colSpan={2}>All jobs total</td>
                      <td className={`${grid.foot} hidden sm:table-cell`} colSpan={2} />
                      <td className={`${grid.foot} text-right tabular-nums`}>{fmtMoney(jt.total / 100)}</td>
                      <td className={`${grid.foot} text-right tabular-nums text-emerald-700 hidden sm:table-cell`}>{fmtMoney(jt.paid / 100)}</td>
                      <td className={`${grid.foot} text-right tabular-nums text-amber-700`}>{fmtMoney(jt.pending / 100)}</td>
                      <td className={`${grid.foot} text-center hidden sm:table-cell`} />
                      <td className={`${grid.foot} text-center`}>
                        {jt.pending > 0 ? <Badge tone="amber">BALANCE DUE</Badge> : <Badge tone="green">ALL SETTLED</Badge>}
                      </td>
                    </tr>
                  </tfoot>
                </table>
                {jobsData && jobsData.total > jobs.length && (
                  <div className="px-4 py-2 text-xs text-slate-500">Showing the latest {jobs.length} of {jobsData.total} jobs. See Data Entry for all.</div>
                )}
                {c.balance < 0 && (
                  <div className="px-4 py-2 text-xs text-emerald-700">Extra advance of {fmtMoney(-c.balance)} is kept and used for the next jobs.</div>
                )}
              </div>
            )}
          </Card>

          <Chips
            value={tab}
            onChange={setTab}
            options={[
              { value: "bills", label: `Invoices${c.billCount ? ` (${c.billCount})` : ""}` },
              { value: "payments", label: "Payment history" },
              { value: "statement", label: "Statement" },
            ]}
          />

          {tab === "bills" && <BillsList customerId={id} onOpen={setViewBill} />}
          {tab === "statement" && <Statement customerId={id} phone={c.phone} />}
          {tab === "payments" && <PaymentsTable customerId={id} />}
        </>
      )}

      {c && (
        <>
          <RecordPaymentSheet open={payOpen} onClose={() => setPayOpen(false)} customerId={c.id} />
          <RecordPaymentSheet open={!!payJob} onClose={() => setPayJob(null)} job={payJob} />
          <CreateBillSheet
            open={billOpen}
            onClose={() => setBillOpen(false)}
            customer={c}
            onCreated={(billId) => {
              setBillOpen(false);
              setTab("bills");
              setViewBill(billId);
            }}
          />
        </>
      )}
      <BillSheet billId={viewBill} onClose={() => setViewBill(null)} />
    </div>
  );
}

/* ----------------------------------------------------------------- bills */

function BillsList({ customerId, onOpen }: { customerId: string; onOpen: (id: string) => void }) {
  const [page, setPage] = useState(1);
  const { data, loading, error, reload } = useApi<{ items: BillRow[]; total: number; totalPages: number }>(
    `/api/bills?${qs({ customerId, includeCancelled: true, page, pageSize: 20 })}`
  );
  const toast = useToast();
  const [pdfBusy, setPdfBusy] = useState<string | null>(null);
  async function invoicePdf(id: string) {
    setPdfBusy(id);
    try {
      const res = await fetch(`/api/bills/${id}`);
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || "Could not load invoice");
      downloadBillPdf(d.item);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setPdfBusy(null);
    }
  }
  return (
    <Card className="overflow-hidden">
      <ErrorBox text={error} onRetry={reload} />
      {loading ? (
        <Skeleton rows={3} />
      ) : !data || data.items.length === 0 ? (
        <Empty icon={<FileText className="w-6 h-6" />} title="No invoices yet" hint="Use “Create invoice” to bill this customer's unbilled entries." />
      ) : (
        <div className={grid.wrap}>
          <table className={grid.table}>
            <thead>
              <tr>
                <th className={`${grid.th} text-left`}>Invoice No</th>
                <th className={`${grid.th} hidden sm:table-cell text-left`}>Period</th>
                <th className={`${grid.th} hidden sm:table-cell text-right`}>Entries</th>
                <th className={`${grid.th} text-right`}>Amount</th>
                <th className={`${grid.th} hidden sm:table-cell text-right`}>Paid</th>
                <th className={`${grid.th} text-right`}>Due</th>
                <th className={`${grid.th} text-center`}>Status</th>
                <th className={`${grid.th} text-center`}>Invoice</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((b) => {
                const cancelled = b.status === "CANCELLED";
                return (
                  <tr key={b.id} onClick={() => onOpen(b.id)} className={`${grid.row} cursor-pointer ${cancelled ? "opacity-60" : ""}`}>
                    <td className={`${grid.td} font-bold whitespace-nowrap`}>
                      {billNoLabel(b.billNo)}
                      <div className="sm:hidden text-[11px] font-normal text-slate-500">{formatDay(b.toDate)}</div>
                    </td>
                    <td className={`${grid.td} hidden sm:table-cell whitespace-nowrap`}>
                      {formatDay(b.fromDate)} – {formatDay(b.toDate)}
                    </td>
                    <td className={`${grid.td} ${grid.num} hidden sm:table-cell`}>{b.entryCount}</td>
                    <td className={`${grid.td} ${grid.num} font-semibold ${cancelled ? "line-through text-slate-500" : ""}`}>{fmtMoney(b.totalAmount)}</td>
                    <td className={`${grid.td} ${grid.num} hidden sm:table-cell`}>{cancelled ? "–" : fmtMoney(b.paid)}</td>
                    <td className={`${grid.td} ${grid.num} text-rose-600 font-semibold`}>{!cancelled && b.due > 0 ? fmtMoney(b.due) : "–"}</td>
                    <td className={`${grid.td} text-center`}>
                      <PayStatusBadge status={b.payStatus} />
                    </td>
                    <td className={`${grid.td} text-center !p-1`} onClick={(e) => e.stopPropagation()}>
                      <Button size="sm" variant="secondary" loading={pdfBusy === b.id} onClick={() => invoicePdf(b.id)}>
                        <Download className="w-3.5 h-3.5" /> PDF
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {data && <Pagination page={page} totalPages={data.totalPages} total={data.total} pageSize={20} onPageChange={setPage} />}
    </Card>
  );
}

function BillSheet({ billId, onClose }: { billId: string | null; onClose: () => void }) {
  const { data, error, loading } = useApi<{ item: BillDetail }>(billId ? `/api/bills/${billId}` : null);
  const isAdmin = useIsAdmin();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const b = data?.item;
  const shown = b && b.id === billId ? b : undefined;

  async function cancelBill() {
    if (!shown) return;
    const reason = await promptDialog({
      title: `Cancel invoice ${billNoLabel(shown.billNo)}?`,
      message: "Its jobs become “not invoiced” again so they can be corrected.",
      input: { label: "Reason", placeholder: "e.g. wrong quantity" },
      confirmLabel: "Cancel invoice",
      danger: true,
    });
    if (!reason) return;
    setBusy(true);
    try {
      await mutate("POST", `/api/bills/${shown.id}/cancel`, { reason }, MONEY_KEYS);
      toast(`Invoice ${billNoLabel(shown.billNo)} cancelled`);
      onClose();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open={!!billId}
      onClose={onClose}
      size="lg"
      title={shown ? `Invoice ${billNoLabel(shown.billNo)}` : "Invoice"}
      subtitle={shown ? `${shown.customer.name} · ${formatDay(shown.billDate)}` : undefined}
      footer={
        shown && (
          <div className="grid grid-cols-2 sm:flex sm:justify-end gap-2">
            {isAdmin && shown.status === "ACTIVE" && (
              <Button variant="secondary" className="!text-rose-600 col-span-2 sm:col-span-1" loading={busy} onClick={cancelBill}>
                <Ban className="w-4 h-4" /> Cancel invoice
              </Button>
            )}
            <Button
              variant="secondary"
              onClick={() =>
                sharePdf("bill", shown, `Invoice ${billNoLabel(shown.billNo)} — ${fmtMoney(shown.totalAmount)}`).catch(() => {})
              }
            >
              <Share2 className="w-4 h-4" /> Share
            </Button>
            <Button onClick={() => downloadBillPdf(shown)}>
              <Download className="w-4 h-4" /> PDF
            </Button>
          </div>
        )
      }
    >
      <ErrorBox text={error} />
      {loading || !shown ? (
        <Skeleton rows={4} />
      ) : (
        <div className="space-y-4">
          {shown.status === "CANCELLED" && (
            <div className="p-3 rounded-xl bg-slate-100 text-sm text-slate-700">
              Cancelled{shown.cancelReason ? `: ${shown.cancelReason}` : ""}. Its entries were released for re-invoicing.
            </div>
          )}

          <InvoiceView bill={shown} />
          <p className="text-[11px] text-slate-500">
            Money given for a job is counted on that job&apos;s invoice; other payments clear the oldest job first. Jobs on this invoice are
            locked and cannot change.
            {shown.createdByName ? ` Created by ${shown.createdByName}.` : ""}
          </p>
        </div>
      )}
    </Sheet>
  );
}

/** The invoice on screen, laid out like the PDF. */
function InvoiceView({ bill }: { bill: BillDetail }) {
  const cancelled = bill.status === "CANCELLED";
  const other = Math.round((bill.paid - bill.jobAdvance) * 100) / 100;
  const cell = "border border-slate-200 px-2 py-1.5 sm:px-3";
  const head = "border border-blue-500 bg-blue-600 px-2 py-1.5 sm:px-3 text-[11px] font-semibold uppercase text-white";
  return (
    <div className="border border-slate-300 border-t-4 border-t-[#0a1628] bg-white text-slate-900 text-xs">
      <div className="flex flex-wrap items-start justify-between gap-3 p-3 sm:p-4 border-b-2 border-blue-600">
        <div className="flex items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="SMC Digital Press" className="w-12 h-12 rounded-full object-cover bg-white border border-slate-200" />
          <div>
            <div className="text-base sm:text-lg font-extrabold tracking-wide text-[#0a1628] leading-tight">SREE MAA DIGI PRESS</div>
            <div className="text-[11px] text-slate-500">Printing &amp; Digital Services</div>
          </div>
        </div>
        <div className="text-right ml-auto">
          <div className="text-xl font-extrabold tracking-wide text-blue-600">INVOICE</div>
          <div className="text-slate-500">
            No: <b className="text-slate-900">{billNoLabel(bill.billNo)}</b>
          </div>
          <div className="text-slate-500">
            Date: <b className="text-slate-900">{formatDay(bill.billDate)}</b>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-start justify-between gap-3 p-3 sm:p-4">
        <div className="min-w-0">
          <div className="text-[10px] font-bold uppercase tracking-wide text-blue-600">Bill to</div>
          <div className="font-bold text-sm">{bill.customer.name}</div>
          {bill.customer.phone && <div className="text-slate-500">Phone: {bill.customer.phone}</div>}
          {bill.customer.address && <div className="text-slate-500">{bill.customer.address}</div>}
          {bill.customer.gstNumber && <div className="text-slate-500">GSTIN: {bill.customer.gstNumber}</div>}
        </div>
        <div className="rounded-lg bg-slate-100 px-4 py-2 min-w-[10rem]">
          <div className="text-[10px] font-bold uppercase text-slate-500">Amount due</div>
          <div className="text-lg font-bold tabular-nums">{cancelled ? "–" : fmtMoney(bill.due)}</div>
          <PayStatusBadge status={bill.payStatus} />
        </div>
      </div>

      <div className="overflow-x-auto px-3 sm:px-4">
        <table className="w-full border-collapse">
          <thead>
            <tr>
              <th className={`${head} w-8`}>#</th>
              <th className={`${head} text-left`}>Job / Particulars</th>
              <th className={`${head} text-right`}>Qty</th>
              <th className={`${head} text-right`}>Rate</th>
              <th className={`${head} text-right`}>Amount</th>
            </tr>
          </thead>
          <tbody>
            {bill.entries.map((e, ji) => (
              <React.Fragment key={e.id}>
                <tr className="bg-slate-100 font-bold">
                  <td className={`${cell} text-center`}>{ji + 1}</td>
                  <td className={cell} colSpan={3}>
                    {e.jobNo ? jobNoLabel(e.jobNo) : "Job"}
                    {e.notes && ` - ${e.notes}`} <span className="font-normal text-slate-500">({formatDay(e.entryDate)})</span>
                  </td>
                  <td className={`${cell} text-right tabular-nums`}>{fmtMoney(e.totalAmount)}</td>
                </tr>
                {e.lines.map((l, i) => (
                  <tr key={i}>
                    <td className={cell}></td>
                    <td className={`${cell} pl-4`}>{l.name}</td>
                    <td className={`${cell} text-right tabular-nums whitespace-nowrap`}>
                      {l.qty} {l.unit}
                    </td>
                    <td className={`${cell} text-right tabular-nums`}>{fmtMoney(l.rate)}</td>
                    <td className={`${cell} text-right tabular-nums`}>{fmtMoney(l.amount)}</td>
                  </tr>
                ))}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex flex-col sm:flex-row-reverse justify-between gap-4 p-3 sm:p-4">
        <div className="sm:w-72 shrink-0">
          {[
            ["Invoice total", fmtMoney(bill.totalAmount)],
            ...(!cancelled && bill.jobAdvance > 0 ? [["Less: advance for these jobs", `− ${fmtMoney(bill.jobAdvance)}`]] : []),
            ...(!cancelled && other > 0.004 ? [["Less: other payments", `− ${fmtMoney(other)}`]] : []),
          ].map(([k, v]) => (
            <div key={k} className="flex justify-between gap-3 py-1 border-b border-slate-200">
              <span className="text-slate-500">{k}</span>
              <span className="tabular-nums font-medium">{v}</span>
            </div>
          ))}
          {!cancelled && (
            <div className="mt-1 flex justify-between bg-blue-600 text-white font-bold text-sm px-3 py-2">
              <span>Balance Due</span>
              <span className="tabular-nums">{fmtMoney(bill.due)}</span>
            </div>
          )}
        </div>
        <div className="min-w-0">
          <div className="text-[10px] font-bold uppercase text-slate-500">Invoice total in words</div>
          <div className="font-semibold">{amountInWords(bill.totalAmount)}</div>
          <div className="mt-2 text-slate-500">
            {bill.entries.length} job{bill.entries.length === 1 ? "" : "s"} · {bill.totalPages.toLocaleString("en-IN")} pages
          </div>
          <div className="text-slate-500">
            Total account balance:{" "}
            {bill.customerBalance > 0
              ? `${fmtMoney(bill.customerBalance)} due`
              : bill.customerBalance < 0
                ? `${fmtMoney(-bill.customerBalance)} advance`
                : "Settled"}
          </div>
        </div>
      </div>
    </div>
  );
}

function CreateBillSheet(props: {
  open: boolean;
  onClose: () => void;
  customer: CustomerDetail;
  onCreated: (billId: string) => void;
}) {
  return props.open ? <CreateBillBody {...props} /> : null;
}

interface UnbilledJob {
  id: string;
  jobNo: string;
  entryDate: string;
  notes: string | null;
  totalAmount: number;
  advance: number;
  sheetName: string | null;
  sheetPages: number;
}

function CreateBillBody({
  open,
  onClose,
  customer,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  customer: CustomerDetail;
  onCreated: (billId: string) => void;
}) {
  const toast = useToast();
  const [billDate, setBillDate] = useState(localToday);
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  // null = "all ticked" (default until the user changes something)
  const [picked, setPicked] = useState<Set<string> | null>(null);

  const { data, current } = useApi<{ items: UnbilledJob[]; total: number }>(
    open ? `/api/entries?${qs({ customerId: customer.id, billed: "unbilled", pageSize: 200 })}` : null
  );
  const jobs = useMemo(() => (current && data ? [...data.items].sort((x, y) => x.entryDate.localeCompare(y.entryDate) || x.jobNo.localeCompare(y.jobNo, undefined, { numeric: true })) : []), [data, current]);
  const sel = picked ?? new Set(jobs.map((j) => j.id));
  const chosen = jobs.filter((j) => sel.has(j.id));
  const totalPaise = chosen.reduce((t, j) => t + Math.round(j.totalAmount * 100), 0);
  const advPaise = chosen.reduce((t, j) => t + Math.round(j.advance * 100), 0);
  const allOn = jobs.length > 0 && chosen.length === jobs.length;

  function toggle(id: string) {
    const next = new Set(sel);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPicked(next);
  }

  async function create() {
    setErr("");
    if (chosen.length === 0) return setErr("Tick at least one job.");
    setSaving(true);
    try {
      const res = await mutate<{ item: { id: string; billNo: number; totalAmount: number } }>(
        "POST",
        "/api/bills",
        { customerId: customer.id, entryIds: chosen.map((j) => j.id), billDate, notes: notes || null },
        MONEY_KEYS
      );
      toast(`Invoice ${billNoLabel(res.item.billNo)} created · ${chosen.length} job${chosen.length === 1 ? "" : "s"} · ${fmtMoney(res.item.totalAmount)}`);
      onCreated(res.item.id);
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
      title="Create invoice"
      subtitle={`${customer.name} · tick the jobs (albums) to put on this invoice`}
      footer={
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-xs text-slate-500">
              {chosen.length} job{chosen.length === 1 ? "" : "s"}
              {advPaise > 0 && ` · advance ${fmtMoney(advPaise / 100)}`}
            </div>
            <div className="text-xl font-bold tabular-nums text-blue-700">{fmtMoney(totalPaise / 100)}</div>
          </div>
          <Button loading={saving} disabled={chosen.length === 0} onClick={create}>
            Create invoice
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className={`${grid.wrap} border border-slate-400 max-h-[50vh] overflow-y-auto`}>
          <table className={`${grid.table} !border-0`}>
            <thead className="sticky top-0 z-10">
              <tr>
                <th className={`${grid.th} w-10 text-center`}>
                  <input
                    type="checkbox"
                    className="w-4 h-4 cursor-pointer"
                    checked={allOn}
                    onChange={() => setPicked(allOn ? new Set() : new Set(jobs.map((j) => j.id)))}
                    aria-label="Select all jobs"
                  />
                </th>
                <th className={`${grid.th} text-left`}>Job No</th>
                <th className={`${grid.th} text-left`}>Date</th>
                <th className={`${grid.th} text-left hidden sm:table-cell`}>Album / notes</th>
                <th className={`${grid.th} text-right`}>Amount</th>
                <th className={`${grid.th} text-right hidden sm:table-cell`}>Advance</th>
              </tr>
            </thead>
            <tbody>
              {!current ? (
                <tr>
                  <td className={grid.td} colSpan={6}>
                    <Skeleton rows={2} />
                  </td>
                </tr>
              ) : jobs.length === 0 ? (
                <tr>
                  <td className={`${grid.td} text-center text-slate-500`} colSpan={6}>
                    No jobs waiting to be invoiced.
                  </td>
                </tr>
              ) : (
                jobs.map((j) => {
                  const on = sel.has(j.id);
                  return (
                    <tr key={j.id} onClick={() => toggle(j.id)} className={`cursor-pointer ${on ? "bg-blue-50/70" : "hover:bg-slate-50"}`}>
                      <td className={`${grid.td} text-center`}>
                        <input type="checkbox" className="w-4 h-4 cursor-pointer" checked={on} onChange={() => toggle(j.id)} onClick={(e) => e.stopPropagation()} aria-label={`Select ${jobNoLabel(j.jobNo)}`} />
                      </td>
                      <td className={`${grid.td} font-mono text-[11px] font-semibold text-slate-700 whitespace-nowrap`}>{jobNoLabel(j.jobNo)}</td>
                      <td className={`${grid.td} whitespace-nowrap`}>{formatDay(j.entryDate)}</td>
                      <td className={`${grid.td} hidden sm:table-cell text-slate-600`}>{j.notes || j.sheetName || "–"}</td>
                      <td className={`${grid.td} ${grid.num} font-semibold`}>{fmtMoney(j.totalAmount)}</td>
                      <td className={`${grid.td} ${grid.num} hidden sm:table-cell text-emerald-700`}>{j.advance > 0 ? fmtMoney(j.advance) : "–"}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
            {chosen.length > 0 && (
              <tfoot>
                <tr>
                  <td className={grid.foot} colSpan={2}>
                    {chosen.length} selected
                  </td>
                  <td className={grid.foot} />
                  <td className={`${grid.foot} hidden sm:table-cell`} />
                  <td className={`${grid.foot} text-right tabular-nums`}>{fmtMoney(totalPaise / 100)}</td>
                  <td className={`${grid.foot} text-right tabular-nums hidden sm:table-cell`}>{advPaise > 0 ? fmtMoney(advPaise / 100) : "–"}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
        {data && data.total > jobs.length && (
          <div className="text-xs text-amber-700">Showing the first {jobs.length} of {data.total} jobs. Invoice these, then the rest will appear.</div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className={labelCls}>Invoice date</label>
            <input type="date" value={billDate} onChange={(e) => setBillDate(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className={labelCls}>Note on invoice</label>
            <input value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} className={inputCls} placeholder="Optional" />
          </div>
        </div>
        <p className="text-xs text-slate-500">
          You can invoice one job or many jobs together. Invoiced jobs are locked so the invoice never changes by itself; an admin can cancel an
          invoice to correct it. Advance given for a job is always counted on that job&apos;s invoice.
        </p>
        <ErrorBox text={err} />
      </div>
    </Sheet>
  );
}

/* ------------------------------------------------------------- statement */

interface Ledger extends StatementPdfData {
  rows: (StatementPdfData["rows"][number] & { id: string; notes?: string | null })[];
}

function Statement({ customerId, phone }: { customerId: string; phone: string | null }) {
  const [range, setRange] = useState<DateRange>(() => rangeFor("month"));
  const { data, error, loading, reload } = useApi<Ledger>(
    `/api/customers/${customerId}/ledger?${qs({ from: range.from, to: range.to })}`
  );

  return (
    <div className="space-y-3">
      <Card className="p-3">
        <DateRangeBar value={range} onChange={setRange} presets={["month", "lastmonth", "7d", "all", "custom"]} />
      </Card>
      <ErrorBox text={error} onRetry={reload} />
      {loading || !data ? (
        <Skeleton rows={4} />
      ) : (
        <Card className="overflow-hidden">
          <div className="px-4 py-3 flex items-center justify-between gap-2 border-b border-slate-100">
            <div className="text-sm font-semibold text-slate-700">{rangeLabel(range)}</div>
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" onClick={() => sharePdf("statement", data).catch(() => {})}>
                <Share2 className="w-3.5 h-3.5" /> Share
              </Button>
              <Button size="sm" onClick={() => downloadStatementPdf(data)}>
                <Download className="w-3.5 h-3.5" /> PDF
              </Button>
            </div>
          </div>
          <div className="grid grid-cols-3 text-center border-b border-slate-100 bg-slate-50/60">
            <div className="p-2.5">
              <div className="text-[11px] text-slate-500 uppercase font-semibold">Opening</div>
              <div className="text-sm font-bold tabular-nums">{fmtMoney(data.openingBalance)}</div>
            </div>
            <div className="p-2.5">
              <div className="text-[11px] text-slate-500 uppercase font-semibold">Work / Paid</div>
              <div className="text-sm font-bold tabular-nums">
                <span className="text-slate-900">{fmtMoneyShort(data.totalWork)}</span>
                <span className="text-slate-400"> / </span>
                <span className="text-emerald-600">{fmtMoneyShort(data.totalPayments)}</span>
              </div>
            </div>
            <div className="p-2.5">
              <div className="text-[11px] text-slate-500 uppercase font-semibold">Closing</div>
              <BalanceText value={data.closingBalance} className="text-sm font-bold tabular-nums" />
            </div>
          </div>
          <div className={grid.wrap}>
            <table className={grid.table}>
              <thead>
                <tr>
                  <th className={`${grid.th} w-10`}>#</th>
                  <th className={`${grid.th} text-left`}>Date</th>
                  <th className={`${grid.th} text-left`}>Description</th>
                  <th className={`${grid.th} text-right`}>Work (Dr)</th>
                  <th className={`${grid.th} text-right`}>Paid (Cr)</th>
                  <th className={`${grid.th} text-right`}>Balance</th>
                </tr>
              </thead>
              <tbody>
                <tr className="bg-slate-50">
                  <td className={grid.idx}></td>
                  <td className={grid.td}></td>
                  <td className={`${grid.td} font-semibold`}>Opening balance</td>
                  <td className={grid.td}></td>
                  <td className={grid.td}></td>
                  <td className={`${grid.td} ${grid.num} font-semibold`}>{fmtMoney(data.openingBalance)}</td>
                </tr>
                {data.rows.length === 0 && (
                  <tr>
                    <td className={`${grid.td} text-center text-slate-500`} colSpan={6}>
                      No activity in this period
                    </td>
                  </tr>
                )}
                {data.rows.map((r, i) => (
                  <tr key={`${r.type}-${r.id}`}>
                    <td className={grid.idx}>{i + 1}</td>
                    <td className={`${grid.td} whitespace-nowrap`}>{formatDay(r.date)}</td>
                    <td className={grid.td}>
                      {r.type === "WORK" ? (
                        <>
                          {r.jobNo && <Badge tone="slate">{r.jobNo}</Badge>} {r.billNo && <Badge tone="indigo">{r.billNo}</Badge>}
                          {(r.lines ?? []).map((l, j) => (
                            <div key={j}>
                              {l.name} · {l.qty} {l.unit} × {fmtMoneyShort(l.rate)}
                            </div>
                          ))}
                        </>
                      ) : (
                        <>
                          <Badge tone="green">{r.jobNo ? "Job payment" : "Payment"}</Badge> {r.description}
                          {r.reference ? ` · ${r.reference}` : ""}
                        </>
                      )}
                    </td>
                    <td className={`${grid.td} ${grid.num}`}>{r.type === "WORK" ? fmtMoney(r.debit) : ""}</td>
                    <td className={`${grid.td} ${grid.num} text-emerald-700`}>{r.type === "PAYMENT" ? fmtMoney(r.credit) : ""}</td>
                    <td className={`${grid.td} ${grid.num} font-semibold`}>{fmtMoney(r.balance)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td className={grid.foot} colSpan={3}>Total / Closing balance</td>
                  <td className={`${grid.foot} text-right tabular-nums`}>{fmtMoney(data.totalWork)}</td>
                  <td className={`${grid.foot} text-right tabular-nums`}>{fmtMoney(data.totalPayments)}</td>
                  <td className={`${grid.foot} text-right tabular-nums`}>{fmtMoney(data.closingBalance)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          {phone && (
            <div className="px-4 py-3 border-t border-slate-100">
              <a
                href={waLink(
                  phone,
                  `Statement ${rangeLabel(range)}\nOpening: ${fmtMoney(data.openingBalance)}\nWork: ${fmtMoney(data.totalWork)}\nPaid: ${fmtMoney(
                    data.totalPayments
                  )}\nClosing: ${fmtMoney(data.closingBalance)}\n— Sree Maa Digi Press`
                )}
                target="_blank"
                rel="noreferrer"
                className="text-sm font-semibold text-emerald-700 inline-flex items-center gap-1.5"
              >
                <MessageCircle className="w-4 h-4" /> Send summary on WhatsApp
              </a>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
