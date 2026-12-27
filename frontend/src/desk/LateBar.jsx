import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Siren } from 'lucide-react';
import { ago } from '../lib/format.js';
import { chime } from '../lib/alerts.js';

const SHOWN = 4;
// "Seen" lasts until the item becomes urgent, or moves on and is late again.
const mark = (x) => `${x.key}:${x.since}:${x.urgent}`;
const readSeen = () => { try { return JSON.parse(sessionStorage.getItem('late.seen')) ?? []; } catch { return []; } };

/**
 * The red signal on top of every staff screen: everything that waits too long, and who should have done it.
 * For the front desk it chimes every 30 seconds until somebody presses "Seen" or the work is done.
 * Department staff cannot silence it: the server pings them until they act.
 */
export default function LateBar({ items, desk }) {
  const [seen, setSeen] = useState(readSeen);
  const loud = desk ? items.filter((x) => !seen.includes(mark(x))).length : 0;

  const [, tick] = useState(0);
  useEffect(() => {
    if (!items.length) return undefined;
    const t = setInterval(() => { tick((n) => n + 1); if (loud) chime(); }, 30_000);
    return () => clearInterval(t);
  }, [items.length, loud]);

  if (!items.length) return null;
  const hush = () => {
    const next = items.map(mark);
    setSeen(next);
    try { sessionStorage.setItem('late.seen', JSON.stringify(next)); } catch { /* private window */ }
  };
  return (
    <section className={`late-bar ${loud ? 'loud' : ''}`} role="alert" aria-label="Late work">
      <header>
        <Siren size={22} aria-hidden="true" />
        <strong>{items.length === 1 ? '1 thing is late' : `${items.length} things are late`}</strong>
        {loud > 0 && <button className="btn btn-sm" onClick={hush}>Seen, stop the sound</button>}
      </header>
      <ul>
        {items.slice(0, SHOWN).map((x) => (
          <li key={x.key}>
            <Link to={x.page === 'orders' ? '/desk/orders' : '/desk/tasks?show=late'}>
              <b>Room {x.room}</b>
              <span>{x.urgent && <em>Urgent</em>}{x.text}. {x.why}</span>
              <time>{ago(x.since)}</time>
            </Link>
          </li>
        ))}
        {items.length > SHOWN && <li className="late-more">and {items.length - SHOWN} more</li>}
      </ul>
    </section>
  );
}
