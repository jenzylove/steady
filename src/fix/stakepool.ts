// Stake SOL straight into a staking pool with the pool's own DepositSol instruction: one deposit at the pool's own rate,
// no swap route, so Phantom shows one clear change (SOL out, the pool's token in). Used only when the pool lets anyone
// deposit SOL; otherwise the caller falls back to a swap.
import { PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import type { AdapterContext } from "../engine/types.js";
import { getMultiple, rpc } from "../engine/adapters/lib.js";
import { decodeStakePool, STAKE_POOLS } from "../engine/staking.js";

const DEPOSIT_SOL = 14;

export function depositSolIx(o: { program: PublicKey; pool: PublicKey; reserve: PublicKey; from: PublicKey; to: PublicKey; managerFee: PublicKey; mint: PublicKey; tokenProgram: PublicKey; lamports: bigint }): TransactionInstruction {
  const [withdrawAuthority] = PublicKey.findProgramAddressSync([o.pool.toBuffer(), Buffer.from("withdraw")], o.program);
  const data = Buffer.alloc(9);
  data[0] = DEPOSIT_SOL;
  data.writeBigUInt64LE(o.lamports, 1);
  return new TransactionInstruction({
    programId: o.program, data,
    keys: [
      { pubkey: o.pool, isSigner: false, isWritable: true },
      { pubkey: withdrawAuthority, isSigner: false, isWritable: false },
      { pubkey: o.reserve, isSigner: false, isWritable: true },
      { pubkey: o.from, isSigner: true, isWritable: true },
      { pubkey: o.to, isSigner: false, isWritable: true },
      { pubkey: o.managerFee, isSigner: false, isWritable: true },
      { pubkey: o.to, isSigner: false, isWritable: true }, // no referrer: the referral share comes back to the depositor
      { pubkey: o.mint, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: o.tokenProgram, isSigner: false, isWritable: false },
    ],
  });
}

export type Deposit = { tx: string; symbol: string; tokens: number; feePct: number } | { unsupported: string };

export async function depositSolTx(ctx: AdapterContext, wallet: string, mint: string, sol: number): Promise<Deposit> {
  const meta = STAKE_POOLS.find((p) => p.mint === mint);
  if (!meta) return { unsupported: "not a staking pool Steady knows" };
  const { accounts } = await getMultiple(ctx, [meta.pool]);
  const acct = accounts[0];
  if (!acct) return { unsupported: "the pool could not be read" };
  const s = decodeStakePool(acct.data);
  if (s.mint !== mint) return { unsupported: "the pool does not match its token" };
  if (s.solDepositAuthority) return { unsupported: "this pool only takes SOL through its own app" };
  const owner = new PublicKey(wallet), mintKey = new PublicKey(mint), tokenProgram = new PublicKey(s.tokenProgram);
  const to = getAssociatedTokenAddressSync(mintKey, owner, false, tokenProgram);
  const lamports = BigInt(Math.floor(sol * 1e9));
  const { result } = await rpc<{ value: { blockhash: string } }>(ctx, "getLatestBlockhash", [{ commitment: "confirmed" }]);
  const ixs = [
    createAssociatedTokenAccountIdempotentInstruction(owner, to, owner, mintKey, tokenProgram),
    depositSolIx({ program: new PublicKey(acct.owner), pool: new PublicKey(meta.pool), reserve: new PublicKey(s.reserve), from: owner, to, managerFee: new PublicKey(s.managerFee), mint: mintKey, tokenProgram, lamports }),
  ];
  const tx = Buffer.from(new VersionedTransaction(new TransactionMessage({ payerKey: owner, recentBlockhash: result.value.blockhash, instructions: ixs }).compileToV0Message()).serialize()).toString("base64");
  return { tx, symbol: meta.symbol, tokens: (sol * (1 - s.solDepositFeePct / 100)) / s.solPerToken, feePct: s.solDepositFeePct };
}
