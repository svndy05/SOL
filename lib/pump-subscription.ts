import { EventEmitter } from "events";
import { address as toAddress } from "@solana/kit";
import { rpcSubscriptions, getNextRpc } from "@/lib/solana";
import {
  trackCreator,
  incrementTokenTxCount,
  hasBeenTriggeredThisMinute,
  markTokenTriggered,
  toMinuteKey,
} from "@/lib/db";
import type { PumpCreateEvent } from "@/lib/types/pump-events";
import bs58 from "bs58";

export const pumpEvents = new EventEmitter();

const PUMP_FUN_PROGRAM = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";

// Seuil de transactions par minute pour déclencher la validation
const TX_THRESHOLD = 35;

const BLACKLISTED_CREATORS = new Set([
  "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P",
  "BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s",
  "11111111111111111111111111111111",
  "62qc2CNXwrYqQScmEdiZFFAnJR262PxWEuNQtxfafNgV",
]);

const globalForPump = global as unknown as {
  pumpSubscriptionStarted?: boolean;
  pumpAbortController?: AbortController | null;
  pumpRunning?: boolean;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type TokenBal = any;

// ── Helpers pour processCreate (single-tx RPC fetch) ──

/** Extrait le blockTime de la tx et le convertit en Date. Fallback sur Date.now(). */
function getBlockTimeDate(tx: TokenBal): Date {
  const bt = tx?.blockTime;
  if (bt != null) {
    return new Date(Number(bt) * 1000);
  }
  return new Date();
}

async function fetchTransactionWithRetry(
  signature: string,
  retries: number = 3,
  delayMs: number = 1000,
) {
  for (let i = 0; i < retries; i++) {
    try {
      // getNextRpc() attend un token disponible dans le pool (token bucket)
      const rpc = await getNextRpc();
      const tx = await rpc
        .getTransaction(signature as Parameters<typeof rpc.getTransaction>[0], {
          encoding: "jsonParsed",
          maxSupportedTransactionVersion: 0,
        })
        .send();
      if (tx) return tx;
    } catch (error) {
      const errStr = String(error);
      if (errStr.includes("429")) {
        console.warn(
          `[pump-subscription] 429 rate-limited, retry ${i + 1}/${retries}`,
        );
        await new Promise((r) => setTimeout(r, delayMs * (i + 1)));
        continue;
      }
      // On last retry, return null instead of throwing
      if (i === retries - 1) return null;
      console.warn(
        `[pump-subscription] getTransaction attempt ${i + 1} failed:`,
        errStr.slice(0, 80),
      );
    }
    // Wait before next retry
    if (i < retries - 1) {
      await new Promise((r) => setTimeout(r, delayMs * (i + 1)));
    }
  }
  return null;
}

async function processCreate(signature: string): Promise<void> {
  const tx = await fetchTransactionWithRetry(signature);

  if (!tx) {
    return;
  }

  const accountKeys = tx.transaction.message.accountKeys;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mintAccount = accountKeys.find((acc: any) =>
    acc.pubkey?.toString().endsWith("pump"),
  );
  const mint =
    mintAccount?.pubkey?.toString() ||
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (accountKeys[1] as any).pubkey?.toString();

  if (!mint) return;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const bondingCurve = (accountKeys[2] as any)?.pubkey?.toString();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tokenVault = (accountKeys[3] as any)?.pubkey?.toString();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const creator = (accountKeys[0] as any)?.pubkey?.toString();

  const txDate = getBlockTimeDate(tx);

  let creatorTokenCount: number | null = null;
  if (creator && !BLACKLISTED_CREATORS.has(creator)) {
    try {
      creatorTokenCount = trackCreator(creator);
    } catch {
      // Ignore tracking errors
    }
  }

  const event: PumpCreateEvent = {
    type: "create",
    signature,
    timestamp: txDate.toISOString(),
    mint: mint || null,
    bondingCurve: bondingCurve || null,
    tokenVault: tokenVault || null,
    creator: creator || null,
    creatorTokenCount,
  };

  pumpEvents.emit("create", event);
}

// ── Subscription Loop ──

// Import dynamique pour éviter les dépendances circulaires
let triggerTokenValidation:
  | ((address: string, txCount: number) => Promise<void>)
  | null = null;

async function loadWatchDetector() {
  if (!triggerTokenValidation) {
    const watchDetector = await import("./watch-detector");
    triggerTokenValidation = watchDetector.triggerTokenValidation;
  }
}

async function runSubscriptionLoop(): Promise<void> {
  const abortController = new AbortController();
  globalForPump.pumpAbortController = abortController;

  console.log("[pump-subscription] Subscribing to Pump.fun logs...");

  // Charger le watch detector
  await loadWatchDetector();

  const logsSubscription = rpcSubscriptions.logsNotifications(
    { mentions: [toAddress(PUMP_FUN_PROGRAM)] },
    { commitment: "confirmed" },
  );

  const notifications = await logsSubscription.subscribe({
    abortSignal: abortController.signal,
  });

  console.log("[pump-subscription] Subscription active, waiting for logs...");

  for await (const notification of notifications) {
    const logs = notification.value.logs;

    const isPumpFunDirectInvoke = logs.some((log: string) =>
      log.includes(`Program ${PUMP_FUN_PROGRAM} invoke [1]`),
    );
    const isSuccessful = logs.some(
      (log: string) => log === `Program ${PUMP_FUN_PROGRAM} success`,
    );

    if (!isPumpFunDirectInvoke || !isSuccessful) continue;

    const isBuy = logs.some((log: string) =>
      log.toLowerCase().startsWith("program log: instruction: buy"),
    );
    const isSell = logs.some((log: string) =>
      log.toLowerCase().startsWith("program log: instruction: sell"),
    );

    // Extraire le mint depuis les logs (ZERO appel API!)
    if (isBuy || isSell) {
      const accounts = extractPumpfunAccounts(logs);
      if (!accounts?.mint) continue;

      const mint = accounts.mint;
      const now = new Date();
      const minuteKey = toMinuteKey(now);

      // Incrémenter le compteur
      const count = incrementTokenTxCount(mint, now);

      // Vérifier le seuil (== pour trigger une seule fois)
      if (count === TX_THRESHOLD) {
        // Éviter les re-triggers dans la même minute
        if (!hasBeenTriggeredThisMinute(mint, minuteKey)) {
          markTokenTriggered(mint, minuteKey);
          console.log(
            `[pump] Token ${mint} reached ${TX_THRESHOLD} TX — triggering validation`,
          );

          // Déclencher la validation (async, ne bloque pas la boucle)
          if (triggerTokenValidation) {
            triggerTokenValidation(mint, count).catch((err) =>
              console.error("[pump] triggerTokenValidation error:", err),
            );
          }
        }
      }
    }
  }
}

// export function extractAllPubkeysFromProgramData(logs: string[]) {
//   const pubkeys = new Set<string>();
//   let mintInfo: { mint: string; index: number } | null = null;

//   for (const line of logs) {
//     if (!line.startsWith("Program data: ")) continue;

//     const base64 = line.slice("Program data: ".length);
//     const buf = Buffer.from(base64, "base64");
//     let foundMint = false;

//     // sliding window de 32 bytes
//     for (let i = 0; i <= buf.length - 32; i++) {
//       const slice = buf.slice(i, i + 32);

//       // filtre rapide : éviter les clés "vides"
//       if (slice.every((b) => b === 0)) continue;

//       const key = bs58.encode(slice);

//       // base58 valide solana ≈ 32–44 chars
//       if (key.length >= 32 && key.length <= 44) {
//         pubkeys.add(key);
//       }
//       if (!foundMint && i >= 8) {
//         // skip discriminator
//         mintInfo = { mint: key, index: i };
//         foundMint = true;
//       }
//     }
//     if (mintInfo) {
//       console.log(
//         "🪙 Mint trouvé :",
//         mintInfo.mint,
//         "à l'index du buffer :",
//         mintInfo.index,
//       );
//     }
//   }

//   return Array.from(pubkeys);
// }
export function extractPumpfunAccounts(
  logs: readonly string[],
): { mint: string } | null {
  for (const line of logs) {
    if (!line.startsWith("Program data: ")) continue;

    const base64 = line.slice("Program data: ".length);
    const buf = Buffer.from(base64, "base64");

    // Sécurité : on ne prend que les events sell/buy
    if (
      !buf.includes(Buffer.from("sell")) &&
      !buf.includes(Buffer.from("buy"))
    ) {
      continue;
    }

    const mint = bs58.encode(buf.slice(8, 40)); // offset 8–39
    return { mint };
  }

  return null;
}

export async function startPumpFunSubscription(): Promise<void> {
  if (globalForPump.pumpRunning) {
    console.log("[pump-subscription] Already running, skipping.");
    return;
  }
  globalForPump.pumpSubscriptionStarted = true;
  globalForPump.pumpRunning = true;

  console.log("[pump-subscription] Starting...");

  // Infinite retry loop
  while (globalForPump.pumpRunning) {
    try {
      await runSubscriptionLoop();
    } catch (error) {
      if (!globalForPump.pumpRunning) {
        console.log("[pump-subscription] Stopped by user.");
        break;
      }
      console.error("[pump-subscription] Error, reconnecting in 5s:", error);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

export function stopPumpFunSubscription(): void {
  if (!globalForPump.pumpRunning) {
    console.log("[pump-subscription] Already stopped.");
    return;
  }
  globalForPump.pumpRunning = false;
  if (globalForPump.pumpAbortController) {
    globalForPump.pumpAbortController.abort();
    globalForPump.pumpAbortController = null;
  }
  console.log("[pump-subscription] Stopped.");
}

export function isPumpFunSubscriptionRunning(): boolean {
  return !!globalForPump.pumpRunning;
}
