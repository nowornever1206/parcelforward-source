// Vietnamese provinces/cities for the address pickers.

export const POPULAR_VN_PROVINCES = [
  "TP. Hồ Chí Minh",
  "Hà Nội",
  "Đà Nẵng",
  "Hải Phòng",
  "Cần Thơ",
  "Đồng Nai",
] as const;

// The 34 provinces and cities after the merger of 01/07/2025 (src/data/vnAdmin.json, from provinces.open-api.vn v2).
export const VN_PROVINCES = [
  "Hà Nội",
  "Cao Bằng",
  "Tuyên Quang",
  "Điện Biên",
  "Lai Châu",
  "Sơn La",
  "Lào Cai",
  "Thái Nguyên",
  "Lạng Sơn",
  "Quảng Ninh",
  "Bắc Ninh",
  "Phú Thọ",
  "Hải Phòng",
  "Hưng Yên",
  "Ninh Bình",
  "Thanh Hóa",
  "Nghệ An",
  "Hà Tĩnh",
  "Quảng Trị",
  "Huế",
  "Đà Nẵng",
  "Quảng Ngãi",
  "Gia Lai",
  "Khánh Hòa",
  "Đắk Lắk",
  "Lâm Đồng",
  "Đồng Nai",
  "TP. Hồ Chí Minh",
  "Tây Ninh",
  "Đồng Tháp",
  "Vĩnh Long",
  "An Giang",
  "Cần Thơ",
  "Cà Mau",
] as const;

export const isVnProvince = (p: string) => (VN_PROVINCES as readonly string[]).includes(String(p ?? "").trim());

export function calcVolumetricPreview(
  kg: number,
  l: number,
  w: number,
  h: number,
  divisor: number,
): { volKg: number; isVolumetric: boolean } {
  const safeDivisor = divisor >= 1000 ? divisor : 5000;
  const volKg = Math.round(((l * w * h) / safeDivisor) * 100) / 100;
  return { volKg, isVolumetric: volKg > kg };
}
