"use client";

import { useState } from "react";

export function CodeBlock({ code, lang = "ts", title }: { code: string; lang?: string; title?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      /* clipboard blocked: nothing to do */
    }
  };
  return (
    <figure className="code">
      <figcaption className="code-head">
        <span className="mono faint">{title ?? lang}</span>
        <button type="button" className="btn-text" onClick={copy}>
          {copied ? "copied" : "copy"}
        </button>
      </figcaption>
      <pre className="code-body">
        <code>{code}</code>
      </pre>
    </figure>
  );
}
