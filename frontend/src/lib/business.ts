/** Shop details as the backend sends them (see backend/src/lib/business.ts). */
export interface Business {
  name: string;
  tagline: string;
  address: string | null;
  phone: string | null;
  email: string | null;
  gstNumber: string | null;
  /** GST % already included in the rates (0 = no GST breakup on invoices) */
  gstRate: number;
}

export const DEFAULT_BUSINESS: Business = {
  name: "SREE MAA DIGI PRESS",
  tagline: "Printing & Digital Services",
  address: null,
  phone: null,
  email: null,
  gstNumber: null,
  gstRate: 0,
};
