import { NextResponse } from "next/server";

/** Health check: open the backend URL in a browser to see it is running. */
export function GET() {
  return NextResponse.json({ ok: true, service: "sree-maa-backend" });
}
