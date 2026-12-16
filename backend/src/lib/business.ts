import type { Prisma, PrismaClient } from "@prisma/client";
import { money } from "./money";

type Db = Prisma.TransactionClient | PrismaClient;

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

/** The shop's details (defaults until they are filled in Users & Activity → Shop details). */
export async function getBusiness(db: Db): Promise<Business> {
  const b = await db.businessProfile.findUnique({ where: { id: "main" } });
  if (!b) return DEFAULT_BUSINESS;
  return {
    name: b.name,
    tagline: b.tagline,
    address: b.address,
    phone: b.phone,
    email: b.email,
    gstNumber: b.gstNumber,
    gstRate: money(b.gstRate),
  };
}
