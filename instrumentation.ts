export async function register() {
  // Only run in the Node.js/Bun runtime, not in Edge or browser
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startPumpFunSubscription } = await import(
      "./lib/pump-subscription"
    );
    const { startWebSocketServer } = await import("./lib/ws-server");

    const { startWatchDetector } = await import("./lib/watch-detector");

    // Start WebSocket server for real-time push to clients
    startWebSocketServer();

    // Start watch detector (isWatch pattern detection + simulated trades)
    startWatchDetector();

    // Start Solana PumpFun subscription (runs indefinitely)
    startPumpFunSubscription();

    console.log(
      "[instrumentation] PumpFun subscription, WS server, and watch detector started",
    );
  }
}
