import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { formatDay } from "./dates";
import { amountInWords, billNoLabel, gstSplit, jobNoLabel } from "./money";
import { DEFAULT_BUSINESS, type Business } from "./business";

export type RGB = [number, number, number];
export const NAVY: RGB = [10, 22, 40];
export const BLUE: RGB = [37, 99, 235];
export const INK: RGB = [15, 23, 42];
export const GREY: RGB = [100, 116, 139];
export const LINE: RGB = [203, 213, 225];
export const SOFT: RGB = [241, 245, 249];
export const GREEN: RGB = [4, 120, 87];
export const RED: RGB = [185, 28, 28];
export const AMBER: RGB = [180, 83, 9];

let logoCache: Promise<string | undefined> | undefined;
/** The logo as a small round JPEG (keeps the PDF light). Missing logo → no logo. */
export function loadLogo() {
  logoCache ??= new Promise<string | undefined>((resolve) => {
    const img = new Image();
    img.onload = () => {
      const size = 240;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext("2d");
      if (!ctx) return resolve(undefined);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, size, size);
      ctx.beginPath();
      ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
      ctx.clip();
      const side = Math.min(img.width, img.height);
      ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
      resolve(canvas.toDataURL("image/jpeg", 0.9));
    };
    img.onerror = () => resolve(undefined);
    img.src = "/logo.png";
  });
  return logoCache;
}

export type PdfBusiness = Business;

export interface PdfCustomer {
  name: string;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  gstNumber?: string | null;
}

interface Line {
  kind: string;
  name: string;
  qty: number;
  unit: string;
  rate: number;
  amount: number;
}

export interface BillPdfData {
  billNo: number;
  billDate: string;
  fromDate: string;
  toDate: string;
  status: string;
  payStatus: string;
  totalAmount: number;
  totalPages: number;
  paid: number;
  due: number;
  jobAdvance?: number;
  notes?: string | null;
  /** GST % included in the rates when this invoice was made (0 = none) */
  gstRate?: number;
  business?: PdfBusiness;
  customer: PdfCustomer;
  entries: { id: string; jobNo?: string; advance?: number; entryDate: string; notes: string | null; totalAmount: number; lines: Line[] }[];
  customerBalance: number;
}

export interface StatementPdfData {
  business?: PdfBusiness;
  customer: PdfCustomer;
  from: string | null;
  to: string | null;
  openingBalance: number;
  totalWork: number;
  totalPayments: number;
  closingBalance: number;
  rows: {
    type: "WORK" | "PAYMENT";
    date: string;
    description: string;
    lines?: Line[];
    billNo?: string | null;
    jobNo?: string | null;
    debit: number;
    credit: number;
    balance: number;
    reference?: string | null;
  }[];
}

/** jsPDF core fonts have no ₹ glyph, so use "Rs." in PDFs. */
export function rs(n: number): string {
  const sign = n < 0 ? "-" : "";
  return `${sign}Rs. ${Math.abs(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
export function num(n: number) {
  return Math.abs(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function balanceText(n: number) {
  if (n > 0) return `${rs(n)} due`;
  if (n < 0) return `${rs(-n)} advance`;
  return "Rs. 0.00 (settled)";
}

/** Letterhead: logo and business name on the left, document title and details on the right. */
export function header(doc: jsPDF, title: string, details: [string, string][], logo: string | undefined, biz: Business) {
  doc.setFillColor(...NAVY);
  doc.rect(0, 0, 210, 4, "F");
  const x = logo ? 38 : 14;
  if (logo) doc.addImage(logo, "JPEG", 14, 11, 20, 20);
  doc.setFont("helvetica", "bold");
  let nameSize = 18;
  doc.setFontSize(nameSize);
  while (nameSize > 10 && doc.getTextWidth(biz.name) > 118 - x) doc.setFontSize((nameSize -= 0.5));
  doc.setTextColor(...NAVY);
  doc.text(biz.name, x, 20);
  doc.setFont("helvetica", "normal");
  let tagSize = 9.5;
  doc.setFontSize(tagSize);
  while (tagSize > 6.5 && doc.getTextWidth(biz.tagline) > 118 - x) doc.setFontSize((tagSize -= 0.5));
  doc.setTextColor(...GREY);
  doc.text(biz.tagline, x, 26);
  // address / phone / email / GSTIN under the tagline
  const contact = [
    biz.address,
    [biz.phone ? `Ph: ${biz.phone}` : null, biz.email].filter(Boolean).join("  |  ") || null,
    biz.gstNumber ? `GSTIN: ${biz.gstNumber}` : null,
  ].filter((l): l is string => Boolean(l));
  doc.setFontSize(8.5);
  let cy = 31;
  for (const l of contact) {
    for (const w of doc.splitTextToSize(l, 118 - x) as string[]) {
      doc.text(w, x, cy);
      cy += 4;
    }
  }
  doc.setFontSize(9.5);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(title.length > 9 ? 15 : 22);
  doc.setTextColor(...BLUE);
  doc.text(title, 196, 18, { align: "right" });
  doc.setFontSize(9);
  details.forEach(([label, value], i) => {
    const y = 25 + i * 5;
    doc.setFont("helvetica", "bold");
    doc.setTextColor(...INK);
    doc.text(value, 196, y, { align: "right" });
    const width = doc.getTextWidth(value);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(...GREY);
    doc.text(`${label}:`, 196 - width - 2, y, { align: "right" });
  });

  const bottom = Math.max(36, 25 + details.length * 5, cy + 1);
  doc.setDrawColor(...BLUE);
  doc.setLineWidth(0.8);
  doc.line(14, bottom, 196, bottom);
  return bottom;
}

function customerBlock(doc: jsPDF, c: PdfCustomer, y: number) {
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.setTextColor(...BLUE);
  doc.text("BILL TO", 14, y);
  doc.setTextColor(...INK);
  doc.setFontSize(12);
  const name = doc.splitTextToSize(c.name, 105) as string[];
  doc.text(name, 14, y + 6);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(...GREY);
  let yy = y + 6 + name.length * 5;
  for (const line of [
    c.phone ? `Phone: ${c.phone}` : null,
    c.email ? `Email: ${c.email}` : null,
    c.address,
    c.gstNumber ? `GSTIN: ${c.gstNumber}` : null,
  ]) {
    if (!line) continue;
    const wrapped = doc.splitTextToSize(line, 105) as string[];
    doc.text(wrapped, 14, yy);
    yy += 4.5 * wrapped.length;
  }
  return yy;
}

export function footer(doc: jsPDF, biz: Business) {
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setDrawColor(...LINE);
    doc.setLineWidth(0.2);
    doc.line(14, 285, 196, 285);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(148, 163, 184);
    doc.text(`${biz.name} · Generated ${formatDay(new Date())}`, 14, 290);
    doc.text(`Page ${i} of ${pages}`, 196, 290, { align: "right" });
  }
}

function summaryBox(doc: jsPDF, y: number, rows: [string, string, boolean?][]) {
  const h = 7 * rows.length + 5;
  if (y + h > 280) {
    doc.addPage();
    y = 20;
  }
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(112, y, 84, h, 2, 2, "FD");
  rows.forEach(([label, value, bold], i) => {
    const yy = y + 7 + i * 7;
    doc.setFont("helvetica", bold ? "bold" : "normal");
    doc.setFontSize(bold ? 10.5 : 9.5);
    doc.setTextColor(bold ? 15 : 51, bold ? 23 : 65, bold ? 42 : 85);
    doc.text(label, 116, yy);
    doc.text(value, 192, yy, { align: "right" });
  });
  return y + h;
}

export function safeName(s: string) {
  return s.replace(/[^\w-]+/g, "_").slice(0, 40);
}

export function buildBillPdf(bill: BillPdfData, logo?: string) {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const biz = bill.business ?? DEFAULT_BUSINESS;
  const label = billNoLabel(bill.billNo);
  const cancelled = bill.status === "CANCELLED";
  const period = bill.fromDate === bill.toDate ? formatDay(bill.fromDate) : `${formatDay(bill.fromDate)} to ${formatDay(bill.toDate)}`;
  const top = header(
    doc,
    "INVOICE",
    [
      ["Invoice No", label],
      ["Date", formatDay(bill.billDate)],
      ["Work period", period],
    ],
    logo,
    biz
  );

  const yEnd = customerBlock(doc, bill.customer, top + 8);

  // amount / status box
  const paidInFull = !cancelled && bill.due <= 0.004;
  const [status, colour]: [string, RGB] = cancelled
    ? ["CANCELLED", GREY]
    : paidInFull
      ? ["PAID IN FULL", GREEN]
      : bill.payStatus === "PARTIAL"
        ? ["PARTIALLY PAID", AMBER]
        : ["PAYMENT DUE", RED];
  doc.setFillColor(...SOFT);
  doc.roundedRect(130, top + 5, 66, 24, 2, 2, "F");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.setTextColor(...GREY);
  doc.text(paidInFull ? "TOTAL PAID" : "AMOUNT DUE", 134, top + 11);
  doc.setFontSize(16);
  doc.setTextColor(...INK);
  doc.text(cancelled ? "-" : paidInFull ? rs(bill.totalAmount) : rs(bill.due), 134, top + 19);
  doc.setFontSize(8.5);
  doc.setTextColor(...colour);
  doc.text(status, 134, top + 25);

  type Cell = string | { content: string; colSpan?: number; styles?: object };
  const body: Cell[][] = [];
  const jobRow = { fillColor: SOFT, textColor: INK, fontStyle: "bold" };
  bill.entries.forEach((e, ji) => {
    const title = `${e.jobNo ? jobNoLabel(e.jobNo) : "Job"}${e.notes ? ` - ${e.notes}` : ""}   (${formatDay(e.entryDate)})`;
    body.push([
      { content: String(ji + 1), styles: { ...jobRow, halign: "center" } },
      { content: title, colSpan: 3, styles: jobRow },
      { content: num(e.totalAmount), styles: { ...jobRow, halign: "right" } },
    ]);
    for (const l of e.lines) body.push(["", `   ${l.name}`, `${l.qty} ${l.unit}`, num(l.rate), num(l.amount)]);
  });

  autoTable(doc, {
    startY: Math.max(top + 34, yEnd + 3),
    margin: { left: 14, right: 14, bottom: 16 },
    head: [["#", "Job / Particulars", "Qty", "Rate (Rs.)", "Amount (Rs.)"]],
    body,
    theme: "grid",
    headStyles: { fillColor: BLUE, textColor: 255, fontSize: 8.5, fontStyle: "bold" },
    styles: { fontSize: 9, cellPadding: 2.6, lineColor: LINE, lineWidth: 0.2, textColor: INK },
    columnStyles: {
      0: { cellWidth: 10, halign: "center" },
      2: { halign: "right", cellWidth: 28 },
      3: { halign: "right", cellWidth: 26 },
      4: { halign: "right", cellWidth: 32 },
    },
    didParseCell: (d) => {
      if (d.section === "head" && d.column.index >= 2) d.cell.styles.halign = "right";
      if (d.section === "head" && d.column.index === 0) d.cell.styles.halign = "center";
    },
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let y = ((doc as any).lastAutoTable?.finalY ?? 120) + 4;
  const advance = bill.jobAdvance ?? 0;
  const other = Math.round((bill.paid - advance) * 100) / 100;
  const gstRate = bill.gstRate ?? 0;
  const gst = gstRate > 0 ? gstSplit(bill.totalAmount, gstRate) : null;
  const totals: [string, string][] = gst
    ? [
        ["Taxable value", num(gst.taxable)],
        [`CGST @ ${gstRate / 2}%`, num(gst.cgst)],
        [`SGST @ ${gstRate / 2}%`, num(gst.sgst)],
        ["Invoice total (incl. GST)", num(bill.totalAmount)],
      ]
    : [["Invoice total", num(bill.totalAmount)]];
  if (!cancelled && advance > 0) totals.push(["Less: advance for these jobs", `- ${num(advance)}`]);
  if (!cancelled && other > 0.004) totals.push(["Less: other payments", `- ${num(other)}`]);

  // totals + words + signatures stay together
  if (y + totals.length * 7 + 50 > 282) {
    doc.addPage();
    y = 20;
  }
  totals.forEach(([k, v], i) => {
    const yy = y + 5 + i * 7;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9.5);
    doc.setTextColor(...GREY);
    doc.text(k, 120, yy);
    doc.setTextColor(...INK);
    doc.text(v, 193.4, yy, { align: "right" });
    doc.setDrawColor(...LINE);
    doc.setLineWidth(0.2);
    doc.line(118, yy + 2.5, 196, yy + 2.5);
  });
  const dueY = y + totals.length * 7 + 2;
  if (!cancelled) {
    doc.setFillColor(...(paidInFull ? GREEN : BLUE));
    doc.rect(118, dueY, 78, 10, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.setTextColor(255, 255, 255);
    if (paidInFull) {
      doc.text("Total Paid", 120, dueY + 6.5);
      doc.text(rs(bill.totalAmount), 193.4, dueY + 6.5, { align: "right" });
    } else {
      doc.text("Balance Due", 120, dueY + 6.5);
      doc.text(rs(bill.due), 193.4, dueY + 6.5, { align: "right" });
    }
  }

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.setTextColor(...GREY);
  doc.text("INVOICE TOTAL IN WORDS", 14, y + 5);
  doc.setFontSize(9.5);
  doc.setTextColor(...INK);
  const words = doc.splitTextToSize(amountInWords(bill.totalAmount), 94) as string[];
  doc.text(words, 14, y + 10);
  let left = y + 10 + words.length * 4.5 + 3;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(...GREY);
  doc.text(`${bill.entries.length} job${bill.entries.length === 1 ? "" : "s"} · ${bill.totalPages} pages`, 14, left);
  if (Math.abs(bill.customerBalance) > 0.004) {
    left += 5;
    doc.text(`Account balance: ${balanceText(bill.customerBalance)}`, 14, left);
  }
  if (bill.notes) {
    left += 6;
    doc.text(doc.splitTextToSize(`Note: ${bill.notes}`, 94) as string[], 14, left);
  }

  const sign = Math.max(dueY + 36, left + 24);
  const signY = Math.min(sign, 274);
  doc.setDrawColor(...GREY);
  doc.setLineWidth(0.2);
  doc.line(14, signY, 70, signY);
  doc.line(136, signY, 196, signY);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(...GREY);
  doc.text("Customer signature", 14, signY + 4.5);
  doc.text("Authorised signatory", 196, signY + 4.5, { align: "right" });
  doc.setFont("helvetica", "bold");
  doc.setTextColor(...INK);
  doc.text(`For ${biz.name}`, 196, signY - 14, { align: "right" });
  doc.setFont("helvetica", "normal");
  doc.setTextColor(...GREY);
  doc.text("Thank you for your business.", 105, Math.min(signY + 8, 281), { align: "center" });

  footer(doc, biz);
  return { doc, filename: `Invoice_${label}_${safeName(bill.customer.name)}.pdf` };
}

export function buildStatementPdf(s: StatementPdfData, logo?: string) {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const biz = s.business ?? DEFAULT_BUSINESS;
  const period = s.from || s.to ? `${s.from ? formatDay(s.from) : "Start"} to ${s.to ? formatDay(s.to) : "Today"}` : "All time";
  const top = header(doc, "STATEMENT", [["Period", period]], logo, biz);
  const yEnd = customerBlock(doc, s.customer, top + 8);

  const body: string[][] = [["", "Opening balance", "", "", "", num(s.openingBalance) + (s.openingBalance < 0 ? " Cr" : "")]];
  for (const r of s.rows) {
    const desc =
      r.type === "WORK"
        ? (r.lines ?? []).map((l) => `${l.name}: ${l.qty} ${l.unit} x ${num(l.rate)}`).join("\n")
        : `${r.description}${r.reference ? ` Ref ${r.reference}` : ""}`;
    body.push([
      formatDay(r.date),
      desc,
      r.billNo ?? "",
      r.debit ? num(r.debit) : "",
      r.credit ? num(r.credit) : "",
      num(r.balance) + (r.balance < 0 ? " Cr" : ""),
    ]);
  }

  autoTable(doc, {
    startY: Math.max(top + 22, yEnd + 4),
    head: [["Date", "Particulars", "Invoice", "Work (Rs.)", "Paid (Rs.)", "Balance (Rs.)"]],
    body,
    foot: [["", "Totals for period", "", num(s.totalWork), num(s.totalPayments), num(s.closingBalance) + (s.closingBalance < 0 ? " Cr" : "")]],
    theme: "grid",
    margin: { left: 14, right: 14, bottom: 16 },
    headStyles: { fillColor: BLUE, textColor: 255, fontSize: 8.5 },
    footStyles: { fillColor: SOFT, textColor: INK, fontStyle: "bold", fontSize: 8.5 },
    styles: { fontSize: 8, cellPadding: 2.2, lineColor: LINE, lineWidth: 0.2, textColor: INK },
    columnStyles: {
      0: { cellWidth: 24 },
      2: { cellWidth: 20 },
      3: { halign: "right", cellWidth: 24 },
      4: { halign: "right", cellWidth: 24 },
      5: { halign: "right", cellWidth: 28 },
    },
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const y = ((doc as any).lastAutoTable?.finalY ?? 120) + 8;
  summaryBox(doc, y, [
    ["Opening balance", rs(s.openingBalance)],
    ["Work done", rs(s.totalWork)],
    ["Payments received", rs(s.totalPayments)],
    ["Closing balance", balanceText(s.closingBalance), true],
  ]);
  footer(doc, biz);
  return { doc, filename: `Statement_${safeName(s.customer.name)}_${s.from ?? "all"}_${s.to ?? "today"}.pdf` };
}

export async function downloadBillPdf(bill: BillPdfData) {
  const { doc, filename } = buildBillPdf(bill, await loadLogo());
  doc.save(filename);
}

export async function downloadStatementPdf(s: StatementPdfData) {
  const { doc, filename } = buildStatementPdf(s, await loadLogo());
  doc.save(filename);
}

/** Share the PDF file via the phone's share sheet (WhatsApp etc.). Falls back to download. */
export async function sharePdf(kind: "bill", data: BillPdfData, text?: string): Promise<boolean>;
export async function sharePdf(kind: "statement", data: StatementPdfData, text?: string): Promise<boolean>;
export async function sharePdf(kind: "bill" | "statement", data: BillPdfData | StatementPdfData, text?: string) {
  const logo = await loadLogo();
  const { doc, filename } =
    kind === "bill" ? buildBillPdf(data as BillPdfData, logo) : buildStatementPdf(data as StatementPdfData, logo);
  const file = new File([doc.output("blob")], filename, { type: "application/pdf" });
  const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean };
  if (nav.share && nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: filename, text });
      return true;
    } catch {
      return false; // user cancelled
    }
  }
  doc.save(filename);
  return true;
}
