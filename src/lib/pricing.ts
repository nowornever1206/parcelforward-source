import { DEFAULT_DIVISOR, billableKgOfParcel, type Parcel } from "./weight";

// Pricing rules approved by the Product Owner:
//  A-02 per-kg price that depends on the weight tier
//  A-04 each parcel's billable weight is rounded up to 0.5 kg, then the parcels are added
//  A-05 the WHOLE order's billable weight chooses the tier
//  A-06 one minimum price per order, per country, applied before surcharges and packaging
//  A-07 surcharges: none for now (configurable list starts empty)
//  A-08 fixed packaging fee per order
//  A-09 VND; only the final total is rounded, up to a whole dong
// The same function runs in the browser (live estimate) and on the server (authoritative price).

export type Tier = { fromHalfKg: number; toHalfKg: number | null; perKgVnd: number };

export type PricingConfig = {
  divisor: number;
  tiers: Tier[];
  minPriceVnd: number;
  packagingFeeVnd: number;
};

export type Quote = {
  billableHalfKg: number;
  billableKg: number;
  perKgVnd: number;
  weightPriceVnd: number; // per-kg price x billable kg, before the minimum (may contain half a dong)
  minApplied: boolean;
  minPriceVnd: number;
  packagingFeeVnd: number;
  surchargesVnd: number;
  baseVnd: number; // max(minimum, weight price)
  totalVnd: number; // rounded up to a whole dong
};

export type QuoteResult = { ok: true; quote: Quote } | { ok: false; error: "no_parcels" | "no_rate" };

export function findTier(tiers: Tier[], billableHalfKg: number): Tier | undefined {
  return tiers.find((t) => billableHalfKg >= t.fromHalfKg && (t.toHalfKg === null || billableHalfKg <= t.toHalfKg));
}

export function computeQuote(parcels: Parcel[], config: PricingConfig): QuoteResult {
  if (parcels.length === 0) return { ok: false, error: "no_parcels" };
  const divisor = config.divisor > 0 ? config.divisor : DEFAULT_DIVISOR;
  // Work in half-kilogram units (integers) to stay exact.
  const billableHalfKg = parcels.reduce((sum, p) => sum + Math.round(billableKgOfParcel(p, divisor) * 2), 0);
  if (billableHalfKg <= 0) return { ok: false, error: "no_parcels" };
  const tier = findTier(config.tiers, billableHalfKg);
  if (!tier) return { ok: false, error: "no_rate" };

  const weightPriceVnd = (tier.perKgVnd * billableHalfKg) / 2;
  const minApplied = weightPriceVnd < config.minPriceVnd;
  const baseVnd = Math.max(config.minPriceVnd, weightPriceVnd);
  const surchargesVnd = 0;
  const totalVnd = Math.ceil(baseVnd + surchargesVnd + config.packagingFeeVnd);

  return {
    ok: true,
    quote: {
      billableHalfKg,
      billableKg: billableHalfKg / 2,
      perKgVnd: tier.perKgVnd,
      weightPriceVnd,
      minApplied,
      minPriceVnd: config.minPriceVnd,
      packagingFeeVnd: config.packagingFeeVnd,
      surchargesVnd,
      baseVnd,
      totalVnd,
    },
  };
}
