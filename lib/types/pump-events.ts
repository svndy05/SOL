export type PumpCreateEvent = {
  type: "create";
  signature: string;
  timestamp: string;
  mint: string | null;
  bondingCurve: string | null;
  tokenVault: string | null;
  creator: string | null;
  creatorTokenCount: number | null;
};

export type PumpTradeEvent = {
  type: "buy" | "sell";
  signature: string;
  timestamp: string;
  mint: string | null;
  solAmount: string | null;
  tokenAmount: string | null;
};

export type SimBuyEvent = {
  type: "sim-buy";
  address: string;
  buyAt: string;
};

export type SimSellEvent = {
  type: "sim-sell";
  address: string;
  buyAt: string;
  sellAt: string;
};

export type ValidationStep = {
  name: "txcount" | "trend3min" | "holders" | "balance" | "price";
  passed: boolean;
  details?: string;
};

export type ValidationEvent = {
  type: "validation";
  address: string;
  timestamp: string;
  bondingCurve: string;
  steps: ValidationStep[];
  result: "passed" | "failed";
  buyExecuted: boolean;
};

export type PumpEvent =
  | PumpCreateEvent
  | PumpTradeEvent
  | SimBuyEvent
  | SimSellEvent
  | ValidationEvent;

export type WsConnectedMessage = { type: "connected" };

export type WsMessage = PumpEvent | WsConnectedMessage;
