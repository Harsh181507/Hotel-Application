import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CheckCircle2, XCircle, RotateCcw, Hand, AlarmClock, UserRound, UserPlus, Ban, MessageSquareText } from 'lucide-react';
import { useSocketEvents } from '../lib/useSocket.js';
import { canAssign, DEPARTMENTS, isDeskRole, requestType, STATUS } from '../lib/requestTypes.js';
import { timeAgo } from '../lib/format.js';
import { isActive, putRequest } from '../lib/lists.js';
import { toast } from '../lib/toast.js';
import { AssignSheet, DeclineSheet, ModeSwitch } from './HkParts.jsx';

const FILTERS = [
  { key: 'open', label: 'New' },
  { key: 'in_progress', label: 'Accepted' },
  { key: 'late', label: 'Late' },
  { key: 'done', label: 'Done' },
  { key: '', label: 'All' },
];

// Guest requests routed to departments. Department staff only ever get
// their own department's tasks (the server enforces it).
export default function Tasks({ call, socket, role, staffId, hk, onHk }) {
  const desk = isDeskRole(role);
  const manager = role === 'hk_manager';
  const [giving, setGiving] = useState(null);
  const [declining, setDeclining] = useState(null);
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState('open');
  // The red bar links here with ?show=late.
  useEffect(() => {
    if (params.get('show') === 'late') { setFilter('late'); setParams({}, { replace: true }); }
  }, [params, setParams]);
  const [dept, setDept] = useState('');
  const [items, setItems] = useState(null);

  const load = useCallback(() => {
    const q = new URLSearchParams();
    if (filter) q.set('status', filter);
    if (desk && dept) q.set('department', dept);
    call(`/api/staff/requests?${q}`).then(setItems).catch(() => setItems([]));
  }, [call, filter, dept, desk]);

  useEffect(() => { load(); }, [load]);
  // A changed request is put in this list, or taken out of it, without downloading the list again.
  // Not for housekeepers: which jobs they see is decided by the server.
  const apply = useCallback((q) => {
    if (role === 'housekeeping') { load(); return; }
    setItems((list) => putRequest(list, q, (r) => (!dept || !desk || r.department === dept)
      && (!filter || (filter === 'late' ? isActive(r) && Boolean(r.escalated_at || (manager && r.hk_late_at)) : r.status === filter))));
  }, [role, load, dept, desk, filter, manager]);
  useSocketEvents(socket, {
    'request:new': apply, 'request:updated': apply, 'request:escalated': apply, 'hk:changed': load, connect: load,
  }, [load, apply]);

  const setStatus = async (r, status, verb) => {
    try {
      const saved = await call(`/api/staff/requests/${r.id}`, { method: 'PATCH', body: { status } });
      toast(`Room ${r.room_number}: ${verb}`, 'success');
      apply(saved);
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  return (
    <div className="page">
      <h1 className="page-title">{desk ? 'Tasks' : manager ? 'Guest requests' : `${DEPARTMENTS[role]} tasks`}</h1>
      {manager && <ModeSwitch call={call} hk={hk} onHk={onHk} />}
      <div className="chips">
        {FILTERS.map((f) => (
          <button key={f.key} className={`chip ${filter === f.key ? 'chip-active' : ''}`} onClick={() => setFilter(f.key)}>{f.label}</button>
        ))}
      </div>
      {desk && (
        <div className="chips chips-sub">
          {[['', 'All departments'], ...Object.entries(DEPARTMENTS)].map(([key, label]) => (
            <button key={key} className={`chip chip-sm ${dept === key ? 'chip-active' : ''}`} onClick={() => setDept(key)}>{label}</button>
          ))}
        </div>
      )}

      {items === null && <div className="chat-empty"><span className="spinner" /></div>}
      {items?.length === 0 && <p className="muted pad">{filter === 'open' ? 'All caught up. No new tasks.' : filter === 'late' ? 'Nothing is late.' : 'Nothing here.'}</p>}

      <div className="request-grid">
        {items?.map((r) => {
          const t = requestType(r.type);
          const late = (r.escalated_at || (manager && r.hk_late_at)) && (r.status === 'open' || r.status === 'in_progress');
          const mine = r.assigned_to === staffId;
          const active = r.status === 'open' || r.status === 'in_progress';
          const givable = active && r.department === 'housekeeping' && canAssign(role);
          const waiting = r.status === 'open' && r.assigned_name;
          return (
            <div key={r.id} className={`request-card ${late ? 'late' : ''}`}>
              <div className="request-top">
                <div className="request-type"><t.Icon size={18} /> {t.label}</div>
                {late ? <span className="status status-red"><AlarmClock size={12} /> {r.alert_level === 2 ? 'Urgent' : 'Late'}{r.status === 'in_progress' && ', accepted'}</span>
                  : <span className={`status status-${STATUS[r.status].tone}`}>{STATUS[r.status].label}</span>}
              </div>
              <div className="request-room">Room {r.room_number}</div>
              <div className="request-who">
                {r.guest_name} · {timeAgo(r.created_at)}{desk && ` · ${DEPARTMENTS[r.department]}`}
              </div>
              {r.details && <p className="request-details">{r.details}</p>}
              {r.assigned_name && (
                <div className="request-assigned"><UserRound size={14} /> {mine ? 'You' : r.assigned_name}{waiting && !mine && ', has not accepted yet'}</div>
              )}
              {active && mine && r.assign_note && <p className="hk-note"><MessageSquareText size={14} /> {r.assign_note}</p>}
              {r.status === 'open' && r.decline_note && <p className="hk-note"><Ban size={14} /> {r.decline_note}</p>}
              <div className="request-actions">
                {givable && (
                  <button className={`btn btn-sm ${r.assigned_to ? 'btn-secondary' : 'btn-primary'}`} onClick={() => setGiving(r)}>
                    <UserPlus size={14} /> {r.assigned_to ? 'Give to someone else' : 'Give to…'}
                  </button>
                )}
                {r.status === 'open' && !manager && (
                  <button className={`btn btn-sm ${givable ? 'btn-secondary' : 'btn-primary'}`} onClick={() => setStatus(r, 'in_progress', 'accepted')}><Hand size={14} /> Accept</button>
                )}
                {(r.status === 'open' || r.status === 'in_progress') && (
                  <button className={`btn btn-sm ${r.status === 'in_progress' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setStatus(r, 'done', 'done')}>
                    <CheckCircle2 size={14} /> Done
                  </button>
                )}
                {role === 'housekeeping' && mine && active && (
                  <button className="btn btn-ghost btn-sm" onClick={() => setDeclining(r)}><Ban size={14} /> Can’t do it</button>
                )}
                {(desk || manager) && active && (
                  <button className="btn btn-ghost btn-sm" onClick={() => setStatus(r, 'cancelled', 'cancelled')}><XCircle size={14} /> Cancel</button>
                )}
                {(desk || manager) && (r.status === 'done' || r.status === 'cancelled') && (
                  <button className="btn btn-ghost btn-sm" onClick={() => setStatus(r, 'open', 'reopened')}><RotateCcw size={14} /> Reopen</button>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {giving && (
        <AssignSheet call={call} title={`Room ${giving.room_number}: ${requestType(giving.type).label}`} detail={giving.details} floor={giving.floor}
          not={giving.declined_by} current={giving.assigned_to} body={{ requestIds: [giving.id] }} onClose={() => setGiving(null)} onDone={load} />
      )}
      {declining && (
        <DeclineSheet call={call} title={`Room ${declining.room_number}: can’t do it`} path={`/api/staff/requests/${declining.id}/decline`} onClose={() => setDeclining(null)} onDone={load} />
      )}
    </div>
  );
}
