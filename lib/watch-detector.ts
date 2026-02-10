import { pumpEvents } from "./pump-subscription";
import {
  toMinuteKey,
  findWatchPatternTokens,
  hasOpenSimulatedTrade,
  createSimulatedBuy,
  getOpenSimulatedTrades,
  closeSimulatedTrade,
  getSimulatedBalance,
  db,
} from "./db";
import type {
  SimBuyEvent,
  SimSellEvent,
  ValidationEvent,
  ValidationStep,
} from "./types/pump-events";
import { getNextRpc } from "./solana";
import { getAddressEncoder, address as toAddress } from "@solana/kit";
import {
  fetchAllBondingCurveData,
  type BondingCurveTransaction,
} from "./helius-api";

const PUMP_FUN_PROGRAM = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";

const SELL_DELAY_MS = 60_000; // 1 minute après le buy
const BUY_SOL_AMOUNT = 0.2; // Montant en SOL par trade simulé
const RPC_DELAY_MS = 50; // Délai entre appels RPC pour éviter le rate limiting
const MIN_MINUTE_VOLUME_SOL = 1500; // Volume minimum par minute (buySol + sellSol)

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

let lastCheckedMinute = "";

/**
 * Convertit une Date en minute key UTC (pour validation tendance).
 * Ex: "2026-02-04 14:35"
 */
function toMinuteKeyUTC(date: Date): string {
  const y = date.getUTCFullYear();
  const mo = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  const h = String(date.getUTCHours()).padStart(2, "0");
  const mi = String(date.getUTCMinutes()).padStart(2, "0");
  return `${y}-${mo}-${d} ${h}:${mi}`;
}

/**
 * Retourne les N minutes précédentes sous forme de minute keys.
 * Ex: si now = 14:35:02, count=3 → ["14:32", "14:33", "14:34"]
 */
function getPreviousMinuteKeys(now: Date, count: number): string[] {
  const keys: string[] = [];
  for (let i = count; i >= 1; i--) {
    const d = new Date(now.getTime() - i * 60_000);
    keys.push(toMinuteKey(d));
  }
  return keys;
}

/**
 * Version UTC pour validation tendance.
 */
function getPreviousMinuteKeysUTC(now: Date, count: number): string[] {
  const keys: string[] = [];
  for (let i = count; i >= 1; i--) {
    const d = new Date(now.getTime() - i * 60_000);
    keys.push(toMinuteKeyUTC(d));
  }
  return keys;
}

/**
 * Dérive l'adresse de la bonding curve PDA depuis le mint address.
 */
async function getBondingCurveAddress(mintAddress: string): Promise<string> {
  const { getProgramDerivedAddress } = await import("@solana/kit");
  const encoder = getAddressEncoder();

  const seeds = [
    new TextEncoder().encode("bonding-curve"),
    encoder.encode(toAddress(mintAddress)),
  ];

  const [pda] = await getProgramDerivedAddress({
    programAddress: toAddress(PUMP_FUN_PROGRAM),
    seeds,
  });

  return pda as string;
}

const BONDING_CURVE_DISCRIMINATOR = [23, 183, 248, 55, 96, 216, 172, 96];

/**
 * Lit le prix d'un token depuis sa bonding curve on-chain.
 * Retourne le prix en SOL par token, ou null si erreur.
 * @param mintAddress - Adresse du mint
 * @param bondingCurveAddr - Adresse de la bonding curve (optionnel, sera dérivée si non fournie)
 */
export async function getBondingCurvePrice(
  mintAddress: string,
  bondingCurveAddr?: string,
): Promise<number | null> {
  try {
    const bcAddr =
      bondingCurveAddr ?? (await getBondingCurveAddress(mintAddress));
    const rpc = await getNextRpc();

    const response = await rpc
      .getAccountInfo(toAddress(bcAddr), { encoding: "base64" })
      .send();

    if (!response.value?.data) return null;

    const base64Data = Array.isArray(response.value.data)
      ? response.value.data[0]
      : response.value.data;
    const data = Buffer.from(base64Data as string, "base64");

    // Vérifier le discriminator
    for (let i = 0; i < 8; i++) {
      if (data[i] !== BONDING_CURVE_DISCRIMINATOR[i]) return null;
    }

    // Layout: disc(8) | virtual_token_reserves(u64) | virtual_sol_reserves(u64)
    const virtualTokenReserves = data.readBigUInt64LE(8);
    const virtualSolReserves = data.readBigUInt64LE(16);

    if (virtualTokenReserves === BigInt(0)) return null;

    // Prix en SOL par token
    // SOL = 9 decimales, Token = 6 decimales
    // price = (virtualSolReserves / 1e9) / (virtualTokenReserves / 1e6)
    const price =
      Number(virtualSolReserves) / Number(virtualTokenReserves) / 1000;

    return price;
  } catch (error) {
    console.error(
      `[watch] getBondingCurvePrice error for ${mintAddress}:`,
      String(error).slice(0, 100),
    );
    return null;
  }
}

// ── Token Holder Validation ──

const HOLDER_VALIDATION = {
  MAX_SINGLE_WALLET_PCT: 4, // Aucun wallet > 5%
  MAX_TOP5_WALLETS_PCT: 16, // Top 5 combinés < 20%
  MIN_HOLDER_COUNT: 40, // Minimum 50 holders
};

type HolderValidationResult = {
  valid: boolean;
  reason?: string;
  stats: {
    holderCount: number;
    topHolderPct: number;
    top5HoldersPct: number;
  };
};

/**
 * Valide la distribution des holders depuis un holder map pré-calculé.
 */
function validateTokenHoldersFromMap(
  holdersMap: Map<string, number>,
  excludeAddresses: string[] = [],
): HolderValidationResult {
  const excludeSet = new Set(excludeAddresses);
  const PUMPFUN_TOTAL_SUPPLY = 1_000_000_000;

  const holders: Array<{ owner: string; amount: number; pct: number }> = [];
  for (const [owner, amount] of holdersMap) {
    if (excludeSet.has(owner)) continue;
    if (amount <= 0) continue;
    holders.push({ owner, amount, pct: (amount / PUMPFUN_TOTAL_SUPPLY) * 100 });
  }
  holders.sort((a, b) => b.amount - a.amount);

  const totalHolders = holders.length;
  const topHolderPct = holders.length > 0 ? holders[0].pct : 0;
  const top5HoldersPct = holders
    .slice(0, 10)
    .reduce((sum, h) => sum + h.pct, 0);

  if (totalHolders < HOLDER_VALIDATION.MIN_HOLDER_COUNT) {
    return {
      valid: false,
      reason: `Holders insuffisants: ${totalHolders} < ${HOLDER_VALIDATION.MIN_HOLDER_COUNT}`,
      stats: { holderCount: totalHolders, topHolderPct, top5HoldersPct },
    };
  }

  if (topHolderPct > HOLDER_VALIDATION.MAX_SINGLE_WALLET_PCT) {
    return {
      valid: false,
      reason: `Top holder trop gros: ${topHolderPct.toFixed(2)}% > ${HOLDER_VALIDATION.MAX_SINGLE_WALLET_PCT}%`,
      stats: { holderCount: totalHolders, topHolderPct, top5HoldersPct },
    };
  }

  if (top5HoldersPct > HOLDER_VALIDATION.MAX_TOP5_WALLETS_PCT) {
    return {
      valid: false,
      reason: `Top 5 trop concentrés: ${top5HoldersPct.toFixed(2)}% > ${HOLDER_VALIDATION.MAX_TOP5_WALLETS_PCT}%`,
      stats: { holderCount: totalHolders, topHolderPct, top5HoldersPct },
    };
  }

  return {
    valid: true,
    stats: { holderCount: totalHolders, topHolderPct, top5HoldersPct },
  };
}

type Pattern3MinResult = {
  valid: boolean;
  reason?: string;
  details: string;
};

/**
 * Valide le pattern des 3 dernières minutes depuis les transactions pré-fetchées.
 * Conditions: chaque minute doit avoir buy > sell ET volume >= MIN_MINUTE_VOLUME_SOL.
 * @param allTransactions - Toutes les TX de la bonding curve (déjà fetchées)
 */
function validatePattern3Min(
  address: string,
  now: Date,
  allTransactions: BondingCurveTransaction[],
): Pattern3MinResult {
  // Calculer la fenêtre de temps (3 minutes précédentes)
  const nowMinute = new Date(now);
  nowMinute.setSeconds(0);
  nowMinute.setMilliseconds(0);
  const ltTime = Math.floor(nowMinute.getTime() / 1000);
  const gteTime = ltTime - 180; // 3 minutes avant

  console.log(
    `[watch] ${address} — Validation tendance (fenêtre: ${new Date(gteTime * 1000).toISOString().slice(11, 19)} → ${new Date(ltTime * 1000).toISOString().slice(11, 19)})`,
  );

  // Filtrer les transactions dans la fenêtre de temps
  const transactions = allTransactions.filter(
    (tx) => tx.timestamp >= gteTime && tx.timestamp < ltTime,
  );

  console.log(
    `[watch] ${address} — ${transactions.length} transactions dans la fenêtre (sur ${allTransactions.length} total)`,
  );

  if (transactions.length === 0) {
    console.log(`[watch] ${address} — AUCUNE transaction dans la fenêtre ❌`);
    return { valid: false, reason: "Aucune transaction", details: "0 TX dans la fenêtre" };
  }

  // Grouper par minute et calculer buy vs sell
  const minuteData = new Map<string, { buySol: number; sellSol: number }>();

  for (const tx of transactions) {
    const txDate = new Date(tx.timestamp * 1000);
    const minuteKey = toMinuteKeyUTC(txDate);

    if (!minuteData.has(minuteKey)) {
      minuteData.set(minuteKey, { buySol: 0, sellSol: 0 });
    }

    const data = minuteData.get(minuteKey)!;
    const solAmount = Math.abs(tx.balanceChange) / 1e9;

    if (tx.balanceChange > 0) {
      data.buySol += solAmount;
    } else if (tx.balanceChange < 0) {
      data.sellSol += solAmount;
    }
  }

  // Vérifier que les 3 minutes précédentes ont buy > sell ET volume >= seuil
  const minuteKeys = getPreviousMinuteKeysUTC(now, 3);
  let allValid = true;
  let failReason = "";
  const volumeDetails: string[] = [];

  for (const key of minuteKeys) {
    const data = minuteData.get(key);
    if (!data) {
      console.log(`[watch] ${address} — minute ${key}: pas de données ❌`);
      allValid = false;
      failReason = `${key}: pas de données`;
      volumeDetails.push(`${key.slice(11)}: -`);
      continue;
    }

    const vol = data.buySol + data.sellSol;
    const trendOk = data.buySol > data.sellSol;
    const volOk = vol >= MIN_MINUTE_VOLUME_SOL;
    const minuteOk = trendOk && volOk;

    if (!minuteOk) {
      allValid = false;
      if (!trendOk) {
        failReason = `${key}: buy <= sell`;
      } else {
        failReason = `${key}: vol ${vol.toFixed(0)} < ${MIN_MINUTE_VOLUME_SOL}`;
      }
    }

    const statusIcon = minuteOk ? "✓" : "❌";
    const volWarning = !volOk ? ` (vol < ${MIN_MINUTE_VOLUME_SOL})` : "";
    console.log(
      `[watch] ${address} — minute ${key}: buy=${data.buySol.toFixed(4)} sell=${data.sellSol.toFixed(4)} vol=${vol.toFixed(2)} ${statusIcon}${volWarning}`,
    );

    volumeDetails.push(`${key.slice(11)}: vol=${vol.toFixed(0)}`);
  }

  const details = allValid
    ? `buy > sell, vol >= ${MIN_MINUTE_VOLUME_SOL} (${volumeDetails.join(" | ")})`
    : failReason;

  return { valid: allValid, reason: failReason || undefined, details };
}

/**
 * Affiche les volumes DB pour les 3 minutes.
 */
function logDbVolumes(address: string, minuteKeys: string[]): void {
  const stmt = db.prepare(
    `SELECT minute_key, total_tx_buy_sol, total_tx_sell_sol, is_watch
     FROM token_volume_1m
     WHERE address = ? AND minute_key IN (?, ?, ?)
     ORDER BY minute_key ASC`,
  );
  const rows = stmt.all(address, ...minuteKeys) as Array<{
    minute_key: string;
    total_tx_buy_sol: number;
    total_tx_sell_sol: number;
    is_watch: number;
  }>;

  for (const row of rows) {
    console.log(
      `[watch] ${address} — [DB] minute ${row.minute_key}: buy=${row.total_tx_buy_sol.toFixed(4)} sell=${row.total_tx_sell_sol.toFixed(4)} ${row.is_watch ? "✓" : "❌"}`,
    );
  }
}

/**
 * Vérifie si des tokens ont 3 minutes consécutives avec is_watch=true.
 * Si oui, valide la tendance puis crée un trade simulé (buy).
 */
async function checkPatterns(now: Date): Promise<void> {
  const minuteKeys = getPreviousMinuteKeys(now, 3);

  const tokens = findWatchPatternTokens(minuteKeys as [string, string, string]);

  for (const address of tokens) {
    if (hasOpenSimulatedTrade(address)) continue;

    console.log(
      `[watch] ${address} — Pattern détecté dans la DB (is_watch=1) pour ${minuteKeys[0]} → ${minuteKeys[2]}`,
    );

    // Afficher les volumes de la DB
    logDbVolumes(address, minuteKeys);

    // Dériver la bonding curve une seule fois
    let bondingCurve: string;
    try {
      bondingCurve = await getBondingCurveAddress(address);
    } catch {
      console.log(
        `[watch] SKIP: ${address} — impossible de dériver la bonding curve`,
      );
      continue;
    }

    // Fetch unique: toutes les TX de la bonding curve
    const bcData = await fetchAllBondingCurveData(bondingCurve, address);
    if (!bcData) {
      console.log(`[watch] SKIP: ${address} — erreur Helius API`);
      continue;
    }

    // Validation tendance + volume avant d'acheter
    const trendResult = validatePattern3Min(address, now, bcData.transactions);
    if (!trendResult.valid) {
      console.log(`[watch] SKIP: ${address} — ${trendResult.reason}`);
      continue;
    }

    // Vérifier le solde virtuel avant d'acheter
    const balance = getSimulatedBalance();
    if (balance < BUY_SOL_AMOUNT) {
      console.log(
        `[watch] SKIP: ${address} — solde insuffisant (${balance.toFixed(4)} SOL < ${BUY_SOL_AMOUNT} SOL)`,
      );
      continue;
    }

    // Délai avant l'appel RPC
    await delay(RPC_DELAY_MS);

    const buyPrice = await getBondingCurvePrice(address, bondingCurve);
    if (buyPrice === null || buyPrice === 0) {
      console.log(
        `[watch] SKIP: ${address} — impossible de lire le prix on-chain`,
      );
      continue;
    }

    const tokenAmount = BUY_SOL_AMOUNT / buyPrice;
    const trade = createSimulatedBuy(
      address,
      buyPrice,
      BUY_SOL_AMOUNT,
      tokenAmount,
    );

    const event: SimBuyEvent = {
      type: "sim-buy",
      address,
      buyAt: trade.buy_at,
    };
    pumpEvents.emit("sim-buy", event);

    console.log(
      `[watch] SIM BUY: ${address} — ${BUY_SOL_AMOUNT} SOL → ${tokenAmount.toFixed(2)} tokens — prix: ${buyPrice.toFixed(15)} SOL — solde: ${(balance - BUY_SOL_AMOUNT).toFixed(4)} SOL`,
    );
  }
}

/**
 * Ferme les trades simulés ouverts depuis ≥ 1 minute.
 */
async function closePendingSells(): Promise<void> {
  const openTrades = getOpenSimulatedTrades();
  const now = Date.now();

  for (const trade of openTrades) {
    const buyTime = new Date(trade.buy_at).getTime();
    if (now - buyTime < SELL_DELAY_MS) continue;

    // Délai avant l'appel RPC
    await delay(RPC_DELAY_MS);

    const sellPrice = await getBondingCurvePrice(trade.address);

    // Calculer le SOL reçu en vendant tous les tokens
    const sellSolAmount =
      sellPrice !== null ? trade.token_amount * sellPrice : null;

    const closed = closeSimulatedTrade(trade.id, sellPrice, sellSolAmount);
    if (!closed) continue;

    const pnlStr =
      sellSolAmount !== null
        ? (() => {
            const profit = sellSolAmount - trade.buy_sol_amount;
            const pnlPct = (profit / trade.buy_sol_amount) * 100;
            return ` — PnL: ${pnlPct >= 0 ? "+" : ""}${pnlPct.toFixed(2)}% (${profit >= 0 ? "+" : ""}${profit.toFixed(6)} SOL)`;
          })()
        : "";

    const newBalance = getSimulatedBalance();

    const event: SimSellEvent = {
      type: "sim-sell",
      address: trade.address,
      buyAt: trade.buy_at,
      sellAt: closed.sell_at!,
    };
    pumpEvents.emit("sim-sell", event);

    console.log(
      `[watch] SIM SELL: ${trade.address} — vendu ${trade.token_amount.toFixed(2)} tokens → ${sellSolAmount !== null ? sellSolAmount.toFixed(6) : "N/A"} SOL${pnlStr} — solde: ${newBalance.toFixed(4)} SOL`,
    );
  }
}

// Seuil de TX pour déclencher la validation
const TX_THRESHOLD = 25;

/**
 * Déclenche la validation et l'achat pour un token qui a atteint le seuil de TX.
 * Appelé depuis pump-subscription quand un token atteint 50 TX.
 * Émet un ValidationEvent avec toutes les étapes.
 */
export async function triggerTokenValidation(
  address: string,
  txCount: number,
): Promise<void> {
  const steps: ValidationStep[] = [];
  const now = new Date();
  let bondingCurve = "";

  // Vérifier qu'on n'a pas déjà un trade ouvert
  if (hasOpenSimulatedTrade(address)) {
    console.log(`[watch] SKIP: ${address} — trade déjà ouvert`);
    return;
  }

  // Obtenir la bonding curve pour l'event
  try {
    bondingCurve = await getBondingCurveAddress(address);
  } catch {
    bondingCurve = "unknown";
  }

  // Helper pour émettre l'event de validation
  const emitValidation = (
    result: "passed" | "failed",
    buyExecuted: boolean,
  ) => {
    const event: ValidationEvent = {
      type: "validation",
      address,
      timestamp: now.toISOString(),
      bondingCurve,
      steps,
      result,
      buyExecuted,
    };
    pumpEvents.emit("validation", event);
  };

  // Étape 1: TX Count (déjà validé par pump-subscription, on l'affiche juste)
  steps.push({
    name: "txcount",
    passed: txCount >= TX_THRESHOLD,
    details: `${txCount} TX/min (seuil: ${TX_THRESHOLD})`,
  });

  // Fetch unique: récupérer TOUTES les TX de la bonding curve
  const bcData = await fetchAllBondingCurveData(bondingCurve, address);
  if (!bcData) {
    steps.push({
      name: "trend3min",
      passed: false,
      details: "Erreur Helius API",
    });
    emitValidation("failed", false);
    return;
  }

  // Étape 2: Validation tendance 3 minutes + volume (données pré-fetchées)
  const trendResult = validatePattern3Min(address, now, bcData.transactions);
  steps.push({
    name: "trend3min",
    passed: trendResult.valid,
    details: trendResult.details,
  });

  if (!trendResult.valid) {
    console.log(`[watch] SKIP: ${address} — ${trendResult.reason}`);
    emitValidation("failed", false);
    return;
  }

  // Étape 3: Validation Holders (données pré-fetchées)
  const holderResult = validateTokenHoldersFromMap(bcData.holders, [
    bondingCurve,
  ]);
  steps.push({
    name: "holders",
    passed: holderResult.valid,
    details: holderResult.valid
      ? `${holderResult.stats.holderCount} holders, top1=${holderResult.stats.topHolderPct.toFixed(1)}%, top5=${holderResult.stats.top5HoldersPct.toFixed(1)}%`
      : holderResult.reason,
  });

  if (!holderResult.valid) {
    console.log(`[watch] SKIP: ${address} — ${holderResult.reason}`);
    emitValidation("failed", false);
    return;
  }

  // Étape 4: Vérification du solde
  const balance = getSimulatedBalance();
  const balanceValid = balance >= BUY_SOL_AMOUNT;
  steps.push({
    name: "balance",
    passed: balanceValid,
    details: balanceValid
      ? `${balance.toFixed(4)} SOL disponible`
      : `Insuffisant: ${balance.toFixed(4)} < ${BUY_SOL_AMOUNT} SOL`,
  });

  if (!balanceValid) {
    console.log(
      `[watch] SKIP: ${address} — solde insuffisant (${balance.toFixed(4)} SOL < ${BUY_SOL_AMOUNT} SOL)`,
    );
    emitValidation("failed", false);
    return;
  }

  // Délai avant la prochaine étape RPC
  await delay(RPC_DELAY_MS);

  // Étape 5: Obtention du prix
  const buyPrice = await getBondingCurvePrice(address, bondingCurve);
  const priceValid = buyPrice !== null && buyPrice > 0;
  steps.push({
    name: "price",
    passed: priceValid,
    details: priceValid
      ? `Prix: ${buyPrice!.toExponential(4)} SOL`
      : "Prix non disponible",
  });

  if (!priceValid) {
    console.log(`[watch] SKIP: ${address} — prix non disponible`);
    emitValidation("failed", false);
    return;
  }

  // Toutes les validations passées - ACHETER
  const tokenAmount = BUY_SOL_AMOUNT / buyPrice!;
  const trade = createSimulatedBuy(
    address,
    buyPrice!,
    BUY_SOL_AMOUNT,
    tokenAmount,
  );

  const simBuyEvent: SimBuyEvent = {
    type: "sim-buy",
    address,
    buyAt: trade.buy_at,
  };
  pumpEvents.emit("sim-buy", simBuyEvent);

  // Émettre l'event de validation avec succès
  emitValidation("passed", true);

  console.log(
    `[watch] SIM BUY: ${address} — ${BUY_SOL_AMOUNT} SOL → ${tokenAmount.toFixed(2)} tokens — prix: ${buyPrice!.toFixed(15)} SOL — solde: ${(balance - BUY_SOL_AMOUNT).toFixed(4)} SOL`,
  );
}

/**
 * Tick appelé toutes les secondes.
 * Détecte les changements de minute pour lancer l'analyse.
 */
function tick(): void {
  const now = new Date();
  const currentMinute = toMinuteKey(now);

  // Toujours vérifier les sells à fermer (basé sur le temps, pas la minute)
  closePendingSells().catch((err) =>
    console.error("[watch] Error in closePendingSells:", err),
  );

  // Quand la minute change, vérifier les patterns
  if (currentMinute !== lastCheckedMinute) {
    lastCheckedMinute = currentMinute;
    checkPatterns(now).catch((err) =>
      console.error("[watch] Error in checkPatterns:", err),
    );
  }
}

export function startWatchDetector(): void {
  console.log("[watch] Watch detector started");
  lastCheckedMinute = toMinuteKey(new Date());

  setInterval(tick, 1000);
}
