import { Prisma, type PrismaClient } from "@prisma/client";
import { toNum } from "./api-utils";

type Db = Prisma.TransactionClient | PrismaClient;

interface Row {
  id: string | null;
  name: string | null;
  phone: string | null;
  balance: Prisma.Decimal | null;
  outstanding: Prisma.Decimal | null;
  advance: Prisma.Decimal | null;
  unbilled: Prisma.Decimal | null;
  pending_count: bigint | null;
}

/**
 * Money owed / advance / not-yet-invoiced across ALL customers, plus the `topN` customers owing most.
 * One pass over the jobs and payments tables (grouped by customer) — it stays fast with millions of rows.
 */
export async function balanceOverview(db: Db, topN = 0) {
  const rows = await db.$queryRaw<Row[]>`
    WITH e AS (
      SELECT "customerId", SUM("totalAmount") AS billed,
             SUM(CASE WHEN "billId" IS NULL THEN "totalAmount" ELSE 0 END) AS unbilled
      FROM "DataEntry" GROUP BY "customerId"
    ),
    p AS (SELECT "customerId", SUM(amount) AS paid FROM "Payment" GROUP BY "customerId"),
    b AS (
      SELECT c.id, c.name, c.phone, COALESCE(e.billed, 0) - COALESCE(p.paid, 0) AS balance, COALESCE(e.unbilled, 0) AS unbilled
      FROM "Customer" c LEFT JOIN e ON e."customerId" = c.id LEFT JOIN p ON p."customerId" = c.id
    ),
    s AS (
      SELECT SUM(CASE WHEN balance > 0 THEN balance ELSE 0 END) AS outstanding,
             SUM(CASE WHEN balance < 0 THEN -balance ELSE 0 END) AS advance,
             SUM(unbilled) AS unbilled,
             COUNT(*) FILTER (WHERE balance > 0) AS pending_count
      FROM b
    )
    SELECT NULL::text AS id, NULL::text AS name, NULL::text AS phone, NULL::numeric AS balance,
           s.outstanding, s.advance, s.unbilled, s.pending_count
    FROM s
    UNION ALL
    (SELECT t.id, t.name, t.phone, t.balance, NULL, NULL, NULL, NULL
     FROM (SELECT * FROM b WHERE balance > 0 ORDER BY balance DESC, id DESC LIMIT ${topN}) t
     ORDER BY t.balance DESC, t.id DESC)`;
  const s = rows[0];
  return {
    outstanding: toNum(s?.outstanding),
    advance: toNum(s?.advance),
    unbilled: toNum(s?.unbilled),
    pendingCount: Number(s?.pending_count ?? 0),
    topDue: rows.slice(1).map((r) => ({ id: r.id!, name: r.name!, phone: r.phone, balance: toNum(r.balance) })),
  };
}
