import { useEffect, useState } from 'react';
import { Bot, ImagePlus, Moon, PowerOff, Trash2 } from 'lucide-react';
import { imageUrl } from '../lib/api.js';
import { toast } from '../lib/toast.js';
import Field from '../components/Field.jsx';
import UpiQr from '../components/UpiQr.jsx';
import { shrinkImage } from './MenuEditor.jsx';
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
  const [uploading, setUploading] = useState(false);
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

  const uploadQr = async (file) => {
    if (!file) return;
    setUploading(true);
    try {
      const img = await call('/api/staff/dining/images', { method: 'POST', body: { dataUrl: await shrinkImage(file, 1000, 0.85) } });
      set('payment_qr_image_id', img.id);
      toast('QR picture added. Press "Save settings" to use it.', 'success');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setUploading(false);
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
        <p className="muted small">Type your UPI ID and the app makes the QR for you, with the exact bill amount. Guests scan it or tap a button to open GPay, PhonePe or Paytm. You then confirm the money in <strong>Bills</strong>, where you also record cash and card. It goes straight to your account; no fees.</p>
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
            <UpiQr payment={{ upiId: s.upi_id, payeeName: s.payee_name || s.name }} amount={100} note="Test" />
            <p className="muted small">Scan it and check that your account name appears.</p>
          </details>
        ) : (
          <div className="photo-picker">
            {s.payment_qr_image_id ? <img src={imageUrl(s.payment_qr_image_id)} alt="Your UPI QR code" /> : <div className="menu-row-noimg"><ImagePlus size={22} /></div>}
            <div className="stack">
              <label className="btn btn-secondary btn-sm">
                {uploading ? <span className="spinner" /> : <><ImagePlus size={14} /> {s.payment_qr_image_id ? 'Change QR picture' : 'Or upload a QR picture'}</>}
                <input type="file" accept="image/*" hidden onChange={(e) => uploadQr(e.target.files?.[0])} />
              </label>
              {s.payment_qr_image_id && <button type="button" className="btn btn-ghost btn-sm" onClick={() => set('payment_qr_image_id', null)}><Trash2 size={14} /> Remove</button>}
              <span className="muted small">Only used while there is no UPI ID. With a picture, guests must type the amount themselves.</span>
            </div>
          </div>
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
        <h2>Guest feedback</h2>
        <Field
          label="Review link (optional)"
          hint="Guests who give 4 or 5 stars after checkout are invited to post a review here. In Google: search your hotel, open Reviews, Write a review, and copy the link. Low ratings stay private and alert the front desk."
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
