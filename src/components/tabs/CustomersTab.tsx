"use client";

import React, { useMemo, useState } from "react";
import { History, Pencil, Plus, Tag, Trash2, Users, Power } from "lucide-react";
import { Pagination } from "@/components/ui/Pagination";
import {
  Button,
  Card,
  Chips,
  Empty,
  ErrorBox,
  ExportButton,
  Fab,
  catHead,
  grid,
  inputCls,
  labelCls,
  PageHeader,
  SearchInput,
  Sheet,
  Skeleton,
  useToast,
} from "@/components/ui/kit";
import { confirmDialog } from "@/components/ui/dialog";
import { useIsAdmin, useNav } from "@/components/user-context";
import { MONEY_KEYS, mutate, qs, useApi, useDebounced, usePage } from "@/lib/client";
import { formatDay, localToday } from "@/lib/dates";
import { fmtMoney, fmtMoneyShort } from "@/lib/money";

type Category = "SHEET" | "COVER_PAGE" | "SPECIAL_SHEET";
interface MasterItem {
  id: string;
  category: Category;
  name: string;
}
interface CustomerRow {
  id: string;
  name: string;
  phone: string | null;
  isActive: boolean;
  balance: number;
  unbilledAmount: number;
  entryCount: number;
  rates: { masterItemId: string; name: string; category: Category; rate: number }[];
}
interface CustomerFull {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  gstNumber: string | null;
  notes: string | null;
  isActive: boolean;
}

const CAT_LABEL: Record<Category, string> = {
  SHEET: "Sheets · per page",
  COVER_PAGE: "Cover pages · per piece",
  SPECIAL_SHEET: "Special sheets · per piece",
};
const CAT_SHORT: Record<Category, string> = { SHEET: "Sheets (per page)", COVER_PAGE: "Cover pages", SPECIAL_SHEET: "Special sheets" };
const CATS: Category[] = ["SHEET", "COVER_PAGE", "SPECIAL_SHEET"];
const BEGINNING = "2000-01-01";

export function CustomersTab() {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"active" | "inactive">("active");
  const debounced = useDebounced(search, 300);
  const [page, setPage] = usePage([debounced, status].join("|"));
  const pageSize = 20;

  const { data, error, loading, reload } = useApi<{ items: CustomerRow[]; total: number; totalPages: number }>(
    `/api/customers?${qs({ page, pageSize, search: debounced, sort: "name", status: status === "inactive" ? "inactive" : "all" })}`
  );

  const { data: mastersData } = useApi<{ items: MasterItem[] }>("/api/masters?all=true");
  const groups = useMemo(
    () =>
      CATS.map((cat) => ({ cat, items: (mastersData?.items ?? []).filter((m) => m.category === cat) })).filter((g) => g.items.length > 0),
    [mastersData]
  );

  const [formOpen, setFormOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [ratesFor, setRatesFor] = useState<CustomerRow | null>(null);
  const nav = useNav();

  return (
    <div className="space-y-4 pb-20 sm:pb-0">
      <PageHeader
        title="Customers & Rates"
        subtitle="Each customer has their own rate list. Rate changes apply from a date you choose."
        action={
          <div className="flex gap-2">
            <ExportButton table="rates" label="Rates Excel" />
            <Button
              className="hidden sm:inline-flex"
              onClick={() => {
                setEditId(null);
                setFormOpen(true);
              }}
            >
              <Plus className="w-4 h-4" /> New customer
            </Button>
          </div>
        }
      />

      <Card className="p-3 sm:p-4 space-y-3">
        <SearchInput value={search} onChange={setSearch} placeholder="Search name, phone, email…" />
        <Chips
          value={status}
          onChange={setStatus}
          options={[
            { value: "active", label: "Active" },
            { value: "inactive", label: "Inactive" },
          ]}
        />
      </Card>

      <ErrorBox text={error} onRetry={reload} />

      <Card className="overflow-hidden">
        {loading ? (
          <Skeleton />
        ) : !data || data.items.length === 0 ? (
          <Empty icon={<Users className="w-6 h-6" />} title="No customers" hint={search ? "Try another search." : "Add your first customer."} />
        ) : (
          <div className={`${grid.wrap} max-h-[70vh] overflow-y-auto`}>
            <table className={`${grid.table} min-w-max`}>
              <thead className="sticky top-0 z-20">
                <tr>
                  <th className={`${grid.thGroup} sticky left-0 z-30 hidden sm:table-cell`} rowSpan={2}>#</th>
                  <th className={`${grid.thGroup} sticky left-0 sm:left-10 z-30 text-left`} rowSpan={2}>Customer</th>
                  {groups.map((g) => (
                    <th key={g.cat} className={`${grid.thGroup} ${catHead[g.cat].group}`} colSpan={g.items.length}>
                      {CAT_SHORT[g.cat]}
                    </th>
                  ))}
                  <th className={`${grid.thGroup} ${catHead.money}`} rowSpan={2}>Balance</th>
                  <th className={grid.thGroup} rowSpan={2}>Action</th>
                </tr>
                <tr>
                  {groups.flatMap((g) =>
                    g.items.map((m) => (
                      <th key={m.id} className={`${grid.th} ${catHead[g.cat].sub} text-right`}>
                        {m.name}
                      </th>
                    ))
                  )}
                </tr>
              </thead>
              <tbody>
                {data.items.map((c, i) => {
                  const byItem = new Map(c.rates.map((r) => [r.masterItemId, r.rate]));
                  return (
                    <tr key={c.id} className={grid.row}>
                      <td className={`${grid.idx} sticky left-0 z-10 hidden sm:table-cell`}>{(page - 1) * pageSize + i + 1}</td>
                      <td className={`${grid.td} sticky left-0 sm:left-10 z-10 bg-white font-semibold whitespace-nowrap min-w-[8rem] max-w-[9rem] sm:max-w-none truncate`}>
                        <button
                          type="button"
                          className="hover:text-blue-600 cursor-pointer text-left"
                          onClick={() => nav({ tab: "balance", customerId: c.id })}
                          title="Open account"
                        >
                          {c.name}
                        </button>
                        {!c.isActive && <span className="ml-1.5 text-xs text-slate-400 font-normal">(inactive)</span>}
                        <div className="text-[11px] font-normal text-slate-500">{c.phone || "No phone"}</div>
                      </td>
                      {groups.flatMap((g) =>
                        g.items.map((m) => {
                          const r = byItem.get(m.id);
                          return (
                            <td key={m.id} className={`${grid.td} ${grid.num} ${r === undefined ? "text-slate-300" : ""}`}>
                              {r === undefined ? "–" : fmtMoneyShort(r)}
                            </td>
                          );
                        })
                      )}
                      <td className={`${grid.td} ${grid.num} font-semibold whitespace-nowrap`}>
                        {c.balance > 0 ? (
                          <span className="text-rose-600">{fmtMoneyShort(c.balance)} due</span>
                        ) : c.balance < 0 ? (
                          <span className="text-emerald-600">{fmtMoneyShort(-c.balance)} adv</span>
                        ) : (
                          <span className="text-slate-400">–</span>
                        )}
                      </td>
                      <td className={`${grid.td} whitespace-nowrap !p-1.5`}>
                        <div className="flex gap-1.5 justify-center">
                          <Button size="sm" variant="secondary" onClick={() => setRatesFor(c)} title="Edit rates" aria-label="Edit rates">
                            <Tag className="w-3.5 h-3.5" /> <span className="hidden xl:inline">Rates</span>
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            title="Edit customer"
                            aria-label="Edit customer"
                            onClick={() => {
                              setEditId(c.id);
                              setFormOpen(true);
                            }}
                          >
                            <Pencil className="w-3.5 h-3.5" /> <span className="hidden xl:inline">Edit</span>
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {data && <Pagination page={page} totalPages={data.totalPages} total={data.total} pageSize={pageSize} onPageChange={setPage} />}
      </Card>

      <Fab
        onClick={() => {
          setEditId(null);
          setFormOpen(true);
        }}
        label="Customer"
        icon={<Plus className="w-5 h-5" />}
      />

      <CustomerForm open={formOpen} customerId={editId} onClose={() => setFormOpen(false)} />
      <RatesSheet customer={ratesFor} onClose={() => setRatesFor(null)} />
    </div>
  );
}

/* --------------------------------------------------------- customer form */

function CustomerForm(props: { open: boolean; customerId: string | null; onClose: () => void }) {
  return props.open ? <CustomerFormBody key={props.customerId ?? "new"} {...props} /> : null;
}

function CustomerFormBody({ open, customerId, onClose }: { open: boolean; customerId: string | null; onClose: () => void }) {
  const toast = useToast();
  const isAdmin = useIsAdmin();
  const { data: mastersData } = useApi<{ items: MasterItem[] }>(open ? "/api/masters?all=true" : null);
  const masters = useMemo(() => mastersData?.items ?? [], [mastersData]);
  const { data: existing, current } = useApi<{ item: CustomerFull }>(open && customerId ? `/api/customers/${customerId}` : null);
  const [form, setForm] = useState({ name: "", phone: "", email: "", address: "", gstNumber: "", notes: "" });
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [rates, setRates] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  // Fill the form once the customer's details arrive (adjusting state during render).
  if (customerId && current && existing && loadedFor !== customerId) {
    const c = existing.item;
    setLoadedFor(customerId);
    setForm({
      name: c.name,
      phone: c.phone ?? "",
      email: c.email ?? "",
      address: c.address ?? "",
      gstNumber: c.gstNumber ?? "",
      notes: c.notes ?? "",
    });
  }

  async function save(e?: React.FormEvent) {
    e?.preventDefault();
    setErr("");
    if (!form.name.trim()) return setErr("Customer name is required.");
    setSaving(true);
    try {
      if (customerId) {
        await mutate("PATCH", `/api/customers/${customerId}`, form, MONEY_KEYS);
        toast("Customer updated");
      } else {
        const rateList = Object.entries(rates)
          .filter(([, v]) => v.trim() !== "")
          .map(([masterItemId, v]) => ({ masterItemId, rate: Math.round(Number(v) * 100) / 100 }));
        if (rateList.some((r) => !Number.isFinite(r.rate) || r.rate < 0)) {
          setSaving(false);
          return setErr("Rates must be numbers 0 or more.");
        }
        await mutate("POST", "/api/customers", { ...form, rates: rateList }, MONEY_KEYS);
        toast("Customer added");
      }
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function toggleActive() {
    if (!customerId || !existing) return;
    const next = !existing.item.isActive;
    const ok = await confirmDialog(
      next
        ? { title: "Activate this customer?", confirmLabel: "Activate" }
        : { title: "Deactivate this customer?", message: "Their history stays. They will not appear in pickers.", confirmLabel: "Deactivate", danger: true }
    );
    if (!ok) return;
    try {
      await mutate("PATCH", `/api/customers/${customerId}`, { isActive: next }, MONEY_KEYS);
      toast(next ? "Activated" : "Deactivated");
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function remove() {
    if (!customerId) return;
    if (!(await confirmDialog({ title: "Delete this customer?", message: "This is permanent. Only possible if they have no jobs, invoices or payments.", confirmLabel: "Delete", danger: true }))) return;
    try {
      await mutate("DELETE", `/api/customers/${customerId}`, undefined, MONEY_KEYS);
      toast("Customer deleted");
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  const field = (key: keyof typeof form, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <div>
      <label className={labelCls}>{label}</label>
      <input value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} className={inputCls} {...props} />
    </div>
  );

  return (
    <Sheet
      open={open}
      onClose={onClose}
      size="lg"
      title={customerId ? "Edit customer" : "New customer"}
      footer={
        <div className="flex flex-wrap gap-2 justify-end">
          {customerId && existing && (
            <>
              <Button variant="secondary" onClick={toggleActive}>
                <Power className="w-4 h-4" /> {existing.item.isActive ? "Deactivate" : "Activate"}
              </Button>
              {isAdmin && (
                <Button variant="secondary" className="!text-rose-600" onClick={remove} aria-label="Delete customer">
                  <Trash2 className="w-4 h-4" />
                </Button>
              )}
            </>
          )}
          <Button className="flex-1 sm:flex-none" loading={saving} onClick={() => save()}>
            {customerId ? "Save" : "Add customer"}
          </Button>
        </div>
      }
    >
      <form onSubmit={save} className="space-y-3">
        {field("name", "Name *", { autoFocus: !customerId, maxLength: 150 })}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {field("phone", "Phone", { inputMode: "tel", type: "tel", maxLength: 40 })}
          {field("email", "Email", { type: "email", inputMode: "email" })}
          {field("gstNumber", "GSTIN", { maxLength: 40, style: { textTransform: "uppercase" } })}
          {field("address", "Address", { maxLength: 300 })}
        </div>
        {field("notes", "Notes", { maxLength: 500 })}

        {!customerId && (
          <div className="space-y-3 pt-1">
            <div className="text-sm font-bold text-slate-800">Rates</div>
            <p className="text-xs text-slate-500 -mt-2">Leave blank for items this customer does not use. You can change rates later from a chosen date.</p>
            {CATS.map((cat) => {
              const list = masters.filter((m) => m.category === cat);
              if (!list.length) return null;
              return (
                <div key={cat} className="rounded-xl border border-slate-200 p-3">
                  <div className="text-xs font-semibold text-slate-600 mb-2">{CAT_LABEL[cat]}</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {list.map((m) => (
                      <label key={m.id} className="flex items-center gap-2">
                        <span className="flex-1 text-sm text-slate-800 truncate">{m.name}</span>
                        <span className="relative w-32">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm">₹</span>
                          <input
                            type="number"
                            inputMode="decimal"
                            min="0"
                            step="0.01"
                            value={rates[m.id] ?? ""}
                            onChange={(e) => setRates({ ...rates, [m.id]: e.target.value })}
                            className={`${inputCls} pl-7 text-right tabular-nums`}
                            placeholder="—"
                          />
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <ErrorBox text={err} />
        <button type="submit" className="hidden" />
      </form>
    </Sheet>
  );
}

/* ------------------------------------------------------------ rates sheet */

interface RateHistoryRow {
  id: string;
  masterItemId: string;
  name: string;
  category: Category;
  rate: number;
  effectiveFrom: string;
  createdAt: string;
}
interface RateResult {
  changes: { item: string; from: number | null; to: number }[];
  unbilledToReprice: { id: string; entryDate: string; currentTotal: number; newTotal: number }[];
  billedNotChanged: number;
}

function RatesSheet(props: { customer: CustomerRow | null; onClose: () => void }) {
  return props.customer ? <RatesBody key={props.customer.id} customer={props.customer} onClose={props.onClose} /> : null;
}

function RatesBody({ customer, onClose }: { customer: CustomerRow; onClose: () => void }) {
  const toast = useToast();
  const isAdmin = useIsAdmin();
  const open = true;
  const { data: mastersData } = useApi<{ items: MasterItem[] }>("/api/masters?all=true");
  const masters = useMemo(() => mastersData?.items ?? [], [mastersData]);
  const { data: hist, current: histCurrent } = useApi<{ items: RateHistoryRow[] }>(`/api/customers/${customer.id}/rates`);
  const history = useMemo(() => (histCurrent ? hist?.items ?? [] : []), [hist, histCurrent]);

  // New customers with no rates default to "from the beginning"; otherwise from today.
  const [fromChoice, setEffectiveFrom] = useState<string | null>(null);
  const effectiveFrom = fromChoice ?? (histCurrent && history.length === 0 ? BEGINNING : localToday());
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const [result, setResult] = useState<RateResult | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  /** Rate in force on `effectiveFrom` per item, from the history. */
  const inForce = useMemo(() => {
    const map = new Map<string, RateHistoryRow>();
    for (const r of history) {
      if (r.effectiveFrom > effectiveFrom) continue;
      const cur = map.get(r.masterItemId);
      if (!cur || r.effectiveFrom > cur.effectiveFrom) map.set(r.masterItemId, r);
    }
    return map;
  }, [history, effectiveFrom]);

  /** Typed values, falling back to the rate in force. */
  const values = useMemo(() => {
    const v: Record<string, string> = {};
    inForce.forEach((r, id) => (v[id] = String(r.rate)));
    return { ...v, ...edits };
  }, [inForce, edits]);
  const setValues = (next: Record<string, string>) => setEdits(next);

  const changed = masters
    .filter((m) => (values[m.id] ?? "").trim() !== "")
    .map((m) => ({ m, rate: Math.round(Number(values[m.id]) * 100) / 100, cur: inForce.get(m.id)?.rate }))
    .filter((x) => x.rate !== x.cur);

  async function save() {
    if (!customer) return;
    setErr("");
    if (changed.length === 0) return setErr("No rate was changed.");
    if (changed.some((c) => !Number.isFinite(c.rate) || c.rate < 0)) return setErr("Rates must be numbers 0 or more.");
    setSaving(true);
    try {
      const res = await mutate<RateResult>(
        "POST",
        `/api/customers/${customer.id}/rates`,
        { effectiveFrom, rates: changed.map((c) => ({ masterItemId: c.m.id, rate: c.rate })) },
        MONEY_KEYS
      );
      toast(`${res.changes.length} rate${res.changes.length === 1 ? "" : "s"} saved`);
      if (res.unbilledToReprice.length > 0 || res.billedNotChanged > 0) setResult(res);
      else onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function reprice() {
    if (!customer || !result) return;
    setSaving(true);
    try {
      const r = await mutate<{ count: number; before: number; after: number }>(
        "POST",
        `/api/customers/${customer.id}/reprice`,
        { entryIds: result.unbilledToReprice.map((x) => x.id) },
        MONEY_KEYS
      );
      toast(`Re-priced ${r.count} entries: ${fmtMoney(r.before)} → ${fmtMoney(r.after)}`);
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function deleteRate(row: RateHistoryRow) {
    if (!customer) return;
    if (!(await confirmDialog({ title: "Remove this rate?", message: `${row.name} ₹${row.rate} from ${formatDay(row.effectiveFrom)}. Saved jobs keep their amounts.`, confirmLabel: "Remove", danger: true }))) return;
    try {
      await mutate("DELETE", `/api/customers/${customer.id}/rates/${row.id}`, undefined, MONEY_KEYS);
      toast("Rate removed");
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  const sumBefore = result?.unbilledToReprice.reduce((s, x) => s + Math.round(x.currentTotal * 100), 0) ?? 0;
  const sumAfter = result?.unbilledToReprice.reduce((s, x) => s + Math.round(x.newTotal * 100), 0) ?? 0;

  return (
    <Sheet
      open={open}
      onClose={onClose}
      size="lg"
      title={`Rates · ${customer.name}`}
      subtitle="Changing a rate never changes saved entries or bills."
      footer={
        result ? (
          <div className="flex flex-col sm:flex-row gap-2 sm:justify-end">
            <Button variant="secondary" onClick={onClose}>
              Keep old amounts
            </Button>
            {result.unbilledToReprice.length > 0 && (
              <Button loading={saving} onClick={reprice}>
                Re-price {result.unbilledToReprice.length} unbilled entries
              </Button>
            )}
          </div>
        ) : (
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-slate-500">{changed.length} changed</span>
            <Button loading={saving} disabled={changed.length === 0} onClick={save}>
              Save rates
            </Button>
          </div>
        )
      }
    >
      {result ? (
        <div className="space-y-3">
          <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-900">
            Saved from {formatDay(effectiveFrom)}:{" "}
            {result.changes.map((c) => `${c.item} ${c.from === null ? "—" : fmtMoneyShort(c.from)} → ${fmtMoneyShort(c.to)}`).join(", ")}
          </div>
          {result.unbilledToReprice.length > 0 && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-900 space-y-2">
              <div>
                <b>{result.unbilledToReprice.length} unbilled entries</b> dated on/after {formatDay(effectiveFrom)} were saved with the old
                rate. Total {fmtMoney(sumBefore / 100)} → <b>{fmtMoney(sumAfter / 100)}</b> if re-priced.
              </div>
              <div className="max-h-40 overflow-y-auto text-xs divide-y divide-amber-200/60">
                {result.unbilledToReprice.map((x) => (
                  <div key={x.id} className="flex justify-between py-1">
                    <span>{formatDay(x.entryDate)}</span>
                    <span className="tabular-nums">
                      {fmtMoney(x.currentTotal)} → {fmtMoney(x.newTotal)}
                    </span>
                  </div>
                ))}
              </div>
              <div className="text-xs">Choose “Keep old amounts” if the old rate was agreed for that work.</div>
            </div>
          )}
          {result.billedNotChanged > 0 && (
            <div className="p-3 rounded-xl bg-slate-100 text-sm text-slate-700">
              {result.billedNotChanged} already-billed entries in that period were <b>not</b> changed (bills are locked).
            </div>
          )}
          <ErrorBox text={err} />
        </div>
      ) : (
        <div className="space-y-4">
          <div>
            <label className={labelCls}>New rates apply to work dated from</label>
            <div className="flex gap-2 items-center">
              <input
                type="date"
                value={effectiveFrom === BEGINNING ? "" : effectiveFrom}
                onChange={(e) => setEffectiveFrom(e.target.value || BEGINNING)}
                className={inputCls}
                disabled={effectiveFrom === BEGINNING}
              />
              <label className="flex items-center gap-1.5 text-xs text-slate-600 whitespace-nowrap cursor-pointer">
                <input
                  type="checkbox"
                  checked={effectiveFrom === BEGINNING}
                  onChange={(e) => setEffectiveFrom(e.target.checked ? BEGINNING : localToday())}
                />
                From the beginning
              </label>
            </div>
            <p className="text-[11px] text-slate-500 mt-1">
              Entries before this date keep their rate. Entries already saved are only changed if you choose to re-price them.
            </p>
          </div>

          <div className={`${grid.wrap} border border-slate-400`}>
            <table className={`${grid.table} !border-0`}>
              <thead>
                <tr>
                  <th className={`${grid.th} w-10`}>#</th>
                  <th className={`${grid.th} text-left`}>Item</th>
                  <th className={`${grid.th} text-right`}>Current rate</th>
                  <th className={`${grid.th} text-left hidden sm:table-cell`}>Since</th>
                  <th className={`${grid.th} text-right`}>New rate (₹)</th>
                </tr>
              </thead>
              <tbody>
                {(() => {
                  let n = 0;
                  return CATS.flatMap((cat) => {
                    const list = masters.filter((m) => m.category === cat);
                    if (!list.length) return [];
                    return [
                      <tr key={`h-${cat}`}>
                        <td className={`${grid.thGroup} ${catHead[cat].group} !text-left`} colSpan={5}>
                          {CAT_LABEL[cat]}
                        </td>
                      </tr>,
                      ...list.map((m) => {
                        n += 1;
                        const cur = inForce.get(m.id);
                        const v = values[m.id] ?? "";
                        const isChanged = v.trim() !== "" && Math.round(Number(v) * 100) / 100 !== cur?.rate;
                        return (
                          <tr key={m.id}>
                            <td className={grid.idx}>{n}</td>
                            <td className={`${grid.td} font-medium`}>{m.name}</td>
                            <td className={`${grid.td} ${grid.num}`}>{cur ? fmtMoneyShort(cur.rate) : <span className="text-rose-500">Not set</span>}</td>
                            <td className={`${grid.td} hidden sm:table-cell text-slate-600 whitespace-nowrap`}>
                              {cur ? (cur.effectiveFrom === BEGINNING ? "Start" : formatDay(cur.effectiveFrom)) : ""}
                            </td>
                            <td className={`${grid.td} !p-0 w-32`}>
                              <input
                                type="number"
                                inputMode="decimal"
                                min="0"
                                step="0.01"
                                value={v}
                                onChange={(e) => setValues({ ...values, [m.id]: e.target.value })}
                                className={`w-full h-10 px-2.5 text-right tabular-nums bg-transparent outline-none focus:bg-blue-50 focus:ring-2 focus:ring-inset focus:ring-blue-500 ${isChanged ? "bg-blue-50 font-bold text-blue-700" : ""}`}
                                placeholder="—"
                                aria-label={`New rate for ${m.name}`}
                              />
                            </td>
                          </tr>
                        );
                      }),
                    ];
                  });
                })()}
              </tbody>
            </table>
          </div>

          <ErrorBox text={err} />

          <div>
            <button
              type="button"
              onClick={() => setShowHistory((s) => !s)}
              className="text-sm font-semibold text-blue-600 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <History className="w-4 h-4" /> {showHistory ? "Hide" : "Show"} rate history ({history.length})
            </button>
            {showHistory && (
              <div className={`${grid.wrap} mt-2 border border-slate-400`}>
                <table className={`${grid.table} !border-0`}>
                  <thead>
                    <tr>
                      <th className={`${grid.th} w-10`}>#</th>
                      <th className={`${grid.th} text-left`}>Item</th>
                      <th className={`${grid.th} text-right`}>Rate</th>
                      <th className={`${grid.th} text-left`}>Applies from</th>
                      {isAdmin && <th className={`${grid.th} w-10`} />}
                    </tr>
                  </thead>
                  <tbody>
                    {history.length === 0 ? (
                      <tr>
                        <td className={`${grid.td} text-center text-slate-500`} colSpan={isAdmin ? 5 : 4}>
                          No rates yet.
                        </td>
                      </tr>
                    ) : (
                      history.map((r, i) => (
                        <tr key={r.id}>
                          <td className={grid.idx}>{i + 1}</td>
                          <td className={`${grid.td} font-medium`}>{r.name}</td>
                          <td className={`${grid.td} ${grid.num}`}>{fmtMoneyShort(r.rate)}</td>
                          <td className={`${grid.td} whitespace-nowrap`}>{r.effectiveFrom === BEGINNING ? "Start" : formatDay(r.effectiveFrom)}</td>
                          {isAdmin && (
                            <td className={`${grid.td} text-center !p-1`}>
                              <button
                                type="button"
                                onClick={() => deleteRate(r)}
                                className="p-1 rounded text-rose-600 hover:bg-rose-50 cursor-pointer"
                                aria-label="Remove rate"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          )}
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </Sheet>
  );
}
