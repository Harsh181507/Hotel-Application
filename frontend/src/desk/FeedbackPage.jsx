import { useCallback, useEffect, useState } from 'react';
import { Star, Copy } from 'lucide-react';
import { useSocketEvents } from '../lib/useSocket.js';
import { toast } from '../lib/toast.js';

const when = (iso) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export function Stars({ value, size = 15 }) {
  return (
    <span className="stars-small" aria-label={`${value} of 5 stars`}>
      {[1, 2, 3, 4, 5].map((n) => <Star key={n} size={size} className={n <= value ? 'on' : ''} />)}
    </span>
  );
}

// What guests said after checking out. Low ratings are private: only staff see them.
export default function FeedbackPage({ call, socket }) {
  const [days, setDays] = useState(30);
  const [data, setData] = useState(null);
  const [filter, setFilter] = useState('answered');

  const load = useCallback(() => call(`/api/staff/feedback?days=${days}`).then(setData).catch((e) => toast(e.message, 'error')), [call, days]);
  useEffect(() => { load(); }, [load]);
  useSocketEvents(socket, { 'feedback:new': load, 'stay:updated': load }, [load]);

  const copy = async (token) => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/feedback/${token}`);
      toast('Link copied. Send it to the guest on WhatsApp or SMS.');
    } catch { toast('Could not copy'); }
  };

  if (!data) return <div className="page"><div className="chat-empty"><span className="spinner" /></div></div>;
  const items = data.items.filter((f) => (filter === 'answered' ? f.submitted_at
    : filter === 'low' ? f.submitted_at && f.rating < data.happyRating : !f.submitted_at));

  return (
    <div className="page">
      <div className="page-head">
        <h1>Feedback</h1>
        <select className="input input-sm" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period">
          <option value={7}>Last 7 days</option>
          <option value={30}>Last 30 days</option>
          <option value={90}>Last 90 days</option>
          <option value={365}>Last year</option>
        </select>
      </div>

      <div className="fb-tiles">
        <div className="fb-tile"><span>Average</span><strong>{data.average ?? '–'}{data.average ? <small> / 5</small> : null}</strong>{data.average ? <Stars value={Math.round(data.average)} /> : null}</div>
        <div className="fb-tile"><span>Answered</span><strong>{data.answered}<small> of {data.sent}</small></strong><em>{data.sent ? Math.round((data.answered / data.sent) * 100) : 0}% of guests</em></div>
        <div className="fb-tile good"><span>Happy (4–5 ★)</span><strong>{data.happy}</strong><em>invited to review</em></div>
        <div className="fb-tile bad"><span>Unhappy (1–3 ★)</span><strong>{data.unhappy}</strong><em>kept private</em></div>
      </div>

      <div className="tabs-row">
        {[['answered', 'Answers'], ['low', 'Needs attention'], ['waiting', 'Not answered yet']].map(([k, l]) => (
          <button key={k} className={`chip ${filter === k ? 'chip-active' : ''}`} onClick={() => setFilter(k)}>{l}</button>
        ))}
      </div>

      {!items.length && <p className="muted fb-empty">{filter === 'waiting' ? 'Every guest has answered.' : 'No feedback yet. Guests get the form when they check out.'}</p>}

      <div className="fb-list">
        {items.map((f) => (
          <div key={f.id} className={`fb-item ${f.submitted_at && f.rating < data.happyRating ? 'fb-low' : ''}`}>
            <div className="fb-item-head">
              <strong>{f.guest_name}</strong>
              <span className="muted small">Room {f.room_number} · {when(f.submitted_at || f.created_at)}</span>
            </div>
            {f.submitted_at ? (
              <>
                <Stars value={f.rating} />
                {f.comment ? <p className="fb-comment">{f.comment}</p> : <p className="muted small">No comment</p>}
              </>
            ) : (
              <div className="fb-wait">
                <span className="muted small">{f.expired ? 'Link expired' : 'Checked out, not answered yet'}</span>
                {!f.expired && <button className="btn btn-ghost btn-sm" onClick={() => copy(f.token)}><Copy size={14} /> Copy link</button>}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
