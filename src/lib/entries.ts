import { DataEntry, MasterCategory, Prisma } from "@prisma/client";
import { HttpError, readDayParam, toNum } from "./api-utils";
import { formatDay, parseDay } from "./dates";
import { fromPaise, toPaise } from "./money";
import { resolveRates } from "./rates";

type Db = Prisma.TransactionClient;

export interface EntryInput {
  customerId: string;
  entryDate: Date;
  sheetId: string | null;
  sheetPages: number;
  coverPageId: string | null;
  coverPageQty: number;
  specialSheetId: string | null;
  specialSheetQty: number;
  notes: string | null;
}

const SLOTS = [
  { key: "sheet", idField: "sheetId", qtyField: "sheetPages", category: MasterCategory.SHEET, label: "Sheet", qtyLabel: "pages" },
  { key: "coverPage", idField: "coverPageId", qtyField: "coverPageQty", category: MasterCategory.COVER_PAGE, label: "Cover page", qtyLabel: "quantity" },
  { key: "specialSheet", idField: "specialSheetId", qtyField: "specialSheetQty", category: MasterCategory.SPECIAL_SHEET, label: "Special sheet", qtyLabel: "quantity" },
] as const;

/**
 * Builds the stored values (rates, amounts, name snapshots) for an entry.
 *
 * Rate rules — these are what keep bills accurate:
 *  - New entry: rate = the customer's rate that applied ON the entry date.
 *  - Editing: the SAVED rate is kept, unless the item, customer or date changed,
 *    or `reprice` is explicitly requested. A later rate change never alters
 *    an existing entry by itself.
 *  - No rate set for that item/customer/date -> error (never a silent ₹0).
 */
export async function buildEntryData(
  db: Db,
  input: EntryInput,
  existing: DataEntry | null,
  reprice = false
) {
  const ids = SLOTS.map((s) => input[s.idField]).filter((x): x is string => Boolean(x));
  if (ids.length === 0) {
    throw new HttpError(400, "Select at least one item (sheet, cover page or special sheet).");
  }

  const items = await db.masterItem.findMany({ where: { id: { in: ids } } });
  const itemMap = new Map(items.map((i) => [i.id, i]));
  const rates = await resolveRates(db, input.customerId, input.entryDate, ids);

  const sameContext =
    existing !== null &&
    existing.customerId === input.customerId &&
    existing.entryDate.getTime() === input.entryDate.getTime();

  const data: Record<string, unknown> = {};
  let totalPaise = 0;

  for (const slot of SLOTS) {
    const id = input[slot.idField];
    const rateField = `${slot.key}Rate`;
    const amountField = `${slot.key}Amount`;
    const nameField = `${slot.key}Name`;

    if (!id) {
      data[slot.idField] = null;
      data[slot.qtyField] = 0;
      data[rateField] = 0;
      data[amountField] = 0;
      data[nameField] = null;
      continue;
    }

    const qty = input[slot.qtyField];
    const item = itemMap.get(id);
    if (!item) throw new HttpError(400, `${slot.label} item not found.`);
    if (item.category !== slot.category) {
      throw new HttpError(400, `"${item.name}" is not a ${slot.label.toLowerCase()} item.`);
    }
    if (!Number.isInteger(qty) || qty <= 0) {
      throw new HttpError(400, `Enter ${slot.qtyLabel} for ${slot.label.toLowerCase()} "${item.name}".`);
    }

    const unchangedItem = existing !== null && existing[slot.idField] === id;
    const keepSavedRate = sameContext && unchangedItem && !reprice;

    let rate: number;
    let name: string;
    if (keepSavedRate) {
      rate = toNum(existing![rateField as keyof DataEntry]);
      name = (existing![nameField as keyof DataEntry] as string | null) ?? item.name;
    } else {
      if (!item.isActive && !unchangedItem) {
        throw new HttpError(400, `"${item.name}" is inactive. Activate it in Master Creation first.`);
      }
      const r = rates.get(id);
      if (!r) {
        throw new HttpError(
          400,
          `No rate set for ${slot.label.toLowerCase()} "${item.name}" for this customer on ${formatDay(
            input.entryDate
          )}. Add the rate in Customers & Rates first.`
        );
      }
      rate = r.rate;
      name = unchangedItem
        ? ((existing![nameField as keyof DataEntry] as string | null) ?? item.name)
        : item.name;
    }

    const amountPaise = qty * toPaise(rate);
    totalPaise += amountPaise;
    data[slot.idField] = id;
    data[slot.qtyField] = qty;
    data[rateField] = rate;
    data[amountField] = fromPaise(amountPaise);
    data[nameField] = name;
  }

  return {
    customerId: input.customerId,
    entryDate: input.entryDate,
    notes: input.notes,
    ...data,
    totalAmount: fromPaise(totalPaise),
  } as Prisma.DataEntryUncheckedCreateInput;
}

export const entryInclude = {
  customer: { select: { id: true, name: true } },
  bill: { select: { id: true, billNo: true } },
  createdBy: { select: { name: true } },
  advances: { select: { amount: true } },
} satisfies Prisma.DataEntryInclude;

type EntryWithInclude = Prisma.DataEntryGetPayload<{ include: typeof entryInclude }>;

export function serializeEntry(e: EntryWithInclude | DataEntry) {
  const adv = "advances" in e ? e.advances : [];
  const { advances: _omit, ...rest } = e as EntryWithInclude;
  void _omit;
  return {
    ...rest,
    advance: adv.reduce((s, a) => s + Math.round(toNum(a.amount) * 100), 0) / 100,
    entryDate: e.entryDate.toISOString().slice(0, 10),
    sheetRate: toNum(e.sheetRate),
    sheetAmount: toNum(e.sheetAmount),
    coverPageRate: toNum(e.coverPageRate),
    coverPageAmount: toNum(e.coverPageAmount),
    specialSheetRate: toNum(e.specialSheetRate),
    specialSheetAmount: toNum(e.specialSheetAmount),
    totalAmount: toNum(e.totalAmount),
  };
}

/** Lines for bills / ledgers, using the names & rates SAVED on the entry. */
export function entryLines(e: ReturnType<typeof serializeEntry>) {
  const lines: { kind: string; name: string; qty: number; unit: string; rate: number; amount: number }[] = [];
  if (e.sheetPages > 0)
    lines.push({ kind: "Sheet", name: e.sheetName ?? "Sheet", qty: e.sheetPages, unit: "pages", rate: e.sheetRate, amount: e.sheetAmount });
  if (e.coverPageQty > 0)
    lines.push({ kind: "Cover", name: e.coverPageName ?? "Cover page", qty: e.coverPageQty, unit: "pcs", rate: e.coverPageRate, amount: e.coverPageAmount });
  if (e.specialSheetQty > 0)
    lines.push({ kind: "Special", name: e.specialSheetName ?? "Special sheet", qty: e.specialSheetQty, unit: "pcs", rate: e.specialSheetRate, amount: e.specialSheetAmount });
  return lines;
}

export function buildEntryWhere(sp: URLSearchParams, search: string) {
  const where: Prisma.DataEntryWhereInput = {};
  const customerId = sp.get("customerId");
  if (customerId) where.customerId = customerId;
  const from = readDayParam(sp, "from");
  const to = readDayParam(sp, "to");
  if (from || to) {
    where.entryDate = {
      ...(from ? { gte: parseDay(from) } : {}),
      ...(to ? { lte: parseDay(to) } : {}),
    };
  }
  const billed = sp.get("billed");
  if (billed === "unbilled") where.billId = null;
  if (billed === "billed") where.billId = { not: null };
  const billId = sp.get("billId");
  if (billId) where.billId = billId;
  if (search) {
    where.OR = [
      { customer: { name: { contains: search, mode: "insensitive" } } },
      { notes: { contains: search, mode: "insensitive" } },
      { sheetName: { contains: search, mode: "insensitive" } },
      { coverPageName: { contains: search, mode: "insensitive" } },
      { specialSheetName: { contains: search, mode: "insensitive" } },
    ];
    where.OR.push({ jobNo: { contains: search.replace(/^\s*job\s*/i, ""), mode: "insensitive" } });
  }
  return where;
}

/** A customer cannot have two jobs with the same job number. */
export async function assertJobNoFree(tx: Prisma.TransactionClient, customerId: string, jobNo: string, exceptId: string | null) {
  const clash = await tx.dataEntry.findFirst({
    where: { customerId, jobNo: { equals: jobNo, mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { entryDate: true },
  });
  if (clash) throw new HttpError(409, `Job ${jobNo} already exists for this customer (dated ${formatDay(clash.entryDate)}). Use a different job number.`);
}
