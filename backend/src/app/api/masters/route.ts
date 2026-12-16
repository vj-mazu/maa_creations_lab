import { NextRequest, NextResponse } from "next/server";
import { MasterCategory } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth";
import { handleApiError, parsePagination } from "@/lib/api-utils";
import { logAudit } from "@/lib/audit";

const createMasterSchema = z.object({
  category: z.nativeEnum(MasterCategory),
  name: z.string().trim().min(1, "Name is required").max(120),
});

export async function GET(req: NextRequest) {
  try {
    await requireAuth();
    const sp = req.nextUrl.searchParams;
    const categoryParam = sp.get("category");
    const all = sp.get("all") === "true";
    const { page, pageSize, skip, search } = parsePagination(sp);

    const where: Record<string, unknown> = {};
    if (
      categoryParam &&
      Object.values(MasterCategory).includes(categoryParam as MasterCategory)
    ) {
      where.category = categoryParam as MasterCategory;
    }
    if (search) {
      where.name = { contains: search, mode: "insensitive" };
    }
    if (all) {
      where.isActive = true;
      const items = await prisma.masterItem.findMany({
        where,
        orderBy: [{ category: "asc" }, { name: "asc" }, { id: "asc" }],
      });
      return NextResponse.json({ items, total: items.length });
    }

    const [items, total] = await Promise.all([
      prisma.masterItem.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      }),
      prisma.masterItem.count({ where }),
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

export async function POST(req: NextRequest) {
  try {
    const session = await requireAuth();
    const body = await req.json();
    const parsed = createMasterSchema.parse(body);

    const item = await prisma.$transaction(async (tx) => {
      const m = await tx.masterItem.create({
        data: {
          category: parsed.category,
          name: parsed.name,
        },
      });
      await logAudit(tx, session, "CREATE", "MasterItem", m.id, `Added ${m.category.replace("_", " ").toLowerCase()} item "${m.name}"`);
      return m;
    });

    return NextResponse.json({ item }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
