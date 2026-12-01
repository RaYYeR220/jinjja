"use client";

import { describe } from "@/lib/events";
import { timeOf } from "@/lib/format";
import { TxLink } from "./Links";

export interface EventItem {
  id: number;
  kind: string;
  ref: string | null;
  data: Record<string, unknown>;
  at: number;
}

/** One line per desk event; HSP gateway calls render as a trace with their arguments on demand. */
export function EventList({ items, empty }: { items: EventItem[]; empty: string }) {
  if (!items.length) return <p className="empty">{empty}</p>;
  return (
    <ol className="events">
      {items.map((e) => {
        const d = describe(e.kind, e.ref, e.data);
        return (
          <li key={e.id} className={`event ${d.hsp ? "event-hsp" : ""} ${d.tone ? `tone-line-${d.tone}` : ""}`}>
            <span className="event-time mono faint">{timeOf(e.at)}</span>
            <div className="event-main">
              {d.hsp ? (
                <details>
                  <summary>
                    <span className="event-tag mono">HSP</span> <span className="mono">{d.title}</span> <span className={`mono small ${d.tone === "danger" ? "tone-danger" : "faint"}`}>{d.detail}</span>
                  </summary>
                  <pre className="event-json mono">{JSON.stringify({ args: e.data.args, result: e.data.result, error: e.data.error }, null, 2)}</pre>
                </details>
              ) : (
                <>
                  <span className={`event-title ${d.tone ? `tone-${d.tone}` : ""}`}>{d.title}</span>
                  {d.detail && <span className="event-detail faint small"> {d.detail}</span>}
                  {d.links.length > 0 && (
                    <span className="event-links">
                      {d.links.map((l) => (
                        <TxLink key={l.tx + l.label} chain={l.chain} tx={l.tx} label={l.label} />
                      ))}
                    </span>
                  )}
                </>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
