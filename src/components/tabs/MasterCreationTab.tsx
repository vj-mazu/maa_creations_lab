"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Plus, Pencil, Trash2, Search, Check, X } from "lucide-react";
import { Pagination } from "@/components/ui/Pagination";
import { confirmDialog } from "@/components/ui/dialog";
import { useIsAdmin } from "@/components/user-context";
import { invalidate } from "@/lib/client";

type MasterCategory = "SHEET" | "COVER_PAGE" | "SPECIAL_SHEET";

interface MasterItem {
  id: string;
  category: MasterCategory;
  name: string;
  isActive: boolean;
  createdAt: string;
}

const SUB_TABS: { key: MasterCategory; label: string; hint: string }[] = [
  {
    key: "SHEET",
    label: "Sheets",
    hint: "Create sheet names only. Charged per page based on each customer's rate.",
  },
  {
    key: "COVER_PAGE",
    label: "Cover Pages",
    hint: "Create cover page names only. Charged per unit based on each customer's rate.",
  },
  {
    key: "SPECIAL_SHEET",
    label: "Special Sheets",
    hint: "Create special sheet names only. Charged per unit based on each customer's rate.",
  },
];

export function MasterCreationTab() {
  const isAdmin = useIsAdmin();
  const [category, setCategory] = useState<MasterCategory>("SHEET");
  const [items, setItems] = useState<MasterItem[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState("");
  const [newName, setNewName] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const pageSize = 10;

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const qs = new URLSearchParams({
        category,
        page: String(page),
        pageSize: String(pageSize),
        search,
      });
      const res = await fetch(`/api/masters?${qs}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load");
      setItems(data.items);
      setTotal(data.total);
      setTotalPages(data.totalPages);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error loading items");
    } finally {
      setLoading(false);
    }
  }, [category, page, search]);

  useEffect(() => {
    // start after render; a newer filter change cancels the older load
    const t = setTimeout(load, 0);
    return () => clearTimeout(t);
  }, [load]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!newName.trim()) return;
    setError("");
    try {
      const res = await fetch("/api/masters", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category, name: newName.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to create");
      setNewName("");
      setPage(1);
      load();
      invalidate("/api/masters", "/api/customers");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to create");
    }
  }

  async function handleSaveEdit(id: string) {
    if (!editingName.trim()) return;
    setError("");
    try {
      const res = await fetch(`/api/masters/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: editingName.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to update");
      setEditingId(null);
      load();
      invalidate("/api/masters", "/api/customers");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to update");
    }
  }

  async function handleToggleActive(item: MasterItem) {
    try {
      const res = await fetch(`/api/masters/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: !item.isActive }),
      });
      if (res.ok) {
        load();
        invalidate("/api/masters", "/api/customers");
      }
    } catch {
      // ignore
    }
  }

  async function handleDelete(id: string) {
    if (!(await confirmDialog({ title: "Delete this item?", confirmLabel: "Delete", danger: true }))) return;
    setError("");
    try {
      const res = await fetch(`/api/masters/${id}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to delete");
      load();
      invalidate("/api/masters", "/api/customers");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to delete");
    }
  }

  const activeMeta = SUB_TABS.find((t) => t.key === category)!;

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-bold text-slate-900">Master Items</h2>
        <p className="text-sm text-slate-500">
          Sheets, cover pages and special sheets. Rates are set per customer. Items already used cannot be deleted — deactivate them instead (old bills keep the name).
        </p>
      </div>

      {/* Sub-tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        {SUB_TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => {
              setCategory(t.key);
              setPage(1);
              setEditingId(null);
            }}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition cursor-pointer ${
              category === t.key
                ? "bg-blue-600 text-white shadow-sm"
                : "bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="bg-blue-50/60 border border-blue-100 rounded-xl px-4 py-2.5 text-xs text-blue-800">
        {activeMeta.hint}
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
          {error}
        </div>
      )}

      {/* Add & Search Bar */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <form onSubmit={handleCreate} className="flex gap-2">
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder={`Enter ${activeMeta.label.slice(0, -1)} name...`}
            className="flex-1 px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium cursor-pointer shrink-0"
          >
            <Plus className="w-4 h-4" />
            Add
          </button>
        </form>

        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder={`Search ${activeMeta.label.toLowerCase()}...`}
            className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
      </div>

      {/* Table */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-blue-600 text-white text-[11px] font-semibold tracking-[0.03em] uppercase [&_th]:border [&_th]:border-blue-500 [&_th]:whitespace-nowrap">
              <tr>
                <th className="px-[0.65rem] py-[0.45rem]">Name</th>
                <th className="px-[0.65rem] py-[0.45rem]">Status</th>
                <th className="px-[0.65rem] py-[0.45rem] text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={3} className="px-4 py-8 text-center text-slate-400">
                    Loading...
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={3} className="px-4 py-8 text-center text-slate-400">
                    No items found. Add your first {activeMeta.label.slice(0, -1).toLowerCase()} above.
                  </td>
                </tr>
              ) : (
                items.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/60">
                    <td className="px-4 py-3 font-medium text-slate-900">
                      {editingId === item.id ? (
                        <input
                          type="text"
                          value={editingName}
                          onChange={(e) => setEditingName(e.target.value)}
                          className="px-2.5 py-1 border border-blue-400 rounded-md text-sm w-full max-w-xs focus:outline-none"
                        />
                      ) : (
                        item.name
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() => handleToggleActive(item)}
                        className={`px-2.5 py-0.5 rounded-full text-xs font-medium cursor-pointer ${
                          item.isActive
                            ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                            : "bg-slate-100 text-slate-600 border border-slate-200"
                        }`}
                      >
                        {item.isActive ? "Active" : "Inactive"}
                      </button>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {editingId === item.id ? (
                          <>
                            <button
                              type="button"
                              onClick={() => handleSaveEdit(item.id)}
                              className="p-1.5 rounded-lg text-emerald-600 hover:bg-emerald-50 cursor-pointer"
                              title="Save"
                            >
                              <Check className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
                              title="Cancel"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingId(item.id);
                                setEditingName(item.name);
                              }}
                              className="p-1.5 rounded-lg text-slate-600 hover:bg-slate-100 cursor-pointer"
                              title="Edit"
                            >
                              <Pencil className="w-4 h-4" />
                            </button>
                            {isAdmin && (
                              <button
                                type="button"
                                onClick={() => handleDelete(item.id)}
                                className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 cursor-pointer"
                                title="Delete"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <Pagination
          page={page}
          totalPages={totalPages}
          total={total}
          pageSize={pageSize}
          onPageChange={setPage}
        />
      </div>
    </div>
  );
}
