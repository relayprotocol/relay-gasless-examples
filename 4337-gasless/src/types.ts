import type { Address, Hex } from "viem";

// ---------------------------------------------------------------------------
// Relay API types
// ---------------------------------------------------------------------------

/** Currency amount from a /quote/v3 response. amountUsd is null when Relay has no USD price. */
export interface CurrencyObject {
  currency: {
    chainId: number;
    address: string;
    symbol: string;
    name: string;
    decimals: number;
  };
  amount: string;
  amountFormatted: string;
  amountUsd: string | null;
}

/** Fee component from /quote/v3. Costs have a negative usd; sponsored is positive. */
export interface FeeComponent {
  usd: string | null;
  amount: string | null;
  amountFormatted: string | null;
}

/** POST /quote/v3 response (subset of fields we use) */
export interface QuoteResponse {
  requestId: string;
  steps: Array<{
    id: string;
    action: string;
    description: string;
    kind: "transaction" | "signature";
    status: string;
    data: {
      from: Address;
      to: Address;
      data: Hex;
      value: string;
      chainId: number;
    };
  }>;
  fees: {
    execution: FeeComponent;
    swap: FeeComponent;
    platform: FeeComponent;
    app: FeeComponent;
    sponsored: FeeComponent;
    currency: CurrencyObject["currency"];
  };
  originGas?: CurrencyObject;
  details: {
    operation: string;
    timeEstimate: number;
    sender: string;
    recipient: string;
    currencyIn: CurrencyObject;
    currencyOut: CurrencyObject;
  };
}

/** GET /intents/status/v3 response */
export interface StatusResponse {
  status:
    | "waiting"
    | "pending"
    | "submitted"
    | "success"
    | "failure"
    | "refund";
  inTxHashes?: string[];
  txHashes?: string[];
}
