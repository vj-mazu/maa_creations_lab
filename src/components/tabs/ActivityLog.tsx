"use client";

import React, { useState } from "react";
import { History } from "lucide-react";
import { Pagination } from "@/components/ui/Pagination";
import { Badge, Card, Chips, Empty, ErrorBox, SearchInput, Skeleton, Tone } from "@/components/ui/kit";
import { qs, useApi, useDebounced, usePage } from "@/lib/client";

interface AuditRow {
  id: string;
  userName: string;
  action: string;
  entity: string;
  summary: string;
  createdAt: string;
}

const ACTION_TONE: Record<string, Tone> = {
  CREATE: "green",
  UPDATE: "blue",
  DELETE: "red",
  CANCEL: "red",
  REPRICE: "amber",
  RATE_CHANGE: "indigo",
  RATE_DELETE: "red",
  EXPORT: "slate",
};

/** Admin: who changed what, newest first. */
export function ActivityLog() {
  const [entity, setEntity] = useState("");
  const [search, setSearch] = useState("");
  const debounced = useDebounced(search, 300);
  const [page, setPage] = usePage([entity, debounced].join("|"));
  const { data, error, loading, reload } = useApi<{ items: AuditRow[]; total: number; totalPages: number }>(
    `/api/audit?${qs({ page, pageSize: 25, entity, search: debounced })}`
  );

  return (
    <div className="space-y-3 pt-4">
      <div>
        <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
          <History className="w-5 h-5" /> Activity log
        </h3>
        <p className="text-sm text-slate-500">Every change to entries, bills, payments, rates and customers.</p>
      </div>
      <Card className="p-3 space-y-2">
        <SearchInput value={search} onChange={setSearch} placeholder="Search activity or user…" />
        <Chips
          value={entity}
          onChange={setEntity}
          options={[
            { value: "", label: "All" },
            { value: "Entry", label: "Entries" },
            { value: "Bill", label: "Bills" },
            { value: "Payment", label: "Payments" },
            { value: "Customer", label: "Customers & rates" },
          ]}
        />
      </Card>
      <ErrorBox text={error} onRetry={reload} />
      <Card className="overflow-hidden">
        {loading ? (
          <Skeleton rows={4} />
        ) : !data || data.items.length === 0 ? (
          <Empty title="No activity yet" />
        ) : (
          <div className="divide-y divide-slate-100">
            {data.items.map((a) => (
              <div key={a.id} className="px-4 py-2.5">
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <Badge tone={ACTION_TONE[a.action] ?? "slate"}>{a.action.replace("_", " ")}</Badge>
                  <span>{a.entity}</span>
                  <span>·</span>
                  <span>{a.userName}</span>
                  <span className="ml-auto whitespace-nowrap">
                    {new Date(a.createdAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
                  </span>
                </div>
                <div className="text-sm text-slate-800 mt-1">{a.summary}</div>
              </div>
            ))}
          </div>
        )}
        {data && <Pagination page={page} totalPages={data.totalPages} total={data.total} pageSize={25} onPageChange={setPage} />}
      </Card>
    </div>
  );
}
