import { NextRequest, NextResponse } from "next/server";
import { PassThrough, Readable } from "node:stream";
import { requireAdmin, requireAuth } from "@/lib/auth";
import { handleApiError, HttpError, readDayParam } from "@/lib/api-utils";
import { DATASET_ORDER, DATASETS, Filters } from "@/lib/datasets";
import { writeWorkbook } from "@/lib/excel";
import { formatDay, todayIST } from "@/lib/dates";
import { logAudit } from "@/lib/audit";
import { prisma } from "@/lib/prisma";

// a big month/export can take a while; hosts like Vercel stop a request after this many seconds
export const maxDuration = 60;

/**
 * Excel (.xlsx) download — EVERY matching record, streamed (no row limit).
 *   ?table=entries|payments|bills|customers|expenses|rates|items   one table, all filtered rows
 *   ?table=all                                                      every table, one sheet each (admin)
 * Optional filters: from, to, customerId, search.
 * If something fails halfway the download is aborted (the browser shows a failed download),
 * so a half-empty file can never be mistaken for a complete one.
 */
export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const table = sp.get("table") || "";
    const session = table === "all" ? await requireAdmin() : await requireAuth();

    const filters: Filters = {
      from: readDayParam(sp, "from"),
      to: readDayParam(sp, "to"),
      customerId: sp.get("customerId") || undefined,
      search: sp.get("search")?.trim() || undefined,
    };

    const datasets = table === "all" ? DATASET_ORDER : DATASETS[table] ? [DATASETS[table]] : null;
    if (!datasets) throw new HttpError(404, "Unknown table");

    // "All tables" is a full data backup: ignore screen filters so nothing is missed.
    const f: Filters = table === "all" ? {} : filters;
    const range = f.from || f.to ? ` ${f.from ? formatDay(f.from) : "start"} to ${f.to ? formatDay(f.to) : "today"}` : "";
    const subtitle = `Sree Maa Digi Press — exported ${formatDay(todayIST())}${range}`;

    const pass = new PassThrough();
    void (async () => {
      try {
        const counts = await writeWorkbook(pass, datasets.map((dataset) => ({ dataset, filters: f })), subtitle);
        const total = Object.values(counts).reduce((s, n) => s + n, 0);
        await logAudit(
          prisma,
          session,
          "EXPORT",
          "Export",
          null,
          `Downloaded Excel: ${datasets.map((d) => `${d.label} (${counts[d.key] ?? 0})`).join(", ")} — ${total} rows`
        );
      } catch (error) {
        console.error("Export failed:", error);
        pass.destroy(error instanceof Error ? error : new Error("Export failed"));
      }
    })();

    const name = table === "all" ? "SreeMaa_All_Data" : `SreeMaa_${datasets[0].label.replace(/\s+/g, "_")}`;
    return new NextResponse(Readable.toWeb(pass) as unknown as ReadableStream, {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${name}_${todayIST()}.xlsx"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
