import { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Pencil, Plus, Trash2, Waves } from 'lucide-react';
import { rupees } from '../lib/money.js';
import { useSocketEvents } from '../lib/useSocket.js';
import { addDays, dayChip, dayLong, FACILITY_KIND, FACILITY_STATUS, rangeLabel, slotLabel, time12 } from '../lib/booking.js';
import { staffAlert } from '../lib/alerts.js';
import { toast } from '../lib/toast.js';
import Modal from '../components/Modal.jsx';
import Field from '../components/Field.jsx';

const localToday = () => new Date().toLocaleDateString('en-CA');
const MINUTES = [30, 45, 60, 90, 120, 180];

// Buttons for each booking status.
const ACTIONS = {
  confirmed: [['arrived', 'Arrived'], ['no_show', 'No-show'], ['cancelled', 'Cancel']],
  arrived: [['completed', 'Done']],
  no_show: [['confirmed', 'Restore'], ['cancelled', 'Cancel']],
  completed: [],
  cancelled: [],
};

/** Pool, gym and spa bookings for a day, and the list guests can book from (front desk). */
export default function Facilities({ call, socket }) {
  const today = localToday();
  const [date, setDate] = useState(today);
  const [bookings, setBookings] = useState(null);
  const [list, setList] = useState(null);
  const [editing, setEditing] = useState(null); // one of the list, or {} for new

  const loadBookings = useCallback(() => {
    call(`/api/staff/facilities/bookings?date=${date}`).then(setBookings).catch(() => setBookings([]));
  }, [call, date]);
  const loadList = useCallback(() => call('/api/staff/facilities').then(setList).catch(() => setList([])), [call]);
  useEffect(() => { loadBookings(); }, [loadBookings]);
  useEffect(() => { loadList(); }, [loadList]);
  useSocketEvents(socket, { 'facility:booked': loadBookings, 'facility:updated': loadBookings, connect: loadBookings }, [loadBookings]);

  const run = async (fn, after) => {
    try { await fn(); } catch (err) { toast(err.message, 'error'); }
    after();
  };
  const setStatus = (b, status) => {
    if (status === 'cancelled' && !window.confirm(`Cancel ${b.name} for Room ${b.roomNumber}? The guest will be told${b.pricePaise ? ' and it will be removed from their bill' : ''}.`)) return;
    run(() => call(`/api/staff/facilities/bookings/${b.id}`, { method: 'PATCH', body: { status } }), loadBookings);
  };
  const save = async (f, id) => {
    await call(id ? `/api/staff/facilities/${id}` : '/api/staff/facilities', { method: id ? 'PUT' : 'POST', body: f });
    setEditing(null);
    loadList();
  };
  const remove = (f) => {
    if (window.confirm(`Remove ${f.name} from the list?`)) run(() => call(`/api/staff/facilities/${f.id}`, { method: 'DELETE' }), loadList);
  };

  const active = (bookings || []).filter((b) => b.status !== 'cancelled');
  const guests = active.filter((b) => b.status !== 'no_show').reduce((n, b) => n + b.people, 0);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Pool, gym &amp; spa</h1>
          <p className="muted">{dayLong(date)} · {active.length} booking{active.length === 1 ? '' : 's'} · {guests} guests</p>
        </div>
        <div className="day-nav">
          <button className="icon-btn" onClick={() => setDate(addDays(date, -1))} aria-label="Previous day"><ChevronLeft size={20} /></button>
          <strong>{dayChip(date, today)}</strong>
          <button className="icon-btn" onClick={() => setDate(addDays(date, 1))} aria-label="Next day"><ChevronRight size={20} /></button>
          {date !== today && <button className="btn btn-ghost btn-sm" onClick={() => setDate(today)}>Today</button>}
        </div>
      </div>

      {bookings === null ? <span className="spinner" /> : !bookings.length ? (
        <div className="empty-card"><Waves size={22} /><p>No pool, gym or spa bookings on this day.</p></div>
      ) : (
        <div className="list-card">
          {bookings.map((b) => (
            <div key={b.id} className={`list-row ${['cancelled', 'completed', 'no_show'].includes(b.status) ? 'dim' : ''}`}>
              <span className="list-row-time">{time12(b.startLocal.slice(11))}</span>
              <div className="list-row-main">
                <strong>{b.name} · {b.people} {b.people === 1 ? 'person' : 'people'}</strong>
                <span className="muted small">{rangeLabel(b.startLocal, b.endLocal, date)} · Room {b.roomNumber} · {b.guestName}{b.pricePaise ? ` · ${rupees(b.pricePaise)}` : ''}</span>
                {b.note && <span className="small">“{b.note}”</span>}
              </div>
              <div className="list-row-side">
                <span className={`status status-${FACILITY_STATUS[b.status].tone}`}>{FACILITY_STATUS[b.status].label}</span>
                {ACTIONS[b.status].map(([status, text]) => (
                  <button key={status} className={`btn btn-sm ${status === 'arrived' || status === 'completed' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setStatus(b, status)}>{text}</button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="page-head" style={{ marginTop: 28 }}>
        <div>
          <h2 className="section-title" style={{ margin: 0 }}>What guests can book</h2>
          <p className="muted small">A price is added to the room bill. A no-show keeps the charge; Cancel removes it.</p>
        </div>
        <button className="btn btn-primary" onClick={() => setEditing({})}><Plus size={16} /> Add</button>
      </div>
      {list === null ? <span className="spinner" /> : !list.length ? (
        <div className="empty-card">
          <Waves size={22} />
          <p>Nothing yet. Add your pool, gym or spa, or start with one example of each. The examples stay off until you check the times and prices and switch them on.</p>
          <button className="btn btn-secondary" onClick={() => run(() => call('/api/staff/facilities/sample', { method: 'POST' }), loadList)}>Add examples</button>
        </div>
      ) : (
        <div className="list-card">
          {list.map((f) => {
            const { Icon, label } = FACILITY_KIND[f.kind];
            return (
              <div key={f.id} className={`list-row fleet-row ${f.active ? '' : 'dim'}`}>
                <div className="vehicle-icon"><Icon size={20} /></div>
                <div className="list-row-main">
                  <strong>{f.name} <span className="muted">· {label}</span></strong>
                  <span className="muted small">{time12(f.open)} – {time12(f.close)} · {slotLabel(f.minutes)} · up to {f.capacity} at a time · {f.pricePaise ? `${rupees(f.pricePaise)} per person` : 'Free'}</span>
                  {f.note && <span className="small">{f.note}</span>}
                </div>
                <div className="list-row-side">
                  <label className="switch" title="Guests can book it">
                    <input type="checkbox" checked={f.active} onChange={() => run(() => save({ ...f, active: !f.active }, f.id), loadList)} />
                    <span /> {f.active ? 'On' : 'Off'}
                  </label>
                  <button className="icon-btn" aria-label={`Edit ${f.name}`} onClick={() => setEditing(f)}><Pencil size={16} /></button>
                  <button className="icon-btn" aria-label={`Remove ${f.name}`} onClick={() => remove(f)}><Trash2 size={16} /></button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {editing && <FacilityModal facility={editing} onClose={() => setEditing(null)} onSave={save} />}
    </div>
  );
}

function FacilityModal({ facility, onClose, onSave }) {
  const [f, setF] = useState({
    kind: 'pool', name: '', note: '', open: '07:00', close: '19:00', minutes: 60, capacity: 10, active: true,
    ...facility,
    price: facility.pricePaise ? String(facility.pricePaise / 100) : '',
  });
  const [busy, setBusy] = useState(false);
  const set = (k, value) => setF((x) => ({ ...x, [k]: value }));

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const { price, id, pricePaise, ...rest } = f;
      await onSave({ ...rest, minutes: Number(f.minutes), capacity: Number(f.capacity), pricePaise: Math.round(Number.parseFloat(price || '0') * 100) }, facility.id);
      toast('Saved', 'success');
    } catch (err) {
      toast(err.message, 'error');
      setBusy(false);
    }
  };

  return (
    <Modal title={facility.id ? `Edit ${facility.name}` : 'Add a pool, gym or spa'} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <div className="segmented">
          {Object.entries(FACILITY_KIND).map(([k, { label, Icon }]) => (
            <button key={k} type="button" aria-pressed={f.kind === k} className={f.kind === k ? 'on' : ''} onClick={() => set('kind', k)}><Icon size={16} /> {label}</button>
          ))}
        </div>
        <Field label="Name guests see"><input className="input" value={f.name} onChange={(e) => set('name', e.target.value)} required maxLength={60} placeholder={{ pool: 'e.g. Rooftop pool', gym: 'e.g. Gym', spa: 'e.g. Head massage' }[f.kind]} /></Field>
        <div className="row-2">
          <Field label="Opens"><input className="input" type="time" value={f.open} onChange={(e) => set('open', e.target.value)} required /></Field>
          <Field label="Closes"><input className="input" type="time" value={f.close} onChange={(e) => set('close', e.target.value)} required /></Field>
        </div>
        <div className="row-2">
          <Field label="One slot lasts">
            <select className="input" value={f.minutes} onChange={(e) => set('minutes', e.target.value)}>
              {[...new Set([...MINUTES, Number(f.minutes)])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{m} minutes</option>)}
            </select>
          </Field>
          <Field label="Guests at the same time"><input className="input" type="number" min="1" max="500" value={f.capacity} onChange={(e) => set('capacity', e.target.value)} required /></Field>
        </div>
        <Field label="Price per person (₹, before GST)" hint='Leave empty if it is free. GST uses the "Other charges" rate in Settings.'>
          <input className="input" type="number" min="0" max="40000" step="0.01" value={f.price} onChange={(e) => set('price', e.target.value)} placeholder="Free" />
        </Field>
        <Field label="Note for guests (optional)"><input className="input" value={f.note} onChange={(e) => set('note', e.target.value)} maxLength={200} placeholder="e.g. Towels at the pool. Children with an adult." /></Field>
        <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => set('active', e.target.checked)} /> Guests can book it</label>
        <button className="btn btn-primary btn-block" disabled={busy}>{busy ? <span className="spinner spinner-light" /> : 'Save'}</button>
      </form>
    </Modal>
  );
}

export const alertFacilityBooked = (b) => staffAlert(`${b.name} booked · Room ${b.roomNumber}`, `${b.people} ${b.people === 1 ? 'person' : 'people'}, ${rangeLabel(b.startLocal, b.endLocal)}`);
