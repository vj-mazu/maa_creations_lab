import ExcelJS from "exceljs";
import type { Writable } from "node:stream";
import type { Dataset, Filters, Row } from "./datasets";
import { toPaise, fromPaise } from "./money";

function colLetter(n: number) {
  let s = "";
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** Excel allows 1,048,576 rows per sheet; we stop at 1,000,000 data rows and carry on in the next sheet. */
export const MAX_ROWS_PER_SHEET = 1_000_000;

/**
 * Writes the workbook straight to \`out\` while the rows are being read (nothing is built in memory),
 * so any number of records can be downloaded. One worksheet per dataset (more if it passes a million rows):
 * frozen bold header, filters, real dates and numbers, a thin border on every cell and a
 * Total row using SUM formulas.  Returns the number of data rows written per dataset.
 */
export async function writeWorkbook(
  out: Writable,
  parts: { dataset: Dataset; filters: Filters }[],
  subtitle: string
): Promise<Record<string, number>> {
  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: out, useStyles: true, useSharedStrings: false });
  wb.creator = "Sree Maa Digi Press";
  wb.created = new Date();

  const edge = { style: "thin" as const, color: { argb: "FF64748B" } };
  const border = { top: edge, left: edge, bottom: edge, right: edge };
  const totalBorder = { top: { style: "medium" as const, color: { argb: "FF4F46E5" } }, left: edge, bottom: edge, right: edge };
  const counts: Record<string, number> = {};

  for (const { dataset, filters } of parts) {
    const cols = dataset.columns;
    const numFmt = (t: string) => (t === "money" ? "#,##0.00" : t === "int" ? "#,##0" : t === "date" ? "dd-mmm-yyyy" : undefined);
    const align = (t: string): Partial<ExcelJS.Alignment> => ({
      vertical: "middle",
      wrapText: false,
      ...(t === "money" || t === "int" ? { horizontal: "right" as const } : t === "date" ? { horizontal: "center" as const } : {}),
    });
    const base = dataset.label.replace(/[\\/*?:[\]]/g, " ");

    let sheetNo = 0;
    let ws: ExcelJS.Worksheet | null = null;
    let rows = 0;
    let sums: number[] = [];
    counts[dataset.key] = 0;

    const open = () => {
      sheetNo++;
      const name = sheetNo === 1 ? base.slice(0, 31) : `${base.slice(0, 31 - ` (${sheetNo})`.length)} (${sheetNo})`;
      ws = wb.addWorksheet(name, {
        views: [{ state: "frozen", ySplit: 1, xSplit: 0 }],
        headerFooter: { oddFooter: `&L${subtitle}&RPage &P of &N` },
        pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
      });
      ws.columns = cols.map((c) => ({ key: c.key, width: c.width }));
      const header = ws.addRow(cols.map((c) => c.label));
      header.height = 22;
      header.eachCell({ includeEmpty: true }, (cell) => {
        cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E293B" } };
        cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
        cell.border = border;
      });
      header.commit();
      rows = 0;
      sums = cols.map(() => 0);
    };

    const close = () => {
      if (!ws) return;
      const sumCols = cols.map((c, i) => ({ c, i })).filter(({ c }) => c.sum);
      if (rows > 0) {
        if (sumCols.length) {
          const values: ExcelJS.CellValue[] = cols.map(() => null);
          const first = cols.findIndex((c) => !c.sum);
          values[first >= 0 ? first : 0] = "TOTAL";
          for (const { c, i } of sumCols) {
            const L = colLetter(i + 1);
            values[i] = { formula: `SUM(${L}2:${L}${rows + 1})`, result: c.type === "money" ? fromPaise(sums[i]) : sums[i] };
          }
          const total = ws.addRow(values);
          total.eachCell({ includeEmpty: true }, (cell, n) => {
            cell.font = { bold: true };
            cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE0E7FF" } };
            cell.border = totalBorder;
            const t = cols[n - 1]?.type;
            if (cols[n - 1]?.sum) cell.numFmt = t === "money" ? "#,##0.00" : "#,##0";
          });
          total.commit();
        }
        ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: rows + 1, column: cols.length } };
      }
      ws.commit();
      ws = null;
    };

    const add = (r: Row) => {
      if (!ws || rows >= MAX_ROWS_PER_SHEET) {
        close();
        open();
      }
      const values = cols.map((c) => {
        const v = r[c.key] ?? null;
        return c.type === "date" && typeof v === "string" ? new Date(`${v}T00:00:00Z`) : v;
      });
      const row = ws!.addRow(values);
      row.eachCell({ includeEmpty: true }, (cell, n) => {
        const c = cols[n - 1];
        if (!c) return;
        const f = numFmt(c.type);
        if (f) cell.numFmt = f;
        cell.alignment = align(c.type);
        cell.border = border;
      });
      row.commit();
      rows++;
      counts[dataset.key]++;
      cols.forEach((c, i) => {
        if (c.sum) sums[i] += c.type === "money" ? toPaise(r[c.key] ?? 0) : Number(r[c.key] ?? 0);
      });
    };

    open();
    for await (const chunk of dataset.chunks(filters)) for (const r of chunk) add(r);
    close();
  }

  await wb.commit();
  return counts;
}
