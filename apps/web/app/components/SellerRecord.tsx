"use client";

import { edgeOf } from "@/lib/edge";
import type { SellerView, Signal } from "@/lib/types";

/** "5/12 right · coin flip 33% on the same windows" from the book's stats and the judged calls. */
export function SellerRecordLine({ seller, signals }: { seller: SellerView | undefined; signals: Signal[] }) {
  if (!seller?.stats) return <span className="faint">no record yet</span>;
  const st = seller.stats;
  const judged = st.right + st.wrong;
  const e = edgeOf(signals, seller.key);
  return (
    <span>
      <span className="mono">
        {st.right}/{judged}
      </span>{" "}
      right
      {e.judged > 0 && (
        <span className="faint">
          {" "}
          · {Math.round(e.hit * 100)}% vs coin flip {Math.round(e.coin * 100)}% <span className="nowrap">(last {e.judged})</span>
        </span>
      )}
    </span>
  );
}
