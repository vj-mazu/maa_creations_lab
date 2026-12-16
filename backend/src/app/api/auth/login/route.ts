import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { SESSION_COOKIE_NAME, signSessionToken } from "@/lib/auth";
import { handleApiError } from "@/lib/api-utils";
import { blockedFor, clearFailures, recordFailure } from "@/lib/rate-limit";

// compared against when the email is unknown, so the answer takes as long as for a real user
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 10);

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { email, password } = loginSchema.parse(body);

    const key = email.toLowerCase().trim();
    // Locked per email only: behind the frontend proxy every user can arrive from the
    // same address, and one person mistyping must not lock out the whole shop.
    const keys = [`e:${key}`];
    const wait = await blockedFor(keys);
    if (wait > 0) {
      return NextResponse.json(
        { error: `Too many wrong passwords. Try again in ${Math.ceil(wait / 60)} minute(s).` },
        { status: 429, headers: { "Retry-After": String(wait) } }
      );
    }

    const user = await prisma.user.findUnique({
      where: { email: key },
    });

    const valid = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !user.isActive || !valid) {
      await recordFailure(keys);
      return NextResponse.json(
        { error: "Invalid email or password" },
        { status: 401 }
      );
    }
    await clearFailures(keys);

    const token = await signSessionToken({
      userId: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
    });

    const response = NextResponse.json({
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        mustChangePassword: user.mustChangePassword,
      },
    });

    response.cookies.set(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "lax",
      // Secure only over HTTPS, so login also works on the shop Wi-Fi via http://<pc-ip>:3005
      secure: req.nextUrl.protocol === "https:" || req.headers.get("x-forwarded-proto") === "https",
      path: "/",
      maxAge: 60 * 60 * 24 * 7,
    });

    return response;
  } catch (error) {
    return handleApiError(error);
  }
}
