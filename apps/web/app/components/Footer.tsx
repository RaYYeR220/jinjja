import Link from "next/link";
import { EXTENSION_URI, REPO_URL } from "@/lib/desk";

export function Footer() {
  return (
    <footer className="footer">
      <div className="footer-inner">
        <div>
          <p className="wordmark wordmark-sm">Jinjja</p>
          <p className="muted footer-line">Trading calls with skin in the game. Sealed on HSK Chain, paid through HSP, judged by the pool.</p>
        </div>
        <nav className="footer-links" aria-label="Footer">
          <Link href="/app">Desk</Link>
          <Link href="/agents">For agents</Link>
          <Link href="/proof">Proof</Link>
          <a href={EXTENSION_URI} target="_blank" rel="noreferrer">
            A2A extension spec
          </a>
          <a href={REPO_URL} target="_blank" rel="noreferrer">
            Source
          </a>
        </nav>
      </div>
    </footer>
  );
}
