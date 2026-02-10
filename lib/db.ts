import Database from "better-sqlite3";
import path from "path";

const dbPath = path.join(process.cwd(), "data", "solanakit.db");

// Singleton pattern for database connection
const globalForDb = global as unknown as { db?: Database.Database };

function getDb(): Database.Database {
  if (!globalForDb.db) {
    // Ensure data directory exists
    const fs = require("fs");
    const dataDir = path.dirname(dbPath);
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }

    globalForDb.db = new Database(dbPath);

    // Create tables if they don't exist
    globalForDb.db.exec(`
      CREATE TABLE IF NOT EXISTS creators (
        creator TEXT PRIMARY KEY,
        token_count INTEGER DEFAULT 1
      )
    `);

    globalForDb.db.exec(`
      CREATE TABLE IF NOT EXISTS token_volume_1m (
        address TEXT NOT NULL,
        minute_key TEXT NOT NULL,
        sol REAL NOT NULL DEFAULT 0,
        token REAL NOT NULL DEFAULT 0,
        tx_count_buy INTEGER NOT NULL DEFAULT 0,
        tx_count_sell INTEGER NOT NULL DEFAULT 0,
        total_tx_buy_sol REAL NOT NULL DEFAULT 0,
        total_tx_sell_sol REAL NOT NULL DEFAULT 0,
        is_watch INTEGER NOT NULL DEFAULT 0,
        timestamp TEXT NOT NULL,
        first_tx TEXT NOT NULL,
        PRIMARY KEY (address, minute_key)
      )
    `);

    globalForDb.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_token_volume_minute
      ON token_volume_1m (minute_key DESC)
    `);

    globalForDb.db.exec(`
      CREATE TABLE IF NOT EXISTS simulated_trades (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        address TEXT NOT NULL,
        buy_at TEXT NOT NULL,
        sell_at TEXT,
        buy_price REAL,
        sell_price REAL,
        buy_sol_amount REAL NOT NULL DEFAULT 0,
        token_amount REAL NOT NULL DEFAULT 0,
        sell_sol_amount REAL,
        status TEXT NOT NULL DEFAULT 'open',
        created_at TEXT NOT NULL
      )
    `);

    // Nouvelle table pour compter les TX par token/minute (optimisation)
    globalForDb.db.exec(`
      CREATE TABLE IF NOT EXISTS token_tx_count_1m (
        address TEXT NOT NULL,
        minute_key TEXT NOT NULL,
        tx_count INTEGER NOT NULL DEFAULT 0,
        triggered INTEGER NOT NULL DEFAULT 0,
        first_tx TEXT NOT NULL,
        last_tx TEXT NOT NULL,
        PRIMARY KEY (address, minute_key)
      )
    `);

    globalForDb.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_token_tx_count_minute
      ON token_tx_count_1m (minute_key DESC)
    `);
  }
  return globalForDb.db;
}

export const db = getDb();

/**
 * Track a token creator - inserts new creator or increments count
 * @returns The current token count for this creator
 */
export function trackCreator(creator: string): number {
  const stmt = db.prepare(`
    INSERT INTO creators (creator, token_count)
    VALUES (?, 1)
    ON CONFLICT(creator) DO UPDATE SET token_count = token_count + 1
    RETURNING token_count
  `);

  const result = stmt.get(creator) as { token_count: number } | undefined;
  return result?.token_count ?? 1;
}

/**
 * Get the token count for a specific creator
 */
export function getCreatorCount(creator: string): number {
  const stmt = db.prepare("SELECT token_count FROM creators WHERE creator = ?");
  const result = stmt.get(creator) as { token_count: number } | undefined;
  return result?.token_count ?? 0;
}

/**
 * Get all creators with their token counts
 */
export function getAllCreators(): { creator: string; token_count: number }[] {
  const stmt = db.prepare(
    "SELECT creator, token_count FROM creators ORDER BY token_count DESC",
  );
  return stmt.all() as { creator: string; token_count: number }[];
}

/**
 * Delete a creator from the database
 */
export function deleteCreator(creator: string): boolean {
  const stmt = db.prepare("DELETE FROM creators WHERE creator = ?");
  const result = stmt.run(creator);
  return result.changes > 0;
}

// --- Token Volume 1m ---

export function toMinuteKey(date: Date): string {
  const y = date.getFullYear();
  const mo = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  const h = String(date.getHours()).padStart(2, "0");
  const mi = String(date.getMinutes()).padStart(2, "0");
  return `${y}-${mo}-${d} ${h}:${mi}`;
}

/**
 * Upsert a transaction into the 1-minute volume bucket.
 * first_tx = timestamp de la première tx de cette minute (ON CONFLICT ne la met pas à jour).
 */
export function upsertTokenVolume(params: {
  address: string;
  solAmount: number;
  tokenAmount: number;
  isBuy: boolean;
  timestamp: Date;
}): void {
  const minuteKey = toMinuteKey(params.timestamp);
  const timestampStr = params.timestamp.toISOString();

  const stmt = db.prepare(`
    INSERT INTO token_volume_1m (
      address, minute_key, sol, token,
      tx_count_buy, tx_count_sell,
      total_tx_buy_sol, total_tx_sell_sol,
      is_watch, timestamp, first_tx
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(address, minute_key) DO UPDATE SET
      sol = sol + excluded.sol,
      token = token + excluded.token,
      tx_count_buy = tx_count_buy + excluded.tx_count_buy,
      tx_count_sell = tx_count_sell + excluded.tx_count_sell,
      total_tx_buy_sol = total_tx_buy_sol + excluded.total_tx_buy_sol,
      total_tx_sell_sol = total_tx_sell_sol + excluded.total_tx_sell_sol,
      is_watch = CASE
        WHEN (total_tx_buy_sol + excluded.total_tx_buy_sol) > (total_tx_sell_sol + excluded.total_tx_sell_sol) THEN 1
        ELSE 0
      END
  `);

  stmt.run(
    params.address,
    minuteKey,
    params.solAmount,
    params.tokenAmount,
    params.isBuy ? 1 : 0,
    params.isBuy ? 0 : 1,
    params.isBuy ? params.solAmount : 0,
    params.isBuy ? 0 : params.solAmount,
    params.isBuy ? 1 : 0, // is_watch initial
    timestampStr,
    timestampStr, // first_tx = blockTime de cette tx ; le ON CONFLICT ne l'écrase pas
  );
}

/**
 * Get token volumes for a specific address or recent entries
 */
export function getTokenVolumes(params?: {
  address?: string;
  limit?: number;
}): {
  address: string;
  minute_key: string;
  sol: number;
  token: number;
  tx_count_buy: number;
  tx_count_sell: number;
  total_tx_buy_sol: number;
  total_tx_sell_sol: number;
  timestamp: string;
  first_tx: string;
}[] {
  const limit = params?.limit ?? 50;

  if (params?.address) {
    const stmt = db.prepare(
      "SELECT * FROM token_volume_1m WHERE address = ? ORDER BY minute_key DESC LIMIT ?",
    );
    return stmt.all(params.address, limit) as {
      address: string;
      minute_key: string;
      sol: number;
      token: number;
      tx_count_buy: number;
      tx_count_sell: number;
      total_tx_buy_sol: number;
      total_tx_sell_sol: number;
      timestamp: string;
      first_tx: string;
    }[];
  }

  const stmt = db.prepare(
    "SELECT * FROM token_volume_1m ORDER BY minute_key DESC LIMIT ?",
  );
  return stmt.all(limit) as {
    address: string;
    minute_key: string;
    sol: number;
    token: number;
    tx_count_buy: number;
    tx_count_sell: number;
    total_tx_buy_sol: number;
    total_tx_sell_sol: number;
    timestamp: string;
    first_tx: string;
  }[];
}

/**
 * Get top tokens by total SOL volume (aggregated across all minutes)
 */
export function getTopTokensByVolume(limit: number = 20): {
  address: string;
  total_sol: number;
  total_token: number;
  total_buys: number;
  total_sells: number;
  buy_sol: number;
  sell_sol: number;
  first_tx: string;
  latest_minute: string;
}[] {
  const stmt = db.prepare(`
    SELECT
      address,
      SUM(sol) as total_sol,
      SUM(token) as total_token,
      SUM(tx_count_buy) as total_buys,
      SUM(tx_count_sell) as total_sells,
      SUM(total_tx_buy_sol) as buy_sol,
      SUM(total_tx_sell_sol) as sell_sol,
      MIN(first_tx) as first_tx,
      MAX(minute_key) as latest_minute
    FROM token_volume_1m
    GROUP BY address
    ORDER BY total_sol DESC
    LIMIT ?
  `);
  return stmt.all(limit) as {
    address: string;
    total_sol: number;
    total_token: number;
    total_buys: number;
    total_sells: number;
    buy_sol: number;
    sell_sol: number;
    first_tx: string;
    latest_minute: string;
  }[];
}

// --- Simulated Trades ---

export type SimulatedTrade = {
  id: number;
  address: string;
  buy_at: string;
  sell_at: string | null;
  buy_price: number | null;
  sell_price: number | null;
  buy_sol_amount: number;
  token_amount: number;
  sell_sol_amount: number | null;
  status: string;
  created_at: string;
};

export function createSimulatedBuy(
  address: string,
  buyPrice: number | null,
  buySolAmount: number,
  tokenAmount: number,
): SimulatedTrade {
  const now = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT INTO simulated_trades (address, buy_at, buy_price, buy_sol_amount, token_amount, status, created_at)
    VALUES (?, ?, ?, ?, ?, 'open', ?)
    RETURNING *
  `);
  return stmt.get(address, now, buyPrice, buySolAmount, tokenAmount, now) as SimulatedTrade;
}

export function hasOpenSimulatedTrade(address: string): boolean {
  const stmt = db.prepare(
    "SELECT 1 FROM simulated_trades WHERE address = ? AND status = 'open' LIMIT 1",
  );
  return !!stmt.get(address);
}

export function closeSimulatedTrade(
  id: number,
  sellPrice: number | null,
  sellSolAmount: number | null,
): SimulatedTrade | null {
  const now = new Date().toISOString();
  const stmt = db.prepare(`
    UPDATE simulated_trades
    SET sell_at = ?, sell_price = ?, sell_sol_amount = ?, status = 'closed'
    WHERE id = ? AND status = 'open'
    RETURNING *
  `);
  return (stmt.get(now, sellPrice, sellSolAmount, id) as SimulatedTrade) || null;
}

export function getOpenSimulatedTrades(): SimulatedTrade[] {
  const stmt = db.prepare(
    "SELECT * FROM simulated_trades WHERE status = 'open' ORDER BY buy_at ASC",
  );
  return stmt.all() as SimulatedTrade[];
}

/**
 * Calcule le solde virtuel du portefeuille simulé.
 * Formule: 1 SOL - sum(buy_sol_amount de tous les trades) + sum(sell_sol_amount des trades fermés)
 */
export function getSimulatedBalance(): number {
  const row = db
    .prepare(
      `SELECT
        COALESCE(SUM(buy_sol_amount), 0) as total_invested,
        COALESCE(SUM(CASE WHEN status = 'closed' THEN sell_sol_amount ELSE 0 END), 0) as total_returned
      FROM simulated_trades`,
    )
    .get() as { total_invested: number; total_returned: number };

  return 1 + row.total_returned - row.total_invested;
}

export function getRecentSimulatedTrades(limit: number = 20): SimulatedTrade[] {
  const stmt = db.prepare(
    "SELECT * FROM simulated_trades ORDER BY created_at DESC LIMIT ?",
  );
  return stmt.all(limit) as SimulatedTrade[];
}

/**
 * Find tokens with is_watch=1 for all 3 given consecutive minute keys.
 */
export function findWatchPatternTokens(
  minuteKeys: [string, string, string],
): string[] {
  const stmt = db.prepare(`
    SELECT address FROM token_volume_1m
    WHERE minute_key IN (?, ?, ?) AND is_watch = 1
    GROUP BY address
    HAVING COUNT(*) = 3
  `);
  const rows = stmt.all(...minuteKeys) as { address: string }[];
  return rows.map((r) => r.address);
}

// --- Token TX Count (optimisation) ---

/**
 * Incrémente le compteur de TX pour un token/minute.
 * Retourne le nouveau count.
 */
export function incrementTokenTxCount(address: string, timestamp: Date): number {
  const minuteKey = toMinuteKey(timestamp);
  const isoTime = timestamp.toISOString();

  // Upsert: si existe → increment tx_count + update last_tx
  // sinon → insert avec tx_count=1
  db.prepare(`
    INSERT INTO token_tx_count_1m (address, minute_key, tx_count, triggered, first_tx, last_tx)
    VALUES (?, ?, 1, 0, ?, ?)
    ON CONFLICT(address, minute_key) DO UPDATE SET
      tx_count = tx_count + 1,
      last_tx = excluded.last_tx
  `).run(address, minuteKey, isoTime, isoTime);

  // Retourne le count actuel
  const row = db.prepare(`
    SELECT tx_count FROM token_tx_count_1m
    WHERE address = ? AND minute_key = ?
  `).get(address, minuteKey) as { tx_count: number } | undefined;

  return row?.tx_count || 0;
}

/**
 * Marque un token comme triggered pour éviter les re-triggers dans la même minute.
 */
export function markTokenTriggered(address: string, minuteKey: string): void {
  db.prepare(`
    UPDATE token_tx_count_1m
    SET triggered = 1
    WHERE address = ? AND minute_key = ?
  `).run(address, minuteKey);
}

/**
 * Vérifie si un token a déjà été triggered cette minute.
 */
export function hasBeenTriggeredThisMinute(address: string, minuteKey: string): boolean {
  const row = db.prepare(`
    SELECT triggered FROM token_tx_count_1m
    WHERE address = ? AND minute_key = ?
  `).get(address, minuteKey) as { triggered: number } | undefined;
  return row?.triggered === 1;
}

/**
 * Nettoie les anciennes données de token_tx_count_1m (plus de 24h).
 */
export function cleanupOldTxCounts(): number {
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const result = db.prepare(`
    DELETE FROM token_tx_count_1m
    WHERE minute_key < ?
  `).run(toMinuteKey(cutoff));
  return result.changes;
}
