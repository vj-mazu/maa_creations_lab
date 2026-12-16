import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { Role } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/auth";
import { handleApiError, HttpError } from "@/lib/api-utils";
import { logAudit } from "@/lib/audit";

const updateUserSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  email: z.string().trim().email().optional(),
  password: z.string().min(8, "Password must be at least 8 characters").max(100).optional(),
  role: z.nativeEnum(Role).optional(),
  isActive: z.boolean().optional(),
});

export async function PATCH(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin();
    const { id } = await context.params;
    const parsed = updateUserSchema.parse(await req.json());

    const updated = await prisma.$transaction(async (tx) => {
      const before = await tx.user.findUnique({ where: { id } });
      if (!before) throw new HttpError(404, "User not found");

      const losesAdmin =
        before.role === Role.ADMIN &&
        before.isActive &&
        ((parsed.role !== undefined && parsed.role !== Role.ADMIN) || parsed.isActive === false);
      if (losesAdmin) {
        if (id === admin.userId) {
          throw new HttpError(400, "You cannot remove your own admin access or deactivate yourself.");
        }
        const others = await tx.user.count({ where: { role: Role.ADMIN, isActive: true, id: { not: id } } });
        if (others === 0) throw new HttpError(400, "There must always be at least one active admin.");
      }
      if (id === admin.userId && parsed.isActive === false) {
        throw new HttpError(400, "You cannot deactivate your own account.");
      }

      const data: Record<string, unknown> = {};
      const changed: string[] = [];
      if (parsed.name !== undefined && parsed.name !== before.name) { data.name = parsed.name; changed.push("name"); }
      if (parsed.email !== undefined && parsed.email.toLowerCase() !== before.email) { data.email = parsed.email.toLowerCase(); changed.push("email"); }
      if (parsed.role !== undefined && parsed.role !== before.role) { data.role = parsed.role; changed.push(`role ${before.role}→${parsed.role}`); }
      if (parsed.isActive !== undefined && parsed.isActive !== before.isActive) { data.isActive = parsed.isActive; changed.push(parsed.isActive ? "activated" : "deactivated"); }
      if (parsed.password) {
        data.passwordHash = await bcrypt.hash(parsed.password, 10);
        // a password set by the admin for someone else is temporary
        if (id !== admin.userId) data.mustChangePassword = true;
        changed.push("password reset");
      }

      const u = await tx.user.update({
        where: { id },
        data,
        select: { id: true, name: true, email: true, role: true, isActive: true, mustChangePassword: true, createdAt: true },
      });
      if (changed.length) await logAudit(tx, admin, "UPDATE", "User", id, `Updated user ${u.name}: ${changed.join(", ")}`);
      return u;
    });

    return NextResponse.json({ item: updated });
  } catch (error) {
    return handleApiError(error);
  }
}

/** Only a user who never recorded anything can be deleted; everyone else is deactivated (keeps "Entered By"). */
export async function DELETE(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin();
    const { id } = await context.params;
    if (id === admin.userId) throw new HttpError(400, "You cannot delete your own account.");

    await prisma.$transaction(async (tx) => {
      const u = await tx.user.findUnique({
        where: { id },
        include: { _count: { select: { dataEntries: true, payments: true, expenditures: true, bills: true } } },
      });
      if (!u) throw new HttpError(404, "User not found");
      const c = u._count;
      if (c.dataEntries + c.payments + c.expenditures + c.bills > 0) {
        throw new HttpError(409, `${u.name} has recorded ${c.dataEntries} jobs, ${c.payments} payments, ${c.expenditures} expenses and ${c.bills} invoices. Deactivate the user instead, so the history keeps their name.`);
      }
      if (u.role === Role.ADMIN && u.isActive) {
        const others = await tx.user.count({ where: { role: Role.ADMIN, isActive: true, id: { not: id } } });
        if (others === 0) throw new HttpError(400, "There must always be at least one active admin.");
      }
      await tx.user.delete({ where: { id } });
      await logAudit(tx, admin, "DELETE", "User", id, `Deleted user ${u.name} (${u.email})`);
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error);
  }
}
