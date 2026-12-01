import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { parsePool, BISONFI, BYREAL_CLMM, MANIFEST, SCORCH } from "./liquidity.js";

// Offsets read from live pools on 2026-12-01; each test writes known keys there and checks they come back in the right slots.
const key = (n: number) => new PublicKey(Buffer.alloc(32, n)).toBase58();
function buf(len: number, at: Record<number, number>): Buffer {
  const b = Buffer.alloc(len);
  for (const [o, n] of Object.entries(at)) Buffer.alloc(32, n).copy(b, Number(o));
  return b;
}

describe("new pool layouts", () => {
  it("reads BisonFi vaults before mints", () => {
    expect(parsePool(BISONFI, buf(2048, { 120: 1, 152: 2, 184: 3, 216: 4 }))).toMatchObject({ dex: "bisonfi", vaultA: key(1), vaultB: key(2), mintA: key(3), mintB: key(4) });
  });
  it("reads Scorch mint and vault pairs and flags shared vaults", () => {
    const l = parsePool(SCORCH, buf(658, { 16: 1, 48: 2, 82: 3, 114: 4 }));
    expect(l).toMatchObject({ dex: "scorch", mintA: key(1), vaultA: key(2), mintB: key(3), vaultB: key(4) });
    expect(l?.note).toMatch(/shared/);
  });
  it("reads Byreal with the Raydium CLMM layout", () => {
    expect(parsePool(BYREAL_CLMM, buf(1544, { 73: 1, 105: 2, 137: 3, 169: 4 }))).toMatchObject({ dex: "byreal-clmm", mintA: key(1), mintB: key(2), vaultA: key(3), vaultB: key(4) });
  });
  it("reads a Manifest market and says it is an order book", () => {
    const l = parsePool(MANIFEST, buf(13456, { 16: 1, 48: 2, 80: 3, 112: 4 }));
    expect(l).toMatchObject({ dex: "manifest", mintA: key(1), mintB: key(2), vaultA: key(3), vaultB: key(4) });
    expect(l?.note).toMatch(/order book/);
  });
  it("refuses an account too short for its layout", () => {
    expect(parsePool(SCORCH, Buffer.alloc(40))).toBeNull();
    expect(parsePool(BISONFI, Buffer.alloc(100))).toBeNull();
  });
});
