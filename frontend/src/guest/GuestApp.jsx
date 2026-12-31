import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { BookOpen, CalendarPlus, MessagesSquare, LogOut, QrCode, Receipt, UtensilsCrossed } from 'lucide-react';
import { api } from '../lib/api.js';
import { createStartClient } from '../lib/lists.js';
import { useSession } from '../lib/session.js';
import { useSocket, useSocketEvents } from '../lib/useSocket.js';
import GuestLogin from './GuestLogin.jsx';
import Answers from './Answers.jsx';
import GuestChat from './GuestChat.jsx';
import GuestMenu from './GuestMenu.jsx';
import GuestBook from './GuestBook.jsx';
import GuestBill from './GuestBill.jsx';

const ENDED = {
  checked_out: 'You have been checked out. Thank you for staying with us!',
  code_changed: 'Your access code was changed by the front desk. Please log in again.',
};

// What the page asks for as it opens; it comes in one request.
const START = { '/api/guest/info': 'info', '/api/guest/faqs': 'faqs', '/api/guest/messages?limit=50': 'messages' };

export default function GuestApp() {
  const room = new URLSearchParams(useLocation().search).get('room');
  const { session, login, logout, notice } = useSession(room ? `anemos.guest.${room}` : 'anemos.guest');

  if (!room) {
    return (
      <div className="center-screen">
        <div className="card auth-card">
          <img className="logo" src="/favicon.svg" alt="" width="72" height="72" />
          <div className="brand brand-lg">Hotel Concierge</div>
          <p className="eyebrow">by Signmozo</p>
          <div className="landing-row"><QrCode size={22} /><p>Please scan the QR code placed in your room to open the concierge.</p></div>
        </div>
      </div>
    );
  }

  if (!session) return <GuestLogin room={room} onLogin={login} notice={notice} />;
  return <GuestHome key={session.token} session={session} room={room} logout={logout} />;
}

function GuestHome({ session, room, logout }) {
  const navigate = useNavigate();
  const [tab, setTab] = useState('answers');
  const [unread, setUnread] = useState(0);
  // The login ended while this phone was off or locked. If that was the checkout, show the thank-you page.
  const expire = useCallback(async (msg) => {
    const page = await api('/api/feedback/ended', { method: 'POST', body: { session: session.token } }).catch(() => null);
    logout(msg || 'Your session has ended. Please log in again.');
    if (page?.feedback) navigate(`/feedback/${page.feedback}`, { replace: true });
  }, [logout, navigate, session.token]);
  const call = useMemo(() => createStartClient(session.token, expire, '/api/guest/start', START), [session.token, expire]);
  const { socket, connected } = useSocket(session.token, expire);
  // Taxes, how to pay, restaurant hours and the hotel's date/time (for bookings).
  const [info, setInfo] = useState(null);
  useEffect(() => { call('/api/guest/info').then(setInfo).catch(() => {}); }, [call]);

  useSocketEvents(socket, {
    'session:ended': ({ reason, feedback }) => {
      logout(ENDED[reason] || 'Your session has ended.');
      // Checked out: thank you, and please rate us on Google.
      if (feedback) navigate(`/feedback/${feedback}`, { replace: true });
    },
    'message:new': (m) => { if (m.sender !== 'guest' && tab !== 'chat') setUnread((n) => n + 1); },
  }, [tab, logout, navigate]);

  const openTab = (t) => {
    setTab(t);
    if (t === 'chat') setUnread(0);
  };

  const { guest } = session;

  return (
    <div className="guest-shell">
      <header className="guest-header">
        <div>
          <div className="brand">{guest.hotelName || 'Hotel Concierge'}</div>
          <div className="guest-sub">Room {guest.roomNumber} · Welcome, {guest.name.split(' ')[0]}</div>
        </div>
        <button className="icon-btn" onClick={() => logout('')} aria-label="Log out" title="Log out">
          <LogOut size={20} />
        </button>
      </header>

      <main className="guest-main">
        <section hidden={tab !== 'answers'} className="guest-panel">
          <Answers call={call} room={room} active={tab === 'answers'} onAskDesk={() => openTab('chat')} />
        </section>
        <section hidden={tab !== 'order'} className="guest-panel">
          <GuestMenu call={call} socket={socket} room={room} info={info} active={tab === 'order'} onOpenBill={() => openTab('bill')} />
        </section>
        <section hidden={tab !== 'book'} className="guest-panel">
          <GuestBook call={call} socket={socket} info={info} active={tab === 'book'} />
        </section>
        <section hidden={tab !== 'bill'} className="guest-panel">
          <GuestBill call={call} socket={socket} info={info} active={tab === 'bill'} roomNumber={guest.roomNumber} />
        </section>
        <section hidden={tab !== 'chat'} className="guest-panel">
          <GuestChat call={call} socket={socket} connected={connected} active={tab === 'chat'} onOpenMenu={() => openTab('order')} />
        </section>
      </main>

      <nav className="tabbar">
        <button className={tab === 'answers' ? 'active' : ''} onClick={() => openTab('answers')}>
          <BookOpen size={22} /><span>Answers</span>
        </button>
        <button className={tab === 'order' ? 'active' : ''} onClick={() => openTab('order')}>
          <UtensilsCrossed size={22} /><span>Order</span>
        </button>
        <button className={tab === 'book' ? 'active' : ''} onClick={() => openTab('book')}>
          <CalendarPlus size={22} /><span>Book</span>
        </button>
        <button className={tab === 'bill' ? 'active' : ''} onClick={() => openTab('bill')}>
          <Receipt size={22} /><span>Bill</span>
        </button>
        <button className={tab === 'chat' ? 'active' : ''} onClick={() => openTab('chat')}>
          <span className="tab-icon">
            <MessagesSquare size={22} />
            {unread > 0 && <b className="badge">{unread}</b>}
          </span>
          <span>Front desk</span>
        </button>
      </nav>
    </div>
  );
}
