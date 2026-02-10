"use client";

import { getKeyPair } from "@/lib/indexedDb";
import {
  getAddressFromPublicKey,
  address as toAddress,
  createKeyPairSignerFromBytes,
  signTransactionMessageWithSigners,
  getSignatureFromTransaction,
} from "@solana/kit";
import { useEffect, useState, useRef } from "react";
import bs58 from "bs58";
import { rpc, rpcSubscriptions, sendAndConfirmTransaction } from "@/lib/solana";
import { buildBuyTransaction } from "@/lib/pumpfun";
import { usePumpFunWs } from "@/lib/hooks/usePumpFunWs";
import type { ValidationEvent } from "@/lib/types/pump-events";

type WatchedWallet = {
  address: string;
};

export default function Dashboard() {
  const [address, setAddress] = useState<string | null>(null);
  const [secretKeyBase58, setSecretKeyBase58] = useState<string | null>(null);
  const [balance, setBalance] = useState<string | null>(null);
  const [copiedPub, setCopiedPub] = useState(false);
  const [copiedSec, setCopiedSec] = useState(false);
  const [watchlist, setWatchlist] = useState<WatchedWallet[]>([]);
  const [watchInput, setWatchInput] = useState("");
  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());

  // Pump.fun state (from server-side WebSocket)
  const { simTrades: wsSimTrades, validationEvents, isConnected, disconnect, reconnect } =
    usePumpFunWs();

  // Subscription running state (server-side pump subscription)
  const [subscriptionRunning, setSubscriptionRunning] = useState(true);

  // Buy amount in SOL
  const [buyAmountSol, setBuyAmountSol] = useState<string>("0.001");

  // Simulated trades
  const [simulatedTrades, setSimulatedTrades] = useState<
    {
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
    }[]
  >([]);

  // Simulated wallet balance
  const [simulatedBalance, setSimulatedBalance] = useState<number>(1);

  useEffect(() => {
    const loadKeyPair = async () => {
      const keyPair = await getKeyPair();
      if (keyPair) {
        const addr = await getAddressFromPublicKey(keyPair.publicKey);
        setAddress(addr);

        const pkcs8 = await crypto.subtle.exportKey(
          "pkcs8",
          keyPair.privateKey,
        );
        const publicKeyBytes = new Uint8Array(
          await crypto.subtle.exportKey("raw", keyPair.publicKey),
        );
        const privateKeyBytes = new Uint8Array(pkcs8).slice(-32);

        const secretKeyBytes = new Uint8Array(64);
        secretKeyBytes.set(privateKeyBytes, 0);
        secretKeyBytes.set(publicKeyBytes, 32);

        const secretKeyBase58 = bs58.encode(secretKeyBytes);
        setSecretKeyBase58(secretKeyBase58);
      }
    };
    loadKeyPair();
  }, []);

  useEffect(() => {
    if (!address) return;

    const intervalId = setInterval(async () => {
      const balance = await rpc.getBalance(toAddress(address)).send();
      const sol = balance.value / BigInt(1e9);
      const remainder = balance.value % BigInt(1e9);
      const fractionalPart = remainder.toString().padStart(9, "0").slice(0, 6);
      setBalance(`${sol}.${fractionalPart}`);
    }, 60000);

    return () => clearInterval(intervalId);
  }, [address]);

  const copyPub = async () => {
    if (address) {
      await navigator.clipboard.writeText(address);
      setCopiedPub(true);
      setTimeout(() => setCopiedPub(false), 2000);
    }
  };

  const copySec = async () => {
    if (secretKeyBase58) {
      await navigator.clipboard.writeText(secretKeyBase58);
      setCopiedSec(true);
      setTimeout(() => setCopiedSec(false), 2000);
    }
  };

  const fetchSimulatedTrades = async () => {
    try {
      const response = await fetch("/api/simulated-trades?limit=20");
      if (response.ok) {
        const data = await response.json();
        console.log("[dashboard] Fetched trades:", data.trades?.length, "balance:", data.balance);
        setSimulatedTrades(data.trades || []);
        if (typeof data.balance === "number") {
          setSimulatedBalance(data.balance);
        }
      } else {
        console.error("[dashboard] Failed to fetch trades:", response.status);
      }
    } catch (err) {
      console.error("[dashboard] Error fetching trades:", err);
    }
  };

  // Fetch simulated trades on mount and every 10 seconds
  useEffect(() => {
    fetchSimulatedTrades();
    const interval = setInterval(fetchSimulatedTrades, 10000);
    return () => clearInterval(interval);
  }, []);

  // Refresh simulated trades when WS sim events arrive
  useEffect(() => {
    if (wsSimTrades.length > 0) {
      fetchSimulatedTrades();
    }
  }, [wsSimTrades]);

  // Refresh simulated trades when a validation with buyExecuted arrives
  useEffect(() => {
    const lastValidation = validationEvents[0];
    console.log("[dashboard] Validation event:", lastValidation?.address, "buyExecuted:", lastValidation?.buyExecuted);
    if (lastValidation?.buyExecuted) {
      console.log("[dashboard] Triggering trade refresh after buy");
      fetchSimulatedTrades();
    }
  }, [validationEvents]);

  const formatBalance = (lamportsValue: bigint): string => {
    const sol = lamportsValue / BigInt(1e9);
    const remainder = lamportsValue % BigInt(1e9);
    const fractionalPart = remainder.toString().padStart(9, "0").slice(0, 4);
    return `${sol}.${fractionalPart}`;
  };

  const addToWatchlist = async () => {
    if (!watchInput.trim()) return;
    const addr = watchInput.trim();

    if (watchlist.some((w) => w.address === addr)) {
      setWatchInput("");
      return;
    }

    try {
      const newWallet: WatchedWallet = {
        address: addr,
      };
      setWatchlist((prev) => [...prev, newWallet]);
      setWatchInput("");
    } catch (error) {
      console.error("Invalid address or fetch error:", error);
    }
  };

  const removeFromWatchlist = (addr: string) => {
    const controller = abortControllersRef.current.get(addr);
    if (controller) {
      controller.abort();
      abortControllersRef.current.delete(addr);
    }
    setWatchlist((prev) => prev.filter((w) => w.address !== addr));
  };

  // Cleanup subscriptions on unmount
  useEffect(() => {
    const controllers = abortControllersRef.current;
    return () => {
      controllers.forEach((controller) => controller.abort());
    };
  }, []);

  const testTx = async () => {
    const keyPair = await getKeyPair();
    if (!keyPair) {
      console.error("No keypair found in IndexedDB");
      return;
    }
    console.log("Tx Start");
    const pkcs8 = await crypto.subtle.exportKey("pkcs8", keyPair.privateKey);
    const publicKeyBytes = new Uint8Array(
      await crypto.subtle.exportKey("raw", keyPair.publicKey),
    );
    const privateKeyBytes = new Uint8Array(pkcs8).slice(-32);

    const secretKeyBytes = new Uint8Array(64);
    secretKeyBytes.set(privateKeyBytes, 0);
    secretKeyBytes.set(publicKeyBytes, 32);

    const signer = await createKeyPairSignerFromBytes(secretKeyBytes);
    const tokenAmount = BigInt(704_094_098_000);
    const maxSolLamports = BigInt(35_000_000);
    const { transaction } = await buildBuyTransaction({
      mint: toAddress("665sB4ZhesWfZAJyHEqX9VPnt5uAtGXLVcM4bACUpump"),
      tokenAmount,
      maxSolLamports,
      signer,
    });

    console.log("Transaction built, signing...");

    const signedTransaction =
      await signTransactionMessageWithSigners(transaction);
    const signature = getSignatureFromTransaction(signedTransaction);
    console.log("Transaction signed, signature:", signature);

    console.log("Sending transaction...");
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await sendAndConfirmTransaction(signedTransaction as any, {
        commitment: "confirmed",
      });
      console.log("Transaction confirmed!", signature);
      console.log(`https://solscan.io/tx/${signature}`);
    } catch (error) {
      console.error("Transaction failed:", error);
    }
  };

  const toggleSubscription = async () => {
    const newState = !subscriptionRunning;
    try {
      if (newState) {
        // Start: reconnect WS + restart server subscription
        reconnect();
        await fetch("/api/subscription", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "start" }),
        });
      } else {
        // Stop: disconnect WS + stop server subscription
        disconnect();
        await fetch("/api/subscription", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "stop" }),
        });
      }
      setSubscriptionRunning(newState);
    } catch (err) {
      console.error("[dashboard] Toggle subscription error:", err);
    }
  };

  // Helper to render step icon
  const renderStepIcon = (passed: boolean | undefined) => {
    if (passed === undefined) {
      return <span className="text-gray-500">-</span>;
    }
    return passed ? (
      <span className="text-green-400">✓</span>
    ) : (
      <span className="text-red-400">✗</span>
    );
  };

  // Helper to get step display name
  const getStepName = (name: string) => {
    const names: Record<string, string> = {
      txcount: "TX Count",
      trend3min: "Tendance 3min",
      holders: "Holders",
      balance: "Balance",
      price: "Prix",
    };
    return names[name] || name;
  };

  return (
    <div
      className="grid grid-cols-12 gap-4 py-4 px-8 h-screen"
      style={{
        gridTemplateRows: "auto 1fr",
      }}
    >
      {/* Validation Events - Large Card */}
      <div className="neon-box col-start-1 row-start-1 row-end-3 col-end-9 rounded-lg p-4 flex flex-col overflow-hidden">
        <div className="flex items-center justify-between mb-4">
          <h2 className="neon-text text-xl font-bold">Validation Events</h2>
          <div className="flex items-center gap-3">
            <span
              className={`w-2 h-2 rounded-full ${isConnected ? "bg-green-400" : "bg-red-400"}`}
            />
            <span className="text-xs text-cyan-400/70">
              {isConnected ? "Live" : "Disconnected"}
            </span>
            <button
              onClick={toggleSubscription}
              className={`text-xs px-3 py-1 rounded border transition-colors ${
                subscriptionRunning
                  ? "border-red-400/50 text-red-400 hover:bg-red-400/10"
                  : "border-green-400/50 text-green-400 hover:bg-green-400/10"
              }`}
            >
              {subscriptionRunning ? "Stop" : "Start"}
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto space-y-3">
          {validationEvents.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-center">
              <p className="text-cyan-400/50 text-sm">
                En attente de validations...
              </p>
              <p className="text-cyan-400/30 text-xs mt-2">
                Les tokens atteignant 50 TX/min seront validés ici
              </p>
            </div>
          ) : (
            validationEvents.map((event, index) => (
              <div
                key={`${event.address}-${event.timestamp}-${index}`}
                className={`rounded-lg border p-3 ${
                  event.result === "passed"
                    ? "border-green-400/30 bg-green-400/5"
                    : "border-red-400/30 bg-red-400/5"
                }`}
              >
                {/* Header */}
                <div className="flex items-center justify-between mb-2 pb-2 border-b border-cyan-400/10">
                  <div className="flex items-center gap-2">
                    <a
                      href={`https://pump.fun/${event.address}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-mono text-sm text-purple-400 hover:text-purple-300"
                    >
                      {event.address.slice(0, 6)}...{event.address.slice(-4)}
                    </a>
                    <span
                      className={`text-xs px-2 py-0.5 rounded ${
                        event.result === "passed"
                          ? "bg-green-400/20 text-green-400"
                          : "bg-red-400/20 text-red-400"
                      }`}
                    >
                      {event.result === "passed" ? "ACCEPTÉ" : "REJETÉ"}
                    </span>
                    {event.buyExecuted && (
                      <span className="text-xs px-2 py-0.5 rounded bg-cyan-400/20 text-cyan-400">
                        BUY
                      </span>
                    )}
                  </div>
                  <span className="text-xs text-cyan-400/50">
                    {new Date(event.timestamp).toLocaleTimeString()}
                  </span>
                </div>

                {/* Bonding Curve */}
                <div className="text-xs text-cyan-400/50 mb-2">
                  BC:{" "}
                  <span className="font-mono">
                    {event.bondingCurve.slice(0, 8)}...
                    {event.bondingCurve.slice(-4)}
                  </span>
                </div>

                {/* Steps Grid */}
                <div className="grid grid-cols-2 gap-2">
                  {event.steps.map((step) => (
                    <div
                      key={step.name}
                      className={`flex items-center gap-2 text-xs p-2 rounded ${
                        step.passed
                          ? "bg-green-400/10"
                          : "bg-red-400/10"
                      }`}
                    >
                      <span className="text-lg">
                        {renderStepIcon(step.passed)}
                      </span>
                      <div className="flex-1 min-w-0">
                        <div
                          className={`font-medium ${
                            step.passed ? "text-green-400" : "text-red-400"
                          }`}
                        >
                          {getStepName(step.name)}
                        </div>
                        {step.details && (
                          <div className="text-cyan-400/50 truncate text-[10px]">
                            {step.details}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                  {/* Show skipped steps */}
                  {["txcount", "trend3min", "holders", "balance", "price"]
                    .filter((name) => !event.steps.find((s) => s.name === name))
                    .map((name) => (
                      <div
                        key={name}
                        className="flex items-center gap-2 text-xs p-2 rounded bg-gray-400/5"
                      >
                        <span className="text-lg text-gray-500">-</span>
                        <div className="flex-1 min-w-0">
                          <div className="font-medium text-gray-500">
                            {getStepName(name)}
                          </div>
                          <div className="text-gray-500/50 text-[10px]">
                            (non vérifié)
                          </div>
                        </div>
                      </div>
                    ))}
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Wallet Card */}
      <div className="neon-box col-start-9 row-start-1 row-end-2 col-end-13 rounded-lg p-5">
        <h2 className="neon-text text-xl font-bold mb-5 text-center">Wallet</h2>
        {/* Balance */}
        <div className="neon-balance-card mb-5">
          <span className="text-cyan-400/70 text-sm">Balance</span>
          <div className="neon-text text-2xl font-mono font-bold">
            {balance || "0.000000"} <span className="text-lg">SOL</span>
          </div>
        </div>

        {/* Buy Amount */}
        <div className="mb-4">
          <label className="text-cyan-400/70 text-xs mb-1 block">
            Buy Amount (SOL)
          </label>
          <input
            type="number"
            value={buyAmountSol}
            onChange={(e) => setBuyAmountSol(e.target.value)}
            step="0.000000001"
            min="0"
            placeholder="0.001"
            className="neon-input w-full font-mono"
          />
        </div>

        {/* Public Key */}
        <div className="mb-3">
          <label className="text-cyan-400/70 text-xs mb-1 block">
            Public Key
          </label>
          <button
            onClick={copyPub}
            className="neon-copy-button neon-copy-cyan w-full"
          >
            <span className="truncate font-mono text-xs">
              {address
                ? `${address.slice(0, 8)}...${address.slice(-8)}`
                : "Loading..."}
            </span>
            <span className="neon-copy-icon">{copiedPub ? "✓" : "⧉"}</span>
          </button>
        </div>

        {/* Secret Key */}
        <div>
          <label className="text-pink-400/70 text-xs mb-1 block">
            Secret Key
          </label>
          <button
            onClick={copySec}
            className="neon-copy-button neon-copy-pink w-full"
          >
            <span className="truncate font-mono text-xs">
              {secretKeyBase58
                ? `${secretKeyBase58.slice(0, 8)}...${secretKeyBase58.slice(-8)}`
                : "Loading..."}
            </span>
            <span className="neon-copy-icon">{copiedSec ? "✓" : "⧉"}</span>
          </button>
        </div>
        <button
          onClick={testTx}
          className="neon-copy-button neon-copy-pink w-full mt-2"
        >
          <span className="truncate font-mono text-xs">TEST TX</span>
        </button>
      </div>

      {/* Simulated Trades + Watchlist Card */}
      <div className="neon-box col-start-9 row-start-2 row-end-3 col-end-13 rounded-lg p-4 flex flex-col overflow-hidden min-h-0">
        {/* Simulated Trades */}
        <h2 className="neon-text text-lg font-bold mb-2 text-center">
          Simulated Trades
        </h2>
        {/* Simulated Wallet Balance */}
        <div className="flex justify-center items-center gap-2 mb-3 px-3 py-2 rounded bg-black/40 border border-cyan-400/20">
          <span className="text-cyan-400/70 text-sm">Solde virtuel:</span>
          <span
            className={`font-mono font-bold text-lg ${simulatedBalance >= 1 ? "text-green-400" : "text-red-400"}`}
          >
            {simulatedBalance.toFixed(4)} SOL
          </span>
          <span
            className={`text-xs font-mono ${simulatedBalance >= 1 ? "text-green-400/60" : "text-red-400/60"}`}
          >
            ({simulatedBalance >= 1 ? "+" : ""}
            {((simulatedBalance - 1) * 100).toFixed(2)}%)
          </span>
        </div>
        <div className="flex-1 overflow-y-auto space-y-1">
          {simulatedTrades.length === 0 ? (
            <p className="text-cyan-400/50 text-xs text-center">
              No simulated trades yet
            </p>
          ) : (
            simulatedTrades.map((trade) => {
              const pnl =
                trade.sell_sol_amount !== null
                  ? ((trade.sell_sol_amount - trade.buy_sol_amount) /
                      trade.buy_sol_amount) *
                    100
                  : null;
              return (
                <div
                  key={trade.id}
                  className="flex flex-col text-xs px-2 py-1 rounded bg-black/30 border border-cyan-400/10 gap-1"
                >
                  <div className="flex items-center justify-between">
                    <a
                      href={`https://pump.fun/${trade.address}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-mono text-cyan-400 hover:underline"
                    >
                      {trade.address.slice(0, 6)}…{trade.address.slice(-4)}
                    </a>
                    <div className="flex items-center gap-2">
                      <span className="text-green-400 font-mono">
                        B {trade.buy_at.slice(11, 19)}
                      </span>
                      {trade.sell_at ? (
                        <span className="text-red-400 font-mono">
                          S {trade.sell_at.slice(11, 19)}
                        </span>
                      ) : (
                        <span className="text-yellow-400 animate-pulse font-mono">
                          open…
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="text-purple-400 font-mono">
                      {trade.buy_sol_amount.toFixed(2)} SOL →{" "}
                      {trade.token_amount.toFixed(0)} tokens
                    </span>
                    {trade.sell_sol_amount !== null ? (
                      <span
                        className={`font-mono font-bold ${pnl !== null && pnl >= 0 ? "text-green-400" : "text-red-400"}`}
                      >
                        {trade.sell_sol_amount.toFixed(4)} SOL (
                        {pnl !== null && pnl >= 0 ? "+" : ""}
                        {pnl?.toFixed(2)}%)
                      </span>
                    ) : (
                      <span className="text-cyan-400/50 font-mono">
                        en cours...
                      </span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
