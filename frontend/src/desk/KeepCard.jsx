import { useEffect, useState } from 'react';
import { toast } from '../lib/toast.js';

const CHOICES = [['7d', '7 days'], ['1', '1 month'], ['3', '3 months'], ['6', '6 months'], ['', 'Never delete']];

/** Settings: how long finished stays are kept in the app. */
export default function KeepCard({ call }) {
  const [s, setS] = useState(null);
  const [keep, setKeep] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { call('/api/staff/history/keep').then((x) => { setS(x); setKeep(x.keep); }).catch(() => {}); }, [call]);
  if (!s) return null;

  const label = Object.fromEntries(CHOICES)[keep];
  const old = s.old[keep] ?? 0;
  const save = async () => {
    if (old && !window.confirm(`Delete ${old} finished ${old === 1 ? 'stay' : 'stays'} older than ${label} from the app now? This cannot be undone. They stay in your Google Sheet.`)) return;
    setBusy(true);
    try {
      setS(await call('/api/staff/history/keep', { method: 'PUT', body: { keep } }));
      toast('Saved', 'success');
    } catch (err) { toast(err.message, 'error'); }
    setBusy(false);
  };

  return (
    <section className="settings-card">
      <h2>Old records</h2>
      <p className="muted">Finished stays are deleted from the app after this time, with their orders, bookings, bill, payments and rating. The app looks in your Google Sheet first and keeps every stay it does not find there. Guests who are still here and unpaid bills are never deleted.</p>
      <div className="chips keep-chips" role="group" aria-label="Keep finished stays for">
        {CHOICES.map(([key, text]) => (
          <button key={key} type="button" className={`chip ${keep === key ? 'chip-active' : ''}`} aria-pressed={keep === key} onClick={() => setKeep(key)}>{text}</button>
        ))}
      </div>
      {!s.sheet && <p className="alert alert-info">No Google Sheet is connected, so no stays are deleted. This starts when you connect one.</p>}
      {s.last?.error && <p className="alert alert-error">{s.last.error}</p>}
      {s.last?.kept > 0 && <p className="alert alert-info">{s.last.kept} old {s.last.kept === 1 ? 'stay was' : 'stays were'} kept, because the sheet does not have the same bill.</p>}
      <p className="muted small">Always on: chats and order notes are deleted 24 hours after check-out, requests and cleaning records after 7 days. History is deleted only after it is saved in the Work history tab of your Google Sheet. Guest ratings are not saved in the sheet. Logins, menu, rooms and settings are never deleted.</p>
      <div className="sheet-actions">
        <button type="button" className="btn btn-primary" disabled={busy || keep === s.keep} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
    </section>
  );
}
