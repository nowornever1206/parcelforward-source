import { act, renderHook } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { usePressId } from "@/components/usePressId";

// Security review 20/11/2026: money entries carry one id per press so a retried press is not written twice.
describe("usePressId", () => {
  test("same values keep the id (a retry is recognised), a changed value or a success gives a new one", () => {
    const { result, rerender } = renderHook(({ v }) => usePressId(v), { initialProps: { v: ["AB12", "150000", "Tiền mặt"] as unknown[] } });
    const first = result.current[0];
    expect(first).toMatch(/^[A-Za-z0-9-]{8,64}$/); // the shape the server accepts

    rerender({ v: ["AB12", "150000", "Tiền mặt"] });
    expect(result.current[0]).toBe(first); // retry of the same entry

    rerender({ v: ["AB12", "160000", "Tiền mặt"] });
    const corrected = result.current[0];
    expect(corrected).not.toBe(first); // a corrected amount is a new entry, never swallowed

    act(() => result.current[1]()); // after a success
    expect(result.current[0]).not.toBe(corrected);
  });
});
