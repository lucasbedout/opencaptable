// Number, price and date formatting shared by the plans pages (server components).
import type { PlanRow } from "@/lib/register/plans";

const DASH = "—";

export function planFormat(brand: { locale: string; currency: string }) {
  const number = (n: number) => new Intl.NumberFormat(brand.locale).format(n);
  return {
    locale: brand.locale,
    dash: DASH,
    number,
    /** A quantity, with a dash for none. */
    qty: (n: number) => (n === 0 ? DASH : number(n)),
    price: (n: number | null) => {
      if (n === null) return DASH;
      try {
        return new Intl.NumberFormat(brand.locale, { style: "currency", currency: brand.currency, minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 4 : 2 }).format(n);
      } catch {
        return new Intl.NumberFormat(brand.locale, { minimumFractionDigits: 2 }).format(n);
      }
    },
    available: (p: Pick<PlanRow, "available" | "expired">) => (p.available > 0 ? number(p.available) : p.expired > 0 ? "Expired" : DASH),
  };
}
