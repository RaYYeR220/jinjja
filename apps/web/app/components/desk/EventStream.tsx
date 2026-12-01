"use client";

import { useState } from "react";
import { useDesk } from "@/lib/useDesk";
import { EventList } from "../EventList";

type Filter = "all" | "book" | "hsp";

export function EventStream() {
  const { events, live } = useDesk();
  const [filter, setFilter] = useState<Filter>("all");
  const items = events.filter((e) => (filter === "all" ? true : filter === "hsp" ? e.kind === "hsp" : e.kind !== "hsp")).slice(0, 150);
  return (
    <section className="panel" aria-labelledby="stream-title">
      <header className="panel-head">
        <h2 id="stream-title" className="panel-title">
          Live events
        </h2>
        <span className="small">
          <span className={`dot ${live ? "dot-ok" : "dot-off"}`} aria-hidden /> <span className="faint">{live ? "streaming" : "not connected"}</span>
        </span>
      </header>
      <div className="segmented" role="tablist" aria-label="Filter events">
        {(
          [
            ["all", "All"],
            ["book", "Book & agents"],
            ["hsp", "HSP trace"],
          ] as [Filter, string][]
        ).map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={filter === k} className={`seg ${filter === k ? "is-on" : ""}`} onClick={() => setFilter(k)}>
            {label}
          </button>
        ))}
      </div>
      <div className="stream-scroll">
        <EventList items={items} empty={live ? "Waiting for the next event." : "Not connected to the desk's event stream."} />
      </div>
    </section>
  );
}
