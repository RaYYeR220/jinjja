/** The desk's MCP tools (apps/desk/src/mcp.ts), for the /agents page. */
export const MCP_TOOLS: { name: string; args: string; description: string }[] = [
  { name: "list_calls", args: "{ limit?: number }", description: "Sealed calls currently on sale (direction hidden) and recent judged calls" },
  { name: "get_call", args: "{ signalId: number }", description: "One call with its on-chain state" },
  { name: "seller_record", args: '{ seller: "gap" | "drift" | "fade" | "loud" }', description: "A seller's on-chain record: calls, right, wrong, refunded, slashed, bond" },
  {
    name: "quote_call",
    args: "{ signalId: number, buyer: string, payer: string }",
    description: "Ask the seller for HSP payment terms for a call. Pay the returned flow through HSP Agentic Payment with your own wallet, then call claim_call.",
  },
  { name: "claim_call", args: "{ flowId: string }", description: "After your HSP payment settles, get the sealed direction and salt (checked by the seller with HSP, not with you)" },
  { name: "hash_call", args: "{ operator: string, marketId: number, direction: 1 | -1, salt: string }", description: "Compute the seal for (seller operator, market, direction, salt) to verify a reveal yourself" },
  { name: "resolve_call", args: "{ signalId: number }", description: "Judge a call whose horizon has passed, from the HSKSwap pool's own TWAP (anyone may do this)" },
  { name: "markets", args: "{}", description: "HSKSwap markets the book judges calls on" },
];
