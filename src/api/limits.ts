/**
 * Daily run limits. Anyone gets a small free allowance per IP. A partner app sends its key in the
 * `x-steady-key` header and gets its own, larger daily allowance, counted per key instead of per IP.
 *
 * PARTNER_KEYS="name:key:perDay,name2:key2:perDay"
 */
export interface Partner { name: string; key: string; perDay: number }

export function parsePartners(env: string | undefined): Partner[] {
  return (env ?? "").split(",").map((s) => s.trim()).filter(Boolean).flatMap((entry) => {
    const [name, key, perDay] = entry.split(":");
    const n = Number(perDay);
    return name && key && key.length >= 16 && Number.isFinite(n) && n > 0 ? [{ name, key, perDay: n }] : [];
  });
}

/** Constant time compare so a key cannot be guessed one character at a time. */
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export type Verdict = { ok: true; partner?: string } | { ok: false; reason: string };

export function makeLimiter(o: { freePerDay: number; perMinute: number; partners: Partner[]; now?: () => number }) {
  const now = o.now ?? Date.now;
  const used = new Map<string, { day: string; n: number }>();
  let minute = { at: 0, n: 0 };
  const take = (id: string, cap: number) => {
    const day = new Date(now()).toISOString().slice(0, 10);
    const e = used.get(id);
    if (!e || e.day !== day) { used.set(id, { day, n: 1 }); return true; }
    e.n += 1;
    return e.n <= cap;
  };
  return (ip: string, key?: string): Verdict => {
    const t = Math.floor(now() / 60_000);
    if (minute.at !== t) minute = { at: t, n: 0 };
    if (++minute.n > o.perMinute) return { ok: false, reason: "Steady is busy right now. Try again in a minute." };
    const p = key ? o.partners.find((x) => same(x.key, key)) : undefined;
    if (key && !p) return { ok: false, reason: "That partner key is not recognised." };
    if (p) return take(`key:${p.name}`, p.perDay) ? { ok: true, partner: p.name } : { ok: false, reason: `Your partner limit of ${p.perDay} checks a day is used up. It resets at midnight UTC.` };
    return take(`ip:${ip}`, o.freePerDay) ? { ok: true } : { ok: false, reason: `The free limit of ${o.freePerDay} checks a day is used up. It resets at midnight UTC.` };
  };
}
