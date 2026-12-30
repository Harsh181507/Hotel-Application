import { useCallback, useEffect, useState } from 'react';
import { useSocketEvents } from '../lib/useSocket.js';
import { toast } from '../lib/toast.js';
import { DutyButtons, ModeSwitch, PersonStatus } from './HkParts.jsx';

// The report goes back 7 days; older cleaning records are deleted.
const weekAgo = () => new Date(Date.now() - 7 * 864e5).toLocaleDateString('sv-SE');
const minutes = (n) => (n === null ? '–' : n < 1 ? 'under 1 min' : `${n} min`);

/** Who is on duty and what they have now, and the report of one day. Front desk and housekeeping manager. */
export default function Housekeepers({ call, socket, hk, onHk }) {
  const [people, setPeople] = useState(null);
  const [report, setReport] = useState([]);
  const [day, setDay] = useState('');
  const load = useCallback(() => {
    call('/api/staff/housekeeping/staff').then((list) => setPeople([...list].sort((a, b) => a.name.localeCompare(b.name)))).catch(() => setPeople([]));
    call(`/api/staff/housekeeping/report${day ? `?day=${day}` : ''}`).then(setReport).catch(() => setReport([]));
  }, [call, day]);
  useEffect(() => { load(); }, [load]);
  useSocketEvents(socket, { 'request:updated': load, 'room:updated': load, 'hk:changed': load, connect: load }, [load]);

  const setDuty = async (p, duty) => {
    try {
      await call('/api/staff/housekeeping/duty', { method: 'PUT', body: { staffId: p.id, duty } });
      load();
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  const total = report.reduce((n, r) => n + r.rooms + r.requests, 0);

  return (
    <div className="page">
      <h1 className="page-title">Housekeepers</h1>
      <ModeSwitch call={call} hk={hk} onHk={onHk} />
      {people === null && <div className="chat-empty"><span className="spinner" /></div>}
      {people?.length === 0 && <p className="alert alert-info">No housekeepers yet. The admin adds them in Team.</p>}
      <div className="team-list">
        {people?.map((p) => (
          <div key={p.id} className="team-row hk-person">
            <div className="avatar avatar-sm">{p.name.slice(0, 1).toUpperCase()}</div>
            <div className="team-info">
              <strong>{p.name}</strong>
              <span className="muted small">{[p.floors && `Floor ${p.floors}`, `${p.open_rooms} room${p.open_rooms === 1 ? '' : 's'}`, `${p.open_requests} request${p.open_requests === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}</span>
            </div>
            <PersonStatus person={p} />
            <DutyButtons duty={p.duty} onChoose={(duty) => duty !== p.duty && setDuty(p, duty)} />
          </div>
        ))}
      </div>

      <div className="page-head report-head">
        <div>
          <h2>Daily report</h2>
          <p className="muted small">{total} job{total === 1 ? '' : 's'} done</p>
        </div>
        <input className="input" type="date" aria-label="Day" min={weekAgo()} max={new Date().toLocaleDateString('sv-SE')} value={day || report[0]?.day || ''} onChange={(e) => setDay(e.target.value)} />
      </div>
      <div className="table-wrap">
        <table className="hk-report">
          <thead><tr><th>Housekeeper</th><th>Rooms cleaned</th><th>Time per room</th><th>Requests done</th><th>Time per request</th></tr></thead>
          <tbody>
            {report.map((r) => (
              <tr key={r.id}><td>{r.name}</td><td>{r.rooms}</td><td>{minutes(r.room_minutes)}</td><td>{r.requests}</td><td>{minutes(r.request_minutes)}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small">Time per room: from “Start cleaning” to “Done cleaning”. Time per request: from “Accept” to “Done”. The report goes back 7 days.</p>
    </div>
  );
}
