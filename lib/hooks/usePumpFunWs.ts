"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import type {
  PumpCreateEvent,
  PumpTradeEvent,
  SimBuyEvent,
  SimSellEvent,
  ValidationEvent,
  WsMessage,
} from "@/lib/types/pump-events";

const WS_URL = process.env.NEXT_PUBLIC_WS_URL || "ws://localhost:3001";
const MAX_ITEMS = 100;
const RECONNECT_DELAY = 3000;
const MAX_RECONNECT_DELAY = 30000;

export function usePumpFunWs() {
  const [pumpFunTokens, setPumpFunTokens] = useState<PumpCreateEvent[]>([]);
  const [pumpFunTxs, setPumpFunTxs] = useState<PumpTradeEvent[]>([]);
  const [simTrades, setSimTrades] = useState<(SimBuyEvent | SimSellEvent)[]>(
    [],
  );
  const [validationEvents, setValidationEvents] = useState<ValidationEvent[]>(
    [],
  );
  const [isConnected, setIsConnected] = useState(false);
  const [manuallyDisconnected, setManuallyDisconnected] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectDelayRef = useRef(RECONNECT_DELAY);
  const reconnectTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );

  const connect = useCallback(() => {
    // Don't reconnect if already open or connecting
    if (
      wsRef.current?.readyState === WebSocket.OPEN ||
      wsRef.current?.readyState === WebSocket.CONNECTING
    ) {
      return;
    }

    const ws = new WebSocket(WS_URL);
    wsRef.current = ws;

    ws.onopen = () => {
      console.log("[usePumpFunWs] Connected to WebSocket server");
      setIsConnected(true);
      reconnectDelayRef.current = RECONNECT_DELAY;
    };

    ws.onmessage = (event) => {
      try {
        const data: WsMessage = JSON.parse(event.data);

        if (data.type === "connected") return;

        if (data.type === "create") {
          setPumpFunTokens((prev) =>
            [data as PumpCreateEvent, ...prev].slice(0, MAX_ITEMS),
          );
        } else if (data.type === "buy" || data.type === "sell") {
          setPumpFunTxs((prev) =>
            [data as PumpTradeEvent, ...prev].slice(0, MAX_ITEMS),
          );
        } else if (data.type === "sim-buy" || data.type === "sim-sell") {
          setSimTrades((prev) =>
            [data as SimBuyEvent | SimSellEvent, ...prev].slice(0, MAX_ITEMS),
          );
        } else if (data.type === "validation") {
          setValidationEvents((prev) =>
            [data as ValidationEvent, ...prev].slice(0, MAX_ITEMS),
          );
        }
      } catch {
        // Ignore malformed messages
      }
    };

    ws.onclose = () => {
      setIsConnected(false);
      wsRef.current = null;

      // Don't auto-reconnect if manually disconnected
      if (manuallyDisconnected) {
        console.log("[usePumpFunWs] Disconnected (manual).");
        return;
      }

      console.log("[usePumpFunWs] Disconnected, scheduling reconnect...");

      // Exponential backoff reconnection
      const delay = reconnectDelayRef.current;
      reconnectDelayRef.current = Math.min(delay * 2, MAX_RECONNECT_DELAY);
      reconnectTimeoutRef.current = setTimeout(() => {
        connect();
      }, delay);
    };

    ws.onerror = () => {
      // onclose will fire after onerror, triggering reconnect
      ws.close();
    };
  }, [manuallyDisconnected]);

  const disconnect = useCallback(() => {
    setManuallyDisconnected(true);
    if (reconnectTimeoutRef.current) {
      clearTimeout(reconnectTimeoutRef.current);
      reconnectTimeoutRef.current = null;
    }
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
  }, []);

  const reconnect = useCallback(() => {
    setManuallyDisconnected(false);
    reconnectDelayRef.current = RECONNECT_DELAY;
    connect();
  }, [connect]);

  useEffect(() => {
    if (!manuallyDisconnected) {
      connect();
    }

    return () => {
      // Cleanup on unmount
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
      }
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [connect, manuallyDisconnected]);

  return { pumpFunTokens, pumpFunTxs, simTrades, validationEvents, isConnected, disconnect, reconnect };
}
