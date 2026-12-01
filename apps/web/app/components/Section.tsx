import type { ReactNode } from "react";

export function Section({ id, eyebrow, title, lede, children, wide }: { id?: string; eyebrow?: string; title?: ReactNode; lede?: ReactNode; children?: ReactNode; wide?: boolean }) {
  return (
    <section id={id} className={`section ${wide ? "section-wide" : ""}`}>
      <div className="section-inner">
        {(eyebrow || title || lede) && (
          <header className="section-head">
            {eyebrow && <p className="eyebrow">{eyebrow}</p>}
            {title && <h2 className="section-title">{title}</h2>}
            {lede && <p className="section-lede">{lede}</p>}
          </header>
        )}
        {children}
      </div>
    </section>
  );
}

export function Stat({ label, value, note, tone }: { label: string; value: ReactNode; note?: ReactNode; tone?: "ok" | "danger" | "accent" }) {
  return (
    <div className="stat">
      <div className={`stat-value ${tone ? `tone-${tone}` : ""}`}>{value}</div>
      <div className="stat-label">{label}</div>
      {note && <div className="stat-note">{note}</div>}
    </div>
  );
}
