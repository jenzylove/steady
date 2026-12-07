import type { FixSpec } from "../engine/advice/types.js";
import { canonical } from "../memo/memo.js";

/** The exact fix Steady recommended, or the same fix with an amount and a target the recommendation allowed the user to pick. */
export function withinRecommended(rec: FixSpec, fix: FixSpec): boolean {
  if (canonical(rec) === canonical(fix)) return true;
  if (rec.max === undefined && !rec.choices) return false;
  // Everything except the amount and the target must be Steady's own, word for word.
  const rest = (f: FixSpec) => canonical({ ...f, amount: 0, mintOut: null });
  if (rest(rec) !== rest(fix)) return false;
  const targetOk = fix.mintOut === rec.mintOut || !!rec.choices?.some((c) => c.mint === fix.mintOut);
  const amountOk = rec.max === undefined ? fix.amount === rec.amount : fix.amount > 0 && fix.amount >= (rec.min ?? 0) && fix.amount <= rec.max;
  return targetOk && amountOk;
}
