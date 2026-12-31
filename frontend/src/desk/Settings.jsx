import { useEffect, useState } from 'react';
import { Bot, Moon, PowerOff } from 'lucide-react';
import { toast } from '../lib/toast.js';
import Field from '../components/Field.jsx';
import UpiQr from '../components/UpiQr.jsx';
import SheetCard from './SheetCard.jsx';

const MODES = [
  { key: 'always', label: 'Always on', Icon: Bot, help: 'Replies to guests instantly, day and night. Goes quiet while a receptionist is chatting with that guest.' },
  { key: 'night', label: 'Night only', Icon: Moon, help: 'Replies only during night hours. During the day your team answers.' },
  { key: 'off', label: 'Off', Icon: PowerOff, help: 'Only people reply.' },
];

const UPI_ID = /^[\w.-]{2,}@[a-zA-Z0-9.-]{2,}$/;

// Hotel settings (admin).
export default function Settings({ call }) {
  const [s, setS] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { call('/api/staff/settings').then(setS).catch(() => {}); }, [call]);
  if (!s) return <div className="page"><div className="chat-empty"><span className="spinner" /></div></div>;
  const set = (k, v) => setS((x) => ({ ...x, [k]: v }));

  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      setS(await call('/api/staff/settings', {
        method: 'PUT',
        body: {
          ...s,
          escalate_after_minutes: Number(s.escalate_after_minutes),
          finish_after_minutes: Number(s.finish_after_minutes),
          table_booking_minutes: Number(s.table_booking_minutes),
          tax_food_pct: Number(s.tax_food_pct || 0),
          tax_vehicle_pct: Number(s.tax_vehicle_pct || 0),
          tax_other_pct: Number(s.tax_other_pct || 0),
        },
      }));
      toast('Settings saved', 'success');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="page settings" onSubmit={save}>
      <h1 className="page-title">Settings</h1>

      <section className="settings-card">
        <h2>Hotel</h2>
        <Field label="Hotel name (shown to guests)">
          <input className="input" value={s.name} onChange={(e) => set('name', e.target.value)} required maxLength={100} />
        </Field>
        <Field label="Address (printed on bills, optional)">
          <input className="input" value={s.address} onChange={(e) => set('address', e.target.value)} maxLength={200} placeholder="Street, city, PIN code" />
        </Field>
        <Field label="Phone (printed on bills, optional)">
          <input className="input" type="tel" value={s.phone} onChange={(e) => set('phone', e.target.value.replace(/[^0-9+ -]/g, ''))} maxLength={20} placeholder="e.g. +91 98765 43210" />
        </Field>
      </section>

      <section className="settings-card">
        <h2>Autopilot (automatic replies)</h2>
        <p className="muted small">Answers guests from your <strong>Answers</strong> list and sends requests (towels, cleaning, repairs) straight to the right team. Free, no AI service.</p>
        <div className="mode-grid">
          {MODES.map((m) => (
            <label key={m.key} className={`mode ${s.autopilot_mode === m.key ? 'mode-on' : ''}`}>
              <input type="radio" name="mode" checked={s.autopilot_mode === m.key} onChange={() => set('autopilot_mode', m.key)} />
              <m.Icon size={20} />
              <strong>{m.label}</strong>
              <span className="muted small">{m.help}</span>
            </label>
          ))}
        </div>
        {s.autopilot_mode === 'night' && (
          <div className="row-2">
            <Field label="Night starts"><input className="input" type="time" value={s.night_start} onChange={(e) => set('night_start', e.target.value)} required /></Field>
            <Field label="Night ends"><input className="input" type="time" value={s.night_end} onChange={(e) => set('night_end', e.target.value)} required /></Field>
          </div>
        )}
        <Field label="Time zone" hint="Used for night hours. India: Asia/Kolkata">
          <input className="input" value={s.timezone} onChange={(e) => set('timezone', e.target.value)} required />
        </Field>
      </section>

      <section className="settings-card">
        <h2>Late alerts</h2>
        <p className="muted small">First the department is told. After the time below, the front desk and admin get a red alarm and the staff are pinged again and again. After twice the time it becomes urgent for the whole department.</p>
        <Field label="Nobody has accepted the request, or started the order, after (minutes)">
          <input className="input" type="number" min="1" max="240" value={s.escalate_after_minutes} onChange={(e) => set('escalate_after_minutes', e.target.value)} required />
        </Field>
        <Field label="Accepted but not done, or the order is not delivered, after (minutes)">
          <input className="input" type="number" min="1" max="1440" value={s.finish_after_minutes} onChange={(e) => set('finish_after_minutes', e.target.value)} required />
        </Field>
      </section>

      <section className="settings-card">
        <h2>Payments</h2>
        <p className="muted small">Type your UPI ID and the app makes the QR for you. Guests scan it or tap a button to open GPay, PhonePe or Paytm. The amount and a note with their room number, such as “Room 101 - 2 Tea”, are filled in for them. You then confirm the money in <strong>Bills</strong>, where you also record cash and card. It goes straight to your account; no fees.</p>
        <div className="row-2">
          <Field label="UPI ID" hint="You can find it in GPay, PhonePe or Paytm under your profile.">
            <input className="input" value={s.upi_id} onChange={(e) => set('upi_id', e.target.value.trim())} placeholder="hotelname@okaxis" maxLength={100} autoCapitalize="none" spellCheck={false} />
          </Field>
          <Field label="Name on the account">
            <input className="input" value={s.payee_name} onChange={(e) => set('payee_name', e.target.value)} placeholder={s.name} maxLength={100} />
          </Field>
        </div>
        {UPI_ID.test(s.upi_id) ? (
          <details className="pay-try">
            <summary>Try it: show a ₹1 test QR</summary>
            <UpiQr payment={{ upiId: s.upi_id, payeeName: s.payee_name || s.name }} amount={100} note="Room 101 - Test" />
            <p className="muted small">Scan it and check that your account name appears.</p>
          </details>
        ) : (
          <p className="alert alert-info">{s.upi_id ? 'This UPI ID is not complete. It looks like hotelname@okaxis.' : 'Add your UPI ID so guests can pay from their phone. Until then they are asked to pay at the front desk.'}</p>
        )}
        <Field label="GSTIN (printed on bills, optional)">
          <input className="input" value={s.gstin} onChange={(e) => set('gstin', e.target.value.toUpperCase())} maxLength={15} placeholder="15 letters and digits" />
        </Field>
        <h3 className="booking-label">GST added to the bill (%)</h3>
        <div className="row-2">
          <Field label="Food (room service + restaurant)"><input className="input" type="number" min="0" max="50" step="0.01" value={s.tax_food_pct} onChange={(e) => set('tax_food_pct', e.target.value)} /></Field>
          <Field label="Vehicles"><input className="input" type="number" min="0" max="50" step="0.01" value={s.tax_vehicle_pct} onChange={(e) => set('tax_vehicle_pct', e.target.value)} /></Field>
        </div>
        <Field label="Other charges (laundry, minibar, pool, gym, spa…)" hint="Use 0 if your prices already include GST. New rates apply to new bill items only.">
          <input className="input" type="number" min="0" max="50" step="0.01" value={s.tax_other_pct} onChange={(e) => set('tax_other_pct', e.target.value)} />
        </Field>
      </section>

      <section className="settings-card">
        <h2>Restaurant table booking</h2>
        <div className="row-2">
          <Field label="Opens"><input className="input" type="time" value={s.restaurant_open} onChange={(e) => set('restaurant_open', e.target.value)} required /></Field>
          <Field label="Closes"><input className="input" type="time" value={s.restaurant_close} onChange={(e) => set('restaurant_close', e.target.value)} required /></Field>
        </div>
        <Field label="A booking holds the table for (minutes)" hint="Guests can book every 30 minutes until 30 minutes before closing. Add your tables in Tables.">
          <input className="input" type="number" min="30" max="300" step="15" value={s.table_booking_minutes} onChange={(e) => set('table_booking_minutes', e.target.value)} required />
        </Field>
      </section>

      <section className="settings-card">
        <h2>Google rating</h2>
        <Field
          label="Google review link"
          hint="After check-out every guest gets a popup asking them to rate you on Google, and the front desk gets a QR code to show. The link is also in the WhatsApp message with the final bill. To find the link: open your Google Business Profile, press “Ask for reviews” and copy it. Leave it empty for no popup."
        >
          <input className="input" type="url" placeholder="https://g.page/r/..." value={s.review_url || ''} onChange={(e) => set('review_url', e.target.value)} />
        </Field>
      </section>

      <section className="settings-card">
        <h2>Housekeeping</h2>
        <label className="check">
          <input type="checkbox" checked={s.require_inspection} onChange={(e) => set('require_inspection', e.target.checked)} />
          Rooms must be checked before they are ready (with a housekeeping manager on Manual they always are)
        </label>
        <label className="check">
          <input type="checkbox" checked={s.hk_show_name} onChange={(e) => set('hk_show_name', e.target.checked)} />
          Guests see the first name of the housekeeper who is coming (e.g. “Ravi is coming”)
        </label>
        <p className="muted small">To give out jobs by hand, add a <strong>Housekeeping manager</strong> in Team. An Auto / Manual switch then appears on the Housekeeping page.</p>
      </section>

      <SheetCard call={call} />

      <button className="btn btn-primary btn-lg" disabled={busy}>{busy ? <span className="spinner spinner-light" /> : 'Save settings'}</button>
    </form>
  );
}
