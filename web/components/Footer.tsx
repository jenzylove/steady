import Link from "next/link";
import { Mark } from "./Logo";

export default function Footer() {
  return (
    <footer className="foot">
      <div className="wrap">
        <div className="foot-row">
          <p className="ink2" style={{ fontSize: 15 }}>Steady guards your Solana wallet. It never holds your keys.</p>
          <nav className="foot-links" aria-label="Footer">
            <Link href="/app">App</Link>
            <Link href="/proof">Proof</Link>
            <a href="https://github.com/jenzylove/steady" target="_blank" rel="noreferrer">GitHub</a>
            <a href="https://x.com/dollar782" target="_blank" rel="noreferrer">X</a>
            <a href="https://t.me/steadysol_bot" target="_blank" rel="noreferrer">Telegram</a>
          </nav>
        </div>
        <p className="mute" style={{ fontSize: 13, marginTop: 32 }}>Not investment advice.</p>
      </div>
      <div className="foot-word" aria-hidden="true">
        <span className="display">Steady</span>
        <span className="foot-mark"><Mark size={180} /></span>
      </div>
    </footer>
  );
}
