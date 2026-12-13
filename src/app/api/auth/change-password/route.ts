import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { AuthError, getSession } from "@/lib/auth";
import { handleApiError, HttpError } from "@/lib/api-utils";
import { logAudit } from "@/lib/audit";

const schema = z.object({
  currentPassword: z.string().min(1, "Enter your current password"),
  newPassword: z.string().min(8, "New password must be at least 8 characters").max(100),
});

/** Any logged-in user (including one who must change the password) sets a new password. */
export async function POST(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) throw new AuthError("Unauthorized", 401);
    const { currentPassword, newPassword } = schema.parse(await req.json());
    if (newPassword === currentPassword) throw new HttpError(400, "New password must be different from the old one.");
    if (["admin123", "password", "12345678", "123456789"].includes(newPassword.toLowerCase())) {
      throw new HttpError(400, "That password is too easy to guess. Choose another.");
    }

    await prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({ where: { id: session.userId } });
      if (!user) throw new AuthError("Unauthorized", 401);
      if (!(await bcrypt.compare(currentPassword, user.passwordHash))) throw new HttpError(400, "Current password is wrong.");
      await tx.user.update({
        where: { id: user.id },
        data: { passwordHash: await bcrypt.hash(newPassword, 10), mustChangePassword: false },
      });
      await logAudit(tx, session, "PASSWORD", "User", user.id, `${user.name} changed their password`);
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error);
  }
}
