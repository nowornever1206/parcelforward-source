import { describe, expect, it } from 'vitest';
import { boxBillableKg } from '@/lib/c/labels';
import { calcVolumetricPreview, POPULAR_VN_PROVINCES, VN_PROVINCES } from '@/lib/vnProvinces';

describe('SPX-inspired volumetric preview & VN province catalog', () => {
  it('detects bulky volumetric cargo and matches boxBillableKg rounding', () => {
    // Light actual weight (2 kg) inside large box (60x50x40 cm / 5000 = 24 kg)
    const preview = calcVolumetricPreview(2, 60, 50, 40, 5000);
    expect(preview.volKg).toBe(24);
    expect(preview.isVolumetric).toBe(true);
    expect(boxBillableKg(2, 60, 50, 40, 5000)).toBe(24);
    // Audit 21/11/2026: 35.2 x 25 x 62.5 / 5000 is 11.000000000000002 in floating point; it bills 11 kg, not 11.5.
    expect(boxBillableKg(1, 35.2, 25, 62.5, 5000)).toBe(11);
    expect(boxBillableKg(1, 50, 35.2, 62.5, 5000)).toBe(22);
    expect(boxBillableKg(11.01, 35.2, 25, 62.5, 5000)).toBe(11.5);

    // Dense heavy cargo (18.2 kg) in small box (20x20x20 / 5000 = 1.6 kg)
    const dense = calcVolumetricPreview(18.2, 20, 20, 20, 5000);
    expect(dense.volKg).toBe(1.6);
    expect(dense.isVolumetric).toBe(false);
    expect(boxBillableKg(18.2, 20, 20, 20, 5000)).toBe(18.5);
  });

  it('includes major Vietnamese municipalities in autocomplete & quick chips', () => {
    expect(VN_PROVINCES.length).toBeGreaterThanOrEqual(34);
    for (const popular of POPULAR_VN_PROVINCES) {
      expect(VN_PROVINCES).toContain(popular);
    }
  });
});
