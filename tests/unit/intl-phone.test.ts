import { describe, expect, it } from "vitest";
import { flag, joinIntlPhone, splitIntlPhone } from "@/lib/c/countries";

describe("receiver phone with country code", () => {
  it("joins the picked code and the typed number", () => {
    expect(joinIntlPhone("US", "408 555 0100")).toBe("+1 408 555 0100");
    expect(joinIntlPhone("GB", "07700 900123")).toBe("+44 7700 900123");
    expect(joinIntlPhone("IT", "06 1234 5678")).toBe("+39 06 1234 5678");
    expect(joinIntlPhone("US", "+61 412 345 678")).toBe("+61 412 345 678");
    expect(joinIntlPhone("US", "  ")).toBe("");
  });

  it("splits a saved number back, preferring the destination country", () => {
    expect(splitIntlPhone("+1 408 555 0100", "CA")).toEqual({ country: "CA", local: "408 555 0100" });
    expect(splitIntlPhone("+886 912 345 678", "US")).toEqual({ country: "TW", local: "912 345 678" });
    expect(splitIntlPhone("+353 87 123 4567", "US")).toEqual({ country: "IE", local: "87 123 4567" });
    expect(splitIntlPhone("", "DE")).toEqual({ country: "DE", local: "" });
    expect(splitIntlPhone("+14085550100", "US")).toEqual({ country: "US", local: "+14085550100" });
  });

  it("round-trips", () => {
    const { country, local } = splitIntlPhone(joinIntlPhone("SE", "070 123 45 67"), "US");
    expect(joinIntlPhone(country, local)).toBe("+46 70 123 45 67");
  });

  it("draws a flag from the code", () => {
    expect(flag("us")).toBe("🇺🇸");
  });
});
