import { describe, expect, test } from "vitest";
import { computeQuote, findTier, type PricingConfig } from "@/lib/pricing";
import { ALPHABET, generateOrderCode, isValidOrderCode, normalizeOrderCode } from "@/lib/orderCode";
import { isPlausibleEmail, isPlausibleIntlPhone, isPlausibleVnPhone, normalizeVnPhone } from "@/lib/phone";
import { deriveLabel, dispatchChecks, finalizeBlockers, paymentState } from "@/lib/lifecycle";

const config: PricingConfig = {
  divisor: 5000,
  minPriceVnd: 600000,
  packagingFeeVnd: 120000,
  tiers: [
    { fromHalfKg: 1, toHalfKg: 4, perKgVnd: 520000 },
    { fromHalfKg: 5, toHalfKg: null, perKgVnd: 470000 },
  ],
};

describe("computeQuote", () => {
  test("the whole order's billable weight picks the tier (A-05)", () => {
    // Two parcels of 1.2 kg -> 1.5 + 1.5 = 3 kg = 6 half-kg -> tier 2
    const r = computeQuote([
      { actualKg: 1.2, lengthCm: 10, widthCm: 10, heightCm: 10 },
      { actualKg: 1.2, lengthCm: 10, widthCm: 10, heightCm: 10 },
    ], config);
    expect(r.ok && r.quote.billableKg).toBe(3);
    expect(r.ok && r.quote.perKgVnd).toBe(470000);
    expect(r.ok && r.quote.totalVnd).toBe(470000 * 3 + 120000);
  });

  test("the minimum price applies before the packaging fee (A-06)", () => {
    const r = computeQuote([{ actualKg: 0.3, lengthCm: 10, widthCm: 10, heightCm: 10 }], config);
    expect(r.ok && r.quote.minApplied).toBe(true);
    expect(r.ok && r.quote.totalVnd).toBe(600000 + 120000);
  });

  test("only the final total is rounded up to a whole dong (A-09)", () => {
    const odd: PricingConfig = { ...config, minPriceVnd: 0, packagingFeeVnd: 0, tiers: [{ fromHalfKg: 1, toHalfKg: null, perKgVnd: 333333 }] };
    const r = computeQuote([{ actualKg: 0.5, lengthCm: 1, widthCm: 1, heightCm: 1 }], odd);
    expect(r.ok && r.quote.weightPriceVnd).toBe(166666.5);
    expect(r.ok && r.quote.totalVnd).toBe(166667);
  });

  test("reports a missing rate instead of guessing", () => {
    const r = computeQuote([{ actualKg: 30, lengthCm: 1, widthCm: 1, heightCm: 1 }], { ...config, tiers: [{ fromHalfKg: 1, toHalfKg: 4, perKgVnd: 1 }] });
    expect(r).toEqual({ ok: false, error: "no_rate" });
    expect(computeQuote([], config)).toEqual({ ok: false, error: "no_parcels" });
  });

  test("tier boundaries are inclusive", () => {
    expect(findTier(config.tiers, 4)?.perKgVnd).toBe(520000);
    expect(findTier(config.tiers, 5)?.perKgVnd).toBe(470000);
    expect(findTier(config.tiers, 0)).toBeUndefined();
  });
});

describe("order codes", () => {
  test("generated codes are valid and use the readable alphabet only", () => {
    let seed = 7;
    const rnd = (n: number) => Uint8Array.from({ length: n }, () => (seed = (seed * 1103515245 + 12345) % 256));
    for (let i = 0; i < 200; i++) {
      const code = generateOrderCode(rnd);
      expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]$/);
      expect(isValidOrderCode(code)).toBe(true);
      for (const ch of code.replace(/-/g, "")) expect(ALPHABET).toContain(ch);
    }
  });

  test("a single mistyped character is caught by the check character", () => {
    const code = generateOrderCode(() => Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]));
    const body = code.replace(/-/g, "");
    const swapped = body[0] === "A" ? "B" : "A";
    const typo = `${swapped}${code.slice(1)}`;
    expect(isValidOrderCode(typo)).toBe(false);
  });

  test("normalizes case and spaces", () => {
    expect(normalizeOrderCode(" abcd-efgh-j ")).toBe("ABCD-EFGH-J");
    expect(isValidOrderCode("not-a-code")).toBe(false);
  });
});

describe("phones and emails", () => {
  test("Vietnamese numbers are compared in one form", () => {
    expect(normalizeVnPhone("+84 912 345 678")).toBe("0912345678");
    expect(normalizeVnPhone("0912.345.678")).toBe("0912345678");
    expect(isPlausibleVnPhone("0912345678")).toBe(true);
    expect(isPlausibleVnPhone("12345")).toBe(false);
  });

  test("international numbers and emails get a loose check", () => {
    expect(isPlausibleIntlPhone("+1 (212) 555-0100")).toBe(true);
    expect(isPlausibleIntlPhone("abc")).toBe(false);
    expect(isPlausibleEmail("a@b.co")).toBe(true);
    expect(isPlausibleEmail("a@b")).toBe(false);
  });
});

describe("lifecycle", () => {
  test("labels are derived from the four dimensions (N-09)", () => {
    expect(deriveLabel("processed", "awaiting_confirmation", "unpaid")).toBe("awaiting_confirmation");
    expect(deriveLabel("processed", "rejected", "unpaid")).toBe("awaiting_confirmation");
    expect(deriveLabel("processed", "not_required", "partial")).toBe("price_final");
    expect(deriveLabel("processed", "confirmed", "paid")).toBe("paid");
    expect(deriveLabel("cancelled", "confirmed", "paid")).toBe("cancelled");
  });

  test("payment state covers deposits and overpayment (N-02)", () => {
    expect(paymentState(0, 100)).toBe("unpaid");
    expect(paymentState(50, 100)).toBe("partial");
    expect(paymentState(100, 100)).toBe("paid");
    expect(paymentState(120, 100)).toBe("overpaid");
    expect(paymentState(50, null)).toBe("partial");
  });

  test("finalizing lists every missing condition", () => {
    const blockers = finalizeBlockers({ stage: "inspecting", itemsTotal: 2, itemsInspected: 1, parcelsTotal: 1, parcelsMeasured: 0, packVideos: 0, minPackVideos: 1, blockingIncidents: 1 });
    expect(blockers).toHaveLength(4);
  });

  test("dispatch needs all six conditions (C-08)", () => {
    const ok = dispatchChecks({ stage: "processed", quote: "not_required", paidVnd: 100, priceVnd: 100, packVideos: 1, minPackVideos: 1, carrier: "DHL", tracking: "1", blockingIncidents: 0 });
    expect(ok.every(([, met]) => met)).toBe(true);
    const unpaid = dispatchChecks({ stage: "processed", quote: "not_required", paidVnd: 99, priceVnd: 100, packVideos: 1, minPackVideos: 1, carrier: "DHL", tracking: "1", blockingIncidents: 0 });
    expect(unpaid.filter(([, met]) => !met)).toHaveLength(1);
  });
});
