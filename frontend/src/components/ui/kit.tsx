"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Download, Loader2, Search, X } from "lucide-react";
import { addDays, endOfMonth, formatDay, localToday, startOfMonth } from "@/lib/dates";
import { useApi } from "@/lib/client";

/* ------------------------------------------------- phone back button */

/**
 * Makes the phone/browser Back button close the top-most open layer
 * (a sheet, or a customer's account page) instead of leaving the screen.
 * One history entry is kept while any layer is open.
 */
const layerStack: { id: number; close: () => void }[] = [];
let layerSeq = 0;
let sentinel = false;
let ignorePop = false;
let suspended = false;
let afterPop: (() => void) | null = null;
let syncTimer: ReturnType<typeof setTimeout> | undefined;

function syncHistory() {
  clearTimeout(syncTimer);
  if (suspended) return;
  // deferred, so closing one sheet and opening the next in the same tick nets out
  syncTimer = setTimeout(() => {
    if (layerStack.length > 0 && !sentinel) {
      window.history.pushState({ smcLayer: true }, "");
      sentinel = true;
    } else if (layerStack.length === 0 && sentinel) {
      sentinel = false;
      ignorePop = true;
      window.history.back();
    }
  }, 0);
}

if (typeof window !== "undefined") {
  window.addEventListener(
    "popstate",
    (e) => {
      if (ignorePop) {
        ignorePop = false;
        e.stopImmediatePropagation();
        const fn = afterPop;
        afterPop = null;
        if (fn) {
          fn();
          // let React unmount/mount layers for the new screen, then resync
          setTimeout(() => {
            suspended = false;
            syncHistory();
          }, 50);
        }
        return;
      }
      if (sentinel) {
        sentinel = false;
        const top = layerStack[layerStack.length - 1];
        if (top) {
          e.stopImmediatePropagation();
          top.close();
          syncHistory();
        }
      }
    },
    true
  );
}

/** Navigate away (e.g. switch tab): drop the layer history entry first, then run `fn`. */
export function leaveLayers(fn: () => void) {
  if (!sentinel || typeof window === "undefined") {
    fn();
    return;
  }
  clearTimeout(syncTimer);
  suspended = true;
  sentinel = false;
  ignorePop = true;
  afterPop = fn;
  window.history.back();
}

export function useBackLayer(active: boolean, onClose: () => void) {
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });
  useEffect(() => {
    if (!active) return;
    const id = ++layerSeq;
    layerStack.push({ id, close: () => closeRef.current() });
    syncHistory();
    return () => {
      const i = layerStack.findIndex((l) => l.id === id);
      if (i >= 0) layerStack.splice(i, 1);
      syncHistory();
    };
  }, [active]);
}

/* ----------------------------------------------------------------- styles */

export const inputCls =
  "w-full h-10 sm:h-9 px-2.5 text-base sm:text-xs border border-slate-300 rounded-md bg-white text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 disabled:bg-slate-100 disabled:text-slate-500";
export const labelCls = "block text-xs font-medium text-slate-700 mb-1";

type BtnVariant = "primary" | "secondary" | "ghost" | "danger" | "success";
const btnVariants: Record<BtnVariant, string> = {
  primary: "bg-blue-600 text-white hover:bg-blue-700 active:bg-blue-800 shadow-sm",
  secondary: "bg-white text-slate-700 border border-slate-300 hover:bg-slate-50 active:bg-slate-100 shadow-sm",
  ghost: "text-slate-700 hover:bg-slate-100 active:bg-slate-200",
  danger: "bg-red-600 text-white hover:bg-rose-700 active:bg-rose-800",
  success: "bg-emerald-600 text-white hover:bg-emerald-700 active:bg-emerald-800 shadow-sm",
};

export function Button({
  variant = "primary",
  size = "md",
  loading,
  className = "",
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: BtnVariant;
  size?: "sm" | "md";
  loading?: boolean;
}) {
  const sz = size === "sm" ? "h-9 sm:h-7 px-2.5 text-xs" : "h-11 sm:h-9 px-3.5 text-sm sm:text-xs";
  return (
    <button
      type="button"
      {...props}
      disabled={props.disabled || loading}
      className={`inline-flex items-center justify-center gap-1.5 rounded-md font-medium transition select-none cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${sz} ${btnVariants[variant]} ${className}`}
    >
      {loading && <Loader2 className="w-4 h-4 animate-spin" />}
      {children}
    </button>
  );
}

/* ------------------------------------------------- bordered (Excel-style) tables */

/** Class names for tables with a visible border around every cell and row. */
export const grid = {
  wrap: "overflow-x-auto bg-white",
  table: "w-full border-collapse text-xs text-slate-700 border border-slate-300",
  th: "border border-blue-500 bg-blue-600 px-[0.65rem] py-[0.45rem] text-[11px] uppercase tracking-[0.03em] font-semibold text-white whitespace-nowrap",
  thGroup: "border border-blue-600 bg-blue-700 px-[0.65rem] py-[0.45rem] text-[11px] uppercase tracking-[0.03em] font-semibold text-white whitespace-nowrap text-center",
  td: "border border-slate-200 px-[0.65rem] py-[0.45rem]",
  idx: "border border-slate-200 px-[0.65rem] py-[0.45rem] text-center text-slate-500 tabular-nums w-10",
  num: "text-right tabular-nums",
  foot: "border border-slate-200 bg-slate-100 px-[0.65rem] py-[0.45rem] font-bold text-slate-900",
  row: "hover:bg-blue-50/40",
};

/** Kept for compatibility: headers now all use the same light style as the reference design. */
export const catHead = {
  SHEET: { group: "", sub: "" },
  COVER_PAGE: { group: "", sub: "" },
  SPECIAL_SHEET: { group: "", sub: "" },
  money: "",
} as const;

/** Download the current table as an Excel (.xlsx) file. */
export function ExportButton({
  table,
  params = {},
  label = "Excel",
  size = "md",
}: {
  table: "entries" | "payments" | "bills" | "customers" | "expenses" | "rates" | "items" | "all";
  params?: Record<string, string | undefined>;
  label?: string;
  size?: "sm" | "md";
}) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  async function go() {
    setBusy(true);
    try {
      const q = new URLSearchParams({ table });
      for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
      const res = await fetch(`/api/export?${q}`);
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error((d as { error?: string }).error || "Download failed");
      }
      const blob = await res.blob();
      const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? `${table}.xlsx`;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
      toast("Excel downloaded");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button variant="secondary" size={size} loading={busy} onClick={go}>
      <Download className="w-4 h-4" /> {label}
    </Button>
  );
}

/* ------------------------------------------------------------------ toast */

type Toast = { id: number; text: string; tone: "ok" | "error" };
const ToastCtx = createContext<(text: string, tone?: "ok" | "error") => void>(() => {});

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string, tone: "ok" | "error" = "ok") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === "error" ? 5000 : 2500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="fixed z-[70] left-0 right-0 bottom-[calc(76px+env(safe-area-inset-bottom))] lg:bottom-6 flex flex-col items-center gap-2 px-4 pointer-events-none">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`pointer-events-auto max-w-md w-full sm:w-auto px-4 py-3 rounded-xl shadow-lg text-sm font-medium flex items-start gap-2 animate-[toastIn_.18s_ease-out] ${
              t.tone === "ok" ? "bg-slate-900 text-white" : "bg-rose-600 text-white"
            }`}
          >
            {t.tone === "ok" ? <Check className="w-4 h-4 mt-0.5 shrink-0" /> : <X className="w-4 h-4 mt-0.5 shrink-0" />}
            <span>{t.text}</span>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export const useToast = () => useContext(ToastCtx);

/* ---------------------------------------------------------- sheet / modal */

/** Bottom sheet on phones, centred dialog on larger screens. */
export function Sheet({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  size = "md",
}: {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  size?: "md" | "lg" | "xl";
}) {
  useBackLayer(open, onClose);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  if (!open) return null;
  const w = size === "xl" ? "sm:max-w-4xl" : size === "lg" ? "sm:max-w-2xl" : "sm:max-w-lg";
  return (
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-slate-900/50 animate-[fadeIn_.15s_ease-out]" onClick={onClose} />
      <div
        className={`relative w-full ${w} bg-white rounded-t-3xl sm:rounded-xl shadow-2xl max-h-[92dvh] sm:max-h-[88vh] flex flex-col animate-[sheetUp_.22s_cubic-bezier(.2,.8,.2,1)] sm:animate-[fadeIn_.15s_ease-out]`}
      >
        <div className="sm:hidden flex justify-center pt-2.5">
          <div className="h-1.5 w-10 rounded-full bg-slate-300" />
        </div>
        <div className="px-5 pt-3 sm:pt-3.5 pb-3 border-b border-slate-200 flex items-start justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h3 className="font-semibold text-slate-900 text-base sm:text-sm truncate">{title}</h3>
            {subtitle && <div className="text-xs text-slate-500 mt-0.5">{subtitle}</div>}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 -mr-2 rounded-full text-slate-500 hover:bg-slate-100 cursor-pointer"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="overflow-y-auto overscroll-contain px-5 py-4 flex-1">{children}</div>
        {footer && (
          <div className="px-5 py-3 border-t border-slate-100 bg-slate-50 rounded-b-xl shrink-0 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:pb-3">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------- display */

const toneCls = {
  slate: "bg-slate-100 text-slate-700 border-slate-200",
  green: "bg-emerald-50 text-emerald-700 border-emerald-200",
  red: "bg-red-50 text-red-700 border-red-200",
  amber: "bg-amber-50 text-amber-700 border-amber-200",
  indigo: "bg-blue-50 text-blue-700 border-blue-200",
  blue: "bg-blue-50 text-blue-700 border-blue-200",
};
export type Tone = keyof typeof toneCls;

export function Badge({ tone = "slate", children, className = "" }: { tone?: Tone; children: React.ReactNode; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-medium whitespace-nowrap ${toneCls[tone]} ${className}`}>
      {children}
    </span>
  );
}

export function PayStatusBadge({ status }: { status: string }) {
  const map: Record<string, [Tone, string]> = {
    PAID: ["green", "PAID"],
    PARTIAL: ["amber", "PARTIALLY PAID"],
    PENDING: ["red", "PENDING"],
    CANCELLED: ["slate", "CANCELLED"],
  };
  const [tone, label] = map[status] ?? ["slate", status];
  return <Badge tone={tone}>{label}</Badge>;
}

export function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <div className={`bg-white rounded-lg border border-slate-200 shadow-sm ${className}`}>{children}</div>;
}

export function Stat({
  label,
  value,
  hint,
  tone = "slate",
  icon,
}: {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  tone?: "slate" | "red" | "green" | "indigo" | "amber";
  icon?: React.ReactNode;
}) {
  const valueTone = {
    slate: "text-slate-900",
    red: "text-red-600",
    green: "text-emerald-700",
    indigo: "text-slate-900",
    amber: "text-amber-700",
  }[tone];
  const tile = {
    slate: "bg-slate-100 text-slate-600",
    red: "bg-rose-50 text-rose-600",
    green: "bg-emerald-50 text-emerald-600",
    indigo: "bg-blue-50 text-blue-600",
    amber: "bg-amber-50 text-amber-600",
  }[tone];
  return (
    <Card className="p-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[11px] font-medium text-slate-500 truncate">{label}</div>
          <div className={`mt-1 text-base font-bold tabular-nums truncate ${valueTone}`}>{value}</div>
          {hint && <div className="text-[11px] text-slate-400 mt-0.5 truncate">{hint}</div>}
        </div>
        {icon && <div className={`hidden sm:flex rounded-lg p-2 shrink-0 [&_svg]:w-4 [&_svg]:h-4 ${tile}`}>{icon}</div>}
      </div>
    </Card>
  );
}

export function Empty({ icon, title, hint, action }: { icon?: React.ReactNode; title: string; hint?: string; action?: React.ReactNode }) {
  return (
    <div className="py-12 px-6 text-center">
      {icon && <div className="mx-auto mb-3 w-12 h-12 rounded-lg bg-slate-100 text-slate-400 flex items-center justify-center">{icon}</div>}
      <div className="font-semibold text-slate-700">{title}</div>
      {hint && <div className="text-sm text-slate-500 mt-1">{hint}</div>}
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}

export function ErrorBox({ text, onRetry }: { text?: string; onRetry?: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  // a form error can appear below the visible part of a scrolling popup: bring it into view
  useEffect(() => {
    if (text && !onRetry) box.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [text, onRetry]);
  if (!text) return null;
  return (
    <div ref={box} className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-sm text-rose-700 flex items-start justify-between gap-3">
      <span>{text}</span>
      {onRetry && (
        <button type="button" onClick={onRetry} className="font-semibold underline cursor-pointer shrink-0">
          Retry
        </button>
      )}
    </div>
  );
}

export function Skeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="p-4 space-y-3">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="h-14 rounded-xl bg-slate-100 animate-pulse" />
      ))}
    </div>
  );
}

/** Segmented chips (filters). Scrolls horizontally on small screens. */
export function Chips<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: React.ReactNode }[];
}) {
  return (
    <div className="flex gap-1.5 overflow-x-auto no-scrollbar -mx-1 px-1 py-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          className={`shrink-0 h-8 px-3 rounded-full text-xs font-semibold transition cursor-pointer ${
            value === o.value
              ? "bg-slate-900 text-white"
              : "bg-white text-slate-600 border border-slate-200 hover:bg-slate-50"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function SearchInput({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}) {
  return (
    <div className="relative">
      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={`${inputCls} pl-9 pr-9`}
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange("")}
          className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-full text-slate-400 hover:bg-slate-100 cursor-pointer"
          aria-label="Clear search"
        >
          <X className="w-4 h-4" />
        </button>
      )}
    </div>
  );
}

/* --------------------------------------------------------- date range */

export type RangePreset = "today" | "yesterday" | "7d" | "month" | "lastmonth" | "all" | "custom";
export interface DateRange {
  preset: RangePreset;
  from: string;
  to: string;
}

export function rangeFor(preset: RangePreset, custom?: { from: string; to: string }): DateRange {
  const t = localToday();
  switch (preset) {
    case "today":
      return { preset, from: t, to: t };
    case "yesterday": {
      const y = addDays(t, -1);
      return { preset, from: y, to: y };
    }
    case "7d":
      return { preset, from: addDays(t, -6), to: t };
    case "month":
      return { preset, from: startOfMonth(t), to: t };
    case "lastmonth": {
      const lm = addDays(startOfMonth(t), -1);
      return { preset, from: startOfMonth(lm), to: endOfMonth(lm) };
    }
    case "all":
      return { preset, from: "", to: "" };
    default:
      return { preset: "custom", from: custom?.from ?? startOfMonth(t), to: custom?.to ?? t };
  }
}

export function DateRangeBar({
  value,
  onChange,
  presets = ["today", "yesterday", "7d", "month", "lastmonth", "all", "custom"],
}: {
  value: DateRange;
  onChange: (r: DateRange) => void;
  presets?: RangePreset[];
}) {
  const labels: Record<RangePreset, string> = {
    today: "Today",
    yesterday: "Yesterday",
    "7d": "Last 7 days",
    month: "This month",
    lastmonth: "Last month",
    all: "All time",
    custom: "Custom",
  };
  return (
    <div className="space-y-2">
      <Chips
        value={value.preset}
        onChange={(p) => onChange(rangeFor(p, { from: value.from || localToday(), to: value.to || localToday() }))}
        options={presets.map((p) => ({ value: p, label: labels[p] }))}
      />
      {value.preset === "custom" && (
        <div className="grid grid-cols-2 gap-2">
          <input
            type="date"
            value={value.from}
            max={value.to || undefined}
            onChange={(e) => onChange({ ...value, from: e.target.value })}
            className={inputCls}
            aria-label="From date"
          />
          <input
            type="date"
            value={value.to}
            min={value.from || undefined}
            onChange={(e) => onChange({ ...value, to: e.target.value })}
            className={inputCls}
            aria-label="To date"
          />
        </div>
      )}
    </div>
  );
}

export function rangeLabel(r: { from: string; to: string }) {
  if (!r.from && !r.to) return "All time";
  if (r.from === r.to) return formatDay(r.from);
  return `${r.from ? formatDay(r.from) : "Start"} – ${r.to ? formatDay(r.to) : "Today"}`;
}

/* ------------------------------------------------------ customer picker */

export interface CustomerOption {
  id: string;
  name: string;
  phone?: string | null;
  isActive?: boolean;
}

export function useCustomerOptions(includeInactive = false) {
  const { data } = useApi<{ items: CustomerOption[] }>(
    `/api/customers?all=true${includeInactive ? "&includeInactive=true" : ""}`
  );
  return data?.items ?? [];
}

/** Searchable customer dropdown (works well with a phone keyboard). */
export function CustomerPicker({
  value,
  onChange,
  allowAll,
  placeholder = "Select customer",
  autoFocus,
}: {
  value: string;
  onChange: (id: string) => void;
  allowAll?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  const customers = useCustomerOptions(allowAll);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const boxRef = useRef<HTMLDivElement>(null);
  const selected = customers.find((c) => c.id === value);

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    const list = s
      ? customers.filter((c) => c.name.toLowerCase().includes(s) || (c.phone ?? "").includes(s))
      : customers;
    return list.slice(0, 80);
  }, [customers, q]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  function pick(id: string) {
    onChange(id);
    setOpen(false);
    setQ("");
  }

  return (
    <div className="relative" ref={boxRef}>
      <button
        type="button"
        autoFocus={autoFocus}
        onClick={() => setOpen((o) => !o)}
        className={`${inputCls} flex items-center justify-between text-left cursor-pointer`}
      >
        <span className={`truncate ${selected || (allowAll && !value) ? "text-slate-900" : "text-slate-400"}`}>
          {selected ? selected.name : allowAll && !value ? "All customers" : placeholder}
        </span>
        <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
      </button>
      {open && (
        <div className="absolute z-[65] mt-1 w-full min-w-[16rem] bg-white rounded-xl border border-slate-200 shadow-xl overflow-hidden">
          <div className="p-2 border-b border-slate-100">
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search name or phone…"
              className={inputCls}
              onKeyDown={(e) => {
                if (e.key === "Enter" && filtered[0]) {
                  e.preventDefault();
                  pick(filtered[0].id);
                }
              }}
            />
          </div>
          <div className="max-h-64 overflow-y-auto overscroll-contain">
            {allowAll && (
              <button type="button" onClick={() => pick("")} className="w-full text-left px-3 py-2.5 text-sm hover:bg-slate-50 cursor-pointer font-medium text-slate-700">
                All customers
              </button>
            )}
            {filtered.length === 0 ? (
              <div className="px-3 py-4 text-sm text-slate-400 text-center">No customers found</div>
            ) : (
              filtered.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => pick(c.id)}
                  className={`w-full text-left px-3 py-2.5 text-sm hover:bg-slate-50 cursor-pointer flex items-center justify-between gap-2 ${
                    c.id === value ? "bg-blue-50" : ""
                  }`}
                >
                  <span className="truncate">
                    <span className="font-medium text-slate-900">{c.name}</span>
                    {c.isActive === false && <span className="ml-1.5 text-xs text-slate-400">(inactive)</span>}
                  </span>
                  {c.phone && <span className="text-xs text-slate-400 shrink-0">{c.phone}</span>}
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function PageHeader({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle?: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-lg font-bold text-slate-900">{title}</h1>
        {subtitle && <p className="text-xs text-slate-500">{subtitle}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

/** Floating action button for phones. */
export function Fab({ onClick, label, icon }: { onClick: () => void; label: string; icon: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="sm:hidden fixed z-40 right-4 bottom-[calc(84px+env(safe-area-inset-bottom))] h-14 pl-4 pr-5 rounded-full bg-blue-600 text-white shadow-lg shadow-blue-600/30 flex items-center gap-2 font-semibold active:scale-95 transition cursor-pointer"
    >
      {icon}
      {label}
    </button>
  );
}
