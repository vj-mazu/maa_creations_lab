/**
 * Money helpers. All arithmetic is done in integer paise so totals are exact
 * (no 0.1 + 0.2 style floating point errors).
 */

export function toPaise(val: unknown): number {
  if (val === null || val === undefined) return 0;
  const n = typeof val === "number" ? val : Number(String(val));
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}

export function fromPaise(p: number): number {
  return p / 100;
}

/** Exact rupees value of a Decimal / string / number, rounded to 2 dp. */
export function money(val: unknown): number {
  return fromPaise(toPaise(val));
}

/** qty × rate, exact to the paisa. */
export function lineAmount(qty: number, rate: number): number {
  return fromPaise(qty * toPaise(rate));
}

export function sumMoney(values: number[]): number {
  return fromPaise(values.reduce((s, v) => s + toPaise(v), 0));
}

/**
 * GST that is already INSIDE a GST-inclusive total: taxable value + CGST + SGST (exact paise).
 * Balances never change — this is only the breakup printed on the invoice.
 */
export function gstSplit(total: number, ratePercent: number) {
  const totalP = toPaise(total);
  const taxableP = ratePercent > 0 ? Math.round((totalP * 100) / (100 + ratePercent)) : totalP;
  const taxP = totalP - taxableP;
  const cgstP = Math.floor(taxP / 2);
  return { taxable: fromPaise(taxableP), cgst: fromPaise(cgstP), sgst: fromPaise(taxP - cgstP), tax: fromPaise(taxP) };
}

export function fmtMoney(n: number): string {
  const sign = n < 0 ? "-" : "";
  return `${sign}₹${Math.abs(n).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/** Compact: ₹1,250 (no paise when whole) */
export function fmtMoneyShort(n: number): string {
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  const whole = Number.isInteger(abs);
  return `${sign}₹${abs.toLocaleString("en-IN", {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

export function billNoLabel(n: number): string {
  return `SMD-${String(n).padStart(4, "0")}`;
}

/** Job number as the user typed it, shown as "Job 125". */
export function jobNoLabel(n: string): string {
  return `Job ${n}`;
}

/** "Rupees Two Thousand Six Hundred Ten Only" (Indian lakh / crore numbering). */
export function amountInWords(value: number): string {
  const ones = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
  const two = (n: number) => (n < 20 ? ones[n] : `${tens[Math.floor(n / 10)]} ${ones[n % 10]}`.trim());
  const words = (n: number): string => {
    const parts: string[] = [];
    if (n >= 10_000_000) parts.push(`${words(Math.floor(n / 10_000_000))} Crore`);
    const lakh = Math.floor(n / 100_000) % 100;
    const thousand = Math.floor(n / 1000) % 100;
    const hundred = Math.floor(n / 100) % 10;
    if (lakh) parts.push(`${two(lakh)} Lakh`);
    if (thousand) parts.push(`${two(thousand)} Thousand`);
    if (hundred) parts.push(`${ones[hundred]} Hundred`);
    if (n % 100) parts.push(two(n % 100));
    return parts.join(" ");
  };
  const total = Math.round(Math.abs(value) * 100);
  const rupees = Math.floor(total / 100);
  const paise = total % 100;
  return `Rupees ${words(rupees) || "Zero"}${paise ? ` and ${two(paise)} Paise` : ""} Only`;
}
