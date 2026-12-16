import { NextResponse } from "next/server";
import { unstable_rethrow } from "next/navigation";
import { z, ZodError } from "zod";
import { AuthError } from "./auth";
import { isDayString } from "./dates";
import { money } from "./money";

/** Throw inside a route handler to return a clean JSON error. */
export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function handleApiError(error: unknown) {
  // Let Next.js internal signals (e.g. "this route is dynamic" during prerender) pass through.
  unstable_rethrow(error);
  if (error instanceof AuthError || error instanceof HttpError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  if (error instanceof ZodError) {
    const first = error.issues[0];
    return NextResponse.json(
      {
        error: first
          ? `${first.path.length ? first.path.join(".") + ": " : ""}${first.message}`
          : "Validation failed",
        details: error.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      },
      { status: 400 }
    );
  }
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? (error as { code?: string }).code
      : undefined;
  if (code === "P2002") {
    return NextResponse.json(
      { error: "A record with this value already exists." },
      { status: 409 }
    );
  }
  if (code === "P2003" || code === "P2014") {
    return NextResponse.json(
      {
        error:
          "This record is used by entries, bills or payments, so it cannot be deleted. Deactivate it instead.",
      },
      { status: 409 }
    );
  }
  if (code === "P2025") {
    return NextResponse.json({ error: "Record not found." }, { status: 404 });
  }
  console.error("API Error:", error);
  return NextResponse.json({ error: "Internal server error" }, { status: 500 });
}

export function parsePagination(searchParams: URLSearchParams) {
  const page = Math.max(1, Number.parseInt(searchParams.get("page") || "1", 10) || 1);
  const pageSize = Math.min(
    200,
    Math.max(1, Number.parseInt(searchParams.get("pageSize") || "20", 10) || 20)
  );
  const skip = (page - 1) * pageSize;
  const search = (searchParams.get("search") || "").trim();
  return { page, pageSize, skip, search };
}

/** Exact 2-dp number from a Prisma Decimal / number / null. */
export function toNum(val: unknown): number {
  return money(val);
}

export const zDay = z.string().refine(isDayString, "Date must be YYYY-MM-DD");

/** Optional ?from= / ?to= day filters, validated. */
export function readDayParam(sp: URLSearchParams, key: string): string | undefined {
  const v = sp.get(key);
  if (!v) return undefined;
  if (!isDayString(v)) throw new HttpError(400, `Invalid ${key} date`);
  return v;
}
