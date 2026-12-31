import { useEffect, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { toast } from '../lib/toast.js';
import Field from '../components/Field.jsx';
import KeepCard from './KeepCard.jsx';

/** Settings: the hotel's own Google Sheet, where every finished stay is saved. */
export default function SheetCard({ call }) {
  const [s, setS] = useState(null);
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { call('/api/staff/history/sheet').then((x) => { setS(x); setLink(x.link); }).catch(() => {}); }, [call]);
  if (!s) return null;

  const save = async () => {
    setBusy(true);
    try {
      const x = await call('/api/staff/history/sheet', { method: 'PUT', body: { link } });
      setS(x);
      setLink(x.link);
      toast(x.link ? 'Google Sheet connected' : 'Google Sheet disconnected', 'success');
    } catch (err) { toast(err.message, 'error'); }
    setBusy(false);
  };

  return (
    <>
    <section className="settings-card">
      <h2>Google Sheet</h2>
      <p className="muted">Every guest who checks out is saved in your own sheet: dates, room, name, phone, what was on the bill, GST, paid, still due and the UPI reference. Who did what and when is in the other tabs: Front desk, Kitchen, Housekeeping, Maintenance, Bookings, Payments and Admin. Keep the names of the tabs, and the tab with the stays in the first place. Do not delete this sheet: old stays are kept only here. If the bill changes later, a second row shows the difference.</p>
      {!s.ready ? <p className="alert alert-info">Not ready yet. Please contact Signmozo to switch it on.</p> : (
        <>
          <ol className="sheet-steps">
            <li>In a new Google Sheet, press Share and add <strong>{s.email}</strong> as Editor.</li>
            <li>Keep General access on &quot;Restricted&quot;, because guests&apos; phone numbers are in it.</li>
            <li>Paste the link of the sheet here.</li>
          </ol>
          <Field label="Link of the sheet" hint={s.link ? 'Empty it and save to stop. Keep the old sheet: a new one gets only the stays that are still in the app.' : undefined}>
            <input
              className="input" type="url" maxLength={300} placeholder="https://docs.google.com/spreadsheets/d/..." value={link}
              onChange={(e) => setLink(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } }}
            />
          </Field>
          {s.link && (s.error
            ? <p className="alert alert-error">{s.error} {s.waiting} waiting. The app tries again every 5 minutes.</p>
            : <p className="muted small">{s.waiting ? `Connected. ${s.waiting} still being saved.` : 'Connected. Every finished stay is saved.'}</p>)}
          <div className="sheet-actions">
            <button type="button" className="btn btn-primary" disabled={busy || (!link && !s.link)} onClick={save}>{busy ? 'Checking…' : s.link ? 'Save and check' : 'Connect the sheet'}</button>
            {s.link && <a className="btn btn-ghost" href={s.link} target="_blank" rel="noreferrer"><ExternalLink size={16} /> Open the sheet</a>}
          </div>
        </>
      )}
    </section>
    <KeepCard key={s.link} call={call} />
    </>
  );
}
