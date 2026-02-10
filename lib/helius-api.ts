import { getNextHeliusApiKey } from "./solana";

const HELIUS_API_BASE = "https://api-mainnet.helius-rpc.com/v0/addresses";
const DELAY_MS = 50;

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── Types Helius Enhanced Transactions API ──

type HeliusAccountData = {
  account: string;
  nativeBalanceChange: number; // lamports
};

type HeliusTokenTransfer = {
  fromUserAccount: string;
  toUserAccount: string;
  mint: string;
  tokenAmount: number;
};

type HeliusTransaction = {
  signature: string;
  timestamp: number;
  accountData: HeliusAccountData[];
  tokenTransfers: HeliusTokenTransfer[];
};

// ── Résultat du fetch unique ──

export type BondingCurveTransaction = {
  signature: string;
  timestamp: number;
  balanceChange: number; // nativeBalanceChange de la bonding curve (lamports)
};

export type BondingCurveData = {
  transactions: BondingCurveTransaction[];
  holders: Map<string, number>; // wallet → token amount (après nettoyage)
  totalTx: number;
};

/**
 * Fetch une page de l'API Enhanced Transactions de Helius.
 * Gère le retry 429 automatiquement avec rotation de clé.
 */
async function heliusFetchPage(
  address: string,
  before?: string,
): Promise<HeliusTransaction[] | null> {
  const apiKey = getNextHeliusApiKey();
  let url = `${HELIUS_API_BASE}/${address}/transactions?api-key=${apiKey}&limit=100`;
  if (before) url += `&before=${before}`;

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url);
      if (response.ok) return await response.json();

      if (response.status === 429) {
        console.warn(`[helius-api] 429 rate limited, retry ${attempt + 1}/3`);
        await delay(1000 * (attempt + 1));
        const retryKey = getNextHeliusApiKey();
        url = url.replace(/api-key=[^&]+/, `api-key=${retryKey}`);
        continue;
      }

      console.error(`[helius-api] HTTP ${response.status} for ${address}`);
      return null;
    } catch (error) {
      console.error(`[helius-api] Fetch error:`, String(error).slice(0, 100));
      if (attempt < 2) await delay(1000 * (attempt + 1));
    }
  }
  return null;
}

/**
 * Fetch TOUTES les transactions d'une bonding curve en un seul parcours.
 * Extrait simultanément :
 * - balanceChange par TX (accountData.nativeBalanceChange) → pour trend 3min
 * - holders (tokenTransfers) → pour validation % supply
 */
export async function fetchAllBondingCurveData(
  bondingCurve: string,
  mint: string,
): Promise<BondingCurveData | null> {
  const transactions: BondingCurveTransaction[] = [];
  const holders = new Map<string, number>();
  let beforeSignature: string | undefined = undefined;
  let totalTx = 0;

  while (true) {
    await delay(DELAY_MS);

    const page = await heliusFetchPage(bondingCurve, beforeSignature);
    if (!page || page.length === 0) break;

    for (const tx of page) {
      // 1. Balance change (pour trend)
      const accountEntry = tx.accountData?.find(
        (a) => a.account === bondingCurve,
      );
      const balanceChange = accountEntry?.nativeBalanceChange ?? 0;

      transactions.push({
        signature: tx.signature,
        timestamp: tx.timestamp,
        balanceChange,
      });

      // 2. Token transfers (pour holders)
      for (const transfer of tx.tokenTransfers || []) {
        if (transfer.mint !== mint) continue;

        // Buy: bonding curve → user
        if (transfer.fromUserAccount === bondingCurve && transfer.toUserAccount) {
          const current = holders.get(transfer.toUserAccount) ?? 0;
          holders.set(transfer.toUserAccount, current + transfer.tokenAmount);
        }

        // Sell: user → bonding curve
        if (transfer.toUserAccount === bondingCurve && transfer.fromUserAccount) {
          const current = holders.get(transfer.fromUserAccount) ?? 0;
          holders.set(transfer.fromUserAccount, current - transfer.tokenAmount);
        }
      }

      totalTx++;
    }

    if (page.length < 100) break;
    beforeSignature = page[page.length - 1].signature;
  }

  // Nettoyer les holders avec balance <= 0
  for (const [addr, amount] of holders) {
    if (amount <= 0) holders.delete(addr);
  }

  console.log(
    `[helius-api] ${bondingCurve.slice(0, 12)}... — ${totalTx} TX total, ${holders.size} holders`,
  );

  return { transactions, holders, totalTx };
}
