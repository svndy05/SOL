import { WebSocketServer, WebSocket } from "ws";
import { pumpEvents } from "./pump-subscription";
import type { PumpEvent } from "./types/pump-events";

const DEFAULT_PORT = 3001;

const globalForWs = global as unknown as {
  wss?: WebSocketServer;
};

export function startWebSocketServer(
  port: number = Number(process.env.WS_PORT) || DEFAULT_PORT,
) {
  if (globalForWs.wss) {
    console.log("[ws-server] Already running, skipping.");
    return globalForWs.wss;
  }

  const wss = new WebSocketServer({ port });
  globalForWs.wss = wss;

  // Broadcast helper
  function broadcast(data: PumpEvent) {
    const message = JSON.stringify(data);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(message);
      }
    }
  }

  // Bridge EventEmitter -> WebSocket broadcast
  pumpEvents.on("create", (event: PumpEvent) => broadcast(event));
  pumpEvents.on("trade", (event: PumpEvent) => broadcast(event));
  pumpEvents.on("sim-buy", (event: PumpEvent) => broadcast(event));
  pumpEvents.on("sim-sell", (event: PumpEvent) => broadcast(event));
  pumpEvents.on("validation", (event: PumpEvent) => broadcast(event));

  // Handle new connections
  wss.on("connection", (ws) => {
    console.log("[ws-server] Client connected");
    ws.send(JSON.stringify({ type: "connected" }));

    ws.on("close", () => {
      console.log("[ws-server] Client disconnected");
    });
  });

  console.log(`[ws-server] WebSocket server listening on port ${port}`);

  return wss;
}
