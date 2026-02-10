import { NextResponse } from "next/server";
import {
  startPumpFunSubscription,
  stopPumpFunSubscription,
  isPumpFunSubscriptionRunning,
} from "@/lib/pump-subscription";

export async function GET() {
  return NextResponse.json({ running: isPumpFunSubscriptionRunning() });
}

export async function POST(request: Request) {
  try {
    const { action } = await request.json();

    if (action === "stop") {
      stopPumpFunSubscription();
      return NextResponse.json({ running: false });
    }

    if (action === "start") {
      if (!isPumpFunSubscriptionRunning()) {
        // Start in background (don't await)
        startPumpFunSubscription().catch((err) =>
          console.error("[api/subscription] Start error:", err),
        );
      }
      return NextResponse.json({ running: true });
    }

    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  } catch (error) {
    console.error("[api/subscription] Error:", error);
    return NextResponse.json(
      { error: "Failed to control subscription" },
      { status: 500 },
    );
  }
}
