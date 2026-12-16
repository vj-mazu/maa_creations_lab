import jsPDF from "jspdf";
import autoTable, { type CellDef } from "jspdf-autotable";
import { formatDay } from "./dates";
import { DEFAULT_BUSINESS, type Business } from "./business";
import { AMBER, BLUE, footer, GREEN, GREY, header, INK, LINE, loadLogo, NAVY, num, RED, rs, SOFT, type RGB } from "./pdf-invoice";

export interface MonthlyReport {
  month: string;
  from: string;
  to: string;
  business: Business;
  summary: {
    jobCount: number;
    pages: number;
    work: number;
    received: number;
    paymentCount: number;
    expenses: number;
    expenseCount: number;
    netCash: number;
    invoiceCount: number;
    invoiced: number;
    openingBalance: number;
    closingBalance: number;
    advanceHeld: number;
  };
  jobs: { date: string; jobNo: string; customer: string; particulars: string; notes: string | null; invoiceNo: number | null; total: number; status: string }[];
  payments: { date: string; customer: string; jobNo: string | null; mode: string; reference: string | null; amount: number }[];
  paymentsByMethod: { mode: string; amount: number }[];
  invoices: { billNo: number; date: string; customer: string; jobs: number; amount: number; status: string }[];
  expenses: { date: string; title: string; vendor: string | null; category: string; mode: string; amount: number }[];
  expensesByCategory: { category: string; amount: number }[];
  balances: { name: string; work: number; paid: number; balance: number }[];
}

const PAGE_W = 210;
const PAGE_H = 297;
const MX = 14; // left / right margin
const CONTENT_W = PAGE_W - 2 * MX; // 182 mm
const TOP = 18; // top margin on pages after the first (room for the running title)
const BOTTOM = 18; // keep clear of the footer line at 285 mm
const CELL_PAD = 1.8;
const FONT = 8;

const MODE_LABEL: Record<string, string> = {
  CASH: "Cash",
  PHONEPE: "PhonePe",
  UPI: "UPI / GPay",
  BANK_TRANSFER: "Bank transfer",
  CHEQUE: "Cheque",
  OTHER: "Other",
};
const STATUS_LABEL: Record<string, string> = { PAID: "Paid", PARTIAL: "Part paid", PENDING: "Pending", CANCELLED: "Cancelled" };
const STATUS_COLOR: Record<string, RGB> = { PAID: GREEN, PARTIAL: AMBER, PENDING: RED, CANCELLED: GREY };

export function monthLabel(month: string) {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
}

/**
 * jsPDF's built-in fonts only know Latin letters. Anything else (e.g. Kannada) would print as garbled,
 * overlapping glyphs, so it is replaced by "?" and the rest of the line stays readable.
 */
function clean(text: string | null | undefined): string {
  return (text ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/₹/g, "Rs.")
    .replace(/[^\x20-\x7e -ÿ]/g, "?")
    .trim();
}

/** Break any word that is wider than its column, so text can never run into the next column. */
function fit(doc: jsPDF, text: string | null | undefined, colWidth: number): string {
  const maxW = colWidth - 2 * CELL_PAD - 0.6;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(FONT);
  return clean(text)
    .split(" ")
    .map((word) => {
      if (doc.getTextWidth(word) <= maxW) return word;
      let out = "";
      let line = "";
      for (const ch of word) {
        if (doc.getTextWidth(line + ch) > maxW) {
          out += line + "\n";
          line = ch;
        } else line += ch;
      }
      return out + line;
    })
    .join(" ");
}

function lastY(doc: jsPDF): number {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (doc as any).lastAutoTable?.finalY ?? TOP;
}

/** Heading of a section; starts a new page when there is no room for the heading plus a few rows. */
function section(doc: jsPDF, y: number, title: string, note: string): number {
  if (y > PAGE_H - BOTTOM - 34) {
    doc.addPage();
    y = TOP;
  }
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.setTextColor(...NAVY);
  doc.text(title, MX, y);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(...GREY);
  doc.text(note, PAGE_W - MX, y, { align: "right" });
  doc.setDrawColor(...BLUE);
  doc.setLineWidth(0.4);
  doc.line(MX, y + 1.8, PAGE_W - MX, y + 1.8);
  return y + 5;
}

function emptyNote(doc: jsPDF, y: number, text: string): number {
  doc.setFont("helvetica", "italic");
  doc.setFontSize(9);
  doc.setTextColor(...GREY);
  doc.text(text, MX, y + 4);
  return y + 11;
}

function card(doc: jsPDF, x: number, y: number, w: number, label: string, value: string, sub: string, tone: RGB = INK) {
  doc.setFillColor(...SOFT);
  doc.setDrawColor(...LINE);
  doc.setLineWidth(0.2);
  doc.roundedRect(x, y, w, 19, 1.8, 1.8, "FD");
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(...GREY);
  doc.text(clean(label), x + 3, y + 5);
  doc.setFont("helvetica", "bold");
  let size = 12.5;
  doc.setFontSize(size);
  while (size > 7 && doc.getTextWidth(value) > w - 6) doc.setFontSize((size -= 0.5));
  doc.setTextColor(...tone);
  doc.text(value, x + 3, y + 11.5);
  doc.setFont("helvetica", "normal");
  let sub2 = 7.5;
  doc.setFontSize(sub2);
  while (sub2 > 5.5 && doc.getTextWidth(sub) > w - 6) doc.setFontSize((sub2 -= 0.5));
  doc.setTextColor(...GREY);
  doc.text(sub, x + 3, y + 16.3);
}

const baseTable = {
  theme: "grid" as const,
  margin: { left: MX, right: MX, top: TOP, bottom: BOTTOM },
  rowPageBreak: "avoid" as const,
  showHead: "everyPage" as const,
  showFoot: "lastPage" as const,
  headStyles: { fillColor: BLUE, textColor: 255, fontSize: FONT, fontStyle: "bold" as const, cellPadding: CELL_PAD },
  footStyles: { fillColor: SOFT, textColor: INK, fontStyle: "bold" as const, fontSize: FONT },
  styles: { fontSize: FONT, cellPadding: CELL_PAD, lineColor: LINE, lineWidth: 0.2, textColor: INK, overflow: "linebreak" as const, valign: "middle" as const },
};

function columns(widths: number[], right: number[] = [], center: number[] = []) {
  const out: Record<number, { cellWidth: number; halign?: "right" | "center" }> = {};
  widths.forEach((w, i) => {
    out[i] = { cellWidth: w };
    if (right.includes(i)) out[i].halign = "right";
    if (center.includes(i)) out[i].halign = "center";
  });
  return out;
}

export function buildMonthlyPdf(r: MonthlyReport, logo?: string) {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const biz = r.business ?? DEFAULT_BUSINESS;
  const label = monthLabel(r.month);
  const s = r.summary;

  // ---------------------------------------------------------------- page 1: letterhead + summary
  const top = header(doc, "MONTHLY REPORT", [["Month", label], ["Period", `${formatDay(r.from)} to ${formatDay(r.to)}`]], logo, biz);
  let y = top + 7;
  const cw = (CONTENT_W - 8) / 3;
  const cards: [string, string, string, RGB?][][] = [
    [
      ["WORK DONE", rs(s.work), `${s.jobCount} jobs | ${s.pages.toLocaleString("en-IN")} pages`],
      ["PAYMENTS RECEIVED", rs(s.received), `${s.paymentCount} payments`, GREEN],
      ["EXPENSES", rs(s.expenses), `${s.expenseCount} entries`, RED],
    ],
    [
      ["NET CASH (RECEIVED - EXPENSES)", rs(s.netCash), "money in hand from this month", s.netCash >= 0 ? GREEN : RED],
      ["WORK LESS EXPENSES", rs(s.work - s.expenses), "value of work after costs", s.work - s.expenses >= 0 ? INK : RED],
      ["INVOICES RAISED", rs(s.invoiced), `${s.invoiceCount} active invoices`],
    ],
    [
      ["CUSTOMERS OWED - START OF MONTH", rs(s.openingBalance), `as on ${formatDay(r.from)} (before)`],
      ["CUSTOMERS OWED - END OF MONTH", rs(s.closingBalance), `as on ${formatDay(r.to)}`, AMBER],
      ["ADVANCE HELD - END OF MONTH", rs(s.advanceHeld), "money paid ahead of work"],
    ],
  ];
  for (const row of cards) {
    row.forEach((c, i) => card(doc, MX + i * (cw + 4), y, cw, c[0], c[1], c[2], c[3] ?? INK));
    y += 19 + 4;
  }
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(...GREY);
  doc.text("Paid / pending status shown for jobs and invoices is as on the day this report was generated.", MX, y + 1);
  y += 8;

  // ---------------------------------------------------------------- jobs
  y = section(doc, y, "1. Jobs of the month", `${s.jobCount} jobs`);
  if (r.jobs.length === 0) y = emptyNote(doc, y, "No jobs this month.");
  else {
    const W = [19, 15, 38, 64, 24, 22];
    autoTable(doc, {
      ...baseTable,
      startY: y,
      head: [["Date", "Job", "Customer", "Particulars", "Total (Rs.)", "Status"]],
      body: r.jobs.map((j) => {
        const detail = [j.particulars, j.notes ? `Album: ${j.notes}` : "", j.invoiceNo ? `Invoice SMD-${String(j.invoiceNo).padStart(4, "0")}` : ""].filter(Boolean).join("\n");
        return [
          formatDay(j.date),
          fit(doc, j.jobNo, W[1]),
          fit(doc, j.customer, W[2]),
          detail.split("\n").map((l) => fit(doc, l, W[3])).join("\n"),
          num(j.total),
          STATUS_LABEL[j.status] ?? j.status,
        ] as (string | CellDef)[];
      }),
      foot: [["", "", "", `Total - ${s.jobCount} jobs, ${s.pages.toLocaleString("en-IN")} pages`, num(s.work), ""]],
      columnStyles: columns(W, [4], [5]),
      didParseCell: (d) => {
        if (d.section === "body" && d.column.index === 5) {
          const status = r.jobs[d.row.index]?.status;
          d.cell.styles.textColor = STATUS_COLOR[status] ?? INK;
          d.cell.styles.fontStyle = "bold";
        }
      },
    });
    y = lastY(doc) + 9;
  }

  // ---------------------------------------------------------------- payments
  y = section(doc, y, "2. Payments received", `${s.paymentCount} payments`);
  if (r.payments.length === 0) y = emptyNote(doc, y, "No payments this month.");
  else {
    const W = [19, 44, 14, 25, 54, 26];
    autoTable(doc, {
      ...baseTable,
      startY: y,
      head: [["Date", "Customer", "Job", "Method", "Reference / remarks", "Amount (Rs.)"]],
      body: r.payments.map((p) => [
        formatDay(p.date),
        fit(doc, p.customer, W[1]),
        p.jobNo ? fit(doc, p.jobNo, W[2]) : "-",
        MODE_LABEL[p.mode] ?? p.mode,
        fit(doc, p.reference, W[4]) || "-",
        num(p.amount),
      ]),
      foot: [["", "", "", "", `Total - ${s.paymentCount} payments`, num(s.received)]],
      columnStyles: columns(W, [5]),
    });
    y = lastY(doc) + 5;
    if (r.paymentsByMethod.length > 0) {
      if (y > PAGE_H - BOTTOM - 30) {
        doc.addPage();
        y = TOP;
      }
      autoTable(doc, {
        ...baseTable,
        startY: y,
        tableWidth: 100,
        head: [["Received by method", "Amount (Rs.)"]],
        body: r.paymentsByMethod.map((m) => [MODE_LABEL[m.mode] ?? m.mode, num(m.amount)]),
        columnStyles: columns([62, 38], [1]),
        showFoot: "never",
      });
      y = lastY(doc) + 9;
    } else y += 4;
  }

  // ---------------------------------------------------------------- invoices
  y = section(doc, y, "3. Invoices raised", `${r.invoices.length} invoices`);
  if (r.invoices.length === 0) y = emptyNote(doc, y, "No invoices this month.");
  else {
    const W = [24, 21, 62, 14, 32, 29];
    autoTable(doc, {
      ...baseTable,
      startY: y,
      head: [["Invoice", "Date", "Customer", "Jobs", "Amount (Rs.)", "Status"]],
      body: r.invoices.map((b) => [
        `SMD-${String(b.billNo).padStart(4, "0")}`,
        formatDay(b.date),
        fit(doc, b.customer, W[2]),
        String(b.jobs),
        num(b.amount),
        STATUS_LABEL[b.status] ?? b.status,
      ]),
      foot: [["", "", "", "Total (active)", num(s.invoiced), ""]],
      columnStyles: columns(W, [3, 4], [5]),
      didParseCell: (d) => {
        if (d.section === "body" && d.column.index === 5) {
          const status = r.invoices[d.row.index]?.status;
          d.cell.styles.textColor = STATUS_COLOR[status] ?? INK;
          d.cell.styles.fontStyle = "bold";
        }
      },
    });
    y = lastY(doc) + 9;
  }

  // ---------------------------------------------------------------- expenses
  y = section(doc, y, "4. Expenses", `${s.expenseCount} entries`);
  if (r.expenses.length === 0) y = emptyNote(doc, y, "No expenses this month.");
  else {
    const W = [19, 72, 36, 24, 31];
    autoTable(doc, {
      ...baseTable,
      startY: y,
      head: [["Date", "Title / vendor", "Category", "Method", "Amount (Rs.)"]],
      body: r.expenses.map((x) => [
        formatDay(x.date),
        [fit(doc, x.title, W[1]), x.vendor ? `Vendor: ${fit(doc, x.vendor, W[1]).replace(/\n/g, " ")}` : ""].filter(Boolean).join("\n"),
        fit(doc, x.category, W[2]),
        MODE_LABEL[x.mode] ?? x.mode,
        num(x.amount),
      ]),
      foot: [["", "", "", `Total - ${s.expenseCount} entries`, num(s.expenses)]],
      columnStyles: columns(W, [4]),
    });
    y = lastY(doc) + 5;
    if (r.expensesByCategory.length > 0) {
      if (y > PAGE_H - BOTTOM - 30) {
        doc.addPage();
        y = TOP;
      }
      autoTable(doc, {
        ...baseTable,
        startY: y,
        tableWidth: 100,
        head: [["Spent by category", "Amount (Rs.)"]],
        body: r.expensesByCategory.map((c) => [fit(doc, c.category, 62), num(c.amount)]),
        columnStyles: columns([62, 38], [1]),
        showFoot: "never",
      });
      y = lastY(doc) + 9;
    } else y += 4;
  }

  // ---------------------------------------------------------------- balances at month end
  y = section(doc, y, `5. What customers owed on ${formatDay(r.to)}`, `${r.balances.length} customers with a balance`);
  if (r.balances.length === 0) y = emptyNote(doc, y, "Every customer was settled at the end of the month.");
  else {
    const W = [82, 33, 33, 34];
    autoTable(doc, {
      ...baseTable,
      startY: y,
      head: [["Customer", "Work to date (Rs.)", "Paid to date (Rs.)", "Balance (Rs.)"]],
      body: r.balances.map((b) => [fit(doc, b.name, W[0]), num(b.work), num(b.paid), num(b.balance) + (b.balance < 0 ? " Cr" : "")]),
      foot: [["Owed by customers (advance shown as Cr is not deducted)", "", "", num(r.balances.filter((b) => b.balance > 0).reduce((t, b) => t + b.balance, 0))]],
      columnStyles: columns(W, [1, 2, 3]),
      didParseCell: (d) => {
        if (d.section === "body" && d.column.index === 3) {
          const bal = r.balances[d.row.index]?.balance ?? 0;
          d.cell.styles.textColor = bal > 0 ? RED : GREEN;
          d.cell.styles.fontStyle = "bold";
        }
        if (d.section === "foot" && d.column.index === 0) d.cell.styles.fontSize = 7.5;
      },
    });
  }

  // ---------------------------------------------------------------- running title on pages 2+ and the usual footer
  const pages = doc.getNumberOfPages();
  for (let i = 2; i <= pages; i++) {
    doc.setPage(i);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.setTextColor(...NAVY);
    doc.text(`${clean(biz.name)} - Monthly report - ${label}`, MX, 10);
    doc.setDrawColor(...LINE);
    doc.setLineWidth(0.2);
    doc.line(MX, 12.5, PAGE_W - MX, 12.5);
  }
  footer(doc, biz);
  return { doc, filename: `SreeMaa_Monthly_Report_${r.month}.pdf` };
}

export async function downloadMonthlyPdf(month: string) {
  let res: Response;
  try {
    res = await fetch(`/api/reports/monthly?month=${encodeURIComponent(month)}`);
  } catch {
    throw new Error("Network error - check your connection and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error || `Could not build the report (${res.status})`);
  const { doc, filename } = buildMonthlyPdf(data as MonthlyReport, await loadLogo());
  doc.save(filename);
  return filename;
}
