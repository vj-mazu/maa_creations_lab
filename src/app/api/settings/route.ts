import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin, requireAuth } from "@/lib/auth";
import { handleApiError } from "@/lib/api-utils";
import { getBusiness } from "@/lib/business";
import { logAudit } from "@/lib/audit";

const opt = (max: number) => z.string().trim().max(max).optional().nullable();
const schema = z.object({
  name: z.string().trim().min(1, "Shop name is required").max(80),
  tagline: z.string().trim().max(100).default(""),
  address: opt(300),
  phone: opt(40),
  email: z.string().trim().email().optional().or(z.literal("")).nullable(),
  gstNumber: opt(40),
  gstRate: z.number().min(0).max(40),
});

export async function GET() {
  try {
    await requireAuth();
    return NextResponse.json({ business: await getBusiness(prisma) });
  } catch (error) {
    return handleApiError(error);
  }
}

/** Shop details printed on invoices (admin). Old invoices keep the GST % they were made with. */
export async function PATCH(req: NextRequest) {
  try {
    const session = await requireAdmin();
    const p = schema.parse(await req.json());
    const data = {
      name: p.name,
      tagline: p.tagline,
      address: p.address?.trim() || null,
      phone: p.phone?.trim() || null,
      email: p.email?.trim() || null,
      gstNumber: p.gstNumber?.trim().toUpperCase() || null,
      gstRate: p.gstRate,
    };
    await prisma.$transaction(async (tx) => {
      await tx.businessProfile.upsert({ where: { id: "main" }, update: data, create: { id: "main", ...data } });
      await logAudit(tx, session, "UPDATE", "Settings", "main", `Updated shop details (GST ${p.gstRate}%${data.gstNumber ? `, ${data.gstNumber}` : ""})`);
    });
    return NextResponse.json({ business: await getBusiness(prisma) });
  } catch (error) {
    return handleApiError(error);
  }
}
