import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { Role } from "@prisma/client";
import { prisma } from "./prisma";

export const SESSION_COOKIE_NAME = "smc_session";

function getJwtSecret(): Uint8Array {
  const secret = process.env.JWT_SECRET;
  // No built-in fallback: a known secret would let anyone forge a login.
  if (!secret || secret.length < 32) {
    throw new Error("JWT_SECRET is missing or too short (use at least 32 random characters) — set it in .env");
  }
  return new TextEncoder().encode(secret);
}

export interface SessionPayload {
  userId: string;
  email: string;
  name: string;
  role: Role;
}

export interface CurrentUser extends SessionPayload {
  mustChangePassword: boolean;
}

export async function signSessionToken(payload: SessionPayload): Promise<string> {
  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(getJwtSecret());
}

export async function verifySessionToken(token: string): Promise<SessionPayload | null> {
  try {
    const { payload } = await jwtVerify(token, getJwtSecret());
    if (typeof payload.userId !== "string") return null;
    return {
      userId: payload.userId,
      email: String(payload.email ?? ""),
      name: String(payload.name ?? ""),
      role: payload.role === Role.ADMIN ? Role.ADMIN : Role.STAFF,
    };
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("JWT_SECRET")) throw e;
    return null;
  }
}

/**
 * The logged-in user, read fresh from the database on every request, so a
 * deactivated / demoted / deleted user loses access immediately (the cookie
 * alone is never trusted for role or active status).
 */
export async function getSession(): Promise<CurrentUser | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return null;
  const claims = await verifySessionToken(token);
  if (!claims) return null;
  const user = await prisma.user.findUnique({
    where: { id: claims.userId },
    select: { id: true, email: true, name: true, role: true, isActive: true, mustChangePassword: true },
  });
  if (!user || !user.isActive) return null;
  return { userId: user.id, email: user.email, name: user.name, role: user.role, mustChangePassword: user.mustChangePassword };
}

export async function requireAuth(): Promise<CurrentUser> {
  const session = await getSession();
  if (!session) {
    throw new AuthError("Unauthorized", 401);
  }
  if (session.mustChangePassword) {
    throw new AuthError("Please set a new password first.", 403);
  }
  return session;
}

export async function requireAdmin(): Promise<CurrentUser> {
  const session = await requireAuth();
  if (session.role !== Role.ADMIN) {
    throw new AuthError("Forbidden: Admin access required", 403);
  }
  return session;
}

export class AuthError extends Error {
  status: number;
  constructor(message: string, status = 401) {
    super(message);
    this.status = status;
  }
}
