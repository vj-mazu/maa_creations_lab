import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { Role } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/auth";
import { handleApiError, parsePagination } from "@/lib/api-utils";
import { logAudit } from "@/lib/audit";

const createUserSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email(),
  password: z.string().min(8, "Password must be at least 8 characters").max(100),
  role: z.nativeEnum(Role).default(Role.STAFF),
  isActive: z.boolean().default(true),
});

export async function GET(req: NextRequest) {
  try {
    await requireAdmin();
    const { page, pageSize, skip, search } = parsePagination(req.nextUrl.searchParams);

    const where = search
      ? {
          OR: [
            { name: { contains: search, mode: "insensitive" as const } },
            { email: { contains: search, mode: "insensitive" as const } },
          ],
        }
      : {};

    const [items, total] = await Promise.all([
      prisma.user.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          isActive: true,
          mustChangePassword: true,
          createdAt: true,
        },
      }),
      prisma.user.count({ where }),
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
    const admin = await requireAdmin();
    const parsed = createUserSchema.parse(await req.json());

    const passwordHash = await bcrypt.hash(parsed.password, 10);
    const user = await prisma.$transaction(async (tx) => {
      const u = await tx.user.create({
        data: {
          name: parsed.name,
          email: parsed.email.toLowerCase(),
          passwordHash,
          role: parsed.role,
          isActive: parsed.isActive,
          // the admin chose this password, so the new user must pick their own at first login
          mustChangePassword: true,
        },
        select: { id: true, name: true, email: true, role: true, isActive: true, mustChangePassword: true, createdAt: true },
      });
      await logAudit(tx, admin, "CREATE", "User", u.id, `Created ${u.role} user ${u.name} (${u.email})`);
      return u;
    });

    return NextResponse.json({ item: user }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
