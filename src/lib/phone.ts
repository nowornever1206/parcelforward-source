// Vietnamese phone numbers are compared in one canonical form: digits only, starting with 0.
// "+84 912 345 678", "84912345678" and "0912.345.678" all become "0912345678".
export function normalizeVnPhone(input: string): string {
  let digits = input.replace(/\D/g, "");
  if (digits.startsWith("84") && digits.length >= 11) digits = `0${digits.slice(2)}`;
  return digits;
}

export function isPlausibleVnPhone(input: string): boolean {
  return /^0\d{9,10}$/.test(normalizeVnPhone(input));
}

// Very loose international check: 6 to 15 digits, optional leading +.
export function isPlausibleIntlPhone(input: string): boolean {
  const compact = input.replace(/[\s().-]/g, "");
  return /^\+?\d{6,15}$/.test(compact);
}

export function isPlausibleEmail(input: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.trim());
}
