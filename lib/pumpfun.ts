import {
  address,
  Address,
  getProgramDerivedAddress,
  getAddressEncoder,
  createTransactionMessage,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  appendTransactionMessageInstruction,
  pipe,
  AccountRole,
  TransactionSigner,
  getAddressDecoder,
} from "@solana/kit";
import { findAssociatedTokenPda } from "@solana-program/token";
import { rpc } from "./solana";

// ============================================
// PUMP.FUN CONSTANTS
// ============================================

export const PUMP_FUN_PROGRAM = address(
  "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P",
);

export const PUMP_FUN_FEE_RECIPIENT = address(
  "62qc2CNXwrYqQScmEdiZFFAnJR262PxWEuNQtxfafNgV",
);

export const SYSTEM_PROGRAM = address("11111111111111111111111111111111");

// Fee program for pump.fun
export const FEE_PROGRAM = address(
  "pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ",
);

// Associated Token Program
export const ASSOCIATED_TOKEN_PROGRAM = address(
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
);

// Token Program (classic SPL)
export const TOKEN_PROGRAM_ADDRESS = address(
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
);

// Token-2022 Program
export const TOKEN_2022_PROGRAM_ADDRESS = address(
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
);

// Constant pubkey used in fee_config PDA derivation
const FEE_CONFIG_SEED_PUBKEY = new Uint8Array([
  1, 86, 224, 246, 147, 102, 90, 207, 68, 219, 21, 104, 191, 23, 91, 170, 81,
  137, 203, 151, 245, 210, 255, 59, 101, 93, 43, 182, 253, 109, 24, 176,
]);

// Buy instruction discriminator (first 8 bytes)
const BUY_DISCRIMINATOR = new Uint8Array([
  0x66, 0x06, 0x3d, 0x12, 0x01, 0xda, 0xeb, 0xea,
]);

// ============================================
// HELPER FUNCTIONS
// ============================================

/**
 * Derive the global PDA
 */
export async function getGlobalPda(): Promise<Address> {
  const [global] = await getProgramDerivedAddress({
    seeds: ["global"],
    programAddress: PUMP_FUN_PROGRAM,
  });
  return global;
}

/**
 * Derive the bonding curve PDA for a given mint
 */
export async function getBondingCurvePda(mint: Address): Promise<Address> {
  const addressEncoder = getAddressEncoder();
  const [bondingCurve] = await getProgramDerivedAddress({
    seeds: ["bonding-curve", addressEncoder.encode(mint)],
    programAddress: PUMP_FUN_PROGRAM,
  });
  return bondingCurve;
}

/**
 * Derive the event authority PDA
 */
export async function getEventAuthorityPda(): Promise<Address> {
  const [eventAuthority] = await getProgramDerivedAddress({
    seeds: ["__event_authority"],
    programAddress: PUMP_FUN_PROGRAM,
  });
  return eventAuthority;
}

/**
 * Derive the global volume accumulator PDA
 */
export async function getGlobalVolumeAccumulatorPda(): Promise<Address> {
  const [globalVolumeAccumulator] = await getProgramDerivedAddress({
    seeds: ["global_volume_accumulator"],
    programAddress: PUMP_FUN_PROGRAM,
  });
  return globalVolumeAccumulator;
}

/**
 * Derive the user volume accumulator PDA
 */
export async function getUserVolumeAccumulatorPda(
  user: Address,
): Promise<Address> {
  const addressEncoder = getAddressEncoder();
  const [userVolumeAccumulator] = await getProgramDerivedAddress({
    seeds: ["user_volume_accumulator", addressEncoder.encode(user)],
    programAddress: PUMP_FUN_PROGRAM,
  });
  return userVolumeAccumulator;
}

/**
 * Derive the creator vault PDA
 */
export async function getCreatorVaultPda(creator: Address): Promise<Address> {
  const addressEncoder = getAddressEncoder();
  const [creatorVault] = await getProgramDerivedAddress({
    seeds: ["creator-vault", addressEncoder.encode(creator)],
    programAddress: PUMP_FUN_PROGRAM,
  });
  return creatorVault;
}

/**
 * Derive the fee config PDA from the fee program
 */
export async function getFeeConfigPda(): Promise<Address> {
  const [feeConfig] = await getProgramDerivedAddress({
    seeds: ["fee_config", FEE_CONFIG_SEED_PUBKEY],
    programAddress: FEE_PROGRAM,
  });
  return feeConfig;
}

/**
 * Get the ATA for a given owner and mint
 */
export async function getAta(owner: Address, mint: Address): Promise<Address> {
  const [ata] = await findAssociatedTokenPda({
    owner,
    mint,
    tokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
  });
  return ata;
}

/**
 * Fetch the creator address from the bonding curve account
 * Layout: 8 discriminator + 5x8 u64 reserves + 1 bool complete + 32 creator
 * Creator is at offset 49
 */
export async function getBondingCurveCreator(
  bondingCurve: Address,
): Promise<Address> {
  const accountInfo = await rpc
    .getAccountInfo(bondingCurve, { encoding: "base64" })
    .send();

  if (!accountInfo.value?.data) {
    throw new Error("Bonding curve account not found");
  }

  // Decode base64 data
  const data = Buffer.from(accountInfo.value.data[0], "base64");

  // Creator is at offset 49 (8 discriminator + 40 reserves + 1 complete)
  const creatorBytes = data.slice(49, 81);
  const addressDecoder = getAddressDecoder();
  return addressDecoder.decode(creatorBytes);
}

/**
 * Build instruction data for buy
 * @param tokenAmount - Amount of tokens to buy (in smallest units)
 * @param maxSolAmount - Maximum SOL to spend (in lamports)
 * @param trackVolume - Whether to track volume (OptionBool: None=0, Some(false)=1,0, Some(true)=1,1)
 */
function buildBuyInstructionData(
  tokenAmount: bigint,
  maxSolAmount: bigint,
  trackVolume: boolean | null = null,
): Uint8Array {
  // Calculate size: 8 discriminator + 8 amount + 8 max_sol_cost + track_volume (1-2 bytes)
  const trackVolumeSize = trackVolume === null ? 1 : 2;
  const buffer = new ArrayBuffer(24 + trackVolumeSize);
  const view = new DataView(buffer);
  const data = new Uint8Array(buffer);

  // Copy discriminator
  data.set(BUY_DISCRIMINATOR, 0);

  // Write token amount (u64 little endian)
  view.setBigUint64(8, tokenAmount, true);

  // Write max SOL amount (u64 little endian)
  view.setBigUint64(16, maxSolAmount, true);

  // Write track_volume (OptionBool enum)
  if (trackVolume === null) {
    // None variant = 0
    data[24] = 0;
  } else {
    // Some variant = 1, then bool value
    data[24] = 1;
    data[25] = trackVolume ? 1 : 0;
  }

  return data;
}

// ============================================
// BUY TRANSACTION BUILDER
// ============================================

export type BuyParams = {
  /** The token mint address to buy */
  mint: Address;
  /** Amount of tokens to buy (in token decimals, typically 6 for pump.fun) */
  tokenAmount: bigint;
  /** Maximum SOL to spend in lamports */
  maxSolLamports: bigint;
  /** The wallet signer */
  signer: TransactionSigner;
};

/**
 * Build a Pump.fun buy transaction
 */
export async function buildBuyTransaction(params: BuyParams) {
  const { mint, tokenAmount, maxSolLamports, signer } = params;

  // Derive all PDAs
  const global = await getGlobalPda();
  const bondingCurve = await getBondingCurvePda(mint);
  const bondingCurveAta = await getAta(bondingCurve, mint);
  const userAta = await getAta(signer.address, mint);
  const eventAuthority = await getEventAuthorityPda();
  const globalVolumeAccumulator = await getGlobalVolumeAccumulatorPda();
  const userVolumeAccumulator = await getUserVolumeAccumulatorPda(
    signer.address,
  );
  const feeConfig = await getFeeConfigPda();

  // Fetch creator from bonding curve account
  const creator = await getBondingCurveCreator(bondingCurve);
  const creatorVault = await getCreatorVaultPda(creator);

  // console.log("PDAs derived:", {
  //   global,
  //   feeRecipient,
  //   bondingCurve,
  //   bondingCurveAta,
  //   userAta,
  //   creatorVault,
  //   eventAuthority,
  //   globalVolumeAccumulator,
  //   userVolumeAccumulator,
  //   feeConfig,
  //   creator,
  // });

  // Create ATA instruction manually (CreateIdempotent = discriminator 1)
  const createAtaInstruction = {
    programAddress: ASSOCIATED_TOKEN_PROGRAM,
    accounts: [
      { address: signer.address, role: AccountRole.WRITABLE_SIGNER }, // payer
      { address: userAta, role: AccountRole.WRITABLE }, // ata
      { address: signer.address, role: AccountRole.READONLY }, // owner
      { address: mint, role: AccountRole.READONLY }, // mint
      { address: SYSTEM_PROGRAM, role: AccountRole.READONLY }, // system_program
      { address: TOKEN_2022_PROGRAM_ADDRESS, role: AccountRole.READONLY }, // token_program (Token-2022)
    ],
    data: new Uint8Array([1]), // CreateIdempotent discriminator
  };

  // console.log("Create ATA instruction:", createAtaInstruction);

  // Build buy instruction with all 16 accounts
  const buyInstruction = {
    programAddress: PUMP_FUN_PROGRAM,
    accounts: [
      // 1. global
      { address: global, role: AccountRole.READONLY },
      // 2. fee_recipient
      { address: PUMP_FUN_FEE_RECIPIENT, role: AccountRole.WRITABLE },
      // 3. mint
      { address: mint, role: AccountRole.READONLY },
      // 4. bonding_curve
      { address: bondingCurve, role: AccountRole.WRITABLE },
      // 5. associated_bonding_curve
      { address: bondingCurveAta, role: AccountRole.WRITABLE },
      // 6. associated_user
      { address: userAta, role: AccountRole.WRITABLE },
      // 7. user (signer)
      { address: signer.address, role: AccountRole.WRITABLE_SIGNER },
      // 8. system_program
      { address: SYSTEM_PROGRAM, role: AccountRole.READONLY },
      // 9. token_program (Token-2022)
      { address: TOKEN_2022_PROGRAM_ADDRESS, role: AccountRole.READONLY },
      // 10. creator_vault
      { address: creatorVault, role: AccountRole.WRITABLE },
      // 11. event_authority
      { address: eventAuthority, role: AccountRole.READONLY },
      // 12. program
      { address: PUMP_FUN_PROGRAM, role: AccountRole.READONLY },
      // 13. global_volume_accumulator
      { address: globalVolumeAccumulator, role: AccountRole.WRITABLE },
      // 14. user_volume_accumulator
      { address: userVolumeAccumulator, role: AccountRole.WRITABLE },
      // 15. fee_config
      { address: feeConfig, role: AccountRole.READONLY },
      // 16. fee_program
      { address: FEE_PROGRAM, role: AccountRole.READONLY },
    ],
    data: buildBuyInstructionData(tokenAmount, maxSolLamports),
  };

  // // Get latest blockhash
  const { value: latestBlockhash } = await rpc.getLatestBlockhash().send();

  // Build transaction with ATA creation first
  const transaction = pipe(
    createTransactionMessage({ version: 0 }),
    (tx) => setTransactionMessageFeePayerSigner(signer, tx),
    (tx) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, tx),
    (tx) => appendTransactionMessageInstruction(createAtaInstruction, tx),
    (tx) => appendTransactionMessageInstruction(buyInstruction, tx),
  );

  return {
    transaction,
    accounts: {
      mint,
      global,
      bondingCurve,
      bondingCurveAta,
      userAta,
      creatorVault,
      creator,
      eventAuthority,
      globalVolumeAccumulator,
      userVolumeAccumulator,
      feeConfig,
      signer: signer.address,
    },
  };
}
