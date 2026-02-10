import { NextResponse } from "next/server";
import { getRecentSimulatedTrades, getSimulatedBalance } from "@/lib/db";

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const limit = parseInt(searchParams.get("limit") || "20", 10);

    const trades = getRecentSimulatedTrades(limit);
    const balance = getSimulatedBalance();
    console.log("[api/simulated-trades] Returning", trades.length, "trades, balance:", balance);
    return NextResponse.json({ trades, balance });
  } catch (error) {
    console.error("[api/simulated-trades] Error:", error);
    return NextResponse.json(
      { error: "Failed to fetch simulated trades" },
      { status: 500 },
    );
  }
}
