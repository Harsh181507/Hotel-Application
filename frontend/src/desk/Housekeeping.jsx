import { useCallback, useEffect, useMemo, useState } from 'react';
import { BellOff, Flag, User, Play, CheckCircle2, ShieldCheck, Brush, Sunrise, BedDouble, Ban, ListChecks, UserPlus, Undo2 } from 'lucide-react';
import { useSocketEvents } from '../lib/useSocket.js';
import { canAssign, HK_STATUS } from '../lib/requestTypes.js';
import { timeAgo } from '../lib/format.js';
import { toast } from '../lib/toast.js';
import Modal from '../components/Modal.jsx';
import Field from '../components/Field.jsx';
import { AssignSheet, DeclineSheet, ModeSwitch } from './HkParts.jsx';

export default function Housekeeping({ call, socket, role, staffId, hk, onHk }) {
  const desk = canAssign(role); // front desk and housekeeping manager: the whole hotel
  const [rooms, setRooms] = useState(null);
  const [staff, setStaff] = useState([]);
  const [filter, setFilter] = useState('todo');
  const [floor, setFloor] = useState('');
  const [selected, setSelected] = useState(null);
  const [showAll, setShowAll] = useState(false);
  const [declining, setDeclining] = useState(null);
  const [picked, setPicked] = useState(null); // room ids while choosing several rooms
  const [giving, setGiving] = useState(null); // rooms for one person

  const load = useCallback(() => {
    call('/api/staff/housekeeping/rooms').then(setRooms).catch(() => setRooms([]));
    if (desk) call('/api/staff/housekeeping/staff').then(setStaff).catch(() => {});
  }, [call, desk]);

  useEffect(() => { load(); }, [load]);
  useSocketEvents(socket, {
    'room:updated': (room) => setRooms((list) => list?.map((r) => (r.id === room.id ? room : r)) ?? list),
    'stay:updated': load, 'hk:changed': load,
    connect: load,
  }, [load]);

  const setStatus = async (room, status, note) => {
    try {
      const updated = await call(`/api/staff/housekeeping/rooms/${room.id}/status`, { method: 'POST', body: { status, note } });
      setRooms((list) => list.map((r) => (r.id === updated.id ? updated : r)));
      setSelected((s) => (s && s.id === updated.id ? updated : s));
      if (status === 'clean') toast(updated.hk_status === 'inspect' ? `Room ${room.number} sent for inspection` : `Room ${room.number} is ready`, 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  const dailyRound = async () => {
    if (!window.confirm('Mark every occupied room (not on Do-not-disturb) for its daily cleaning?')) return;
    const { marked } = await call('/api/staff/housekeeping/daily', { method: 'POST' });
    toast(`${marked} room${marked === 1 ? '' : 's'} added to today's cleaning`, 'success');
    load();
  };

  const floors = useMemo(() => [...new Set((rooms || []).map((r) => r.floor).filter(Boolean))].sort((a, b) => a - b), [rooms]);
  if (rooms === null) return <div className="page"><div className="chat-empty"><span className="spinner" /></div></div>;

  const count = (s) => rooms.filter((r) => r.hk_status === s).length;

  // ---------- Housekeeper: my rooms ----------
  if (!desk) {
    // My rooms plus rooms nobody has yet (whoever starts cleaning one takes it).
    const mine = rooms.filter((r) => r.hk_status !== 'ready' && (showAll || r.hk_assigned_to === staffId || (!r.hk_assigned_to && !hk.manual)));
    return (
      <div className="page">
        <h1 className="page-title">My rooms</h1>
        <p className="muted">{mine.length ? 'Priority rooms are at the top.' : hk.manual ? 'No rooms for you right now. The manager gives them out.' : 'All your rooms are clean. Great work!'}</p>
        <label className="check pad"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show rooms of other housekeepers too</label>
        <div className="hk-list">
          {mine.map((r) => { const others = hk.manual && r.hk_assigned_to !== staffId; return (
            <div key={r.id} className={`hk-card status-border-${HK_STATUS[r.hk_status].tone}`}>
              <div className="hk-card-top">
                <span className="hk-number">{r.number}</span>
                <span className={`status status-${HK_STATUS[r.hk_status].tone}`}>{HK_STATUS[r.hk_status].label}</span>
              </div>
              <div className="hk-flags">
                {r.hk_priority && <span className="flag flag-red"><Flag size={13} /> Priority</span>}
                {r.dnd && <span className="flag"><BellOff size={13} /> Do not disturb</span>}
                <span className="flag"><BedDouble size={13} /> {r.occupied ? 'Guest staying' : 'Empty'}</span>
                {r.hk_assigned_to !== staffId && <span className="flag"><User size={13} /> {r.hk_assigned_name || 'Not assigned yet'}</span>}
              </div>
              {r.hk_note && <p className="hk-note">{r.hk_note}</p>}
              <div className="hk-actions">
                {!others && r.hk_status === 'dirty' && (
                  <button className="btn btn-primary btn-block btn-lg" disabled={r.dnd} onClick={() => setStatus(r, 'cleaning')}>
                    <Play size={18} /> {r.dnd ? 'Guest asked not to disturb' : 'Start cleaning'}
                  </button>
                )}
                {!others && r.hk_status === 'cleaning' && (
                  <button className="btn btn-primary btn-block btn-lg" onClick={() => setStatus(r, 'clean')}><CheckCircle2 size={18} /> Done cleaning</button>
                )}
                {r.hk_status === 'inspect' && <p className="muted small center">Waiting for {hk.hasManager ? 'the manager' : 'the front desk'} to check it.</p>}
                {r.hk_assigned_to === staffId && (r.hk_status === 'dirty' || r.hk_status === 'cleaning') && (
                  <button className="btn btn-ghost btn-sm btn-block" onClick={() => setDeclining(r)}><Ban size={14} /> Can’t do it</button>
                )}
              </div>
            </div>
          ); })}
        </div>
        {declining && (
          <DeclineSheet call={call} title={`Room ${declining.number}: can’t do it`} path={`/api/staff/housekeeping/rooms/${declining.id}/decline`} onClose={() => setDeclining(null)} onDone={load} />
        )}
      </div>
    );
  }

  // ---------- Front desk: whole-hotel board ----------
  const visible = rooms.filter((r) => (filter === 'todo' ? r.hk_status !== 'ready' : filter === 'all' || r.hk_status === filter)
    && (!floor || r.floor === floor));

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Housekeeping</h1>
          <p className="muted">{count('dirty')} to clean · {count('cleaning')} being cleaned · {count('inspect')} to check · {count('ready')} ready</p>
        </div>
        <div className="row-actions">
          <button className="btn btn-secondary" onClick={() => setPicked(picked ? null : [])}><ListChecks size={16} /> {picked ? 'Stop choosing' : 'Give several rooms'}</button>
          <button className="btn btn-secondary" onClick={dailyRound}><Sunrise size={16} /> Start daily round</button>
        </div>
      </div>
      <ModeSwitch call={call} hk={hk} onHk={onHk} />
      {!staff.length && (
        <p className="alert alert-info">Add housekeepers in <strong>Team</strong> (with their floors) and rooms will be given to them automatically.</p>
      )}
      <div className="chips">
        {[['todo', 'To do'], ['dirty', 'Dirty'], ['cleaning', 'Cleaning'], ['inspect', 'To check'], ['ready', 'Ready'], ['all', 'All']].map(([k, label]) => (
          <button key={k} className={`chip ${filter === k ? 'chip-active' : ''}`} onClick={() => setFilter(k)}>{label}</button>
        ))}
      </div>
      {floors.length > 1 && (
        <div className="chips chips-sub">
          <button className={`chip chip-sm ${!floor ? 'chip-active' : ''}`} onClick={() => setFloor('')}>All floors</button>
          {floors.map((f) => <button key={f} className={`chip chip-sm ${floor === f ? 'chip-active' : ''}`} onClick={() => setFloor(f)}>Floor {f}</button>)}
        </div>
      )}
      {picked && (
        <div className="pick-bar">
          <span><strong>{picked.length} chosen</strong><small className="muted"> Tap the rooms. Ready rooms you choose are marked for cleaning.</small></span>
          <button className="btn btn-ghost btn-sm" onClick={() => setPicked(visible.filter((r) => r.hk_status !== 'inspect').map((r) => r.id))}>Choose all shown</button>
          <button className="btn btn-primary btn-sm" disabled={!picked.length} onClick={() => setGiving(rooms.filter((r) => picked.includes(r.id)))}><UserPlus size={14} /> Give to…</button>
        </div>
      )}
      {visible.length === 0 && <p className="muted pad">Nothing here. {filter === 'todo' && 'Every room is ready.'}</p>}
      <div className="hk-grid">
        {visible.map((r) => (
          <button key={r.id} className={`hk-tile tone-${HK_STATUS[r.hk_status].tone} ${picked?.includes(r.id) ? 'picked' : ''}`} aria-pressed={picked ? picked.includes(r.id) : undefined}
            disabled={Boolean(picked) && r.hk_status === 'inspect'}
            onClick={() => (picked ? setPicked(picked.includes(r.id) ? picked.filter((x) => x !== r.id) : [...picked, r.id]) : setSelected(r))}>
            <span className="hk-tile-top">
              <strong>{r.number}</strong>
              <span className="hk-icons">
                {r.hk_priority && <Flag size={14} />}
                {r.dnd && <BellOff size={14} />}
                {r.occupied && <BedDouble size={14} />}
              </span>
            </span>
            <span className="hk-tile-status">{HK_STATUS[r.hk_status].short}</span>
            <span className="hk-tile-who">{r.hk_assigned_name || (r.hk_status === 'ready' ? '' : 'Unassigned')}</span>
          </button>
        ))}
      </div>

      {selected && !giving && (
        <RoomSheet room={selected} call={call} onStatus={setStatus} onGive={() => setGiving([selected])} onClose={() => setSelected(null)}
          onChanged={(updated) => { setRooms((list) => list.map((r) => (r.id === updated.id ? updated : r))); setSelected(updated); }} />
      )}
      {giving && (
        <AssignSheet call={call} title={giving.length === 1 ? `Room ${giving[0].number}` : `${giving.length} rooms`} detail={giving.length > 1 ? giving.map((r) => r.number).join(', ') : giving[0].hk_note}
          floor={new Set(giving.map((r) => r.floor)).size === 1 ? giving[0].floor : ''} not={giving.length === 1 ? giving[0].hk_declined_by : []} current={giving.length === 1 ? giving[0].hk_assigned_to : null}
          body={{ roomIds: giving.map((r) => r.id) }} onClose={() => setGiving(null)} onDone={() => { setPicked(null); setSelected(null); load(); }} />
      )}
    </div>
  );
}

function RoomSheet({ room, call, onStatus, onGive, onClose, onChanged }) {
  const [note, setNote] = useState(room.hk_note);
  const [backNote, setBackNote] = useState('');
  const patch = async (body) => {
    try {
      onChanged(await call(`/api/staff/housekeeping/rooms/${room.id}`, { method: 'PATCH', body }));
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  const s = HK_STATUS[room.hk_status];

  return (
    <Modal title={`Room ${room.number}`} onClose={onClose}>
      <div className="stack">
        <div className="hk-flags">
          <span className={`status status-${s.tone}`}>{s.label}</span>
          <span className="flag"><BedDouble size={13} /> {room.occupied ? 'Guest staying' : 'Empty'}</span>
          {room.dnd && <span className="flag"><BellOff size={13} /> Do not disturb</span>}
          <span className="muted small">updated {timeAgo(room.hk_updated_at)}</span>
        </div>
        {room.hk_decline_note && <p className="hk-note"><Ban size={14} /> {room.hk_decline_note}</p>}
        {room.hk_status === 'inspect' && (
          <Field label="Not clean enough? Say what is missing">
            <div className="row-inline">
              <input className="input" value={backNote} maxLength={200} onChange={(e) => setBackNote(e.target.value)} placeholder="e.g. Mirror and dustbin" />
              <button className="btn btn-secondary" onClick={() => onStatus(room, 'dirty', backNote)}><Undo2 size={14} /> Send back</button>
            </div>
          </Field>
        )}
        <div className="row-actions">
          {!['dirty', 'inspect'].includes(room.hk_status) && <button className="btn btn-secondary btn-sm" onClick={() => onStatus(room, 'dirty')}><Brush size={14} /> Needs cleaning</button>}
          {room.hk_status === 'dirty' && <button className="btn btn-secondary btn-sm" onClick={() => onStatus(room, 'cleaning')}><Play size={14} /> Cleaning started</button>}
          {room.hk_status !== 'ready' && <button className="btn btn-primary btn-sm" onClick={() => onStatus(room, 'ready')}><ShieldCheck size={14} /> {room.hk_status === 'inspect' ? 'Approve: ready' : 'Mark ready'}</button>}
        </div>
        <Field label="Housekeeper">
          <div className="row-inline hk-who">
            <strong>{room.hk_assigned_name || 'Nobody yet'}</strong>
            {room.hk_status !== 'inspect' && <button className="btn btn-secondary btn-sm" onClick={onGive}><UserPlus size={14} /> {room.hk_assigned_to ? 'Give to someone else' : 'Give to…'}</button>}
          </div>
        </Field>
        <label className="check"><input type="checkbox" checked={room.hk_priority} onChange={(e) => patch({ priority: e.target.checked })} /> Priority (clean first)</label>
        <Field label="Note for housekeeping">
          <div className="row-inline">
            <input className="input" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Extra bed needed" />
            <button className="btn btn-secondary" onClick={() => patch({ note })}>Save</button>
          </div>
        </Field>
      </div>
    </Modal>
  );
}
