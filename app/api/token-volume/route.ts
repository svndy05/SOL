import { NextResponse } from "next/server";
import {
  upsertTokenVolume,
  getTokenVolumes,
  getTopTokensByVolume,
} from "@/lib/db";

// POST - Record a buy/sell transaction into the 1-minute volume bucket
export async function POST(request: Request) {
  try {
    const { address, solAmount, tokenAmount, isBuy, timestamp } =
      await request.json();

    if (!address || typeof address !== "string") {
      return NextResponse.json(
        { error: "Token address is required" },
        { status: 400 },
      );
    }

    if (typeof solAmount !== "number" || typeof tokenAmount !== "number") {
      return NextResponse.json(
        { error: "solAmount and tokenAmount must be numbers" },
        { status: 400 },
      );
    }

    upsertTokenVolume({
      address,
      solAmount,
      tokenAmount,
      isBuy: !!isBuy,
      timestamp: new Date(timestamp),
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Error recording token volume:", error);
    return NextResponse.json(
      { error: "Failed to record token volume" },
      { status: 500 },
    );
  }
}

// GET - Fetch token volume data
// ?mode=top       -> top tokens by total SOL volume (default)
// ?address=X      -> volume history for a specific token
// ?limit=N        -> number of results (default 20)
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const mode = searchParams.get("mode") || "top";
    const address = searchParams.get("address");
    const limit = parseInt(searchParams.get("limit") || "20", 10);

    if (address) {
      const volumes = getTokenVolumes({ address, limit });
      return NextResponse.json({ volumes });
    }

    if (mode === "top") {
      const volumes = getTopTokensByVolume(limit);
      return NextResponse.json({ volumes });
    }

    const volumes = getTokenVolumes({ limit });
    return NextResponse.json({ volumes });
  } catch (error) {
    console.error("Error fetching token volumes:", error);
    return NextResponse.json(
      { error: "Failed to fetch token volumes" },
      { status: 500 },
    );
  }
}
