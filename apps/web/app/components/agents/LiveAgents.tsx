"use client";

import { useEffect, useState } from "react";
import { cardUrl, DESK_URL } from "@/lib/desk";
import { MCP_TOOLS } from "@/lib/mcp-tools";
import { mcpTools, type McpTool } from "@/lib/mcp";
import { SELLER_KEYS, personaName } from "@/lib/personas";
import { useDesk } from "@/lib/useDesk";
import { CodeBlock } from "../CodeBlock";

export function CardList() {
  const { state } = useDesk();
  return (
    <ul className="link-list">
      {SELLER_KEYS.map((k) => {
        const s = state?.sellers.find((x) => x.key === k);
        const url = s?.card ?? cardUrl(k);
        return (
          <li key={k}>
            <span className="link-list-label">{s?.name ?? personaName(k)}</span>
            <a className="mono break" href={url} target="_blank" rel="noreferrer">
              {url}
            </a>
            <span className="faint small">
              ERC-8004 registration:{" "}
              <a className="mono" href={`${DESK_URL}/agents/${k}.json`} target="_blank" rel="noreferrer">
                /agents/{k}.json
              </a>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** The first seller's card, fetched live, so the extension params shown are the deployed ones. */
export function LiveCard() {
  const [card, setCard] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    fetch(cardUrl("gap"), { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${r.status}`))))
      .then((j: unknown) => setCard(JSON.stringify(j, null, 2)))
      .catch((e: Error) => setErr(e.message));
  }, []);
  if (err) return <p className="empty">Could not fetch the card from the desk ({err}).</p>;
  if (!card) return <p className="empty">Fetching the card…</p>;
  return <CodeBlock code={card} lang="json" title="GET /a2a/gap/.well-known/agent-card.json (live)" />;
}

const argsOf = (t: McpTool) => {
  const props = t.inputSchema?.properties ?? {};
  const req = new Set(t.inputSchema?.required ?? []);
  const keys = Object.keys(props);
  if (!keys.length) return "{}";
  return `{ ${keys.map((k) => `${k}${req.has(k) ? "" : "?"}: ${props[k]?.enum ? props[k]!.enum!.map((v) => JSON.stringify(v)).join(" | ") : (props[k]?.type ?? "unknown")}`).join(", ")} }`;
};

/** tools/list from the live endpoint, with the source list as a fallback. */
export function ToolsTable() {
  const [live, setLive] = useState<{ name: string; args: string; description: string }[] | null>(null);
  useEffect(() => {
    mcpTools()
      .then((ts) => setLive(ts.map((t) => ({ name: t.name, args: argsOf(t), description: t.description ?? "" }))))
      .catch(() => undefined);
  }, []);
  const rows = live ?? MCP_TOOLS;
  return (
    <>
      <p className="faint small">{live ? "Listed live from the endpoint (tools/list)." : "The desk did not answer tools/list; this is the list from the source."}</p>
      <table className="table">
        <thead>
          <tr>
            <th>tool</th>
            <th>arguments</th>
            <th className="hide-sm">what it does</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => (
            <tr key={t.name}>
              <td className="mono">{t.name}</td>
              <td className="mono small">
                {t.args}
                <div className="show-sm faint">{t.description}</div>
              </td>
              <td className="hide-sm small">{t.description}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
