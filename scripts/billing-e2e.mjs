/**
 * End-to-end billing accuracy test against a running dev server.
 *   node scripts/billing-e2e.mjs            (server on http://localhost:3005)
 * Creates a throw-away customer "ZZ E2E Test ...", checks every billing rule,
 * then removes everything it created (directly in the DB).
 */
import { SignJWT } from "jose";
import { PrismaClient } from "@prisma/client";
import fs from "node:fs";
import ExcelJS from "exceljs";

const BASE = process.env.BASE_URL || "http://localhost:3005";
const env = Object.fromEntries(
  fs.readFileSync(".env", "utf8").split(/\r?\n/).filter((l) => l.includes("=")).map((l) => {
    const i = l.indexOf("=");
    return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^"|"$/g, "")];
  })
);
process.env.DATABASE_URL ||= env.DATABASE_URL;
const prisma = new PrismaClient();

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("  ✔", name); }
  else { fail++; console.log("  ✘", name, extra !== undefined ? JSON.stringify(extra) : ""); }
}

const admin = await prisma.user.findFirst({ where: { role: "ADMIN", isActive: true } });
const token = await new SignJWT({ userId: admin.id, email: admin.email, name: admin.name, role: "ADMIN" })
  .setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("1h")
  .sign(new TextEncoder().encode(env.JWT_SECRET || "dev-fallback-secret-change-me"));

let autoJob = 0;
/** Entries need a typed job number; tests that do not care get T1, T2, … */
function withJob(path, method, body) {
  if (method === "POST" && path === "/api/entries" && body && body.jobNo === undefined) return { ...body, jobNo: `T${++autoJob}` };
  return body;
}
async function api(method, path, body) {
  body = withJob(path, method, body);
  const res = await fetch(BASE + path, {
    method,
    headers: { "Content-Type": "application/json", Cookie: `smc_session=${token}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

const masters = (await api("GET", "/api/masters?all=true")).data.items;
const sheet = masters.find((m) => m.category === "SHEET");
const cover = masters.find((m) => m.category === "COVER_PAGE");
const special = masters.find((m) => m.category === "SPECIAL_SHEET");

const name = `ZZ E2E Test ${Date.now()}`;
let customerId;
const extraCustomers = [];
try {
  console.log("1. Customer with rate ₹2/page from the beginning (cover ₹10, no special rate)");
  const c = await api("POST", "/api/customers", {
    name,
    rates: [{ masterItemId: sheet.id, rate: 2 }, { masterItemId: cover.id, rate: 10 }],
  });
  check("customer created", c.status === 201, c);
  customerId = c.data.item.id;

  console.log("2. January entry, bill, full payment");
  const jan = await api("POST", "/api/entries", { entryDate: "2026-01-15", customerId, sheetId: sheet.id, sheetPages: 1000, coverPageId: cover.id, coverPageQty: 3 });
  check("jan entry = 1000×2 + 3×10 = ₹2030", jan.status === 201 && jan.data.item.totalAmount === 2030, jan.data);
  const missing = await api("POST", "/api/entries", { entryDate: "2026-01-16", customerId, specialSheetId: special.id, specialSheetQty: 5 });
  check("entry with no rate is rejected (not ₹0)", missing.status === 400 && /No rate set/.test(missing.data.error), missing.data);
  const zeroQty = await api("POST", "/api/entries", { entryDate: "2026-01-16", customerId, sheetId: sheet.id, sheetPages: 0 });
  check("entry with 0 pages rejected", zeroQty.status === 400, zeroQty.data);

  const bill1 = await api("POST", "/api/bills", { customerId, fromDate: "2026-01-01", toDate: "2026-01-31", billDate: "2026-02-01" });
  check("Jan bill = ₹2030", bill1.status === 201 && bill1.data.item.totalAmount === 2030, bill1.data);
  const dup = await api("POST", "/api/bills", { customerId, fromDate: "2026-01-01", toDate: "2026-01-31" });
  check("same period cannot be billed twice", dup.status === 400, dup.data);
  const pay1 = await api("POST", "/api/payments", { customerId, paymentDate: "2026-02-05", amount: 2030, mode: "CASH" });
  check("payment recorded on its day", pay1.status === 201 && pay1.data.item.paymentDate === "2026-02-05", pay1.data);

  console.log("3. Rate change to ₹3 from 1 March, March entry");
  const r3 = await api("POST", `/api/customers/${customerId}/rates`, { effectiveFrom: "2026-03-01", rates: [{ masterItemId: sheet.id, rate: 3 }] });
  check("rate change saved", r3.status === 200 && r3.data.changes.length === 1, r3.data);
  check("rate change does not touch Jan (billed) work", r3.data.billedNotChanged === 0 && r3.data.unbilledToReprice.length === 0, r3.data);
  const mar = await api("POST", "/api/entries", { entryDate: "2026-03-10", customerId, sheetId: sheet.id, sheetPages: 1000 });
  check("March entry uses ₹3 → ₹3000", mar.data.item?.totalAmount === 3000 && mar.data.item.sheetRate === 3, mar.data);
  const febBack = await api("POST", "/api/entries", { entryDate: "2026-02-20", customerId, sheetId: sheet.id, sheetPages: 100 });
  check("back-dated Feb entry entered later still uses Feb rate ₹2 → ₹200", febBack.data.item?.totalAmount === 200, febBack.data);

  console.log("4. Edits");
  const janEdit = await api("PATCH", `/api/entries/${jan.data.item.id}`, { notes: "typo fix" });
  check("billed Jan entry is locked (409)", janEdit.status === 409, janEdit.data);
  const janDel = await api("DELETE", `/api/entries/${jan.data.item.id}`);
  check("billed Jan entry cannot be deleted", janDel.status === 409, janDel.data);
  const marEdit = await api("PATCH", `/api/entries/${mar.data.item.id}`, { notes: "edited notes" });
  check("editing notes keeps saved rate & amount", marEdit.data.item?.totalAmount === 3000 && marEdit.data.item.notes === "edited notes", marEdit.data);

  console.log("5. Back-dated rate ₹4 from 5 March — must NOT silently change existing work");
  const r4 = await api("POST", `/api/customers/${customerId}/rates`, { effectiveFrom: "2026-03-05", rates: [{ masterItemId: sheet.id, rate: 4 }] });
  check("impact lists the March entry for optional re-price", r4.data.unbilledToReprice?.length === 1 && r4.data.unbilledToReprice[0].newTotal === 4000, r4.data);
  const marAfter = await api("GET", `/api/entries?customerId=${customerId}&from=2026-03-01&to=2026-03-31`);
  check("March entry still ₹3000 until re-price is chosen", marAfter.data.items[0].totalAmount === 3000, marAfter.data.items);
  const marEdit2 = await api("PATCH", `/api/entries/${mar.data.item.id}`, { sheetPages: 1000, notes: "again" });
  check("ordinary edit still keeps saved rate ₹3", marEdit2.data.item?.sheetRate === 3, marEdit2.data);
  const rp = await api("POST", `/api/customers/${customerId}/reprice`, { entryIds: [mar.data.item.id] });
  check("explicit re-price → ₹4000", rp.status === 200 && rp.data.after === 4000, rp.data);

  console.log("6. Balances, bills, ledger");
  const jan1 = await api("GET", `/api/bills/${bill1.data.item.id}`);
  check("Jan bill still ₹2030 and PAID", jan1.data.item.totalAmount === 2030 && jan1.data.item.payStatus === "PAID", jan1.data.item);
  const linesSum = jan1.data.item.entries.flatMap((e) => e.lines).reduce((s, l) => s + Math.round(l.amount * 100), 0) / 100;
  check("bill lines add up to bill total", linesSum === jan1.data.item.totalAmount, { linesSum });
  const cust = await api("GET", `/api/customers/${customerId}`);
  check("balance = 2030 + 200 + 4000 − 2030 = ₹4200", cust.data.item.balance === 4200, cust.data.item);
  check("unbilled = ₹4200", cust.data.item.unbilledAmount === 4200, cust.data.item);
  const led = await api("GET", `/api/customers/${customerId}/ledger?from=2026-03-01&to=2026-03-31`);
  check("ledger opening (to Feb) = 2030+200−2030 = ₹200", led.data.openingBalance === 200, led.data);
  check("ledger closing = ₹4200", led.data.closingBalance === 4200, led.data);

  console.log("6b. Excel downloads");
  async function xlsx(path) {
    const res = await fetch(BASE + path, { headers: { Cookie: `smc_session=${token}` } });
    const wb = new ExcelJS.Workbook();
    if (res.ok) await wb.xlsx.load(Buffer.from(await res.arrayBuffer()));
    return { res, wb };
  }
  const ex = await xlsx(`/api/export?table=entries&customerId=${customerId}`);
  check("entries export is an .xlsx file", ex.res.status === 200 && /spreadsheetml/.test(ex.res.headers.get("content-type")), ex.res.status);
  const ws = ex.wb.worksheets[0];
  const hdr = ws.getRow(1).values.slice(1);
  const totalCol = hdr.indexOf("Total") + 1;
  const dateCol = hdr.indexOf("Date") + 1;
  check("Excel has 3 entries + total row", ws.rowCount === 5, ws.rowCount);
  const sumCell = ws.getRow(ws.rowCount).getCell(totalCol).value;
  check("Excel Total uses SUM formula = ₹6230 (2030+200+4000)", sumCell?.formula?.startsWith("SUM(") && sumCell.result === 6230, sumCell);
  let bordered = true;
  for (let r = 1; r <= ws.rowCount; r++)
    for (let c = 1; c <= hdr.length; c++) {
      const b = ws.getCell(r, c).border ?? {};
      if (!(b.top && b.left && b.bottom && b.right)) bordered = false;
    }
  check("every Excel cell has a border on all 4 sides", bordered);
  check("Excel dates are real dates", ws.getRow(2).getCell(dateCol).value instanceof Date);
  if (!process.env.SKIP_FULL_EXPORT) {
    // (skip on huge test databases: the workbook is then too big to load back in memory)
    const exAll = await xlsx("/api/export?table=all");
    check("full workbook has 7 sheets", exAll.wb.worksheets.length === 7, exAll.wb.worksheets.map((w) => w.name));
  }

  console.log("7. Advance payment, FIFO status, cancel");
  await api("POST", "/api/payments", { customerId, paymentDate: "2026-03-20", amount: 5000, mode: "UPI" });
  const cust2 = await api("GET", `/api/customers/${customerId}`);
  check("advance shows as negative balance −₹800", cust2.data.item.balance === -800, cust2.data.item);
  const bill2 = await api("POST", "/api/bills", { customerId, fromDate: "2026-02-01", toDate: "2026-03-31", billDate: "2026-03-31" });
  check("Feb–Mar bill = ₹4200", bill2.data.item?.totalAmount === 4200, bill2.data);
  check("Feb–Mar bill PAID from payments", bill2.data.item?.payStatus === "PAID", bill2.data);
  const list = await api("GET", `/api/customers?search=${encodeURIComponent(name)}&status=advance`);
  check("customer appears under 'advance' filter", list.data.items.length === 1 && list.data.items[0].balance === -800, list.data);
  const cancel = await api("POST", `/api/bills/${bill2.data.item.id}/cancel`, { reason: "test cancel" });
  check("bill cancelled", cancel.status === 200, cancel.data);
  const marUnlocked = await api("PATCH", `/api/entries/${mar.data.item.id}`, { notes: "unlocked" });
  check("entries released after cancel", marUnlocked.status === 200, marUnlocked.data);
  const bill3 = await api("POST", "/api/bills", { customerId, fromDate: "2000-01-01", toDate: "2026-03-31" });
  check("re-bill gets a NEW number", bill3.data.item.billNo > bill2.data.item.billNo, [bill2.data.item.billNo, bill3.data.item.billNo]);
  check("'All unbilled' bill starts at first work day (20 Feb)", bill3.data.item.fromDate === "2026-02-20", bill3.data.item);
  check("re-bill total still ₹4200", bill3.data.item.totalAmount === 4200, bill3.data.item);
  const billsList = await api("GET", `/api/bills?customerId=${customerId}&includeCancelled=true`);
  check("bill list keeps cancelled bill with its number", billsList.data.items.some((b) => b.status === "CANCELLED" && b.billNo === bill2.data.item.billNo), billsList.data.items);
  const dash = await api("GET", "/api/dashboard");
  check("dashboard responds with outstanding ≥ 0", dash.status === 200 && dash.data.kpis.outstanding >= 0, dash.data.kpis);
  const resolve = await api("GET", `/api/rates/resolve?customerId=${customerId}&date=2026-03-04`);
  check("rate preview for 4 Mar = ₹3 (₹4 starts 5 Mar)", resolve.data.rates[sheet.id]?.rate === 3, resolve.data);

  console.log("8. Staff permissions");
  const staff = await prisma.user.create({
    data: { name: "ZZ E2E Staff", email: `zz-e2e-staff-${Date.now()}@test.local`, passwordHash: "x", role: "STAFF" },
  });
  try {
    const staffToken = await new SignJWT({ userId: staff.id, email: staff.email, name: staff.name, role: "STAFF" })
      .setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("10m")
      .sign(new TextEncoder().encode(env.JWT_SECRET || "dev-fallback-secret-change-me"));
    const asStaff = async (method, path, body) => {
      const res = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", Cookie: `smc_session=${staffToken}` }, body: body ? JSON.stringify(body) : undefined });
      return res.status;
    };
    const pays = await api("GET", `/api/payments?customerId=${customerId}`);
    check("staff cannot delete a payment (403)", (await asStaff("DELETE", `/api/payments/${pays.data.items[0].id}`)) === 403);
    check("staff cannot cancel a bill (403)", (await asStaff("POST", `/api/bills/${bill3.data.item.id}/cancel`, { reason: "nope" })) === 403);
    check("staff cannot delete a customer (403)", (await asStaff("DELETE", `/api/customers/${customerId}`)) === 403);
    check("staff cannot download the full backup (403)", (await asStaff("GET", "/api/export?table=all")) === 403);
    check("staff can add an entry", (await asStaff("POST", "/api/entries", { entryDate: "2026-04-01", customerId, sheetId: sheet.id, sheetPages: 10, jobNo: "STAFF-1" })) === 201);
  } finally {
    await prisma.auditLog.deleteMany({ where: { userId: staff.id } });
    await prisma.dataEntry.updateMany({ where: { createdById: staff.id }, data: { createdById: null } });
    await prisma.user.delete({ where: { id: staff.id } });
  }

  console.log("10. Job number & advance");
  // a fresh customer: one who already holds a big advance has new jobs covered (shown PAID), and a job can never be paid more than is pending
  const advC = await api("POST", "/api/customers", { name: `${name} C`, rates: [{ masterItemId: sheet.id, rate: 4 }, { masterItemId: cover.id, rate: 10 }] });
  const advCid = advC.data.item.id;
  extraCustomers.push(advCid);
  const balBefore = (await api("GET", `/api/customers/${advCid}`)).data.item.balance;
  const adv1 = await api("POST", "/api/entries", { jobNo: "125", entryDate: "2026-04-02", customerId: advCid, sheetId: sheet.id, sheetPages: 100, advance: { amount: 150, mode: "PHONEPE", reference: "UTR1" } });
  check("entry with advance saved (rate ₹4 from 5 Mar → ₹400)", adv1.status === 201 && adv1.data.item.totalAmount === 400, adv1.data);
  check("typed job number 125 saved and advance ₹150 shown", adv1.data.item.jobNo === "125" && adv1.data.item.advance === 150, adv1.data.item);
  const advPays = await api("GET", `/api/payments?advCid=${advCid}&pageSize=50`);
  const advPay = advPays.data.items.find((p) => p.entryId === adv1.data.item.id);
  check("advance is one normal payment linked to the job", !!advPay && advPay.amount === 150 && advPay.mode === "PHONEPE", advPays.data.items);
  const balAfter = (await api("GET", `/api/customers/${advCid}`)).data.item.balance;
  check("balance rose by job − advance = ₹250", Math.round((balAfter - balBefore) * 100) === 25000, { balBefore, balAfter });
  const advMiss = await api("POST", "/api/entries", { entryDate: "2026-04-03", customerId: advCid, specialSheetId: special.id, specialSheetQty: 1, advance: { amount: 50 } });
  check("rejected entry (no rate) creates no advance payment", advMiss.status === 400, advMiss.data);
  const payCount = (await api("GET", `/api/payments?advCid=${advCid}&pageSize=50`)).data.total;
  check("payment count unchanged after rejected entry", payCount === advPays.data.total, payCount);
  const badAdv = await api("POST", "/api/entries", { entryDate: "2026-04-03", customerId: advCid, sheetId: sheet.id, sheetPages: 1, advance: { amount: -5 } });
  check("negative advance rejected", badAdv.status === 400, badAdv.data);
  const xlsEntries = await api("GET", `/api/entries?advCid=${advCid}&from=2026-04-01&to=2026-04-30`);
  check("April jobs listed with their job numbers", xlsEntries.data.items.some((e) => e.jobNo === "125"), xlsEntries.data.items.map((e) => e.jobNo));
  const dupJob = await api("POST", "/api/entries", { jobNo: "125", entryDate: "2026-04-05", customerId: advCid, sheetId: sheet.id, sheetPages: 1 });
  check("same job number twice for one customer is rejected (409)", dupJob.status === 409, dupJob.data);
  const noJob = await api("POST", "/api/entries", { jobNo: "  ", entryDate: "2026-04-05", customerId: advCid, sheetId: sheet.id, sheetPages: 1 });
  check("job number is required", noJob.status === 400, noJob.data);
  const found = await api("GET", `/api/entries?advCid=${advCid}&search=125`);
  check("search finds job 125", found.data.items.length === 1 && found.data.items[0].jobNo === "125", found.data.items.map((e) => e.jobNo));
  const delAdv = await api("DELETE", `/api/entries/${adv1.data.item.id}`);
  const stillPay = (await api("GET", `/api/payments?advCid=${advCid}&pageSize=50`)).data.items.find((p) => p.id === advPay?.id);
  check("deleting the job keeps the advance payment (money was received)", delAdv.status === 200 && !!stillPay && stillPay.entryId === null, { delAdv: delAdv.status, stillPay });

  const capC = await api("POST", "/api/customers", { name: `${name} D`, rates: [{ masterItemId: sheet.id, rate: 4 }] });
  const capCid = capC.data.item.id;
  extraCustomers.push(capCid);
  const tooMuch = await api("POST", "/api/entries", { jobNo: "126", entryDate: "2026-04-06", customerId: capCid, sheetId: sheet.id, sheetPages: 10, advance: { amount: 41, mode: "CASH" } });
  check("advance more than the job total (₹41 on ₹40) is refused and no job is created", tooMuch.status === 400 && (await api("GET", `/api/entries?customerId=${capCid}&search=126`)).data.items.length === 0, tooMuch.data);
  const j126 = await api("POST", "/api/entries", { jobNo: "126", entryDate: "2026-04-06", customerId: capCid, sheetId: sheet.id, sheetPages: 10 });
  const p126 = await api("POST", "/api/payments", { customerId: capCid, entryId: j126.data.item.id, amount: 25, mode: "CASH" });
  const over126 = await api("POST", "/api/payments", { customerId: capCid, entryId: j126.data.item.id, amount: 15.01, mode: "CASH" });
  check("payment for a job above its pending (₹15.01 when ₹15 pending) is refused", p126.status === 201 && over126.status === 400, over126.data);
  const exact126 = await api("POST", "/api/payments", { customerId: capCid, entryId: j126.data.item.id, amount: 15, mode: "CASH" });
  const after126 = (await api("GET", `/api/entries?customerId=${capCid}&search=126`)).data.items[0];
  check("paying exactly the pending amount works and the job is PAID", exact126.status === 201 && after126.status === "PAID", after126);
  const fix126 = await api("PATCH", `/api/payments/${p126.data.item.id}`, { amount: 26 });
  check("correcting a payment above what the job can take is refused", fix126.status === 400, fix126.data);

  console.log("11. Invoice by selected jobs, job payments go to their own invoice");
  {
    const c2 = await api("POST", "/api/customers", { name: `${name} B`, rates: [{ masterItemId: sheet.id, rate: 10 }] });
    const cid = c2.data.item.id;
    extraCustomers.push(cid);
    const j = [];
    for (const [d, pages] of [["2026-05-01", 10], ["2026-05-02", 20], ["2026-05-03", 30]]) {
      j.push((await api("POST", "/api/entries", { entryDate: d, customerId: cid, sheetId: sheet.id, sheetPages: pages })).data.item);
    }
    // J1=100, J2=200, J3=300
    const inv1 = await api("POST", "/api/bills", { customerId: cid, entryIds: [j[0].id], billDate: "2026-05-05" });
    check("invoice of one selected job = ₹100", inv1.status === 201 && inv1.data.item.totalAmount === 100 && inv1.data.item.entryCount === 1, inv1.data);
    const otherCust = await api("POST", "/api/bills", { customerId, entryIds: [j[1].id] });
    check("another customer's job cannot be invoiced (400)", otherCust.status === 400, otherCust.data);
    const twice = await api("POST", "/api/bills", { customerId: cid, entryIds: [j[0].id, j[1].id] });
    check("already-invoiced job rejected (409)", twice.status === 409, twice.data);
    const none = await api("POST", "/api/bills", { customerId: cid, entryIds: [] });
    check("empty job list rejected", none.status === 400, none.data);

    // advance for J2 given before invoicing
    const advJ2 = await api("POST", "/api/payments", { customerId: cid, entryId: j[1].id, amount: 150, paymentDate: "2026-05-06" });
    check("payment for a job saved", advJ2.status === 201 && advJ2.data.item.entryId === j[1].id, advJ2.data);
    const badLink = await api("POST", "/api/payments", { customerId, entryId: j[1].id, amount: 1 });
    check("payment linked to another customer's job rejected", badLink.status === 400, badLink.data);
    let b1 = (await api("GET", `/api/bills/${inv1.data.item.id}`)).data.item;
    check("older invoice stays Pending (job advance is reserved, not FIFO'd)", b1.payStatus === "PENDING" && b1.due === 100, b1);

    const inv2 = await api("POST", "/api/bills", { customerId: cid, entryIds: [j[1].id, j[2].id], billDate: "2026-05-07" });
    check("one invoice for 2 jobs = ₹500, period from first to last job", inv2.data.item?.totalAmount === 500 && inv2.data.item.fromDate === "2026-05-02" && inv2.data.item.toDate === "2026-05-03", inv2.data);
    const b2 = (await api("GET", `/api/bills/${inv2.data.item.id}`)).data.item;
    b1 = (await api("GET", `/api/bills/${inv1.data.item.id}`)).data.item;
    check("J2's advance lands on its own invoice (paid 150, due 350)", b2.paid === 150 && b2.jobAdvance === 150 && b2.due === 350 && b2.payStatus === "PARTIAL", b2);
    check("older invoice still Pending ₹100", b1.payStatus === "PENDING" && b1.due === 100, b1);
    check("invoice detail lists jobs with job numbers and advance", b2.entries.length === 2 && b2.entries[0].jobNo === j[1].jobNo && b2.entries[0].advance === 150, b2.entries);

    // general payment → oldest first
    await api("POST", "/api/payments", { customerId: cid, amount: 120, paymentDate: "2026-05-08" });
    b1 = (await api("GET", `/api/bills/${inv1.data.item.id}`)).data.item;
    const b2b = (await api("GET", `/api/bills/${inv2.data.item.id}`)).data.item;
    check("general ₹120 pays oldest invoice ₹100 first, ₹20 to next", b1.payStatus === "PAID" && b2b.paid === 170 && b2b.due === 330, { b1: b1.paid, b2: b2b.paid });
    const jl = (await api("GET", `/api/entries?customerId=${cid}&pageSize=50`)).data.items;
    const J = (id) => jl.find((e) => e.id === id);
    check("each job shows its own paid / pending / status", J(j[0].id).status === "PAID" && J(j[1].id).paid === 170 && J(j[1].id).pending === 30 && J(j[1].id).status === "PARTIAL" && J(j[2].id).status === "PENDING", jl.map((e) => [e.jobNo, e.paid, e.pending, e.status]));
    check("invoice paid = sum of its jobs' paid", b2b.entries.reduce((t, e) => t + e.paid, 0) === b2b.paid, b2b.entries);
    const onlyPaid = (await api("GET", `/api/entries?customerId=${cid}&status=PAID`)).data;
    check("status filter PAID returns only paid jobs", onlyPaid.total === 1 && onlyPaid.items[0].id === j[0].id, onlyPaid.items.map((e) => e.jobNo));
    const onlyPending = (await api("GET", `/api/entries?customerId=${cid}&status=PENDING`)).data;
    check("status filter PENDING", onlyPending.total === 1 && onlyPending.items[0].id === j[2].id, onlyPending.items.map((e) => e.jobNo));

    // a job payment can never be more than that job's pending; extra money is a general payment
    const j4 = (await api("POST", "/api/entries", { entryDate: "2026-05-09", customerId: cid, sheetId: sheet.id, sheetPages: 5 })).data.item; // ₹50
    const tooBig = await api("POST", "/api/payments", { customerId: cid, entryId: j4.id, amount: 400, paymentDate: "2026-05-09" });
    check("job payment above the job's pending (₹400 on ₹50) is refused (400)", tooBig.status === 400, tooBig.data);
    await api("POST", "/api/payments", { customerId: cid, entryId: j4.id, amount: 50, paymentDate: "2026-05-09" });
    await api("POST", "/api/payments", { customerId: cid, amount: 350, paymentDate: "2026-05-09" });
    const inv3 = await api("POST", "/api/bills", { customerId: cid, entryIds: [j4.id], billDate: "2026-05-10" });
    const b3 = (await api("GET", `/api/bills/${inv3.data.item.id}`)).data.item;
    const b2c = (await api("GET", `/api/bills/${inv2.data.item.id}`)).data.item;
    check("job paid exactly: invoice PAID, general ₹350 clears the older invoice", b3.payStatus === "PAID" && b2c.payStatus === "PAID" && b2c.due === 0, { b3, b2c: b2c.due });
    const acct = (await api("GET", `/api/customers/${cid}`)).data.item;
    check("customer balance = 650 work − 670 paid = −₹20 advance", acct.balance === -20, acct);

    // cancel inv2 → J2's advance becomes reserved again
    const cancel = await api("POST", `/api/bills/${inv2.data.item.id}/cancel`, { reason: "test" });
    const b3b = (await api("GET", `/api/bills/${inv3.data.item.id}`)).data.item;
    check("after cancelling, invoices still consistent (inv3 paid)", cancel.status === 200 && b3b.payStatus === "PAID", b3b);
    const unb = await api("GET", `/api/entries?customerId=${cid}&billed=unbilled`);
    check("cancelled invoice's jobs are free to invoice again", unb.data.items.length === 2, unb.data.items.map((e) => e.jobNo));
  }

  console.log("9. Safety");
  const del = await api("DELETE", `/api/customers/${customerId}`);
  check("customer with history cannot be deleted", del.status === 409, del.data);
  const badDate = await api("POST", "/api/entries", { entryDate: "2026-02-30", customerId, sheetId: sheet.id, sheetPages: 1 });
  check("invalid date rejected", badDate.status === 400, badDate.data);
  const audit = await api("GET", `/api/audit?search=${encodeURIComponent(name)}`);
  check("audit log records changes", audit.data.total >= 5, audit.data.total);
} finally {
  for (const cid of extraCustomers) {
    await prisma.auditLog.deleteMany({ where: { summary: { contains: name } } });
    await prisma.payment.deleteMany({ where: { customerId: cid } });
    await prisma.dataEntry.deleteMany({ where: { customerId: cid } });
    await prisma.bill.deleteMany({ where: { customerId: cid } });
    await prisma.customerRate.deleteMany({ where: { customerId: cid } });
    await prisma.customer.delete({ where: { id: cid } });
  }
  if (customerId) {
    const ids = (await prisma.dataEntry.findMany({ where: { customerId }, select: { id: true } })).map((e) => e.id);
    const billIds = (await prisma.bill.findMany({ where: { customerId }, select: { id: true } })).map((b) => b.id);
    await prisma.auditLog.deleteMany({ where: { entityId: { in: [customerId, ...ids, ...billIds] } } });
    await prisma.auditLog.deleteMany({ where: { summary: { contains: name } } });
    await prisma.payment.deleteMany({ where: { customerId } });
    await prisma.dataEntry.deleteMany({ where: { customerId } });
    await prisma.bill.deleteMany({ where: { customerId } });
    await prisma.customer.delete({ where: { id: customerId } });
    // payments' audit rows
    await prisma.auditLog.deleteMany({ where: { entity: "Payment", summary: { contains: "ZZ E2E Test" } } });
    // give back the bill numbers the test used, so real numbering has no gaps
    await prisma.$executeRawUnsafe(
      `SELECT setval(pg_get_serial_sequence('"Bill"', 'billNo'), COALESCE((SELECT MAX("billNo") FROM "Bill"), 0) + 1, false)`
    );
  }
  await prisma.$disconnect();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
