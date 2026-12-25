// Pure helpers for the label sheet: which codes were asked for, and how they split into pages.

type Params = Record<string, string | string[] | undefined>;
export type LabelRequest = { orders: string[]; boxes: string[]; copies: number };

const MAX_CODES = 50;

function list(v: string | string[] | undefined): string[] {
  const raw = (Array.isArray(v) ? v : v ? [v] : []).flatMap((s) => s.split(","));
  // Upper-cased before de-duplicating: 50 case variants of one code made 50 copies of its labels (red team 17/12/2026).
  return [...new Set(raw.map((s) => s.trim().toUpperCase()).filter(Boolean))].slice(0, MAX_CODES);
}

export function parseLabelRequest(p: Params): LabelRequest {
  const c = Number(Array.isArray(p.copies) ? p.copies[0] : p.copies);
  return { orders: list(p.order), boxes: list(p.box), copies: Number.isInteger(c) ? Math.min(20, Math.max(1, c)) : 1 };
}

export function chunk<T>(xs: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
}
