"""Asks Z3 whether the order total can DROP when the billable weight grows by 0.5 kg.

Rule A-05 picks the per-kg tier from the WHOLE order's billable weight, so a lower per-kg rate on the
next tier can make a heavier order cheaper ("cliff"). Update TIERS/MIN_PRICE/PACKAGING to match the
rates you want to check (the values below mirror the sample rates in src/server/db.ts).

Run:  python -I scripts/z3-pricing-cliffs.py        (needs: pip install z3-solver)
"""
from z3 import Int, IntVal, If, And, Solver, sat, simplify, get_version_string

TIERS = [(1, 4, 520000), (5, 10, 470000), (11, 20, 430000), (21, 40, 395000), (41, None, 360000)]  # half-kg units
MIN_PRICE = 600000   # per-country minimum (sample: US)
PACKAGING = 120000   # fixed packaging fee per order
MAX_HALF_KG = 1000


def total(w):
    """Order total in VND for a billable weight w (in half-kg). Rates are even, so rate*w/2 is exact."""
    weight_price = IntVal(0)
    for lo, hi, rate in reversed(TIERS):
        in_tier = w >= lo if hi is None else And(w >= lo, w <= hi)
        weight_price = If(in_tier, IntVal(rate) * w / 2, weight_price)
    return If(weight_price < MIN_PRICE, IntVal(MIN_PRICE), weight_price) + PACKAGING


def main():
    w = Int("w")
    s = Solver()
    s.add(w >= 1, w <= MAX_HALF_KG, total(w + 1) < total(w))
    cliffs = []
    while s.check() == sat:
        v = s.model()[w].as_long()
        cliffs.append(v)
        s.add(w != v)
    print(f"Z3 {get_version_string()}: checked 0.5 kg .. {MAX_HALF_KG / 2:g} kg")
    for v in sorted(cliffs):
        a, b = simplify(total(IntVal(v))).as_long(), simplify(total(IntVal(v + 1))).as_long()
        print(f"  {v / 2:g} kg = {a:,} VND  ->  {(v + 1) / 2:g} kg = {b:,} VND  (cheaper by {a - b:,})")
    print("No cliffs: total never drops as weight grows." if not cliffs else f"{len(cliffs)} cliff(s).")
    return 1 if cliffs else 0


if __name__ == "__main__":
    raise SystemExit(main())
