// Weight rules approved by the Product Owner (A-03, A-04, A-05):
//  - volumetric weight of a parcel = length x width x height (cm) / divisor (default 5000)
//  - billable weight of a parcel   = the larger of actual and volumetric weight, rounded UP to 0.5 kg
//  - billable weight of an order   = the sum over its parcels (the whole order picks the weight tier)
// Prices are not computed here: real rates have not been supplied.

export const DEFAULT_DIVISOR = 5000;
const EPSILON = 1e-9; // guards against floating point noise such as 2.0000000000000004

export type Parcel = {
  actualKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
};

export function volumetricKg(p: Pick<Parcel, "lengthCm" | "widthCm" | "heightCm">, divisor = DEFAULT_DIVISOR): number {
  return (p.lengthCm * p.widthCm * p.heightCm) / divisor;
}

// Rounds up to the next multiple of 0.5 kg.
export function ceilToHalfKg(kg: number): number {
  if (!Number.isFinite(kg) || kg <= 0) return 0;
  return Math.ceil(kg * 2 - EPSILON) / 2;
}

export function billableKgOfParcel(p: Parcel, divisor = DEFAULT_DIVISOR): number {
  const actual = Number.isFinite(p.actualKg) && p.actualKg > 0 ? p.actualKg : 0;
  const vol = volumetricKg(p, divisor);
  return ceilToHalfKg(Math.max(actual, Number.isFinite(vol) ? vol : 0));
}

export function billableKgOfOrder(parcels: Parcel[], divisor = DEFAULT_DIVISOR): number {
  return parcels.reduce((sum, p) => sum + billableKgOfParcel(p, divisor), 0);
}
