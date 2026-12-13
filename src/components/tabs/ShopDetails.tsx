"use client";

import React, { useState } from "react";
import { Store } from "lucide-react";
import { useApi, mutate } from "@/lib/client";
import { Button, Card, inputCls, labelCls, useToast } from "@/components/ui/kit";

interface Business {
  name: string;
  tagline: string;
  address: string | null;
  phone: string | null;
  email: string | null;
  gstNumber: string | null;
  gstRate: number;
}

/** Shop details printed on every invoice / statement, and the GST % for the invoice breakup (admin). */
export function ShopDetails() {
  const { data, loading } = useApi<{ business: Business }>("/api/settings");
  if (loading || !data) return <Card className="p-4 text-sm text-slate-500">Loading shop details…</Card>;
  return <ShopForm key={JSON.stringify(data.business)} initial={data.business} />;
}

function ShopForm({ initial }: { initial: Business }) {
  const toast = useToast();
  const [f, setF] = useState({
    name: initial.name,
    tagline: initial.tagline,
    address: initial.address ?? "",
    phone: initial.phone ?? "",
    email: initial.email ?? "",
    gstNumber: initial.gstNumber ?? "",
    gstRate: String(initial.gstRate),
  });
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const rate = Number(f.gstRate || 0);
    if (!Number.isFinite(rate) || rate < 0 || rate > 40) return toast("GST % must be between 0 and 40.", "error");
    setSaving(true);
    try {
      await mutate("PATCH", "/api/settings", { ...f, gstRate: rate }, ["/api/settings"]);
      toast("Shop details saved. New invoices will use them.");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not save", "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <form onSubmit={save} className="p-4 space-y-3">
        <div className="flex items-center gap-2">
          <Store className="w-4 h-4 text-blue-600" />
          <div>
            <div className="font-semibold text-slate-900">Shop details (printed on invoices &amp; statements)</div>
            <div className="text-xs text-slate-500">Address, phone and GSTIN appear in the invoice header.</div>
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className={labelCls}>Shop name *</label>
            <input required className={inputCls} value={f.name} onChange={set("name")} />
          </div>
          <div>
            <label className={labelCls}>Tagline</label>
            <input className={inputCls} value={f.tagline} onChange={set("tagline")} />
          </div>
          <div className="sm:col-span-2">
            <label className={labelCls}>Address</label>
            <input className={inputCls} value={f.address} onChange={set("address")} placeholder="Shop no, street, city, PIN" />
          </div>
          <div>
            <label className={labelCls}>Phone</label>
            <input className={inputCls} value={f.phone} onChange={set("phone")} />
          </div>
          <div>
            <label className={labelCls}>Email</label>
            <input type="email" className={inputCls} value={f.email} onChange={set("email")} />
          </div>
          <div>
            <label className={labelCls}>GSTIN (leave empty if not registered)</label>
            <input className={inputCls} value={f.gstNumber} onChange={set("gstNumber")} placeholder="e.g. 29ABCDE1234F1Z5" />
          </div>
          <div>
            <label className={labelCls}>GST % already included in your rates (0 = no GST)</label>
            <input inputMode="decimal" className={inputCls} value={f.gstRate} onChange={set("gstRate")} />
          </div>
        </div>
        <p className="text-xs text-slate-500">
          With GST %, new invoices show Taxable value + CGST + SGST inside the same total — customer balances and old invoices do not change.
        </p>
        <div className="flex justify-end">
          <Button type="submit" loading={saving}>Save shop details</Button>
        </div>
      </form>
    </Card>
  );
}
