import { useCallback, useEffect, useState } from 'react';
import { CalendarCheck, Minus, Plus, Users } from 'lucide-react';
import { rupees } from '../lib/money.js';
import { useSocketEvents } from '../lib/useSocket.js';
import { dayChip, dayLong, FACILITY_KIND, FACILITY_STATUS, rangeLabel, slotLabel, time12 } from '../lib/booking.js';
import { toast } from '../lib/toast.js';
import QuickTexts from '../components/QuickTexts.jsx';
import { DayChips } from './GuestBook.jsx';

const persons = (n) => `${n} ${n === 1 ? 'person' : 'people'}`;

/** Guests book a slot in the swimming pool, the gym or the spa. */
export default function FacilityBooking({ call, socket, info, active, kind }) {
  const today = info.today;
  const [list, setList] = useState(null);
  const [chosen, setChosen] = useState(null);
  const [date, setDate] = useState(today);
  const [people, setPeople] = useState(1);
  const [day, setDay] = useState(null); // { of: "id date", slots }
  const [time, setTime] = useState(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [mine, setMine] = useState([]);
  const { label, Icon } = FACILITY_KIND[kind];

  const f = list?.find((x) => x.id === chosen) ?? list?.[0];
  const id = f?.id;
  const of = `${id} ${date}`;

  const loadList = useCallback(() => call('/api/guest/facilities').then((all) => setList(all.filter((x) => x.kind === kind))).catch(() => setList([])), [call, kind]);
  const loadMine = useCallback(() => call('/api/guest/facilities/bookings').then((all) => setMine(all.filter((b) => b.kind === kind))).catch(() => {}), [call, kind]);
  const loadSlots = useCallback(() => {
    if (!id) return;
    const key = `${id} ${date}`;
    call(`/api/guest/facilities/${id}/slots?date=${date}`).then((d) => setDay({ of: key, slots: d.slots })).catch(() => setDay({ of: key, slots: [] }));
  }, [call, id, date]);

  useEffect(() => { if (active) { loadList(); loadMine(); } }, [active, loadList, loadMine]);
  useEffect(() => { if (active) loadSlots(); }, [active, loadSlots]);
  useEffect(() => { setTime(null); }, [id, date, people]);
  useEffect(() => { if (f) setPeople((n) => Math.min(n, f.capacity)); }, [f]);
  useSocketEvents(socket, { 'facility:updated': () => { loadSlots(); loadMine(); } }, [loadSlots, loadMine]);

  const gst = info.taxes.otherPct ? ` + ${info.taxes.otherPct}% GST` : '';

  const book = async () => {
    const price = f.pricePaise * people;
    if (price && !window.confirm(`Book ${f.name} for ${persons(people)}, ${dayLong(date)} ${time12(time)}, for ${rupees(price)}${gst}? It will be added to your room bill.`)) return;
    setBusy(true);
    try {
      await call('/api/guest/facilities/bookings', { method: 'POST', body: { facilityId: f.id, date, time, people, note } });
      toast(`${f.name} booked for ${time12(time)}`, 'success');
      setTime(null);
      setNote('');
      loadMine();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setBusy(false);
      loadSlots();
    }
  };

  const cancel = async (b) => {
    if (!window.confirm(`Cancel ${b.name} on ${rangeLabel(b.startLocal, b.endLocal)}?`)) return;
    try {
      await call(`/api/guest/facilities/bookings/${b.id}/cancel`, { method: 'POST' });
    } catch (err) {
      toast(err.message, 'error');
    }
    loadMine();
    loadSlots();
  };

  const upcoming = mine.filter((b) => (b.status === 'confirmed' || b.status === 'arrived') && new Date(b.endsAt) > new Date());
  const slots = day?.of === of ? day.slots : null;

  return (
    <div className="booking">
      {list === null ? <span className="spinner" /> : !f ? (
        <div className="empty-card"><Icon size={22} /><p>{label} booking is closed right now. Please message the front desk.</p></div>
      ) : (
        <>
          {list.length > 1 && <h3 className="booking-label">Choose</h3>}
          <div className="vehicle-list" role={list.length > 1 ? 'radiogroup' : undefined}>
            {list.map((x) => (
              <button
                key={x.id} type="button" role={list.length > 1 ? 'radio' : undefined} aria-checked={list.length > 1 ? x.id === id : undefined}
                className={`vehicle-card facility-card ${list.length > 1 && x.id === id ? 'on' : ''}`} onClick={() => setChosen(x.id)}
              >
                <span className="vehicle-top">
                  <span className="vehicle-icon"><Icon size={22} /></span>
                  <span className="vehicle-info">
                    <strong>{x.name}</strong>
                    <span className="muted small">{time12(x.open)} – {time12(x.close)} · {slotLabel(x.minutes)}</span>
                    {x.note && <span className="muted small">{x.note}</span>}
                  </span>
                  <span className="vehicle-price">
                    <strong>{x.pricePaise ? rupees(x.pricePaise) : 'Free'}</strong>
                    {x.pricePaise > 0 && <span className="muted small">per person</span>}
                  </span>
                </span>
              </button>
            ))}
          </div>

          <h3 className="booking-label">Day</h3>
          <DayChips today={today} value={date} onChange={setDate} />

          <h3 className="booking-label">Guests</h3>
          <div className="stepper stepper-wide">
            <button type="button" onClick={() => setPeople((n) => Math.max(1, n - 1))} aria-label="Fewer people"><Minus size={16} /></button>
            <span><Users size={16} /> {persons(people)}</span>
            <button type="button" onClick={() => setPeople((n) => Math.min(f.capacity, n + 1))} aria-label="More people"><Plus size={16} /></button>
          </div>

          <h3 className="booking-label">Time</h3>
          {!slots ? <span className="spinner" /> : slots.every((s) => s.left < people) ? (
            <p className="alert alert-info">No free time for {persons(people)} on this day. Please try another day.</p>
          ) : (
            <div className="slot-grid">
              {slots.map((s) => (
                <button key={s.time} type="button" className={`slot ${time === s.time ? 'on' : ''}`} disabled={s.left < people} onClick={() => setTime(s.time)}>
                  {time12(s.time)}
                  {s.left > 0 && <small>{s.left} left</small>}
                </button>
              ))}
            </div>
          )}
          <p className="muted small">Greyed-out times are full (or already past).</p>

          {time && (
            <>
              <QuickTexts kind={kind} value={note} onChange={setNote} maxLength={300} label="Common requests" />
              <textarea className="input" rows={2} maxLength={300} placeholder="Anything we should know? (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
              <button className="btn btn-primary btn-block btn-lg" disabled={busy} onClick={book}>
                {busy ? <span className="spinner spinner-light" /> : `Book ${dayChip(date, today)} ${time12(time)} · ${f.pricePaise ? `${rupees(f.pricePaise * people)}${gst && ' + GST'}` : 'Free'}`}
              </button>
            </>
          )}
        </>
      )}

      {upcoming.length > 0 && (
        <div className="my-bookings">
          <h3>Your {label.toLowerCase()} bookings</h3>
          {upcoming.map((b) => (
            <div key={b.id} className="booking-card">
              <CalendarCheck size={20} />
              <div>
                <strong>{b.name}</strong>
                <span className="muted small">{rangeLabel(b.startLocal, b.endLocal)}</span>
                <span className="muted small">{persons(b.people)}{b.pricePaise ? ` · ${rupees(b.pricePaise)}` : ''}{b.note ? ` · ${b.note}` : ''}</span>
              </div>
              <span className={`status status-${FACILITY_STATUS[b.status].tone}`}>{FACILITY_STATUS[b.status].label}</span>
              {b.status === 'confirmed' && new Date(b.startsAt) > new Date() && <button className="link-btn" onClick={() => cancel(b)}>Cancel</button>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
