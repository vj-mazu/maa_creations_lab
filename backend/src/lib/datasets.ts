import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { toNum } from "./api-utils";
import { dayString, parseDay } from "./dates";
import { billNoLabel, jobNoLabel } from "./money";
import { allocationsForBills, jobAllocationsForCustomers } from "./billing";
import { customerIdsMatching, entryWhere } from "./entries";

/**
 * Spreadsheet-style views of every table, used by the Excel download.
 * Every dataset hands out its rows in CHUNKS, in a fixed order (always ending with the record id),
 * until none are left — so a download contains every record, however many there are.
 */

export type ColType = "text" | "money" | "int" | "date";
export interface Column {
  key: string;
  label: string;
  type: ColType;
  /** show a total at the bottom (and a SUM formula in Excel) */
  sum?: boolean;
  width: number;
}
export interface Filters {
  from?: string;
  to?: string;
  customerId?: string;
  search?: string;
}
export type Cell = string | number | null;
export type Row = Record<string, Cell>;
export interface Dataset {
  key: string;
  label: string;
  hint: string;
  columns: Column[];
  dateFilter: boolean;
  customerFilter: boolean;
  chunks(f: Filters): AsyncGenerator<Row[]>;
}

export const CHUNK = 5000;
/** a customer batch for the jobs export: keeps memory small while the paid/pending maths stays exact */
const BATCH_JOBS = 50_000;

function dayRange(f: Filters) {
  if (!f.from && !f.to) return undefined;
  return { ...(f.from ? { gte: parseDay(f.from) } : {}), ...(f.to ? { lte: parseDay(f.to) } : {}) };
}
const ci = (s: string) => ({ contains: s, mode: "insensitive" as const });

/** Keyset paging: next chunk starts right after the last row of the previous one (fast at any depth). */
async function* byCursor<T extends { id: string }, Out>(
  fetch: (cursor: { id: string } | undefined, take: number) => Promise<T[]>,
  map: (rows: T[]) => Promise<Out[]> | Out[]
): AsyncGenerator<Out[]> {
  let cursor: { id: string } | undefined;
  for (;;) {
    const rows = await fetch(cursor, CHUNK);
    if (rows.length === 0) return;
    yield await map(rows);
    if (rows.length < CHUNK) return;
    cursor = { id: rows[rows.length - 1].id };
  }
}
const after = (cursor: { id: string } | undefined): { cursor?: { id: string }; skip?: number } => (cursor ? { cursor, skip: 1 } : {});

/* ---------------------------------------------------------------- entries */

const entries: Dataset = {
  key: "entries",
  label: "Data Entries",
  hint: "Daily work with rates and amounts",
  dateFilter: true,
  customerFilter: true,
  columns: [
    { key: "jobNo", label: "Job No", type: "text", width: 11 },
    { key: "date", label: "Date", type: "date", width: 13 },
    { key: "customer", label: "Customer", type: "text", width: 26 },
    { key: "sheet", label: "Sheet", type: "text", width: 18 },
    { key: "pages", label: "Pages", type: "int", sum: true, width: 9 },
    { key: "sheetRate", label: "Sheet Rate", type: "money", width: 11 },
    { key: "sheetAmount", label: "Sheet Amount", type: "money", sum: true, width: 14 },
    { key: "cover", label: "Cover Page", type: "text", width: 18 },
    { key: "coverQty", label: "Cover Qty", type: "int", sum: true, width: 10 },
    { key: "coverRate", label: "Cover Rate", type: "money", width: 11 },
    { key: "coverAmount", label: "Cover Amount", type: "money", sum: true, width: 14 },
    { key: "special", label: "Special Sheet", type: "text", width: 18 },
    { key: "specialQty", label: "Special Qty", type: "int", sum: true, width: 11 },
    { key: "specialRate", label: "Special Rate", type: "money", width: 12 },
    { key: "specialAmount", label: "Special Amount", type: "money", sum: true, width: 15 },
    { key: "total", label: "Total", type: "money", sum: true, width: 14 },
    { key: "paid", label: "Paid", type: "money", sum: true, width: 14 },
    { key: "pending", label: "Pending", type: "money", sum: true, width: 14 },
    { key: "status", label: "Status", type: "text", width: 11 },
    { key: "bill", label: "Invoice No", type: "text", width: 11 },
    { key: "notes", label: "Job Name / Notes", type: "text", width: 28 },
    { key: "by", label: "Entered By", type: "text", width: 16 },
  ],
  async *chunks(f) {
    const base = await entryWhere(prisma, { customerId: f.customerId, from: f.from, to: f.to, search: f.search ?? "" });
    const groups = await prisma.dataEntry.groupBy({ by: ["customerId"], where: base, _count: true });
    if (groups.length === 0) return;
    const names = new Map((await prisma.customer.findMany({ where: { id: { in: groups.map((g) => g.customerId) } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));
    const customers = groups
      .map((g) => ({ id: g.customerId, n: g._count, name: names.get(g.customerId) ?? "" }))
      .sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
    // Customers are handled in batches, so paid / pending is worked out exactly (per customer) without holding everything in memory.
    const batches: (typeof customers)[] = [];
    let cur: typeof customers = [];
    let count = 0;
    for (const c of customers) {
      if (cur.length && count + c.n > BATCH_JOBS) {
        batches.push(cur);
        cur = [];
        count = 0;
      }
      cur.push(c);
      count += c.n;
    }
    if (cur.length) batches.push(cur);

    const include = { customer: { select: { name: true } }, bill: { select: { billNo: true } }, createdBy: { select: { name: true } } } as const;
    type E = Prisma.DataEntryGetPayload<{ include: typeof include }>;
    const toRow = (e: E, a: { paid: number; pending: number; status: string } | undefined): Row => ({
      jobNo: jobNoLabel(e.jobNo),
      date: dayString(e.entryDate),
      customer: e.customer.name,
      sheet: e.sheetPages > 0 ? e.sheetName : null,
      pages: e.sheetPages || null,
      sheetRate: e.sheetPages > 0 ? toNum(e.sheetRate) : null,
      sheetAmount: e.sheetPages > 0 ? toNum(e.sheetAmount) : null,
      cover: e.coverPageQty > 0 ? e.coverPageName : null,
      coverQty: e.coverPageQty || null,
      coverRate: e.coverPageQty > 0 ? toNum(e.coverPageRate) : null,
      coverAmount: e.coverPageQty > 0 ? toNum(e.coverPageAmount) : null,
      special: e.specialSheetQty > 0 ? e.specialSheetName : null,
      specialQty: e.specialSheetQty || null,
      specialRate: e.specialSheetQty > 0 ? toNum(e.specialSheetRate) : null,
      specialAmount: e.specialSheetQty > 0 ? toNum(e.specialSheetAmount) : null,
      total: toNum(e.totalAmount),
      paid: a?.paid ?? 0,
      pending: a?.pending ?? toNum(e.totalAmount),
      status: a?.status === "PARTIAL" ? "Part paid" : a?.status === "PAID" ? "Paid" : "Pending",
      bill: e.bill ? billNoLabel(e.bill.billNo) : null,
      notes: e.notes,
      by: e.createdBy?.name ?? null,
    });
    const order = [{ entryDate: "desc" as const }, { createdAt: "desc" as const }, { id: "desc" as const }];

    for (const batch of batches) {
      const ids = batch.map((c) => c.id);
      const alloc = await jobAllocationsForCustomers(prisma, ids);
      const where: Prisma.DataEntryWhereInput = { AND: [base, { customerId: { in: ids } }] };
      if (batch.length === 1 && batch[0].n > BATCH_JOBS) {
        // one very large customer: stream it
        yield* byCursor(
          (cursor, take) => prisma.dataEntry.findMany({ where, orderBy: order, take, include, ...after(cursor) }),
          (rows) => rows.map((e) => toRow(e, alloc.get(e.id)))
        );
        continue;
      }
      const all = await prisma.dataEntry.findMany({ where, orderBy: order, include });
      const rank = new Map(batch.map((c, i) => [c.id, i]));
      all.sort((a, b) => rank.get(a.customerId)! - rank.get(b.customerId)!); // stable: keeps date order inside a customer
      for (let i = 0; i < all.length; i += CHUNK) yield all.slice(i, i + CHUNK).map((e) => toRow(e, alloc.get(e.id)));
    }
  },
};

/* --------------------------------------------------------------- payments */

const payments: Dataset = {
  key: "payments",
  label: "Payments",
  hint: "Money received from customers",
  dateFilter: true,
  customerFilter: true,
  columns: [
    { key: "date", label: "Date", type: "date", width: 13 },
    { key: "customer", label: "Customer", type: "text", width: 26 },
    { key: "amount", label: "Amount", type: "money", sum: true, width: 15 },
    { key: "mode", label: "Mode", type: "text", width: 15 },
    { key: "reference", label: "Reference / UTR", type: "text", width: 22 },
    { key: "notes", label: "Notes", type: "text", width: 28 },
    { key: "by", label: "Entered By", type: "text", width: 16 },
  ],
  async *chunks(f) {
    const ids = f.search ? await customerIdsMatching(prisma, f.search) : [];
    const where: Prisma.PaymentWhereInput = {
      ...(f.customerId ? { customerId: f.customerId } : {}),
      ...(dayRange(f) ? { paymentDate: dayRange(f) } : {}),
      ...(f.search ? { OR: [...(ids.length ? [{ customerId: { in: ids } }] : []), { reference: ci(f.search) }, { notes: ci(f.search) }] } : {}),
    };
    yield* byCursor(
      (cursor, take) =>
        prisma.payment.findMany({
          where,
          orderBy: [{ paymentDate: "desc" }, { createdAt: "desc" }, { id: "desc" }],
          take,
          include: { customer: { select: { name: true } }, createdBy: { select: { name: true } } },
          ...after(cursor),
        }),
      (list) =>
        list.map((p) => ({
          date: dayString(p.paymentDate),
          customer: p.customer.name,
          amount: toNum(p.amount),
          mode: p.mode.replace("_", " "),
          reference: p.reference,
          notes: p.notes,
          by: p.createdBy?.name ?? null,
        }))
    );
  },
};

/* ------------------------------------------------------------------ bills */

const bills: Dataset = {
  key: "bills",
  label: "Bills",
  hint: "Active bills with paid / due",
  dateFilter: true,
  customerFilter: true,
  columns: [
    { key: "billNo", label: "Bill No", type: "text", width: 12 },
    { key: "billDate", label: "Bill Date", type: "date", width: 13 },
    { key: "customer", label: "Customer", type: "text", width: 26 },
    { key: "fromDate", label: "Period From", type: "date", width: 13 },
    { key: "toDate", label: "Period To", type: "date", width: 13 },
    { key: "entries", label: "Entries", type: "int", sum: true, width: 9 },
    { key: "pages", label: "Pages", type: "int", sum: true, width: 9 },
    { key: "amount", label: "Bill Amount", type: "money", sum: true, width: 15 },
    { key: "paid", label: "Paid", type: "money", sum: true, width: 15 },
    { key: "due", label: "Due", type: "money", sum: true, width: 15 },
    { key: "status", label: "Payment Status", type: "text", width: 15 },
    { key: "notes", label: "Notes", type: "text", width: 26 },
  ],
  async *chunks(f) {
    const where: Prisma.BillWhereInput = {
      status: "ACTIVE",
      ...(f.customerId ? { customerId: f.customerId } : {}),
      ...(dayRange(f) ? { billDate: dayRange(f) } : {}),
      ...(f.search ? { customerName: ci(f.search) } : {}),
    };
    const label: Record<string, string> = { PAID: "Paid", PARTIAL: "Part paid", PENDING: "Pending", CANCELLED: "Cancelled" };
    yield* byCursor(
      (cursor, take) => prisma.bill.findMany({ where, orderBy: [{ billDate: "desc" }, { billNo: "desc" }, { id: "desc" }], take, ...after(cursor) }),
      async (list) => {
        const alloc = await allocationsForBills(prisma, list.map((b) => b.id));
        return list.map((b) => {
          const a = alloc.get(b.id);
          return {
            billNo: billNoLabel(b.billNo),
            billDate: dayString(b.billDate),
            customer: b.customerName,
            fromDate: dayString(b.fromDate),
            toDate: dayString(b.toDate),
            entries: b.entryCount,
            pages: b.totalPages,
            amount: toNum(b.totalAmount),
            paid: a?.paid ?? 0,
            due: a?.due ?? toNum(b.totalAmount),
            status: label[a?.payStatus ?? "PENDING"],
            notes: b.notes,
          };
        });
      }
    );
  },
};

/* -------------------------------------------------------------- customers */

const customers: Dataset = {
  key: "customers",
  label: "Customers",
  hint: "Every customer with totals and balance",
  dateFilter: false,
  customerFilter: true,
  columns: [
    { key: "name", label: "Customer", type: "text", width: 28 },
    { key: "phone", label: "Phone", type: "text", width: 15 },
    { key: "email", label: "Email", type: "text", width: 24 },
    { key: "address", label: "Address", type: "text", width: 30 },
    { key: "gst", label: "GSTIN", type: "text", width: 18 },
    { key: "active", label: "Active", type: "text", width: 8 },
    { key: "entries", label: "Entries", type: "int", sum: true, width: 9 },
    { key: "pages", label: "Pages", type: "int", sum: true, width: 10 },
    { key: "work", label: "Total Work", type: "money", sum: true, width: 15 },
    { key: "paid", label: "Total Paid", type: "money", sum: true, width: 15 },
    { key: "balance", label: "Balance (+due / −advance)", type: "money", sum: true, width: 20 },
    { key: "unbilled", label: "Not Yet Billed", type: "money", sum: true, width: 15 },
  ],
  async *chunks(f) {
    const where: Prisma.CustomerWhereInput = {
      ...(f.customerId ? { id: f.customerId } : {}),
      ...(f.search ? { OR: [{ name: ci(f.search) }, { phone: ci(f.search) }, { email: ci(f.search) }] } : {}),
    };
    let skip = 0;
    for (;;) {
      const list = await prisma.customer.findMany({ where, orderBy: [{ name: "asc" }, { id: "asc" }], skip, take: CHUNK });
      if (list.length === 0) return;
      const ids = list.map((c) => c.id);
      const [eg, ug, pg] = await Promise.all([
        prisma.dataEntry.groupBy({ by: ["customerId"], where: { customerId: { in: ids } }, _sum: { totalAmount: true, sheetPages: true }, _count: true }),
        prisma.dataEntry.groupBy({ by: ["customerId"], where: { customerId: { in: ids }, billId: null }, _sum: { totalAmount: true } }),
        prisma.payment.groupBy({ by: ["customerId"], where: { customerId: { in: ids } }, _sum: { amount: true } }),
      ]);
      const E = new Map(eg.map((x) => [x.customerId, x]));
      const U = new Map(ug.map((x) => [x.customerId, toNum(x._sum.totalAmount)]));
      const P = new Map(pg.map((x) => [x.customerId, toNum(x._sum.amount)]));
      yield list.map((c) => {
        const e = E.get(c.id);
        const work = toNum(e?._sum.totalAmount);
        const paid = P.get(c.id) ?? 0;
        return {
          name: c.name,
          phone: c.phone,
          email: c.email,
          address: c.address,
          gst: c.gstNumber,
          active: c.isActive ? "Yes" : "No",
          entries: e?._count ?? 0,
          pages: e?._sum.sheetPages ?? 0,
          work,
          paid,
          balance: Math.round((work - paid) * 100) / 100,
          unbilled: U.get(c.id) ?? 0,
        };
      });
      if (list.length < CHUNK) return;
      skip += CHUNK;
    }
  },
};

/* --------------------------------------------------------------- expenses */

const expenses: Dataset = {
  key: "expenses",
  label: "Expenditure",
  hint: "Shop expenses",
  dateFilter: true,
  customerFilter: false,
  columns: [
    { key: "date", label: "Date", type: "date", width: 13 },
    { key: "title", label: "Title", type: "text", width: 30 },
    { key: "category", label: "Category", type: "text", width: 18 },
    { key: "vendor", label: "Vendor", type: "text", width: 22 },
    { key: "amount", label: "Amount", type: "money", sum: true, width: 15 },
    { key: "mode", label: "Mode", type: "text", width: 15 },
    { key: "notes", label: "Notes", type: "text", width: 28 },
    { key: "by", label: "Entered By", type: "text", width: 16 },
  ],
  async *chunks(f) {
    const where: Prisma.ExpenditureWhereInput = {
      ...(dayRange(f) ? { expenseDate: dayRange(f) } : {}),
      ...(f.search ? { OR: [{ title: ci(f.search) }, { vendor: ci(f.search) }, { category: ci(f.search) }, { notes: ci(f.search) }] } : {}),
    };
    yield* byCursor(
      (cursor, take) =>
        prisma.expenditure.findMany({
          where,
          orderBy: [{ expenseDate: "desc" }, { createdAt: "desc" }, { id: "desc" }],
          take,
          include: { createdBy: { select: { name: true } } },
          ...after(cursor),
        }),
      (list) =>
        list.map((x) => ({
          date: dayString(x.expenseDate),
          title: x.title,
          category: x.category,
          vendor: x.vendor,
          amount: toNum(x.amount),
          mode: x.mode.replace("_", " "),
          notes: x.notes,
          by: x.createdBy?.name ?? null,
        }))
    );
  },
};

/* ------------------------------------------------------------------ rates */

const rates: Dataset = {
  key: "rates",
  label: "Customer Rates",
  hint: "Full rate history with start dates",
  dateFilter: false,
  customerFilter: true,
  columns: [
    { key: "customer", label: "Customer", type: "text", width: 28 },
    { key: "category", label: "Category", type: "text", width: 15 },
    { key: "item", label: "Item", type: "text", width: 24 },
    { key: "rate", label: "Rate", type: "money", width: 12 },
    { key: "from", label: "Effective From", type: "date", width: 16 },
  ],
  async *chunks(f) {
    const ids = f.search ? await customerIdsMatching(prisma, f.search) : [];
    const where: Prisma.CustomerRateWhereInput = {
      ...(f.customerId ? { customerId: f.customerId } : {}),
      ...(f.search ? { OR: [...(ids.length ? [{ customerId: { in: ids } }] : []), { masterItem: { name: ci(f.search) } }] } : {}),
    };
    const cat: Record<string, string> = { SHEET: "Sheet", COVER_PAGE: "Cover Page", SPECIAL_SHEET: "Special Sheet" };
    yield* byCursor(
      (cursor, take) =>
        prisma.customerRate.findMany({
          where,
          orderBy: [{ customerId: "asc" }, { masterItemId: "asc" }, { effectiveFrom: "desc" }, { id: "asc" }],
          take,
          include: { customer: { select: { name: true } }, masterItem: { select: { name: true, category: true } } },
          ...after(cursor),
        }),
      (list) =>
        list.map((r) => ({
          customer: r.customer.name,
          category: cat[r.masterItem.category],
          item: r.masterItem.name,
          rate: toNum(r.rate),
          from: dayString(r.effectiveFrom) === "2000-01-01" ? null : dayString(r.effectiveFrom),
        }))
    );
  },
};

/* ------------------------------------------------------------------ items */

const items: Dataset = {
  key: "items",
  label: "Master Items",
  hint: "Sheets, cover pages, special sheets",
  dateFilter: false,
  customerFilter: false,
  columns: [
    { key: "category", label: "Category", type: "text", width: 16 },
    { key: "name", label: "Name", type: "text", width: 28 },
    { key: "active", label: "Active", type: "text", width: 9 },
  ],
  async *chunks(f) {
    const where: Prisma.MasterItemWhereInput = f.search ? { name: ci(f.search) } : {};
    const cat: Record<string, string> = { SHEET: "Sheet", COVER_PAGE: "Cover Page", SPECIAL_SHEET: "Special Sheet" };
    yield* byCursor(
      (cursor, take) => prisma.masterItem.findMany({ where, orderBy: [{ category: "asc" }, { name: "asc" }, { id: "asc" }], take, ...after(cursor) }),
      (list) => list.map((m) => ({ category: cat[m.category], name: m.name, active: m.isActive ? "Yes" : "No" }))
    );
  },
};

export const DATASET_ORDER = [entries, payments, bills, customers, expenses, rates, items];
export const DATASETS: Record<string, Dataset> = Object.fromEntries(DATASET_ORDER.map((d) => [d.key, d]));
