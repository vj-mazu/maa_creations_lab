import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { toNum } from "./api-utils";
import { dayString, parseDay } from "./dates";
import { fromPaise, toPaise, billNoLabel, jobNoLabel } from "./money";
import { allocationsForCustomers, jobAllocationsForCustomers } from "./billing";

/**
 * Spreadsheet-style views of every table. The same definitions drive the
 * on-screen grid and the Excel download, so both always agree.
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
export interface Loaded {
  rows: Record<string, Cell>[];
  total: number;
  sums: Record<string, number>;
}
export interface Dataset {
  key: string;
  label: string;
  hint: string;
  columns: Column[];
  dateFilter: boolean;
  customerFilter: boolean;
  load(f: Filters, page?: { skip: number; take: number }): Promise<Loaded>;
}

const EXPORT_CAP = 100_000;

function dayRange(f: Filters) {
  if (!f.from && !f.to) return undefined;
  return { ...(f.from ? { gte: parseDay(f.from) } : {}), ...(f.to ? { lte: parseDay(f.to) } : {}) };
}
const ci = (s: string) => ({ contains: s, mode: "insensitive" as const });
const sumOf = (rows: Record<string, Cell>[], keys: string[]) => {
  const out: Record<string, number> = {};
  for (const k of keys) out[k] = fromPaise(rows.reduce((s, r) => s + toPaise(r[k] ?? 0), 0));
  return out;
};
const slice = <T,>(all: T[], page?: { skip: number; take: number }) =>
  page ? all.slice(page.skip, page.skip + page.take) : all.slice(0, EXPORT_CAP);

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
  async load(f, page) {
    const where: Prisma.DataEntryWhereInput = {
      ...(f.customerId ? { customerId: f.customerId } : {}),
      ...(dayRange(f) ? { entryDate: dayRange(f) } : {}),
      ...(f.search
        ? {
            OR: [
              { customer: { name: ci(f.search) } },
              { notes: ci(f.search) },
              { sheetName: ci(f.search) },
              { coverPageName: ci(f.search) },
              { specialSheetName: ci(f.search) },
            ],
          }
        : {}),
    };
    const [list, agg] = await Promise.all([
      prisma.dataEntry.findMany({
        where,
        orderBy: [{ entryDate: "desc" }, { createdAt: "desc" }],
        skip: page?.skip,
        take: page?.take ?? EXPORT_CAP,
        include: { customer: { select: { name: true } }, bill: { select: { billNo: true } }, createdBy: { select: { name: true } } },
      }),
      prisma.dataEntry.aggregate({
        where,
        _count: true,
        _sum: { sheetPages: true, sheetAmount: true, coverPageQty: true, coverPageAmount: true, specialSheetQty: true, specialSheetAmount: true, totalAmount: true },
      }),
    ]);
    const allJobs = await prisma.dataEntry.findMany({ where, select: { id: true, customerId: true }, take: EXPORT_CAP });
    const alloc = await jobAllocationsForCustomers(prisma, [...new Set(allJobs.map((j) => j.customerId))]);
    let paidSum = 0;
    for (const j of allJobs) paidSum += toPaise(alloc.get(j.id)?.paid ?? 0);
    return {
      total: agg._count,
      sums: {
        pages: agg._sum.sheetPages ?? 0,
        sheetAmount: toNum(agg._sum.sheetAmount),
        coverQty: agg._sum.coverPageQty ?? 0,
        coverAmount: toNum(agg._sum.coverPageAmount),
        specialQty: agg._sum.specialSheetQty ?? 0,
        specialAmount: toNum(agg._sum.specialSheetAmount),
        total: toNum(agg._sum.totalAmount),
        paid: fromPaise(paidSum),
        pending: fromPaise(toPaise(toNum(agg._sum.totalAmount)) - paidSum),
      },
      rows: list.map((e) => {
        const a = alloc.get(e.id);
        return {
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
        };
      }),
    };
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
  async load(f, page) {
    const where: Prisma.PaymentWhereInput = {
      ...(f.customerId ? { customerId: f.customerId } : {}),
      ...(dayRange(f) ? { paymentDate: dayRange(f) } : {}),
      ...(f.search ? { OR: [{ customer: { name: ci(f.search) } }, { reference: ci(f.search) }, { notes: ci(f.search) }] } : {}),
    };
    const [list, agg] = await Promise.all([
      prisma.payment.findMany({
        where,
        orderBy: [{ paymentDate: "desc" }, { createdAt: "desc" }],
        skip: page?.skip,
        take: page?.take ?? EXPORT_CAP,
        include: { customer: { select: { name: true } }, createdBy: { select: { name: true } } },
      }),
      prisma.payment.aggregate({ where, _count: true, _sum: { amount: true } }),
    ]);
    return {
      total: agg._count,
      sums: { amount: toNum(agg._sum.amount) },
      rows: list.map((p) => ({
        date: dayString(p.paymentDate),
        customer: p.customer.name,
        amount: toNum(p.amount),
        mode: p.mode.replace("_", " "),
        reference: p.reference,
        notes: p.notes,
        by: p.createdBy?.name ?? null,
      })),
    };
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
  async load(f, page) {
    const all = await prisma.bill.findMany({
      where: {
        status: "ACTIVE",
        ...(f.customerId ? { customerId: f.customerId } : {}),
        ...(dayRange(f) ? { billDate: dayRange(f) } : {}),
        ...(f.search ? { customerName: ci(f.search) } : {}),
      },
      orderBy: [{ billDate: "desc" }, { billNo: "desc" }],
      take: EXPORT_CAP,
    });
    const alloc = await allocationsForCustomers(prisma, [...new Set(all.map((b) => b.customerId))]);
    const label: Record<string, string> = { PAID: "Paid", PARTIAL: "Part paid", PENDING: "Pending", CANCELLED: "Cancelled" };
    const rows = all.map((b) => {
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
    return { total: rows.length, sums: sumOf(rows, ["entries", "pages", "amount", "paid", "due"]), rows: slice(rows, page) };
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
  async load(f, page) {
    const [list, eg, ug, pg] = await Promise.all([
      prisma.customer.findMany({
        where: {
          ...(f.customerId ? { id: f.customerId } : {}),
          ...(f.search ? { OR: [{ name: ci(f.search) }, { phone: ci(f.search) }, { email: ci(f.search) }] } : {}),
        },
        orderBy: { name: "asc" },
      }),
      prisma.dataEntry.groupBy({ by: ["customerId"], _sum: { totalAmount: true, sheetPages: true }, _count: true }),
      prisma.dataEntry.groupBy({ by: ["customerId"], where: { billId: null }, _sum: { totalAmount: true } }),
      prisma.payment.groupBy({ by: ["customerId"], _sum: { amount: true } }),
    ]);
    const E = new Map(eg.map((x) => [x.customerId, x]));
    const U = new Map(ug.map((x) => [x.customerId, toNum(x._sum.totalAmount)]));
    const P = new Map(pg.map((x) => [x.customerId, toNum(x._sum.amount)]));
    const rows = list.map((c) => {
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
        balance: fromPaise(toPaise(work) - toPaise(paid)),
        unbilled: U.get(c.id) ?? 0,
      };
    });
    return { total: rows.length, sums: sumOf(rows, ["entries", "pages", "work", "paid", "balance", "unbilled"]), rows: slice(rows, page) };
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
  async load(f, page) {
    const where: Prisma.ExpenditureWhereInput = {
      ...(dayRange(f) ? { expenseDate: dayRange(f) } : {}),
      ...(f.search ? { OR: [{ title: ci(f.search) }, { vendor: ci(f.search) }, { category: ci(f.search) }, { notes: ci(f.search) }] } : {}),
    };
    const [list, agg] = await Promise.all([
      prisma.expenditure.findMany({
        where,
        orderBy: [{ expenseDate: "desc" }, { createdAt: "desc" }],
        skip: page?.skip,
        take: page?.take ?? EXPORT_CAP,
        include: { createdBy: { select: { name: true } } },
      }),
      prisma.expenditure.aggregate({ where, _count: true, _sum: { amount: true } }),
    ]);
    return {
      total: agg._count,
      sums: { amount: toNum(agg._sum.amount) },
      rows: list.map((x) => ({
        date: dayString(x.expenseDate),
        title: x.title,
        category: x.category,
        vendor: x.vendor,
        amount: toNum(x.amount),
        mode: x.mode.replace("_", " "),
        notes: x.notes,
        by: x.createdBy?.name ?? null,
      })),
    };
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
  async load(f, page) {
    const where: Prisma.CustomerRateWhereInput = {
      ...(f.customerId ? { customerId: f.customerId } : {}),
      ...(f.search ? { OR: [{ customer: { name: ci(f.search) } }, { masterItem: { name: ci(f.search) } }] } : {}),
    };
    const [list, total] = await Promise.all([
      prisma.customerRate.findMany({
        where,
        orderBy: [{ customer: { name: "asc" } }, { masterItem: { category: "asc" } }, { masterItem: { name: "asc" } }, { effectiveFrom: "desc" }],
        skip: page?.skip,
        take: page?.take ?? EXPORT_CAP,
        include: { customer: { select: { name: true } }, masterItem: { select: { name: true, category: true } } },
      }),
      prisma.customerRate.count({ where }),
    ]);
    const cat: Record<string, string> = { SHEET: "Sheet", COVER_PAGE: "Cover Page", SPECIAL_SHEET: "Special Sheet" };
    return {
      total,
      sums: {},
      rows: list.map((r) => ({
        customer: r.customer.name,
        category: cat[r.masterItem.category],
        item: r.masterItem.name,
        rate: toNum(r.rate),
        from: dayString(r.effectiveFrom) === "2000-01-01" ? null : dayString(r.effectiveFrom),
      })),
    };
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
  async load(f, page) {
    const where: Prisma.MasterItemWhereInput = f.search ? { name: ci(f.search) } : {};
    const [list, total] = await Promise.all([
      prisma.masterItem.findMany({ where, orderBy: [{ category: "asc" }, { name: "asc" }], skip: page?.skip, take: page?.take ?? EXPORT_CAP }),
      prisma.masterItem.count({ where }),
    ]);
    const cat: Record<string, string> = { SHEET: "Sheet", COVER_PAGE: "Cover Page", SPECIAL_SHEET: "Special Sheet" };
    return { total, sums: {}, rows: list.map((m) => ({ category: cat[m.category], name: m.name, active: m.isActive ? "Yes" : "No" })) };
  },
};

export const DATASET_ORDER = [entries, payments, bills, customers, expenses, rates, items];
export const DATASETS: Record<string, Dataset> = Object.fromEntries(DATASET_ORDER.map((d) => [d.key, d]));
