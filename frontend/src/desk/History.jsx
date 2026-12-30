import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Armchair, BedDouble, BookOpen, Car, History as HistoryIcon, Receipt, Settings as SettingsIcon, Sparkles, Users, UtensilsCrossed, Waves,
} from 'lucide-react';
import { useSocketEvents } from '../lib/useSocket.js';
import { rupees } from '../lib/money.js';
import { dayLabel, timeLabel } from '../lib/format.js';
import { toast } from '../lib/toast.js';
import Modal from '../components/Modal.jsx';
import MonthlySales from './MonthlySales.jsx';

const ICONS = {
  menu: UtensilsCrossed, team: Users, settings: SettingsIcon, answers: BookOpen, rooms: BedDouble, housekeeping: Sparkles,
  tables: Armchair, vehicles: Car, facilities: Waves,
};
// "today" inside a sentence.
const dayWord = (iso) => dayLabel(iso).replace(/^(Today|Yesterday)$/, (d) => d.toLowerCase());
const path = '/api/staff/history';

function Row({ g, onOpen }) {
  const s = g.stay;
  const Icon = ICONS[g.area] ?? HistoryIcon;
  return (
    <button type="button" className="list-row clickable history-row" onClick={() => onOpen(g)}>
      <span className="list-row-time">{s ? s.roomNumber : <Icon size={20} aria-hidden="true" />}</span>
      <span className="list-row-main">
        <strong>{s ? s.guestName : g.title}</strong>
        <span className="small history-what">{s ? s.items || 'Nothing on the bill' : g.summary}</span>
        <span className="muted small">
          {s ? `In ${dayWord(s.checkedInAt)}${s.active ? ', still here' : `, out ${dayWord(s.checkedOutAt)}`}` : `${g.lines} ${g.lines === 1 ? 'change' : 'changes'}`}
          {` · ${timeLabel(g.at)}`}{g.people.length > 0 && ` · ${g.people.join(', ')}`}
        </span>
      </span>
      {s && (
        <span className="list-row-side">
          {s.totalPaise > 0 && <strong>{rupees(s.totalPaise)}</strong>}
          {s.balancePaise > 0 ? <span className="money-bad">{rupees(s.balancePaise)} due</span> : s.totalPaise > 0 && <span className="money-good">Paid</span>}
        </span>
      )}
    </button>
  );
}

function Details({ g, call, onClose }) {
  const [lines, setLines] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { call(`${path}/${g.key}`).then(setLines).catch((e) => setError(e.message)); }, [call, g.key, g.last]);
  return (
    <Modal title={g.stay ? `Room ${g.stay.roomNumber} · ${g.stay.guestName}` : `${g.title} · ${dayLabel(g.at)}`} onClose={onClose} wide>
      {error && <p className="alert alert-error">{error}</p>}
      {!lines && !error && <span className="spinner" />}
      {lines && (
        <ol className="history-lines">
          {lines.map((l, i) => {
            const day = dayLabel(l.at);
            return (
              <li key={l.id}>
                {g.stay && (i === 0 || day !== dayLabel(lines[i - 1].at)) && <h3>{day}</h3>}
                <time>{timeLabel(l.at)}</time>
                <div><strong>{l.action}</strong>{l.detail && <span> {l.detail}</span>}{l.who && <span className="muted small">{l.who}</span>}</div>
              </li>
            );
          })}
        </ol>
      )}
      {g.stay && <Link className="btn btn-ghost" to={`/desk/bills/${g.stay.id}`}><Receipt size={16} /> Open the bill</Link>}
    </Modal>
  );
}

/** The history, and the monthly sales from the Google Sheet (admin). */
export default function HistoryPage(props) {
  const [tab, setTab] = useState('history');
  return (
    <div className="page">
      <div className="chips">
        {[['history', 'History'], ['sales', 'Monthly sales']].map(([key, label]) => (
          <button key={key} type="button" className={`chip ${tab === key ? 'chip-active' : ''}`} aria-pressed={tab === key} onClick={() => setTab(key)}>{label}</button>
        ))}
      </div>
      {tab === 'sales' ? <MonthlySales {...props} /> : <History {...props} />}
    </div>
  );
}

/** Who did what: one row for each guest stay, one row a day for other work (admin). */
function History({ call, socket }) {
  const [rows, setRows] = useState(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(null);
  const [busy, setBusy] = useState(false);

  const first = useRef(true);

  // New rows go on top; older ones that were already loaded stay.
  const load = useCallback(() => call(path).then((d) => {
    const oldest = d.groups.at(-1)?.last ?? 0;
    setRows((old) => [...d.groups, ...(old ?? []).filter((g) => g.last < oldest && !d.groups.some((n) => n.key === g.key))]);
    if (first.current) setMore(d.more);
    first.current = false;
    setError('');
  }).catch((e) => setError(e.message)), [call]);
  useEffect(() => { load(); }, [load]);
  useSocketEvents(socket, { 'stay:updated': load, 'bill:updated': load }, [load]);

  const older = async () => {
    setBusy(true);
    try {
      const d = await call(`${path}?before=${rows.at(-1).last}`);
      setRows((old) => [...old, ...d.groups.filter((g) => !old.some((o) => o.key === g.key))]);
      setMore(d.more);
    } catch (e) { toast(e.message, 'error'); }
    setBusy(false);
  };

  // Rows under the day of their last change, newest first.
  const days = [];
  for (const g of rows ?? []) {
    const label = dayLabel(g.at);
    if (days.at(-1)?.label !== label) days.push({ label, key: g.key, rows: [] });
    days.at(-1).rows.push(g);
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">History</h1>
          <p className="muted">One row for each guest, and one row a day for menu, team and settings changes. Open a row to see what happened and who did it. Nobody can change this in the app.</p>
        </div>
      </div>
      {error && <p className="alert alert-error">{error}</p>}
      {!rows && !error && <span className="spinner" />}
      {rows && !rows.length && <div className="empty-card"><HistoryIcon size={22} /><p>Nothing yet.</p></div>}
      {days.map((d) => (
        <section key={d.key}>
          <h2 className="section-title">{d.label}</h2>
          <div className="list-card">{d.rows.map((g) => <Row key={g.key} g={g} onOpen={setOpen} />)}</div>
        </section>
      ))}
      {more && <button className="btn btn-ghost btn-block history-older" onClick={older} disabled={busy}>{busy ? 'Loading…' : 'Show older'}</button>}
      {open && <Details g={rows.find((g) => g.key === open.key) ?? open} call={call} onClose={() => setOpen(null)} />}
    </>
  );
}
