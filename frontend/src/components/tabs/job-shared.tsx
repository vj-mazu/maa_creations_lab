"use client";

import React, { useState } from "react";
import {
  Button,
  ErrorBox,
  inputCls,
  labelCls,
  Sheet,
  useToast,
} from "@/components/ui/kit";
import { confirmDialog } from "@/components/ui/dialog";
import { MONEY_KEYS, mutate, qs, useApi } from "@/lib/client";
import { localToday } from "@/lib/dates";
import { billNoLabel, fmtMoney, jobNoLabel } from "@/lib/money";
import { downloadBillPdf } from "@/lib/pdf-invoice";

/* Shared by Data Entry, the customer profile and the Payments page. */

export const MODES: [string, string][] = [
  ["CASH", "Cash"],
  ["PHONEPE", "PhonePe"],
  ["UPI", "UPI / GPay"],
  ["BANK_TRANSFER", "Bank transfer"],
  ["CHEQUE", "Cheque"],
  ["OTHER", "Other"],
];
export const modeLabel = (m: string) => MODES.find(([k]) => k === m)?.[1] ?? (m === "GPAY" ? "GPay" : m);

/** A job (album) row with its payment position, as /api/entries returns it. */
export interface JobPayRow {
  id: string;
  jobNo: string;
  entryDate: string;
  customerId: string;
  notes: string | null;
  totalAmount: number;
  paid: number;
  pending: number;
  status: "PAID" | "PARTIAL" | "PENDING";
  billId: string | null;
  bill: { id: string; billNo: number } | null;
  customer: { id: string; name: string };
}

/* ------------------------------------------------------- record payment */

/**
 * "Record Payment" popup, laid out like the reference design. Give `job` to pay one
 * job (from its row), or `customerId` to list only that customer's pending jobs.
 */
export function RecordPaymentSheet(props: {
  open: boolean;
  onClose: () => void;
  customerId?: string;
  job?: JobPayRow | null;
}) {
  if (!props.open) return null;
  return <RecordPaymentBody key={`${props.customerId ?? ""}|${props.job?.id ?? ""}`} {...props} />;
}

type PayCustomer = { id: string; name: string; totalBilled: number; totalPaid: number; balance: number };

const paise = (n: number) => Math.round(n * 100);

function RecordPaymentBody({
  onClose,
  customerId,
  job: presetJob,
}: {
  open: boolean;
  onClose: () => void;
  customerId?: string;
  job?: JobPayRow | null;
}) {
  const toast = useToast();
  const [form, setForm] = useState(() => ({
    /** "j:<entryId>" pays a job, "c:<customerId>" is a general payment */
    target: presetJob ? `j:${presetJob.id}` : "",
    amount: presetJob && presetJob.pending > 0 ? String(presetJob.pending) : "",
    paymentDate: localToday(),
    mode: "CASH",
    remarks: "",
  }));
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  const list = (status: string) => (presetJob ? null : `/api/entries?${qs({ customerId, status, pageSize: 200 })}`);
  const partial = useApi<{ items: JobPayRow[] }>(list("PARTIAL"));
  const pending = useApi<{ items: JobPayRow[] }>(list("PENDING"));
  const customers = useApi<{ items: PayCustomer[] }>(presetJob ? null : "/api/customers?status=all&sort=name&pageSize=200");
  const jobs = presetJob ? [presetJob] : [...(partial.data?.items ?? []), ...(pending.data?.items ?? [])];
  const people = (customers.data?.items ?? []).filter((c) => !customerId || c.id === customerId);

  const job = form.target.startsWith("j:") ? jobs.find((j) => `j:${j.id}` === form.target) : undefined;
  const person = form.target.startsWith("c:") ? people.find((c) => `c:${c.id}` === form.target) : undefined;
  const amt = Number(form.amount);
  const extra = job && Number.isFinite(amt) ? (paise(amt) - paise(job.pending)) / 100 : 0;

  function pick(target: string) {
    const j = jobs.find((x) => `j:${x.id}` === target);
    const c = people.find((x) => `c:${x.id}` === target);
    const due = j ? j.pending : c && c.balance > 0 ? c.balance : 0;
    setForm((f) => ({ ...f, target, amount: due > 0 ? String(due) : "" }));
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setErr("");
    const owner = job?.customerId ?? person?.id;
    if (!owner) return setErr("Select a pending job.");
    if (!(amt > 0)) return setErr("Enter an amount greater than 0.");
    if (job && extra > 0) return setErr(`${fmtMoney(amt)} is more than the ${fmtMoney(job.pending)} pending for ${jobNoLabel(job.jobNo)}. Enter ${fmtMoney(job.pending)} or less.`);
    setSaving(true);
    try {
      await mutate(
        "POST",
        "/api/payments",
        {
          customerId: owner,
          paymentDate: form.paymentDate,
          amount: paise(amt) / 100,
          mode: form.mode,
          notes: form.remarks || null,
          entryId: job?.id ?? null,
        },
        MONEY_KEYS
      );
      toast(`Payment ${fmtMoney(amt)} saved${job ? ` for ${jobNoLabel(job.jobNo)}` : ""}`);
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const strip: [string, number, string][] | null = job
    ? [
        ["Total", job.totalAmount, "text-slate-900"],
        ["Already Paid", job.paid, "text-emerald-700"],
        ["Outstanding", job.pending, "font-bold text-amber-700"],
      ]
    : person
      ? [
          ["Total work", person.totalBilled, "text-slate-900"],
          ["Already Paid", person.totalPaid, "text-emerald-700"],
          [person.balance < 0 ? "Advance" : "Outstanding", Math.abs(person.balance), "font-bold text-amber-700"],
        ]
      : null;

  return (
    <Sheet
      open
      onClose={onClose}
      title={presetJob ? `Record Payment — ${jobNoLabel(presetJob.jobNo)}` : "Record Payment"}
      subtitle={
        presetJob
          ? `${presetJob.customer.name}${presetJob.notes ? ` (${presetJob.notes})` : ""} • Pending: ${fmtMoney(presetJob.pending)}`
          : "Select a pending job to apply payment."
      }
    >
      <form onSubmit={save} className="space-y-3">
        {!presetJob && (
          <div>
            <label className={labelCls}>Pending Job *</label>
            <select value={form.target} onChange={(e) => pick(e.target.value)} className={inputCls} required autoFocus>
              <option value="">-- Select Job --</option>
              {jobs.map((j) => (
                <option key={j.id} value={`j:${j.id}`}>
                  {jobNoLabel(j.jobNo)} — {j.customer.name}
                  {j.notes ? ` (${j.notes})` : ""} | Pending: {fmtMoney(j.pending)}
                </option>
              ))}
              <optgroup label="Advance / general payment (no job)">
                {people.map((c) => (
                  <option key={c.id} value={`c:${c.id}`}>
                    {c.name}
                  </option>
                ))}
              </optgroup>
            </select>
          </div>
        )}

        {strip && (
          <div className="grid grid-cols-3 gap-2 rounded bg-slate-50 p-2.5 text-xs">
            {strip.map(([label, value, tone]) => (
              <div key={label}>
                <div className="text-[10px] text-slate-500">{label}</div>
                <div className={`font-semibold tabular-nums ${tone}`}>{fmtMoney(value)}</div>
              </div>
            ))}
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={labelCls}>Amount (₹) *</label>
            <input
              type="number"
              inputMode="decimal"
              min="0.01"
              step="0.01"
              required
              autoFocus={!!presetJob}
              value={form.amount}
              onChange={(e) => setForm({ ...form, amount: e.target.value })}
              className={`${inputCls} tabular-nums`}
            />
          </div>
          <div>
            <label className={labelCls}>Date *</label>
            <input type="date" required value={form.paymentDate} max={localToday()} onChange={(e) => setForm({ ...form, paymentDate: e.target.value })} className={inputCls} />
          </div>
        </div>
        {extra > 0 && job && <div className="text-[11px] font-medium text-rose-600">More than the {fmtMoney(job.pending)} pending for this job. Enter {fmtMoney(job.pending)} or less.</div>}

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={labelCls}>Method *</label>
            <select value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })} className={inputCls}>
              {MODES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls}>Remarks</label>
            <input value={form.remarks} maxLength={500} onChange={(e) => setForm({ ...form, remarks: e.target.value })} className={inputCls} placeholder="Optional reference" />
          </div>
        </div>

        <ErrorBox text={err} />
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={saving}>
            Save Payment
          </Button>
        </div>
      </form>
    </Sheet>
  );
}

/* ---------------------------------------------------------- job invoice */

/** Download a job's invoice PDF; if the job has no invoice yet, create one for this job only. */
export function useJobInvoice() {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  async function run(job: Pick<JobPayRow, "id" | "jobNo" | "customerId" | "billId" | "totalAmount">) {
    let billId = job.billId;
    if (!billId) {
      const ok = await confirmDialog({
        title: `Create invoice for ${jobNoLabel(job.jobNo)}?`,
        message: `Only this job (${fmtMoney(job.totalAmount)}). It gets locked.\nFor many jobs on one invoice, use “Create invoice” on the customer page.`,
        confirmLabel: "Create invoice",
      });
      if (!ok) return;
    }
    setBusy(job.id);
    try {
      if (!billId) {
        const res = await mutate<{ item: { id: string; billNo: number } }>(
          "POST",
          "/api/bills",
          { customerId: job.customerId, entryIds: [job.id] },
          MONEY_KEYS
        );
        billId = res.item.id;
        toast(`Invoice ${billNoLabel(res.item.billNo)} created`);
      }
      const res = await fetch(`/api/bills/${billId}`);
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || "Could not load invoice");
      downloadBillPdf(d.item);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(null);
    }
  }
  return { busy, run };
}
