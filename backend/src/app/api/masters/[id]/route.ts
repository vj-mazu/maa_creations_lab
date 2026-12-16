import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin, requireAuth } from "@/lib/auth";
import { handleApiError, HttpError } from "@/lib/api-utils";
import { logAudit } from "@/lib/audit";

const updateMasterSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  isActive: z.boolean().optional(),
});

export async function PATCH(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAuth();
    const { id } = await context.params;
    const parsed = updateMasterSchema.parse(await req.json());

    const item = await prisma.$transaction(async (tx) => {
      const before = await tx.masterItem.findUnique({ where: { id } });
      if (!before) throw new HttpError(404, "Item not found");
      const data: Record<string, unknown> = {};
      if (parsed.name !== undefined) data.name = parsed.name;
      if (parsed.isActive !== undefined) data.isActive = parsed.isActive;
      const m = await tx.masterItem.update({ where: { id }, data });
      const what: string[] = [];
      if (m.name !== before.name) what.push(`renamed "${before.name}" → "${m.name}"`);
      if (m.isActive !== before.isActive) what.push(m.isActive ? "activated" : "deactivated");
      if (what.length) await logAudit(tx, session, "UPDATE", "MasterItem", id, `Item "${before.name}": ${what.join(", ")}`);
      return m;
    });
    return NextResponse.json({ item });
  } catch (error) {
    return handleApiError(error);
  }
}

/** Admin only. Items already used by entries or rates are refused by the database (deactivate instead). */
export async function DELETE(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAdmin();
    const { id } = await context.params;
    await prisma.$transaction(async (tx) => {
      const m = await tx.masterItem.findUnique({ where: { id } });
      if (!m) throw new HttpError(404, "Item not found");
      await tx.masterItem.delete({ where: { id } });
      await logAudit(tx, session, "DELETE", "MasterItem", id, `Deleted item "${m.name}"`);
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error);
  }
}
