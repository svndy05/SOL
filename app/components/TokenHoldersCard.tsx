"use client";

import { useState } from "react";
import BubbleChart from "./BubbleChart";

type Holder = {
  owner: string;
  amount: string;
  percentage: number;
};

export default function TokenHoldersCard() {
  const [mintInput, setMintInput] = useState("");
  const [holders, setHolders] = useState<Holder[]>([]);
  const [totalHolders, setTotalHolders] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchHolders = async () => {
    const mint = mintInput.trim();
    if (!mint) return;
    setLoading(true);
    setError(null);
    setHolders([]);
    setTotalHolders(0);
    try {
      const response = await fetch(
        `/api/token-holders?mint=${encodeURIComponent(mint)}`,
      );
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "Failed to fetch");
      }
      console.log("Token holders response:", data);
      if (data.holders && data.holders.length > 0) {
        setHolders(data.holders);
        setTotalHolders(data.totalHolders);
      } else {
        setError("No holders found for this token");
      }
    } catch (err) {
      console.error("Fetch error:", err);
      setError(err instanceof Error ? err.message : "Unknown error");
      setHolders([]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <h2 className="neon-text text-xl font-bold mb-4 text-center">
        Token Holders
      </h2>

      {/* Mint input */}
      <div className="flex gap-2 mb-4">
        <input
          type="text"
          value={mintInput}
          onChange={(e) => setMintInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && fetchHolders()}
          placeholder="Enter token mint address..."
          className="neon-input flex-1"
        />
        <button
          onClick={fetchHolders}
          disabled={loading}
          className="neon-button rounded px-3 text-sm disabled:opacity-50"
        >
          {loading ? "..." : "Go"}
        </button>
      </div>

      {/* Stats */}
      {totalHolders > 0 && (
        <div className="text-xs text-cyan-400/60 mb-2 px-1">
          Showing top {Math.min(holders.length, 200)} of {totalHolders} holders
        </div>
      )}

      {/* Error */}
      {error && (
        <p className="text-pink-400 text-sm text-center mb-2">{error}</p>
      )}

      {/* Chart */}
      <div className="flex-1 min-h-0 overflow-hidden">
        {holders.length > 0 ? (
          <BubbleChart holders={holders} />
        ) : !loading ? (
          <p className="text-cyan-400/50 text-sm text-center mt-8">
            Enter a mint address to view holder distribution
          </p>
        ) : (
          <p className="text-purple-400/50 text-sm text-center mt-8">
            Fetching token accounts...
          </p>
        )}
      </div>
    </div>
  );
}
