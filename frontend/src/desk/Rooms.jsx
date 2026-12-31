import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { qrImage } from '../lib/qr.js';
import { Plus, UserPlus, KeyRound, QrCode, LogOut, Copy, Download, BellOff, Receipt } from 'lucide-react';
import { useSocketEvents } from '../lib/useSocket.js';
import { HK_STATUS } from '../lib/requestTypes.js';
import { downloadPdf } from '../lib/billshare.js';
import { rupees } from '../lib/money.js';
import { toast } from '../lib/toast.js';
import Modal from '../components/Modal.jsx';
import Field from '../components/Field.jsx';
import { SendModal } from './Bills.jsx';

export default function Rooms({ call, socket, isAdmin }) {
  const navigate = useNavigate();
  const [rooms, setRooms] = useState(null);
  const [checkinRoom, setCheckinRoom] = useState(null);
  const [credentials, setCredentials] = useState(null);
  const [qrRoom, setQrRoom] = useState(null);
  const [adding, setAdding] = useState(false);
  const [plan, setPlan] = useState(null);
  const [sendBill, setSendBill] = useState(null); // after checkout: first the bill on WhatsApp, then the rating
  const [askRating, setAskRating] = useState(null);

  const load = useCallback(() => {
    call('/api/staff/rooms').then(setRooms).catch(() => setRooms([]));
    if (isAdmin) call('/api/staff/subscription').then(setPlan).catch(() => {});
  }, [call, isAdmin]);

  useEffect(() => { load(); }, [load]);
  useSocketEvents(socket, { 'stay:updated': load, 'room:updated': load }, [load]);

  const newCode = async (room) => {
    if (!window.confirm(`Create a new code for room ${room.number}? The guest's phones will be logged out.`)) return;
    try {
      const res = await call(`/api/staff/stays/${room.stay.id}/new-code`, { method: 'POST' });
      setCredentials({ ...res, room });
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  // Shows the final bill first: unpaid money should be collected (in Bills) before the guest leaves.
  const checkout = async (room) => {
    let warning = '';
    let b;
    try {
      b = await call(`/api/staff/billing/stays/${room.stay.id}`);
      const unpaid = b.balancePaise - b.pendingPaise;
      if (b.pendingPaise > 0) warning += `\n\n${rupees(b.pendingPaise)} UPI payment is waiting for you to check it (Bills).`;
      if (unpaid > 0) warning += `\n\nUNPAID: ${rupees(unpaid)} of ${rupees(b.totalPaise)}. Press Cancel and open "Bill" to take the payment, or OK to check out anyway.`;
      else if (b.totalPaise > 0 && !b.pendingPaise) warning += `\n\nFinal bill ${rupees(b.totalPaise)}: fully paid.`;
    } catch { /* bill unavailable: still allow checkout */ }
    if (!window.confirm(`Check out ${room.stay.guestName} from room ${room.number}?${warning}`)) return;
    try {
      const res = await call(`/api/staff/stays/${room.stay.id}/checkout`, { method: 'POST' });
      // Read again: now it is the final bill.
      b = await call(`/api/staff/billing/stays/${room.stay.id}`).catch(() => b);
      // An admin gets the final bill as a PDF file at once.
      const pdf = isAdmin && b?.pdf;
      if (pdf) downloadPdf(b);
      toast(`Room ${room.number} checked out. ${pdf ? 'The bill was downloaded as a PDF. It also' : 'The final bill'} stays in Bills.`, 'success');
      if (b?.items.length) setSendBill(b);
      if (res.reviewUrl) setAskRating({ link: res.reviewUrl, guestName: room.stay.guestName });
      load();
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  const free = rooms?.filter((r) => !r.stay).length ?? 0;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Rooms</h1>
          {rooms && <p className="muted">{rooms.length - free} occupied · {free} free</p>}
          {plan?.maxRooms != null && rooms && (
            <p className="muted small">
              {rooms.length} of {plan.maxRooms} rooms on your plan
              {rooms.length >= plan.maxRooms && ' · contact Signmozo to add more'}
            </p>
          )}
        </div>
        {isAdmin && (
          <button
            className="btn btn-secondary"
            onClick={() => setAdding(true)}
            disabled={plan?.maxRooms != null && (rooms?.length ?? 0) >= plan.maxRooms}
            title={plan?.maxRooms != null && (rooms?.length ?? 0) >= plan.maxRooms ? `Your plan allows ${plan.maxRooms} rooms` : undefined}
          >
            <Plus size={16} /> Add room
          </button>
        )}
      </div>

      {rooms === null && <div className="chat-empty"><span className="spinner" /></div>}

      <div className="room-grid">
        {rooms?.map((room) => (
          <div key={room.id} className={`room-card ${room.stay ? 'occupied' : ''}`}>
            <div className="room-card-top">
              <span className="room-number">{room.number}</span>
              <span className={`status ${room.stay ? 'status-green' : 'status-grey'}`}>{room.stay ? 'Occupied' : 'Free'}</span>
            </div>
            {(room.hkStatus !== 'ready' || room.dnd) && (
              <div className="hk-flags">
                {room.hkStatus !== 'ready' && <span className={`status status-${HK_STATUS[room.hkStatus].tone}`}>{HK_STATUS[room.hkStatus].label}</span>}
                {room.dnd && <span className="flag"><BellOff size={12} /> DND</span>}
              </div>
            )}
            {room.stay ? (
              <div className="room-guest">
                <strong>{room.stay.guestName}</strong>
                <small>Guest ID: {room.stay.guestLogin}</small>
              </div>
            ) : (
              <div className="room-guest muted">No guest</div>
            )}
            <div className="room-actions">
              {room.stay ? (
                <>
                  <button className="btn btn-ghost btn-sm" onClick={() => navigate(`/desk/bills/${room.stay.id}`)}><Receipt size={14} /> Bill</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => newCode(room)}><KeyRound size={14} /> New code</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => checkout(room)}><LogOut size={14} /> Check out</button>
                </>
              ) : (
                <button className="btn btn-primary btn-sm" onClick={() => setCheckinRoom(room)}><UserPlus size={14} /> Check in</button>
              )}
              <button className="btn btn-ghost btn-sm" onClick={() => setQrRoom(room)}><QrCode size={14} /> QR</button>
            </div>
          </div>
        ))}
      </div>

      {checkinRoom && (
        <CheckinModal
          room={checkinRoom}
          call={call}
          onClose={() => setCheckinRoom(null)}
          onDone={(res) => {
            setCheckinRoom(null);
            setCredentials({ ...res, room: checkinRoom });
            load();
          }}
        />
      )}
      {credentials && (
        <CredentialsModal
          credentials={credentials}
          onShowQr={() => { setQrRoom(credentials.room); setCredentials(null); }}
          onClose={() => setCredentials(null)}
        />
      )}
      {qrRoom && <QrModal room={qrRoom} onClose={() => setQrRoom(null)} />}
      {sendBill && <SendModal bill={sendBill} call={call} onClose={() => setSendBill(null)} />}
      {askRating && !sendBill && <RatingModal info={askRating} onClose={() => setAskRating(null)} />}
      {adding && <AddRoomModal call={call} onClose={() => setAdding(false)} onDone={() => { setAdding(false); load(); }} />}
    </div>
  );
}

function CheckinModal({ room, call, onClose, onDone }) {
  const [guestName, setGuestName] = useState('');
  const [guestLogin, setGuestLogin] = useState('');
  const [guestPhone, setGuestPhone] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // "Om Sharma" in room 101 -> "Om101"
  const suggest = (name) => {
    const first = name.trim().split(/\s+/)[0].replace(/[^A-Za-z0-9-]/g, '');
    return first ? `${first}${room.number}`.replace(/[^A-Za-z0-9-]/g, '').slice(0, 32) : '';
  };

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      onDone(await call(`/api/staff/rooms/${room.id}/checkin`, { method: 'POST', body: { guestName, guestLogin, guestPhone } }));
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <Modal title={`Check in · Room ${room.number}`} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <Field label="Guest name">
          <input
            className="input"
            value={guestName}
            autoFocus
            required
            placeholder="e.g. Om Sharma"
            onChange={(e) => {
              const name = e.target.value;
              // Keep suggesting a Guest ID until staff types their own.
              if (!guestLogin || guestLogin === suggest(guestName)) setGuestLogin(suggest(name));
              setGuestName(name);
            }}
          />
        </Field>
        <Field label="Phone number (optional)" hint="The bill goes to this number on WhatsApp. It is not asked again.">
          <input
            className="input"
            type="tel"
            inputMode="tel"
            autoComplete="off"
            value={guestPhone}
            maxLength={20}
            pattern="\+?[0-9][0-9 \-]{5,18}[0-9]"
            placeholder="e.g. +91 98765 43210"
            onChange={(e) => setGuestPhone(e.target.value.replace(/[^0-9+ -]/g, ''))}
          />
        </Field>
        <Field label="Guest ID (guest types this + code)" hint="At least 3 letters, digits or dashes">
          <input
            className="input"
            value={guestLogin}
            required
            pattern="[A-Za-z0-9\-]{3,32}"
            placeholder={`e.g. Om${room.number}`}
            onChange={(e) => setGuestLogin(e.target.value.replace(/[^A-Za-z0-9-]/g, ''))}
          />
        </Field>
        {error && <p className="alert alert-error">{error}</p>}
        <button className="btn btn-primary btn-block btn-lg" disabled={busy}>
          {busy ? <span className="spinner spinner-light" /> : 'Check in & create code'}
        </button>
      </form>
    </Modal>
  );
}

function CredentialsModal({ credentials, onShowQr, onClose }) {
  return (
    <Modal onClose={onClose}>
      <div className="credentials">
        <h2>Give these to the guest</h2>
        <p className="muted">Write them on the welcome card now. The code is stored hashed and cannot be shown again.</p>
        <Field label="Guest ID"><div className="input input-readonly">{credentials.guestId}</div></Field>
        <Field label="Access code"><div className="input input-readonly input-code">{credentials.code}</div></Field>
        <p className="muted">Room {credentials.room.number} · they scan the room QR, then enter these two.</p>
      </div>
      <div className="row">
        <button className="btn btn-secondary" onClick={onShowQr}><QrCode size={16} /> QR &amp; link</button>
        <button className="btn btn-primary" onClick={onClose}>Done</button>
      </div>
    </Modal>
  );
}

function QrModal({ room, onClose }) {
  const [image, setImage] = useState('');

  useEffect(() => {
    qrImage(room.link, { width: 640, margin: 1, color: { dark: '#1f1a16', light: '#ffffff' } })
      .then(setImage)
      .catch(() => toast('Could not create the QR image', 'error'));
  }, [room.link]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(room.link);
      toast('Link copied');
    } catch {
      toast('Could not copy');
    }
  };

  return (
    <Modal title={`Room ${room.number} · in-room QR`} onClose={onClose}>
      <div className="qr-box">{image ? <img src={image} alt={`QR code for room ${room.number}`} /> : <span className="spinner" />}</div>
      <Field label="In-room link (stable — never changes)">
        <input className="input input-readonly" readOnly value={room.link} onFocus={(e) => e.target.select()} />
      </Field>
      <div className="row">
        <button className="btn btn-secondary" onClick={copy}><Copy size={16} /> Copy link</button>
        <a className="btn btn-secondary" href={image} download={`room-${room.number}-qr.png`}><Download size={16} /> Download QR</a>
      </div>
      <p className="muted small">
        Print this and place it in the room. The guest scans it, enters their access code, and they're in.
        It stays the same even if you change the guest's name or code later.
      </p>
      <button className="btn btn-primary btn-block" onClick={onClose}>Done</button>
    </Modal>
  );
}

function AddRoomModal({ call, onClose, onDone }) {
  const [number, setNumber] = useState('');
  const [error, setError] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    try {
      await call('/api/staff/rooms', { method: 'POST', body: { number } });
      toast(`Room ${number} added`, 'success');
      onDone();
    } catch (err) {
      setError(err.status === 409 ? 'That room number already exists' : err.message);
    }
  };

  return (
    <Modal title="Add a room" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <Field label="Room number">
          <input className="input" value={number} onChange={(e) => setNumber(e.target.value)} autoFocus required maxLength={20} />
        </Field>
        {error && <p className="alert alert-error">{error}</p>}
        <button className="btn btn-primary btn-block">Add room</button>
      </form>
    </Modal>
  );
}

// Right after checkout: the guest scans this at the desk (or gets the link on WhatsApp) and
// rates the hotel on Google. Their own phone shows the same popup if they used the app.
function RatingModal({ info, onClose }) {
  const [image, setImage] = useState('');
  useEffect(() => {
    qrImage(info.link, { width: 520, margin: 1, color: { dark: '#1f1a16', light: '#ffffff' } }).then(setImage).catch(() => {});
  }, [info.link]);
  const copy = async () => {
    try { await navigator.clipboard.writeText(info.link); toast('Link copied. Send it to the guest on WhatsApp or SMS.'); } catch { toast('Could not copy'); }
  };
  return (
    <Modal title={`Ask ${info.guestName.split(' ')[0]} for a Google rating`} onClose={onClose}>
      <p className="muted small">Ask the guest to scan this with their phone camera. It opens your Google review page.</p>
      <div className="qr-box">{image ? <img src={image} alt="Google review QR code" /> : <span className="spinner" />}</div>
      <div className="row">
        <button className="btn btn-secondary" onClick={copy}><Copy size={16} /> Copy link</button>
      </div>
      <p className="muted small">The guest’s own phone also shows a popup asking for a Google rating.</p>
      <button className="btn btn-primary btn-block" onClick={onClose}>Done</button>
    </Modal>
  );
}
