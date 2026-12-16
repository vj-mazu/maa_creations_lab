import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth";
import { handleApiError, HttpError, readDayParam } from "@/lib/api-utils";
import { parseDay } from "@/lib/dates";
import { resolveRates } from "@/lib/rates";

/** Rates that apply for a customer on a date — the same resolver the save uses. */
export async function GET(req: NextRequest) {
  try {
    await requireAuth();
    const sp = req.nextUrl.searchParams;
    const customerId = sp.get("customerId");
    const date = readDayParam(sp, "date");
    if (!customerId || !date) throw new HttpError(400, "customerId and date are required");
    const map = await resolveRates(prisma, customerId, parseDay(date));
    return NextResponse.json({
      date,
      rates: Object.fromEntries([...map].map(([k, v]) => [k, { rate: v.rate, effectiveFrom: v.effectiveFrom }])),
    });
  } catch (error) {
    return handleApiError(error);
  }
}
