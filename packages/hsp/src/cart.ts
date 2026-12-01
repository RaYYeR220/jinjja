import type { HspToken } from "./types.ts";

export interface CartInput {
  /** Unique cart id (also used as the payment request id). */
  id: string;
  /** USD amount as a decimal string, e.g. "0.25". */
  amountUsd: string;
  /** Line label shown in the gateway's records. */
  label: string;
  /** Absolute expiry (ms since epoch). */
  expiresAt: number;
  /** Token and network, taken from `get_chain_config` (never from memory). */
  token: HspToken;
  merchantName: string;
}

/** USD amount with at most 6 decimals, no exponent, no sign. */
export function usd(value: number | string): string {
  const s = typeof value === "number" ? value.toFixed(6) : value.trim();
  if (!/^\d+(\.\d{1,6})?$/.test(s)) throw new Error(`invalid USD amount: ${value}`);
  return s.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}

/**
 * AP2-style Cart Mandate for `create_order`: x402 v2 method data and a USD total.
 * The gateway signs the cart itself (`merchant_authorization` must not be supplied) and
 * overrides `method_data[].data.pay_to` with the separately supplied recipient.
 */
export function buildCartMandate(c: CartInput) {
  const amount = { currency: "USD", value: usd(c.amountUsd) };
  return {
    contents: {
      id: c.id,
      cart_expiry: new Date(c.expiresAt).toISOString(),
      merchant_name: c.merchantName,
      payment_request: {
        method_data: [
          {
            supported_methods: "https://www.x402.org/",
            data: {
              x402Version: 2,
              network: c.token.network,
              chain_id: c.token.chainId,
              contract_address: c.token.address,
              coin: c.token.symbol,
            },
          },
        ],
        details: {
          id: c.id,
          display_items: [{ label: c.label, amount }],
          total: { label: "Total", amount },
        },
      },
    },
  };
}

/** Pick the one token matching a network + symbol from the live chain config. */
export function selectToken(tokens: HspToken[], want: { network?: string; chainId?: number; symbol?: string }): HspToken {
  const options = tokens.filter(
    (t) =>
      (want.network === undefined || t.network === want.network) &&
      (want.chainId === undefined || t.chainId === want.chainId) &&
      (want.symbol === undefined || t.symbol === want.symbol),
  );
  if (options.length !== 1) {
    const list = tokens.map((t) => `${t.network}/${t.symbol}`).join(", ");
    throw new Error(`expected exactly one HSP token for ${JSON.stringify(want)}, found ${options.length} (available: ${list})`);
  }
  return options[0]!;
}
