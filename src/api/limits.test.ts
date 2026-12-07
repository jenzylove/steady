import { describe, expect, it } from "vitest";
import { makeLimiter, parsePartners } from "./limits.js";

const KEY = "mo_0123456789abcdef";

describe("daily limits", () => {
  it("reads partner keys and drops malformed or short ones", () => {
    expect(parsePartners(`moneyowed:${KEY}:200, bad:short:5, nolimit:${KEY}x:`)).toEqual([{ name: "moneyowed", key: KEY, perDay: 200 }]);
    expect(parsePartners(undefined)).toEqual([]);
  });
  it("gives a partner its own allowance, separate from the free one per IP", () => {
    const allow = makeLimiter({ freePerDay: 2, perMinute: 1000, partners: parsePartners(`moneyowed:${KEY}:5`) });
    expect(allow("1.1.1.1").ok).toBe(true);
    expect(allow("1.1.1.1").ok).toBe(true);
    expect(allow("1.1.1.1").ok).toBe(false);
    for (let i = 0; i < 5; i++) expect(allow("1.1.1.1", KEY)).toEqual({ ok: true, partner: "moneyowed" });
    const over = allow("1.1.1.1", KEY);
    expect(over.ok).toBe(false);
  });
  it("refuses an unknown key instead of falling back to the free allowance", () => {
    const allow = makeLimiter({ freePerDay: 20, perMinute: 1000, partners: [] });
    expect(allow("1.1.1.1", "mo_wrongwrongwrong")).toEqual({ ok: false, reason: "That partner key is not recognised." });
  });
  it("resets each UTC day and keeps the per minute ceiling for everyone", () => {
    let t = Date.parse("2026-12-07T23:59:00Z");
    const allow = makeLimiter({ freePerDay: 1, perMinute: 2, partners: parsePartners(`p:${KEY}:100`), now: () => t });
    expect(allow("ip").ok).toBe(true);
    expect(allow("ip").ok).toBe(false);
    expect(allow("ip", KEY).ok).toBe(false); // third call this minute
    t += 61_000;
    expect(allow("ip").ok).toBe(true);
  });
});
