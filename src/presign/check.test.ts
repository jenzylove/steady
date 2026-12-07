import { describe, expect, it } from "vitest";
import { Keypair, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction, StakeProgram, StakeAuthorizationLayout, TransactionInstruction } from "@solana/web3.js";
import { clearedRecently, controlChanges, isPlainSolSend, plainFailure, presign, rememberCleared } from "./check.js";

const wallet = Keypair.generate().publicKey;
const tx = (ixs: TransactionInstruction[]) =>
  new VersionedTransaction(new TransactionMessage({ payerKey: wallet, recentBlockhash: "11111111111111111111111111111111", instructions: ixs }).compileToV0Message());

describe("failed simulations", () => {
  const w = wallet.toBase58();
  const send = SystemProgram.transfer({ fromPubkey: wallet, toPubkey: Keypair.generate().publicKey, lamports: 1e7 });
  it("never shows a Solana code", () => {
    for (const e of ["AccountNotFound", { InstructionError: [0, { Custom: 1 }] }, { InsufficientFundsForRent: { account_index: 1 } }, "SomethingNew"]) {
      expect(plainFailure(e, []).text).not.toMatch(/[{}"]|AccountNotFound|Custom|InstructionError|SomethingNew/);
    }
    expect(plainFailure("AccountNotFound", []).short).toBe(true);
    expect(plainFailure({ InstructionError: [0, { Custom: 1 }] }, ["Transfer: insufficient lamports 1, need 2"]).short).toBe(true);
  });
  it("treats only a bare SOL send as harmless", () => {
    expect(isPlainSolSend(tx([send]), w)).toBe(true);
    const approve = { programId: new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"), keys: [{ pubkey: wallet, isSigner: true, isWritable: false }], data: Buffer.from([4, 1, 0, 0, 0, 0, 0, 0, 0]) };
    expect(isPlainSolSend(tx([send, approve]), w)).toBe(false);
    expect(isPlainSolSend(tx([SystemProgram.assign({ accountPubkey: wallet, programId: Keypair.generate().publicKey })]), w)).toBe(false);
  });
});

describe("control changes read from instruction bytes", () => {
  it("blocks a System assign of the wallet to another program (audit H2, live miss Nov 26)", () => {
    const t = tx([SystemProgram.assign({ accountPubkey: wallet, programId: Keypair.generate().publicKey })]);
    expect(controlChanges(t, wallet.toBase58()).join(" ")).toMatch(/reassigns your wallet/);
  });
  it("flags a stake authority move", () => {
    const stake = Keypair.generate().publicKey;
    const t = tx([...StakeProgram.authorize({ stakePubkey: stake, authorizedPubkey: wallet, newAuthorizedPubkey: Keypair.generate().publicKey, stakeAuthorizationType: StakeAuthorizationLayout.Withdrawer }).instructions]);
    expect(controlChanges(t, wallet.toBase58()).join(" ")).toMatch(/stake account/);
  });
  it("flags a token SetAuthority", () => {
    const t = tx([{ programId: new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"), keys: [{ pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true }, { pubkey: wallet, isSigner: true, isWritable: false }], data: Buffer.from([6, 2, 0]) }]);
    expect(controlChanges(t, wallet.toBase58()).join(" ")).toMatch(/SetAuthority/);
  });
  it("leaves a plain transfer alone", () => {
    const t = tx([SystemProgram.transfer({ fromPubkey: wallet, toPubkey: Keypair.generate().publicKey, lamports: 1000 })]);
    expect(controlChanges(t, wallet.toBase58())).toEqual([]);
  });
});

import { clusterContext } from "./check.js";
describe("cluster", () => {
  it("checks a devnet transaction on devnet, with the same Helius key", () => {
    const ctx = { heliusRpcUrl: "https://mainnet.helius-rpc.com/?api-key=K", fetch, now: () => new Date() };
    expect(clusterContext(ctx, "mainnet").heliusRpcUrl).toBe(ctx.heliusRpcUrl);
    expect(clusterContext(ctx, "devnet").heliusRpcUrl).toBe("https://devnet.helius-rpc.com/?api-key=K");
    expect(clusterContext({ ...ctx, heliusRpcUrl: "https://rpc.example/" }, "devnet").heliusRpcUrl).toBe("https://api.devnet.solana.com");
  });
});

describe("partner feedback (MONEY OWED)", () => {
  const w = wallet.toBase58();
  const usdc = Keypair.generate().publicKey.toBase58();
  // A fake RPC: the signer holds 18.98 of a token in `usdc`; the simulation fails or succeeds as asked.
  const ctx = (simOk: boolean) => ({
    heliusRpcUrl: "https://rpc.test",
    fetch: async (_u: string, init: { body: string }) => {
      const { method } = JSON.parse(init.body);
      const result =
        method === "getTokenAccountsByOwner" ? { value: [{ pubkey: usdc, account: { data: { parsed: { info: { mint: "M", tokenAmount: { uiAmount: 18.98, decimals: 6 } } } } } }] } :
        method === "getBalance" ? { value: 1e9 } :
        { value: simOk ? { err: null, logs: [], accounts: [{ lamports: 1e9 - 5000, owner: "11111111111111111111111111111111" }, { data: { parsed: { info: { mint: "M", owner: w, tokenAmount: { uiAmount: 18.97 } } } } }] } : { err: { InstructionError: [0, { Custom: 1 }] }, logs: [], accounts: null } };
      return new Response(JSON.stringify({ result }));
    },
  }) as any;
  const memo = new TransactionInstruction({ programId: new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"), keys: [], data: Buffer.from("nonce") });
  const touch = new TransactionInstruction({ programId: new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"), keys: [{ pubkey: new PublicKey(usdc), isSigner: false, isWritable: true }], data: Buffer.from([3]) });
  const b64 = (ixs: TransactionInstruction[]) => Buffer.from(tx(ixs).serialize()).toString("base64");

  it("knows the Memo program, so a plain payment with a memo reads ok", async () => {
    const r = await presign(ctx(true), b64([touch, memo]), w, { telegraph: false });
    expect(r.reasons.join(" ")).not.toMatch(/does not recognise/);
    expect(r.programs).toContain("Memo");
    expect(r.signerChanges.find((c) => c.mint === "M")?.delta).toBe(-0.01);
  });
  it("shows no balance changes when the simulation fails, instead of the whole balance leaving", async () => {
    const r = await presign(ctx(false), b64([touch, memo]), w, { telegraph: false });
    expect(r.simulation.ok).toBe(false);
    expect(r.signerChanges).toEqual([]);
  });
  it("reuses a clean sanctions answer for a few hours, never a stale one", () => {
    const ev = { intent: "SANCTIONS_SCREENING_MATCH_GENERAL", used: true, costUsd: 0.02, summary: "sanctions: no match for abc…" };
    rememberCleared("addr", ev, 0);
    expect(clearedRecently("addr", 30 * 60_000)).toMatchObject({ costUsd: 0, summary: "sanctions: no match for abc… (answered 30 min ago, reused)" });
    expect(clearedRecently("addr", 7 * 60 * 60_000)).toBeUndefined();
    expect(clearedRecently("other", 0)).toBeUndefined();
  });
});
