import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Building2, CalendarPlus, Download, History, KeyRound, LogIn, LogOut, Pause, Pencil, Play, Plus, RefreshCw,
} from 'lucide-react';
import { api, apiUrl, createClient } from '../lib/api.js';
import { useSession } from '../lib/session.js';
import { toast } from '../lib/toast.js';
import Modal from '../components/Modal.jsx';
import Field from '../components/Field.jsx';
import './owner.css';

// Signmozo's owner page (/owner): every hotel's subscription.
// Only the person who knows OWNER_PASSWORD (set on the server) can open it.
export default function OwnerApp() {
  const { session, login, logout, notice } = useSession('hc.owner');
  useEffect(() => { document.title = 'Owner · Hotel Concierge'; }, []);
  if (!session) return <OwnerLogin onLogin={login} notice={notice} />;
  return <OwnerHome key={session.token} token={session.token} logout={logout} />;
}

function OwnerLogin({ onLogin, notice }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      onLogin(await api('/api/owner/login', { method: 'POST', body: { password } }));
    } catch (err) {
      setError(err.status === 404 ? 'The owner page is off. On Render, set OWNER_PASSWORD to at least 12 characters, then save and redeploy.' : err.message);
      setBusy(false);
    }
  };
  return (
    <div className="center-screen">
      <form className="card auth-card" onSubmit={submit}>
        <div className="brand brand-lg">Signmozo</div>
        <p className="eyebrow">Owner · hotel subscriptions</p>
        {notice && <p className="alert alert-info">{notice}</p>}
        <Field label="Owner password">
          <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required autoFocus />
        </Field>
        {error && <p className="alert alert-error">{error}</p>}
        <button className="btn btn-primary btn-block btn-lg" disabled={busy}>
          {busy ? <span className="spinner spinner-light" /> : <><LogIn size={18} /> Log in</>}
        </button>
      </form>
    </div>
  );
}

// ---------- helpers ----------
const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
// Same rule as the server: add whole months; 31 Jan + 1 month = 28/29 Feb.
const addMonths = (iso, n) => {
  const [y, m, d] = iso.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  const t = new Date(Date.UTC(y, m - 1 + n, Math.min(d, last)));
  return t.toISOString().slice(0, 10);
};
const fmtDate = (iso) => (iso ? new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const inr = (r) => `₹${Number(r || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

const STATUS = {
  active: ['Active', 'status-green'],
  expiring: ['Ends soon', 'status-amber'],
  grace: ['Grace period', 'status-amber'],
  expired: ['Stopped: unpaid', 'status-red'],
  suspended: ['Suspended', 'status-red'],
  no_end_date: ['No end date', 'status-blue'],
};

function dueText(h, graceDays) {
  if (h.paidUntil == null) return 'Runs until you set a date';
  const n = h.daysLeft;
  if (n > 0) return `${plural(n, 'day')} left`;
  if (n === 0) return 'Last paid day is today';
  const late = -n;
  if (late <= graceDays) return `Ended ${plural(late, 'day')} ago · stops in ${plural(graceDays - late + 1, 'day')}`;
  return `Ended ${plural(late, 'day')} ago`;
}

function OwnerHome({ token, logout }) {
  const expire = useCallback((msg) => logout(msg || 'Please log in again.'), [logout]);
  const call = useMemo(() => createClient(token, expire), [token, expire]);
  const [data, setData] = useState(null);
  const [dialog, setDialog] = useState(null); // { kind, hotel }
  // A 401 already logs out with its own notice; don't repeat it as a pop-up.
  const load = useCallback(() => call('/api/owner/hotels').then(setData)
    .catch((e) => { if (e.status !== 401) toast(e.message, 'error'); }), [call]);
  useEffect(() => { load(); }, [load]);
  const close = () => setDialog(null);
  const saved = (msg) => { if (msg) toast(msg, 'success'); close(); load(); };

  const download = async (hotel) => {
    try {
      const res = await fetch(`${apiUrl()}/api/owner/log.csv${hotel ? `?hotel=${hotel.id}` : ''}`, { headers: { authorization: `Bearer ${token}` } });
      if (res.status === 401) return expire();
      if (!res.ok) throw new Error('Download failed');
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = `hotel-concierge-payments${hotel ? `-${hotel.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}` : ''}-${todayIso()}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  const hotels = data?.hotels ?? [];
  const graceDays = data?.graceDays ?? 3;
  const count = (...s) => hotels.filter((h) => s.includes(h.status)).length;
  const monthly = hotels.filter((h) => h.active).reduce((n, h) => n + h.monthlyFeeRupees, 0);
  const roomsSold = hotels.filter((h) => h.active).reduce((n, h) => n + (h.maxRooms ?? 0), 0);

  return (
    <div className="owner">
      <header className="owner-top">
        <div>
          <div className="brand">Signmozo</div>
          <span className="muted small">Hotel Concierge · subscriptions</span>
        </div>
        <div className="owner-top-actions">
          <button className="btn btn-secondary btn-sm" onClick={() => download(null)}><Download size={16} /> Download Excel (CSV)</button>
          <button className="btn btn-primary btn-sm" onClick={() => setDialog({ kind: 'new' })}><Plus size={16} /> New hotel</button>
          <button className="icon-btn" onClick={() => logout('')} title="Log out" aria-label="Log out"><LogOut size={18} /></button>
        </div>
      </header>

      <main className="owner-main">
        <div className="owner-tiles">
          <Tile label="Working" value={count('active', 'expiring', 'grace', 'no_end_date')} />
          <Tile label="Ending in 7 days" value={count('expiring')} tone={count('expiring') ? 'amber' : ''} />
          <Tile label="In grace period" value={count('grace')} tone={count('grace') ? 'amber' : ''} />
          <Tile label="Stopped / suspended" value={count('expired', 'suspended')} tone={count('expired', 'suspended') ? 'red' : ''} />
          <Tile label="Rooms sold (working hotels)" value={roomsSold} />
          <Tile label="Monthly fees (working hotels)" value={inr(monthly)} />
        </div>

        {data?.backup && <BackupLine b={data.backup} />}

        <div className="owner-head">
          <h1 className="page-title">Hotels</h1>
          <button className="icon-btn" onClick={load} title="Refresh" aria-label="Refresh"><RefreshCw size={18} /></button>
        </div>
        <p className="muted small owner-rule">
          A hotel stops automatically {plural(graceDays, 'day')} after its paid-until date, and starts again as soon as you record a payment.
          Suspend stops it at once, whatever the date, until you press Resume.
        </p>

        {!data && <div className="chat-empty"><span className="spinner" /></div>}
        {data && hotels.length === 0 && <p className="muted">No hotels yet. Click “New hotel”.</p>}

        <div className="owner-list">
          {hotels.map((h) => {
            const [label, cls] = STATUS[h.status] ?? [h.status, 'status-grey'];
            return (
              <div key={h.id} className={`owner-row owner-${h.status}`}>
                <div className="owner-hotel">
                  <strong>{h.name}</strong>
                  <span className="muted small">
                    Admin login: {h.adminLogin || '—'} · {plural(h.staff, 'staff login')} · {h.guestsIn} guests in now
                  </span>
                  {h.note && <span className="muted small">Note: {h.note}</span>}
                </div>
                <div className="owner-cell">
                  <span className="owner-cap">Paid until</span>
                  <strong>{h.paidUntil ? fmtDate(h.paidUntil) : 'No end date'}</strong>
                  <span className="muted small">{dueText(h, graceDays)}</span>
                </div>
                <div className="owner-cell">
                  <span className="owner-cap">Rooms</span>
                  <strong className={h.maxRooms != null && h.rooms > h.maxRooms ? 'owner-over' : ''}>
                    {h.maxRooms == null ? plural(h.rooms, 'room') : `${h.rooms} of ${h.maxRooms}`}
                  </strong>
                  <span className="muted small">
                    {h.maxRooms == null ? 'No limit · set one in Edit' : h.rooms > h.maxRooms ? 'Over the limit' : `${h.maxRooms - h.rooms} more allowed`}
                  </span>
                </div>
                <div className="owner-cell">
                  <span className="owner-cap">Fee / month</span>
                  <strong>{inr(h.monthlyFeeRupees)}</strong>
                  {h.roomFeeRupees > 0 && <span className="muted small">{inr(h.roomFeeRupees)} per room</span>}
                  <span className="muted small">Last paid {h.lastPaidOn ? fmtDate(h.lastPaidOn) : '—'}</span>
                </div>
                <span className={`status ${cls}`}>{label}</span>
                <div className="owner-actions">
                  <button className="btn btn-primary btn-sm" onClick={() => setDialog({ kind: 'pay', hotel: h })}><CalendarPlus size={16} /> Record payment</button>
                  {h.suspended
                    ? <button className="btn btn-secondary btn-sm" onClick={() => setDialog({ kind: 'resume', hotel: h })}><Play size={16} /> Resume</button>
                    : <button className="btn btn-ghost btn-sm owner-danger" onClick={() => setDialog({ kind: 'suspend', hotel: h })}><Pause size={16} /> Suspend</button>}
                  <button className="icon-btn" onClick={() => setDialog({ kind: 'history', hotel: h })} title="History" aria-label="History"><History size={18} /></button>
                  <button className="icon-btn" onClick={() => setDialog({ kind: 'edit', hotel: h })} title="Edit" aria-label="Edit"><Pencil size={18} /></button>
                </div>
              </div>
            );
          })}
        </div>
      </main>

      {dialog?.kind === 'new' && <NewHotel call={call} onClose={close} onSaved={saved} />}
      {dialog?.kind === 'pay' && <RecordPayment hotel={dialog.hotel} call={call} onClose={close} onSaved={saved} />}
      {(dialog?.kind === 'suspend' || dialog?.kind === 'resume') && <SuspendResume hotel={dialog.hotel} suspend={dialog.kind === 'suspend'} call={call} onClose={close} onSaved={saved} />}
      {dialog?.kind === 'edit' && <EditHotel hotel={dialog.hotel} call={call} onClose={close} onSaved={saved} />}
      {dialog?.kind === 'history' && <HotelHistory hotel={dialog.hotel} call={call} onClose={close} onDownload={() => download(dialog.hotel)} />}
    </div>
  );
}

function Tile({ label, value, tone = '' }) {
  return (
    <div className={`owner-tile ${tone ? `owner-tile-${tone}` : ''}`}>
      <span className="owner-cap">{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

const useForm = (initial) => {
  const [form, setForm] = useState(initial);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  return [form, set, setForm];
};

function RecordPayment({ hotel, call, onClose, onSaved }) {
  const [form, set] = useForm({
    months: '1', amount: hotel.monthlyFeeRupees ? String(hotel.monthlyFeeRupees) : '', paidOn: todayIso(), reference: '', note: '',
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const months = Number(form.months) || 0;
  // Preview of the server's rule: on time -> add to the end date, late -> count from the payment day.
  const base = hotel.paidUntil && hotel.paidUntil >= form.paidOn ? hotel.paidUntil : form.paidOn;
  const next = months >= 1 && form.paidOn ? addMonths(base, months) : null;

  const pickMonths = (e) => {
    set('months')(e);
    if (hotel.monthlyFeeRupees) set('amount')({ target: { value: String(hotel.monthlyFeeRupees * Number(e.target.value)) } });
  };
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const h = await call(`/api/owner/hotels/${hotel.id}/payments`, {
        method: 'POST',
        body: { amountRupees: Number(form.amount || 0), months, paidOn: form.paidOn, reference: form.reference, note: form.note },
      });
      onSaved(h.suspended
        ? `Payment saved: paid until ${fmtDate(h.paidUntil)}. ${h.name} is still SUSPENDED: press Resume to turn it on.`
        : `Payment saved: ${h.name} is paid until ${fmtDate(h.paidUntil)}.`);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <Modal title={`Record payment · ${hotel.name}`} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <div className="owner-2col">
          <Field label="Months paid for">
            <select className="input" value={form.months} onChange={pickMonths}>
              {[1, 2, 3, 6, 12].map((n) => <option key={n} value={n}>{plural(n, 'month')}</option>)}
            </select>
          </Field>
          <Field label="Amount received (₹)">
            <input className="input" type="number" min="0" step="0.01" value={form.amount} onChange={set('amount')} required />
          </Field>
        </div>
        <Field label="Paid on" hint="The day the money reached you">
          <input className="input" type="date" value={form.paidOn} max={todayIso()} onChange={set('paidOn')} required />
        </Field>
        <Field label="UPI / bank reference" hint="Optional, helps you match it in your bank statement">
          <input className="input" value={form.reference} onChange={set('reference')} maxLength={100} />
        </Field>
        <Field label="Note"><input className="input" value={form.note} onChange={set('note')} maxLength={500} /></Field>
        {next && (
          <p className="alert alert-info">
            Paid until: <s>{hotel.paidUntil ? fmtDate(hotel.paidUntil) : 'no date'}</s> → <strong>{fmtDate(next)}</strong>
            <br />
            <span className="small">
              {hotel.paidUntil && hotel.paidUntil >= form.paidOn
                ? 'Paid on time: the months are added to the current end date.'
                : 'Paid after the end date: the months count from the payment day.'}
            </span>
          </p>
        )}
        {error && <p className="alert alert-error">{error}</p>}
        <button className="btn btn-primary btn-block btn-lg" disabled={busy}>Save payment</button>
      </form>
    </Modal>
  );
}

function SuspendResume({ hotel, suspend, call, onClose, onSaved }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    try {
      const h = await call(`/api/owner/hotels/${hotel.id}`, { method: 'PATCH', body: { suspended: suspend, reason } });
      onSaved(suspend ? `${h.name} is suspended. Its staff and guests are locked out now.`
        : h.active ? `${h.name} is working again.` : `${h.name} is resumed, but its paid date has passed: record a payment to turn it on.`);
    } catch (err) {
      setError(err.message);
    }
  };
  return (
    <Modal title={`${suspend ? 'Suspend' : 'Resume'} ${hotel.name}?`} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <p className="muted">
          {suspend
            ? 'Staff, the Android app and guests are locked out immediately, including anyone already logged in. Nothing is deleted. It stays off until you press Resume, whatever the paid-until date.'
            : 'Staff and guests can log in again with their existing logins.'}
        </p>
        <Field label="Reason (saved in the history)"><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} /></Field>
        {error && <p className="alert alert-error">{error}</p>}
        <button className={`btn btn-block btn-lg ${suspend ? 'btn-danger' : 'btn-primary'}`}>{suspend ? <><Pause size={18} /> Suspend now</> : <><Play size={18} /> Resume</>}</button>
      </form>
    </Modal>
  );
}

function EditHotel({ hotel, call, onClose, onSaved }) {
  const [form, set, setForm] = useForm({
    name: hotel.name, fee: String(hotel.monthlyFeeRupees), maxRooms: hotel.maxRooms == null ? '' : String(hotel.maxRooms),
    roomFee: hotel.roomFeeRupees ? String(hotel.roomFeeRupees) : '', note: hotel.note, noEnd: hotel.paidUntil == null, paidUntil: hotel.paidUntil || todayIso(), reason: '',
  });
  const [error, setError] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    try {
      await call(`/api/owner/hotels/${hotel.id}`, {
        method: 'PATCH',
        body: {
          name: form.name, monthlyFeeRupees: Number(form.fee || 0), ...planBody(form), note: form.note,
          paidUntil: form.noEnd ? null : form.paidUntil, reason: form.reason,
        },
      });
      onSaved('Saved');
    } catch (err) {
      setError(err.message);
    }
  };
  return (
    <Modal title={`Edit ${hotel.name}`} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <Field label="Hotel name" hint="Guests see this name"><input className="input" value={form.name} onChange={set('name')} required minLength={2} maxLength={120} /></Field>
        <PlanFields form={form} setForm={setForm} roomsNow={hotel.rooms} />
        <Field label="Private note" hint="Only you see this (contact person, phone, plan…)"><input className="input" value={form.note} onChange={set('note')} maxLength={500} /></Field>
        <Field label="Paid until" hint="To extend after a payment, use “Record payment” instead so it's in the history with the amount">
          <input className="input" type="date" value={form.paidUntil} onChange={set('paidUntil')} disabled={form.noEnd} />
        </Field>
        <label className="check"><input type="checkbox" checked={form.noEnd} onChange={set('noEnd')} /> No end date (only for your own demo hotel)</label>
        <Field label="Reason for a date change (saved in the history)"><input className="input" value={form.reason} onChange={set('reason')} maxLength={500} /></Field>
        {error && <p className="alert alert-error">{error}</p>}
        <button className="btn btn-primary btn-block btn-lg">Save</button>
      </form>
    </Modal>
  );
}

const planBody = (form) => ({
  maxRooms: form.maxRooms === '' ? null : Number(form.maxRooms),
  roomFeeRupees: Number(form.roomFee || 0),
});

// Rooms allowed + price per room. The monthly fee follows rooms × price
// while both are filled in; it can still be typed over (discounts).
function PlanFields({ form, setForm, roomsNow }) {
  const change = (key) => (e) => setForm((f) => {
    const next = { ...f, [key]: e.target.value };
    const rooms = Number(next.maxRooms);
    const price = Number(next.roomFee);
    if (key !== 'fee' && rooms > 0 && price > 0) next.fee = String(Math.round(rooms * price * 100) / 100);
    return next;
  });
  const rooms = Number(form.maxRooms);
  return (
    <>
      <div className="owner-2col">
        <Field label="Rooms allowed" hint={roomsNow != null ? `Set up now: ${roomsNow}. Empty = no limit.` : 'Empty = no limit'}>
          <input className="input" type="number" min="1" max="10000" step="1" value={form.maxRooms} onChange={change('maxRooms')} />
        </Field>
        <Field label="Price per room / month (₹)">
          <input className="input" type="number" min="0" step="0.01" value={form.roomFee} onChange={change('roomFee')} />
        </Field>
      </div>
      <Field
        label="Monthly fee (₹)"
        hint={rooms > 0 && Number(form.roomFee) > 0 ? `${rooms} rooms × ${inr(form.roomFee)} = ${inr(rooms * Number(form.roomFee))}. You can type a different amount (discount).` : 'What the hotel pays you each month'}
      >
        <input className="input" type="number" min="0" step="0.01" value={form.fee} onChange={change('fee')} />
      </Field>
      {roomsNow != null && rooms > 0 && rooms < roomsNow && (
        <p className="alert alert-error">This hotel already has {roomsNow} rooms. Existing rooms keep working, but they cannot add more until they are under {rooms}.</p>
      )}
    </>
  );
}

const KIND = { created: 'Hotel created', payment: 'Payment', date_change: 'Date changed', suspended: 'Suspended', resumed: 'Resumed', plan_change: 'Plan changed' };

function HotelHistory({ hotel, call, onClose, onDownload }) {
  const [log, setLog] = useState(null);
  useEffect(() => { call(`/api/owner/hotels/${hotel.id}/log`).then(setLog).catch(() => setLog([])); }, [call, hotel.id]);
  return (
    <Modal title={`History · ${hotel.name}`} onClose={onClose} wide>
      <div className="stack">
        <button className="btn btn-secondary btn-sm owner-dl" onClick={onDownload}><Download size={16} /> Download this hotel (CSV)</button>
        {!log && <span className="spinner" />}
        {log?.length === 0 && <p className="muted">Nothing yet.</p>}
        <div className="owner-log">
          {log?.map((l) => (
            <div key={l.id} className="owner-log-row">
              <span className="muted small">{l.recorded_at}</span>
              <strong>{KIND[l.kind] || l.kind}{l.kind === 'payment' && ` · ${inr(l.amountRupees)} for ${plural(l.months, 'month')}`}</strong>
              <span className="small">
                {[
                  l.kind === 'payment' && `Paid ${fmtDate(l.paid_on)}${l.reference ? ` · ref ${l.reference}` : ''}`,
                  ['payment', 'date_change', 'created'].includes(l.kind) && `Paid until ${fmtDate(l.prev_paid_until)} → ${fmtDate(l.new_paid_until)}`,
                  l.note,
                ].filter(Boolean).join(' · ')}
              </span>
            </div>
          ))}
        </div>
      </div>
    </Modal>
  );
}

// Strong random password for the hotel's first admin (they can change it later).
const newPassword = () => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
};

function NewHotel({ call, onClose, onSaved }) {
  const [form, set, setForm] = useForm({
    name: '', adminName: 'Admin', adminLogin: '', adminPassword: newPassword(), fee: '', maxRooms: '', roomFee: '', paidUntil: addMonths(todayIso(), 1), note: '',
  });
  const [error, setError] = useState('');
  const [created, setCreated] = useState(null);
  const submit = async (e) => {
    e.preventDefault();
    setError('');
    try {
      const h = await call('/api/owner/hotels', {
        method: 'POST',
        body: {
          name: form.name, adminName: form.adminName, adminLogin: form.adminLogin, adminPassword: form.adminPassword,
          monthlyFeeRupees: Number(form.fee || 0), ...planBody(form), paidUntil: form.paidUntil || null, note: form.note,
        },
      });
      setCreated(h);
    } catch (err) {
      setError(err.message);
    }
  };

  if (created) {
    const deskUrl = `${window.location.origin}/desk`;
    const text = `Hotel Concierge for ${created.name}\nStaff login page: ${deskUrl}\nLogin: ${created.adminLogin}\nPassword: ${form.adminPassword}\n(Please change this password after logging in.)`;
    return (
      <Modal title="Hotel created" onClose={() => onSaved('')}>
        <div className="stack">
          <p className="alert alert-info">
            Give these to <strong>{created.name}</strong>. The password is shown only now.
          </p>
          <pre className="owner-creds">{text}</pre>
          <button className="btn btn-secondary" onClick={() => navigator.clipboard?.writeText(text).then(() => toast('Copied', 'success'))}><KeyRound size={16} /> Copy</button>
          <p className="muted small">Next, the hotel adds its rooms in Rooms. Each room gets its own QR code to print.</p>
          <button className="btn btn-primary btn-block" onClick={() => onSaved('')}>Done</button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="New hotel" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <Field label="Hotel name" hint="Guests see this name"><input className="input" value={form.name} onChange={set('name')} required minLength={2} maxLength={120} autoFocus /></Field>
        <div className="owner-2col">
          <Field label="Admin's name"><input className="input" value={form.adminName} onChange={set('adminName')} required maxLength={100} /></Field>
          <Field label="Admin login" hint="Email or username">
            <input className="input" value={form.adminLogin} onChange={set('adminLogin')} required autoCapitalize="none" maxLength={100} />
          </Field>
        </div>
        <Field label="Admin password" hint="At least 8 characters. They can change it later.">
          <div className="owner-inline">
            <input className="input" value={form.adminPassword} onChange={set('adminPassword')} required minLength={8} maxLength={200} />
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setForm((f) => ({ ...f, adminPassword: newPassword() }))}>New</button>
          </div>
        </Field>
        <PlanFields form={form} setForm={setForm} />
        <Field label="Paid until" hint="First month, trial end…"><input className="input" type="date" value={form.paidUntil} onChange={set('paidUntil')} required /></Field>
        <Field label="Private note"><input className="input" value={form.note} onChange={set('note')} maxLength={500} placeholder="Contact person, phone…" /></Field>
        {error && <p className="alert alert-error">{error}</p>}
        <button className="btn btn-primary btn-block btn-lg"><Building2 size={18} /> Create hotel</button>
      </form>
    </Modal>
  );
}

// Guest names and phone numbers are copied to Signmozo's Google Sheet.
function BackupLine({ b }) {
  const when = (d) => (d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');
  let text;
  let tone = '';
  if (!b.enabled) {
    text = 'Guest backup to Google Sheets is off. Set GOOGLE_SERVICE_ACCOUNT_JSON and GOOGLE_SHEET_ID on the server to switch it on.';
    tone = 'amber';
  } else if (b.lastError) {
    text = `Guest backup is failing (${b.pending} guests waiting, retried every minute): ${b.lastError}`;
    tone = 'red';
  } else {
    text = `Guest backup to Google Sheets is on${b.lastSuccessAt ? ` · last saved ${when(b.lastSuccessAt)}` : ''}${b.pending ? ` · ${b.pending} waiting` : ' · all guests saved'}.`;
  }
  return (
    <p className={`owner-backup ${tone ? `owner-backup-${tone}` : ''}`}>
      {text} Chats are deleted {b.chatKeepHours} hours after checkout.
    </p>
  );
}
