import { expect, test } from "vitest";
import { intlAddressErrors, normalizePostcode, postcodeError, stateError } from "@/lib/c/address";
import { VN_PROVINCES, isVnProvince } from "@/lib/vnProvinces";

test("postcodes follow each country's format", () => {
  expect(postcodeError("US", "95014")).toBeNull();
  expect(postcodeError("US", "95014-1010")).toBeNull();
  expect(postcodeError("US", "9501")).toMatch(/Ví dụ: 95014/);
  expect(postcodeError("GB", "sw1a 1aa")).toBeNull();
  expect(postcodeError("JP", "100-0001")).toBeNull();
  expect(postcodeError("CA", "K1A 0B1")).toBeNull();
  expect(postcodeError("DE", "1011")).not.toBeNull();
  expect(postcodeError("DE", "")).toMatch(/Nhập/);
  expect(normalizePostcode("  sw1a   1aa ")).toBe("SW1A 1AA");
});

test("states are required where the post needs them, and must be in the list", () => {
  expect(stateError("US", "")).toMatch(/Chọn bang/);
  expect(stateError("US", "ca")).toBeNull();
  expect(stateError("US", "California")).toBeNull();
  expect(stateError("US", "Atlantis")).toMatch(/trong danh sách/);
  expect(stateError("DE", "")).toBeNull(); // Germany has no state line
  expect(intlAddressErrors({ country: "US", address: "", city: "", state: "", postcode: "" })).toMatchObject({ address: expect.any(String), city: expect.any(String), state: expect.any(String), postcode: expect.any(String) });
});

test("Vietnam has the 34 provinces of 01/07/2025", () => {
  expect(VN_PROVINCES).toHaveLength(34);
  expect(isVnProvince("TP. Hồ Chí Minh")).toBe(true);
  expect(isVnProvince("Bình Dương")).toBe(false);
});
