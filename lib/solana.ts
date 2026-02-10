import {
  createSolanaRpc,
  createSolanaRpcSubscriptions,
  sendAndConfirmTransactionFactory,
  airdropFactory,
} from "@solana/kit";
// ── RPC Endpoints ──
// Chaque endpoint a sa propre limite de requêtes par seconde (rps).
// Pour ajouter un nouveau provider : ajouter une entrée dans RPC_ENDPOINTS.
export const HELIUS_KEY = "f20ea5ab-2ac2-4aab-b718-e4c89ea68877";
const HELIUS_KEY_2 = "ed08ec6f-1152-4ae1-8745-fe575ec5cd9b";

// Toutes les clés Helius pour l'API Enhanced Transactions (rotation)
export const HELIUS_API_KEYS: string[] = [HELIUS_KEY, HELIUS_KEY_2];
let _heliusKeyIdx = 0;

/** Retourne la prochaine clé Helius API (round-robin). */
export function getNextHeliusApiKey(): string {
  const key = HELIUS_API_KEYS[_heliusKeyIdx % HELIUS_API_KEYS.length];
  _heliusKeyIdx++;
  return key;
}

// URL principale — utilisée pour le client (sendAndConfirm, airdrop, WS)
const PRIMARY_RPC_URL = `https://mainnet.helius-rpc.com/?api-key=${HELIUS_KEY}`;
const WS_URL = `wss://mainnet.helius-rpc.com/?api-key=${HELIUS_KEY}`;

// Pool d'endpoints pour les requêtes getTransaction (chacun avec sa limite req/s)
type RpcEndpointConfig = { url: string; rps: number };

const RPC_ENDPOINTS: RpcEndpointConfig[] = [
  // PRIMARY_RPC_URL (Helius) réservé au WebSocket + client principal
  { url: PRIMARY_RPC_URL, rps: 7 },
  {
    url: `https://mainnet.helius-rpc.com/?api-key=${HELIUS_KEY_2}`,
    rps: 10,
  },
];

// ── RPC Pool avec token bucket par endpoint ──

type SolanaRpc = ReturnType<typeof createSolanaRpc>;

type RpcNode = {
  rpc: SolanaRpc;
  rps: number;
  tokens: number;
  lastRefill: number;
};

const globalForSolana = global as unknown as {
  client?: {
    rpc: SolanaRpc;
    rpcSubscriptions: ReturnType<typeof createSolanaRpcSubscriptions>;
    sendAndConfirmTransaction: ReturnType<
      typeof sendAndConfirmTransactionFactory
    >;
    airdrop: ReturnType<typeof airdropFactory>;
  };
  rpcPool?: RpcNode[];
};

function ensurePool(): RpcNode[] {
  if (!globalForSolana.rpcPool) {
    globalForSolana.rpcPool = RPC_ENDPOINTS.map((ep) => ({
      rpc: createSolanaRpc(ep.url),
      rps: ep.rps,
      tokens: ep.rps,
      lastRefill: Date.now(),
    }));
    console.log(
      `[solana] RPC pool: ${globalForSolana.rpcPool.length} endpoint(s), total ${globalForSolana.rpcPool.reduce((s, n) => s + n.rps, 0)} req/s`,
    );
  }
  return globalForSolana.rpcPool;
}

function refillTokens(node: RpcNode): void {
  const now = Date.now();
  const elapsed = (now - node.lastRefill) / 1000; // secondes
  if (elapsed > 0) {
    node.tokens = Math.min(node.rps, node.tokens + elapsed * node.rps);
    node.lastRefill = now;
  }
}

/**
 * Retourne le prochain RPC disponible du pool (token bucket).
 * Attend si tous les endpoints sont à court de tokens.
 */
export async function getNextRpc(): Promise<SolanaRpc> {
  const pool = ensurePool();

  while (true) {
    // Refill tous les nodes
    for (const node of pool) {
      refillTokens(node);
    }

    // Trouver le node avec le plus de tokens
    let best: RpcNode | null = null;
    for (const node of pool) {
      if (node.tokens >= 1 && (!best || node.tokens > best.tokens)) {
        best = node;
      }
    }

    if (best) {
      best.tokens -= 1;
      return best.rpc;
    }

    // Aucun token dispo — attendre un peu
    await new Promise((r) => setTimeout(r, 50));
  }
}

export function getRpcPoolSize(): number {
  return ensurePool().length;
}

export function getTotalRps(): number {
  return ensurePool().reduce((s, n) => s + n.rps, 0);
}

// ── Client principal (premier endpoint) ──

export function getClient() {
  if (!globalForSolana.client) {
    ensurePool();
    const rpc = createSolanaRpc(PRIMARY_RPC_URL);
    const rpcSubscriptions = createSolanaRpcSubscriptions(WS_URL);

    globalForSolana.client = {
      rpc,
      rpcSubscriptions,
      sendAndConfirmTransaction: sendAndConfirmTransactionFactory({
        rpc,
        rpcSubscriptions,
      }),
      airdrop: airdropFactory({ rpc, rpcSubscriptions }),
    };
  }
  return globalForSolana.client;
}

// Exports directs pour compatibilité avec le code existant
export const { rpc, rpcSubscriptions, sendAndConfirmTransaction, airdrop } =
  getClient();
