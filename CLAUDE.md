# SolanaKit

## Project Overview
A Solana wallet web application built with Next.js and the Solana Kit SDK.
Monitors PumpFun token launches in real-time and executes simulated trades based on a multi-step validation pipeline.

## Tech Stack
- **Runtime / Package Manager**: Bun
- **Framework**: Next.js (App Router)
- **Styling**: Tailwind CSS with custom neon theme
- **Blockchain**: Solana via `@solana/kit`
- **Database**: SQLite via `better-sqlite3` (file: `data/solanakit.db`)
- **Key Storage**: IndexedDB (browser-based)
- **RPC Provider**: Helius (2 API keys, token bucket rate limiting)
- **Transaction Data**: Helius Enhanced Transactions API (`/v0/addresses/{addr}/transactions`)

## Project Structure
```
web-app/
├── app/
│   ├── dashboard/page.tsx       # Main wallet dashboard (validation events, sim trades)
│   ├── globals.css              # Global styles + neon theme
│   └── layout.tsx
├── lib/
│   ├── solana.ts                # RPC pool (token bucket), Helius API keys, WS client
│   ├── helius-api.ts            # Helius Enhanced Transactions API (fetch pages, holders)
│   ├── pump-subscription.ts     # WebSocket subscription to PumpFun logs
│   ├── watch-detector.ts        # Validation pipeline + simulated trades
│   ├── token-holders.ts         # Holder analysis via Helius tokenTransfers
│   ├── db.ts                    # SQLite DB (token volumes, sim trades, creators)
│   ├── pumpfun.ts               # PumpFun instruction builders
│   ├── indexedDb.ts             # KeyPair storage (browser)
│   ├── hooks/
│   │   └── usePumpFunWs.ts      # React hook: WS client with auto-reconnect
│   └── types/
│       └── pump-events.ts       # Event types (create, trade, validation, sim-buy/sell)
```

## Token Validation Flow

### Overview
When a PumpFun token hits the TX threshold, a multi-step validation pipeline runs before executing a simulated buy. Each step must pass before the next runs.

### Step 1: TX Count (`pump-subscription.ts`)
- WebSocket subscribes to PumpFun program logs (logsNotifications)
- Extracts mint from `Program data:` logs (base64 decode, offset 8-40)
- Increments per-token TX counter in SQLite (`incrementTokenTxCount`)
- When count reaches `TX_THRESHOLD` (25 TX/min) -> triggers validation

### Data Fetch (single call): `helius-api.ts` -> `fetchAllBondingCurveData()`
- Fetches ALL bonding curve transactions in **one paginated pass**
- Extracts simultaneously:
  - `transactions[]` with `accountData.nativeBalanceChange` (for trend)
  - `holders` Map<wallet, tokenAmount> from `tokenTransfers` (for holder %)
- This avoids duplicate API calls between Step 2 and Step 3

### Step 2: Trend 3min + Volume (`watch-detector.ts` -> `validatePattern3Min()`)
- Filters pre-fetched transactions by 3-minute window
- Uses `nativeBalanceChange` to detect buy/sell:
  - `> 0` on bonding curve = BUY (SOL flows in)
  - `< 0` on bonding curve = SELL (SOL flows out)
- Groups by minute (UTC), for each of the 3 minutes checks:
  1. `buySol > sellSol` (trend positif)
  2. `buySol + sellSol >= MIN_MINUTE_VOLUME_SOL` (volume suffisant)
- `MIN_MINUTE_VOLUME_SOL`: 1500 SOL (configurable dans `watch-detector.ts`)
- Volume = somme absolue de toutes les transactions (buys + sells) en SOL par minute
- **FAIL** if any minute has more sells than buys OR volume below threshold

### Step 3: Holders (`watch-detector.ts` -> `validateTokenHoldersFromMap()`)
- Uses pre-fetched holder map (from same `fetchAllBondingCurveData` call)
- Validation parameters (`HOLDER_VALIDATION` in `watch-detector.ts`):
  - `MIN_HOLDER_COUNT`: 40 (minimum unique holders)
  - `MAX_SINGLE_WALLET_PCT`: 4% (no single wallet > 4% of supply)
  - `MAX_TOP5_WALLETS_PCT`: 16% (top 5 combined < 16%)
- **FAIL** if holder distribution is too concentrated

### Step 4: Balance (local)
- Checks simulated SOL balance >= `BUY_SOL_AMOUNT` (0.2 SOL)
- No RPC call, reads from SQLite

### Step 5: Price (`watch-detector.ts`)
- Reads bonding curve account via RPC (`getAccountInfo`)
- Decodes: discriminator(8) | virtualTokenReserves(u64) | virtualSolReserves(u64)
- Calculates price: `virtualSolReserves / virtualTokenReserves / 1000`
- **FAIL** if price is null or 0

### Trade Execution
- All 5 steps pass -> **SIM BUY**: `BUY_SOL_AMOUNT / price = tokenAmount`
- After `SELL_DELAY_MS` (60s) -> **SIM SELL**: reads current price, calculates PnL
- Events emitted via `pumpEvents` EventEmitter -> WS server -> dashboard

### Optimization: Bonding Curve Derivation
- PDA derived once per validation in `triggerTokenValidation`
- Passed to all sub-functions to avoid re-deriving 4x
- PDA seeds: `["bonding-curve", mintAddress]` with PumpFun program

## RPC Architecture

### Pool (lib/solana.ts)
- Token bucket algorithm per endpoint
- `getNextRpc()`: selects endpoint with most available tokens
- Waits 50ms if all tokens exhausted

### Helius Enhanced API (lib/helius-api.ts)
- Separate from RPC pool (REST API, own rate limits)
- 2 API keys with round-robin rotation (`getNextHeliusApiKey`)
- Auto-retry on 429 with key rotation
- Used for: trend validation, holder analysis

### WebSocket
- `PRIMARY_RPC_URL` used for `logsNotifications` subscription
- Reconnection: infinite retry loop with 5s delay (`pump-subscription.ts`)
- Client reconnection: exponential backoff 3s -> 30s max (`usePumpFunWs.ts`)

## Key Patterns

### Solana Client (lib/solana.ts)
Uses a singleton pattern with `global` to prevent recreation during Next.js hot reload:
```ts
const globalForSolana = global as unknown as { client?: SolanaClient };

export function getClient(): SolanaClient {
  if (!globalForSolana.client) {
    // Create client once
  }
  return globalForSolana.client;
}
```

### RPC Configuration
- Mainnet: Helius RPC (2 keys, 7+10 = 17 rps total)
- WebSocket: Helius WSS (primary key)

## Styling
The app uses a **neon/cyberpunk** theme with cyan glows:
- `.neon-box` - Container with glowing border
- `.neon-text` - Text with glow effect
- `.neon-button` - Interactive buttons with hover effects

## Commands
```bash
cd web-app
bun run dev    # Start development server
bun run build  # Build for production
bun install    # Install dependencies
```
