import { describe, expect, test } from "vitest";
import { DEFAULT_DIVISOR, billableKgOfOrder, billableKgOfParcel, ceilToHalfKg, volumetricKg } from "@/lib/weight";

// These tests encode the weight rules the Product Owner approved (A-03, A-04, A-05).
// They use weights only, never prices: no rate sheet has been supplied.

describe("ceilToHalfKg", () => {
  test("rounds up to the next 0.5 kg", () => {
    expect(ceilToHalfKg(1.2)).toBe(1.5);
    expect(ceilToHalfKg(1.51)).toBe(2);
    expect(ceilToHalfKg(0.1)).toBe(0.5);
  });

  test("keeps exact multiples of 0.5", () => {
    expect(ceilToHalfKg(1.5)).toBe(1.5);
    expect(ceilToHalfKg(2)).toBe(2);
    expect(ceilToHalfKg(0.5)).toBe(0.5);
  });

  test("ignores floating point noise just above a multiple", () => {
    expect(ceilToHalfKg(2.0000000000000004)).toBe(2);
  });

  test("returns 0 for zero, negative or invalid input", () => {
    expect(ceilToHalfKg(0)).toBe(0);
    expect(ceilToHalfKg(-3)).toBe(0);
    expect(ceilToHalfKg(Number.NaN)).toBe(0);
    expect(ceilToHalfKg(Number.POSITIVE_INFINITY)).toBe(0);
  });
});

describe("volumetricKg", () => {
  test("uses length x width x height / 5000 by default", () => {
    expect(DEFAULT_DIVISOR).toBe(5000);
    expect(volumetricKg({ lengthCm: 30, widthCm: 20, heightCm: 15 })).toBe(1.8);
  });

  test("accepts a different divisor", () => {
    expect(volumetricKg({ lengthCm: 30, widthCm: 20, heightCm: 15 }, 6000)).toBe(1.5);
  });
});

describe("billableKgOfParcel", () => {
  test("uses actual weight when it is larger, rounded up to 0.5 kg", () => {
    expect(billableKgOfParcel({ actualKg: 2.4, lengthCm: 30, widthCm: 20, heightCm: 15 })).toBe(2.5);
  });

  test("uses volumetric weight when it is larger", () => {
    // 50 x 40 x 30 / 5000 = 12 kg, larger than the actual 5 kg
    expect(billableKgOfParcel({ actualKg: 5, lengthCm: 50, widthCm: 40, heightCm: 30 })).toBe(12);
  });

  test("rounds the larger of the two, once", () => {
    // volumetric 1.8 -> 2.0; actual 1.1 -> 1.5; the result follows the larger value
    expect(billableKgOfParcel({ actualKg: 1.1, lengthCm: 30, widthCm: 20, heightCm: 15 })).toBe(2);
  });

  test("treats missing numbers as zero", () => {
    expect(billableKgOfParcel({ actualKg: Number.NaN, lengthCm: 10, widthCm: 10, heightCm: 10 })).toBe(0.5);
    expect(billableKgOfParcel({ actualKg: 0, lengthCm: 0, widthCm: 0, heightCm: 0 })).toBe(0);
  });
});

describe("billableKgOfOrder", () => {
  test("rounds each parcel first, then adds (decision A-04)", () => {
    // Two parcels of 1.2 kg: each rounds to 1.5 kg, so the order is 3.0 kg.
    // Rounding the combined 2.4 kg once would give 2.5 kg, which is NOT what was approved.
    const parcel = { actualKg: 1.2, lengthCm: 10, widthCm: 10, heightCm: 10 };
    expect(billableKgOfOrder([parcel, parcel])).toBe(3);
  });

  test("an order with no parcels weighs nothing", () => {
    expect(billableKgOfOrder([])).toBe(0);
  });
});
