import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/auth";
import { handleApiError, parsePagination } from "@/lib/api-utils";

/** Activity log: who changed what (admin only). */
export async function GET(req: NextRequest) {
  try {
    await requireAdmin();
    const sp = req.nextUrl.searchParams;
    const { page, pageSize, skip, search } = parsePagination(sp);
    const where: Prisma.AuditLogWhereInput = {};
    const entity = sp.get("entity");
    if (entity) where.entity = entity;
    const entityId = sp.get("entityId");
    if (entityId) where.entityId = entityId;
    if (search) {
      where.OR = [
        { summary: { contains: search, mode: "insensitive" } },
        { userName: { contains: search, mode: "insensitive" } },
      ];
    }
    const [items, total] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true, userName: true, action: true, entity: true, entityId: true, summary: true, createdAt: true },
      }),
      prisma.auditLog.count({ where }),
    ]);
    return NextResponse.json({
      items,
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    });
  } catch (error) {
    return handleApiError(error);
  }
}
