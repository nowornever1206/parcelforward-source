// Order codes: random, non-sequential, with a check character (decision B-11).
// Format XXXX-XXXX-C. The alphabet leaves out 0, O, 1 and I so codes are easy to read and type.

export const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 characters

function checkChar(body: string): string {
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    const v = ALPHABET.indexOf(body[i]);
    sum += v * (i + 1) * (i % 2 === 0 ? 3 : 1);
  }
  return ALPHABET[sum % ALPHABET.length];
}

export function generateOrderCode(randomValues: (n: number) => Uint8Array): string {
  const bytes = randomValues(8);
  let body = "";
  for (let i = 0; i < 8; i++) body += ALPHABET[bytes[i] % ALPHABET.length];
  return `${body.slice(0, 4)}-${body.slice(4, 8)}-${checkChar(body)}`;
}

export function normalizeOrderCode(input: string): string {
  return input.trim().toUpperCase().replace(/[\s_]/g, "");
}

export function isValidOrderCode(input: string): boolean {
  const code = normalizeOrderCode(input);
  const m = /^([A-Z2-9]{4})-([A-Z2-9]{4})-([A-Z2-9])$/.exec(code);
  if (!m) return false;
  const body = m[1] + m[2];
  if ([...body, m[3]].some((c) => !ALPHABET.includes(c))) return false;
  return checkChar(body) === m[3];
}
