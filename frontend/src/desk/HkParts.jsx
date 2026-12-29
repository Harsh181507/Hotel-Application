import { useEffect, useState } from 'react';
import { Hand, Star, Zap } from 'lucide-react';
import { DUTY } from '../lib/requestTypes.js';
import { toast } from '../lib/toast.js';
import Modal from '../components/Modal.jsx';
import Field from '../components/Field.jsx';

/** Auto or Manual. Only shown once the hotel has a housekeeping manager. */
export function ModeSwitch({ call, hk, onHk }) {
  const [busy, setBusy] = useState(false);
  if (!hk.hasManager) return null;
  const choose = async (mode) => {
    if (mode === hk.mode) return;
    setBusy(true);
    try {
      const setup = await call('/api/staff/housekeeping/mode', { method: 'PUT', body: { mode } });
      onHk((h) => ({ ...h, ...setup }));
      toast(mode === 'manual' ? 'Manual: new jobs ring the manager first' : 'Auto: new jobs ring every housekeeper on duty', 'success');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="mode-card" aria-label="How jobs are given out">
      <div className="hk-switch" role="group">
        <button className={hk.mode === 'auto' ? 'on' : ''} aria-pressed={hk.mode === 'auto'} disabled={busy} onClick={() => choose('auto')}><Zap size={16} /> Auto</button>
        <button className={hk.mode === 'manual' ? 'on' : ''} aria-pressed={hk.mode === 'manual'} disabled={busy} onClick={() => choose('manual')}><Hand size={16} /> Manual</button>
      </div>
      <p className="muted small">
        {hk.mode === 'manual'
          ? 'New jobs ring the manager, who chooses one housekeeper. If nobody is chosen in 3 minutes, the app chooses.'
          : 'New jobs ring every housekeeper on duty. The first to accept takes it.'}
      </p>
    </section>
  );
}

/** The housekeeper's own switch, on top of every page. */
export function DutyBar({ call, duty, onChange }) {
  const choose = async (next) => {
    if (next === duty) return;
    try {
      onChange((await call('/api/staff/housekeeping/duty', { method: 'PUT', body: { duty: next } })).duty);
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  return (
    <div className={`duty-bar duty-${duty}`}>
      <DutyButtons duty={duty} onChoose={choose} />
      <span className="small">{{ on: 'You get new jobs.', break: 'No new jobs until you are back.', off: 'You get no jobs. Tap “On duty” when you start.' }[duty]}</span>
    </div>
  );
}

export function DutyButtons({ duty, onChoose }) {
  return (
    <div className="hk-switch hk-switch-sm" role="group">
      {[['on', 'On duty'], ['break', 'Break'], ['off', 'Off duty']].map(([key, label]) => (
        <button key={key} className={duty === key ? 'on' : ''} aria-pressed={duty === key} onClick={() => onChoose(key)}>{label}</button>
      ))}
    </div>
  );
}

const jobsText = (p) => (p.duty !== 'on' ? DUTY[p.duty].label : p.jobs === 0 ? 'Free' : `Busy, ${p.jobs} job${p.jobs === 1 ? '' : 's'}`);
const toneOf = (p) => (p.duty === 'off' ? 'grey' : p.duty === 'break' ? 'amber' : p.jobs === 0 ? 'green' : 'blue');
export const PersonStatus = ({ person }) => <span className={`status status-${toneOf(person)}`}>{jobsText(person)}</span>;

/** Choose one housekeeper by name. body: { requestIds } or { roomIds }. not: people who already said they can't. */
export function AssignSheet({ call, title, detail, floor, not = [], current, body, onClose, onDone }) {
  const [people, setPeople] = useState(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const skip = not.join(',');
  useEffect(() => {
    call(`/api/staff/housekeeping/staff?${new URLSearchParams({ floor: floor || '', not: skip })}`).then(setPeople).catch(() => setPeople([]));
  }, [call, floor, skip]);

  const give = async (p) => {
    setBusy(true);
    try {
      await call('/api/staff/housekeeping/assign', { method: 'POST', body: { ...body, staffId: p.id, note } });
      toast(`Given to ${p.name}`, 'success');
      onDone();
      onClose();
    } catch (err) {
      toast(err.message, 'error');
      setBusy(false);
    }
  };

  return (
    <Modal title={title} onClose={onClose}>
      <div className="stack">
        {detail && <p className="request-details assign-detail">{detail}</p>}
        <Field label="Note for the housekeeper (optional)">
          <input className="input" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="e.g. 2 bath towels" />
        </Field>
        <div>
          <span className="field-label">Who should do it?</span>
          {people === null && <div className="chat-empty"><span className="spinner" /></div>}
          {people?.length === 0 && <p className="muted">No housekeepers yet. Add them in Team.</p>}
          <div className="person-list">
            {people?.map((p) => (
              <button key={p.id} className={`person ${p.suggested && p.id !== current ? 'best' : ''}`} disabled={busy || p.duty !== 'on' || p.id === current} onClick={() => give(p)}>
                <span className="avatar avatar-sm">{p.name.slice(0, 1).toUpperCase()}</span>
                <span className="person-info">
                  <strong>{p.name}</strong>
                  <small className="muted">
                    {p.id === current ? 'Has it now' : not.includes(p.id) ? 'Said they can’t do it' : [p.suggested && 'Best choice', p.floors && `floor ${p.floors}`].filter(Boolean).join(' · ')}
                  </small>
                </span>
                {p.suggested && p.id !== current && <Star size={16} aria-hidden="true" />}
                <PersonStatus person={p} />
              </button>
            ))}
          </div>
        </div>
      </div>
    </Modal>
  );
}

const REASONS = ['I am busy with another room', 'I am on another floor', 'The guest asked me to come later', 'Something is missing', 'My shift is over'];

export function DeclineSheet({ call, title, path, onClose, onDone }) {
  const [other, setOther] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async (reason) => {
    setBusy(true);
    try {
      await call(path, { method: 'POST', body: { reason } });
      toast('Handed back', 'success');
      onDone();
      onClose();
    } catch (err) {
      toast(err.message, 'error');
      setBusy(false);
    }
  };
  return (
    <Modal title={title} onClose={onClose}>
      <div className="stack">
        <p className="muted">Why? The job then goes to somebody else.</p>
        <div className="person-list">
          {REASONS.map((r) => <button key={r} className="person" disabled={busy} onClick={() => send(r)}>{r}</button>)}
        </div>
        <form className="row-inline" onSubmit={(e) => { e.preventDefault(); if (other.trim()) send(other.trim()); }}>
          <input className="input" value={other} maxLength={200} onChange={(e) => setOther(e.target.value)} placeholder="Another reason" />
          <button className="btn btn-secondary" disabled={busy || !other.trim()}>Send</button>
        </form>
      </div>
    </Modal>
  );
}
