import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, requireAuth } from "@/lib/auth";
import { handleApiError, HttpError, readDayParam } from "@/lib/api-utils";
import { DATASET_ORDER, DATASETS, Filters } from "@/lib/datasets";
import { buildWorkbook } from "@/lib/excel";
import { formatDay, todayIST } from "@/lib/dates";
import { logAudit } from "@/lib/audit";
import { prisma } from "@/lib/prisma";

/**
 * Excel (.xlsx) download.
 *   ?table=entries|payments|bills|customers|expenses|rates|items   one sheet, all filtered rows
 *   ?table=all                                                      every table, one sheet each (admin)
 * Optional filters: from, to, customerId, search.
 */
export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const table = sp.get("table") || "";
    const session = table === "all" ? await requireAdmin() : await requireAuth();

    const filters = {
      from: readDayParam(sp, "from"),
      to: readDayParam(sp, "to"),
      customerId: sp.get("customerId") || undefined,
      search: sp.get("search")?.trim() || undefined,
    };

    const datasets = table === "all" ? DATASET_ORDER : DATASETS[table] ? [DATASETS[table]] : null;
    if (!datasets) throw new HttpError(404, "Unknown table");

    // "All tables" is a full data backup: ignore screen filters so nothing is missed.
    const f: Filters = table === "all" ? {} : filters;
    const parts = await Promise.all(datasets.map(async (dataset) => ({ dataset, loaded: await dataset.load(f) })));

    const range = f.from || f.to ? ` ${f.from ? formatDay(f.from) : "start"} to ${f.to ? formatDay(f.to) : "today"}` : "";
    const buffer = await buildWorkbook(parts, `Sree Maa Digi Press — exported ${formatDay(todayIST())}${range}`);

    await logAudit(
      prisma,
      session,
      "EXPORT",
      "Export",
      null,
      `Downloaded Excel: ${datasets.map((d) => d.label).join(", ")} (${parts.reduce((s, p) => s + p.loaded.total, 0)} rows)`
    );

    const name = table === "all" ? "SreeMaa_All_Data" : `SreeMaa_${datasets[0].label.replace(/\s+/g, "_")}`;
    return new NextResponse(new Uint8Array(buffer), {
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
