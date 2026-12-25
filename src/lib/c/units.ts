// How a declared item is counted (owner decision 13/12/2026): "2 thùng táo" is not "2 cái táo".
export const ITEM_UNITS = ["cái", "kiện", "thùng", "hộp", "túi", "bộ", "đôi", "chai"] as const;
export type ItemUnit = (typeof ITEM_UNITS)[number];
export const isItemUnit = (u: unknown): u is ItemUnit => (ITEM_UNITS as readonly string[]).includes(String(u));
/** "Táo × 2 thùng"; items saved before units existed read as "cái". */
export const itemText = (i: { name: string; qty: number; unit?: string | null }) => `${i.name} × ${i.qty} ${i.unit || "cái"}`;
