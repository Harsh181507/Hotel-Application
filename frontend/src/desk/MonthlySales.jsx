import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download } from 'lucide-react';
import { apiUrl } from '../lib/api.js';
import { rupees } from '../lib/money.js';
import { toast } from '../lib/toast.js';

const monthName = (m) => new Date(`${m}-15T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
// "2026" is April 2026 to March 2027.
const yearOf = (m) => (Number(m.slice(5)) >= 4 ? Number(m.slice(0, 4)) : Number(m.slice(0, 4)) - 1);

/** Sales of every month, worked out from the hotel's Google Sheet, so deleting old records changes nothing here. */
export default function MonthlySales({ call, token }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [month, setMonth] = useState('');
  const [busy, setBusy] = useState('');
  useEffect(() => { call('/api/staff/history/sales').then(setData).catch((e) => setError(e.message)); }, [call]);

  const download = async (period) => {
    setBusy(period);
    try {
      const res = await fetch(`${apiUrl()}/api/staff/history/sales/${period}.xlsx`, { headers: { authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Download failed');
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = `sales-${period.length === 4 ? `${period}-${String(Number(period) + 1).slice(2)}` : period}.xlsx`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) { toast(err.message, 'error'); }
    setBusy('');
  };

  if (error) return <p className="alert alert-error">{error}</p>;
  if (!data) return <span className="spinner" />;
  if (!data.connected) return <div className="empty-card"><p>Monthly sales come from your Google Sheet. <Link to="/desk/settings">Connect one in Settings</Link> first.</p></div>;
  if (!data.months.length) return <div className="empty-card"><p>No finished stays in the Google Sheet yet.</p></div>;
  const m = data.months.find((x) => x.month === month) ?? data.months[0];
  const year = yearOf(m.month);
  const top = Math.max(...m.days.map((d) => d.amount), 1);
  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">Monthly sales</h1>
          <p className="muted">By check-out date, from your Google Sheet.</p>
        </div>
        <select className="input sales-month" aria-label="Month" value={m.month} onChange={(e) => setMonth(e.target.value)}>
          {data.months.map((x) => <option key={x.month} value={x.month}>{monthName(x.month)}</option>)}
        </select>
      </div>
      <section className="settings-card">
        <div><span className="muted">Billed</span><div className="sales-total">{rupees(m.sales)}</div><span className="muted small">{m.stays} {m.stays === 1 ? 'stay' : 'stays'}, {m.bills} with a bill</span></div>
        <div className="sales-bars" role="img" aria-label={`Billed on each day of ${monthName(m.month)}`}>
          {m.days.map((d) => <i key={d.day} title={`${Number(d.day.slice(8))}: ${rupees(d.amount)}`} style={{ height: `${Math.max(0, d.amount / top) * 100}%` }} />)}
        </div>
        <div className="sales-ends muted small"><span>1</span><span>{m.days.length}</span></div>
        <dl className="sales-facts">
          {[['Paid', m.paid], ['Still due', m.due], ['GST', m.gst], ['Discounts', m.discounts], ...m.methods.map((x) => [`Paid by ${x.method}`, x.amount])].map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{rupees(v)}</dd></div>)}
        </dl>
        <div className="sheet-actions">
          <button type="button" className="btn btn-primary" disabled={Boolean(busy)} onClick={() => download(m.month)}><Download size={16} /> {busy === m.month ? 'Preparing…' : `Excel, ${monthName(m.month)}`}</button>
          <button type="button" className="btn btn-ghost" disabled={Boolean(busy)} onClick={() => download(String(year))}><Download size={16} /> {busy === String(year) ? 'Preparing…' : `Excel, April ${year} to March ${year + 1}`}</button>
        </div>
      </section>
    </>
  );
}
