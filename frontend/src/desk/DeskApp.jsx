import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import {
  Inbox as InboxIcon, BedDouble, ClipboardList, BookOpen, LogOut, LogIn, ChefHat, Sparkles, UtensilsCrossed,
  Users, Settings as SettingsIcon, BellRing, Receipt, Armchair, Car, Star, UserCheck, Waves, History as HistoryIcon,
} from 'lucide-react';
import { api, createClient } from '../lib/api.js';
import { useSession } from '../lib/session.js';
import { useSocket, useSocketEvents } from '../lib/useSocket.js';
import { alertsBlocked, enableAlerts, staffAlert } from '../lib/alerts.js';
import { DEPARTMENTS, isDeskRole, requestType, ROLES } from '../lib/requestTypes.js';
import Field from '../components/Field.jsx';
import Inbox from './Inbox.jsx';
import Rooms from './Rooms.jsx';
import Tasks from './Tasks.jsx';
import FaqEditor from './FaqEditor.jsx';
import FeedbackPage from './FeedbackPage.jsx';
import KitchenOrders from './KitchenOrders.jsx';
import MenuEditor from './MenuEditor.jsx';
import Housekeeping from './Housekeeping.jsx';
import Housekeepers from './Housekeepers.jsx';
import { DutyBar } from './HkParts.jsx';
import Team from './Team.jsx';
import Settings from './Settings.jsx';
import Bills from './Bills.jsx';
import History from './History.jsx';
import TableBookings, { alertTableBooked } from './TableBookings.jsx';
import Vehicles from './Vehicles.jsx';
import Facilities, { alertFacilityBooked } from './Facilities.jsx';
import RenewalBanner from './RenewalBanner.jsx';
import LateBar from './LateBar.jsx';
import { toast } from '../lib/toast.js';
import { rupees } from '../lib/money.js';
import { rangeLabel } from '../lib/booking.js';

export default function DeskApp() {
  const { session, login, logout, notice } = useSession('anemos.staff');
  if (!session) return <DeskLogin onLogin={login} notice={notice} />;
  return <DeskShell key={session.token} session={session} logout={logout} />;
}

function DeskLogin({ onLogin, notice }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      onLogin(await api('/api/auth/staff/login', { method: 'POST', body: { email, password } }));
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <div className="center-screen">
      <form className="card auth-card" onSubmit={submit}>
        <img className="logo" src="/favicon.svg" alt="" width="72" height="72" />
        <div className="brand brand-lg">Hotel Concierge</div>
        <p className="eyebrow">Staff login · by Signmozo</p>
        {notice && <p className="alert alert-info">{notice}</p>}
        <Field label="Email or username">
          <input
            className="input"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="username"
            autoCapitalize="none"
            required
          />
        </Field>
        <Field label="Password">
          <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        </Field>
        {error && <p className="alert alert-error">{error}</p>}
        <button className="btn btn-primary btn-block btn-lg" disabled={busy}>
          {busy ? <span className="spinner spinner-light" /> : <><LogIn size={18} /> Log in</>}
        </button>
      </form>
    </div>
  );
}

// Which screens each role gets, in menu order. The first one is their home.
const PAGES = {
  inbox: { label: 'Inbox', Icon: InboxIcon, roles: ['admin', 'reception'] },
  tasks: { label: 'Tasks', Icon: ClipboardList, roles: ['admin', 'reception', 'hk_manager', 'housekeeping', 'kitchen', 'maintenance'] },
  orders: { label: 'Orders', Icon: ChefHat, roles: ['admin', 'reception', 'kitchen'] },
  housekeeping: { label: 'Housekeeping', Icon: Sparkles, roles: ['admin', 'reception', 'hk_manager', 'housekeeping'] },
  housekeepers: { label: 'Housekeepers', Icon: UserCheck, roles: ['admin', 'reception', 'hk_manager'] },
  rooms: { label: 'Rooms', Icon: BedDouble, roles: ['admin', 'reception'] },
  bills: { label: 'Bills', Icon: Receipt, roles: ['admin', 'reception'] },
  tables: { label: 'Tables', Icon: Armchair, roles: ['admin', 'reception', 'kitchen'] },
  vehicles: { label: 'Vehicles', Icon: Car, roles: ['admin', 'reception'] },
  facilities: { label: 'Pool & spa', Icon: Waves, roles: ['admin', 'reception'] },
  menu: { label: 'Menu', Icon: UtensilsCrossed, roles: ['admin', 'reception', 'kitchen'] },
  answers: { label: 'Answers', Icon: BookOpen, roles: ['admin', 'reception'] },
  feedback: { label: 'Feedback', Icon: Star, roles: ['admin', 'reception'] },
  history: { label: 'History', Icon: HistoryIcon, roles: ['admin'] },
  team: { label: 'Team', Icon: Users, roles: ['admin'] },
  settings: { label: 'Settings', Icon: SettingsIcon, roles: ['admin'] },
};
const HOME = { admin: 'inbox', reception: 'inbox', hk_manager: 'tasks', housekeeping: 'housekeeping', kitchen: 'orders', maintenance: 'tasks' };
const ORDER_FOR_ROLE = { hk_manager: ['tasks', 'housekeeping', 'housekeepers'], housekeeping: ['housekeeping', 'tasks'], kitchen: ['orders', 'tasks', 'tables', 'menu'] };

function DeskShell({ session, logout }) {
  const { staff } = session;
  const role = staff.role;
  const desk = isDeskRole(role);
  const expire = useCallback((msg) => logout(msg || 'Please log in again.'), [logout]);
  const call = useMemo(() => createClient(session.token, expire), [session.token, expire]);
  const { socket, connected } = useSocket(session.token, expire);
  const [conversations, setConversations] = useState([]);
  const [counts, setCounts] = useState({ tasks: 0, orders: 0, rooms: 0, payments: 0 });
  const [late, setLate] = useState([]);
  const [alertsOn, setAlertsOn] = useState(!alertsBlocked());
  // The hotel's own name (Signmozo can rename it on the owner page).
  const [hotelName, setHotelName] = useState(staff.hotelName || '');
  useEffect(() => { call('/api/staff/hotel').then((h) => setHotelName(h.name)).catch(() => {}); }, [call]);
  // Housekeeping: Auto or Manual, and (for a housekeeper) whether they are on duty.
  const [hk, setHk] = useState({ mode: 'auto', manual: false, hasManager: false, duty: 'on' });
  const timer = useRef();
  const pendingChatAlerts = useRef(new Map());
  const can = (page) => PAGES[page].roles.includes(role);

  // Each list behind the menu badges loads on its own, so a live event only
  // re-downloads the list it changes (saves bandwidth on busy hotels).
  const loaders = useMemo(() => ({
    conversations: () => desk && call('/api/staff/conversations').then(setConversations).catch(() => {}),
    payments: () => desk && call('/api/staff/billing/payments/pending').then((p) => setCounts((c) => ({ ...c, payments: p.length }))).catch(() => {}),
    tasks: () => call('/api/staff/requests?status=open').then((r) => setCounts((c) => ({ ...c, tasks: r.length }))).catch(() => {}),
    late: () => call('/api/staff/late').then(setLate).catch(() => {}),
    orders: () => can('orders') && call('/api/staff/dining/orders')
      .then((o) => setCounts((c) => ({ ...c, orders: o.filter((x) => x.status === 'placed').length }))).catch(() => {}),
    rooms: () => can('housekeeping') && call('/api/staff/housekeeping/rooms').then((rooms) => setCounts((c) => ({
      ...c,
      rooms: rooms.filter((r) => r.hk_status === 'dirty' && (desk || role === 'hk_manager' || r.hk_assigned_to === staff.id)).length,
    }))).catch(() => {}),
    hk: () => can('housekeeping') && call('/api/staff/housekeeping/setup').then(setHk).catch(() => {}),
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [call, desk, role, staff.id]);
  const reloadAll = useCallback(() => Object.values(loaders).forEach((load) => load()), [loaders]);

  // Many events can arrive together: collect which lists changed and reload
  // each of them once, 300 ms after the last event.
  const pending = useRef(new Set());
  const scheduleReload = useCallback((...lists) => {
    lists.forEach((l) => pending.current.add(l));
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const due = [...pending.current];
      pending.current.clear();
      due.forEach((l) => loaders[l]?.());
    }, 300);
  }, [loaders]);

  // A chat message updates the conversation list in place: no download.
  const applyMessage = useCallback((m) => {
    setConversations((list) => {
      const i = list.findIndex((c) => c.stay_id === m.stay_id);
      if (i < 0) { scheduleReload('conversations'); return list; }
      const c = {
        ...list[i], last_body: m.body, last_sender: m.sender, last_at: m.created_at,
        unread: list[i].unread + (m.sender === 'guest' ? 1 : 0),
      };
      return [c, ...list.slice(0, i), ...list.slice(i + 1)];
    });
  }, [scheduleReload]);

  const firstConnect = useRef(true);
  useEffect(() => { reloadAll(); }, [reloadAll]);
  useEffect(() => () => clearTimeout(timer.current), []);
  // Ask for notification permission once after logging in.
  useEffect(() => {
    let active = true;
    enableAlerts().then((ok) => { if (active) setAlertsOn(ok); });
    return () => { active = false; };
  }, []);

  useSocketEvents(socket, {
    'message:new': (m) => {
      if (desk) applyMessage(m);
      // Requests have their own alert (request:new), so their chat copy stays quiet.
      // Other guest messages wait 2 s: if the autopilot answers, nobody is disturbed.
      if (m.sender === 'guest' && desk && !m.request_id) {
        clearTimeout(pendingChatAlerts.current.get(m.stay_id));
        pendingChatAlerts.current.set(m.stay_id, setTimeout(() => {
          pendingChatAlerts.current.delete(m.stay_id);
          staffAlert('New guest message', m.body.slice(0, 120));
        }, 2000));
      }
    },
    'autopilot:handled': ({ stayId, action }) => {
      // answered / turned into a task (which alerts on its own) / small talk
      if (['answer', 'request', 'menu', 'greeting', 'thanks'].includes(action)) {
        clearTimeout(pendingChatAlerts.current.get(stayId));
        pendingChatAlerts.current.delete(stayId);
      }
    },
    'messages:read': () => scheduleReload('conversations'),
    'stay:updated': () => scheduleReload('conversations', 'rooms', 'payments', 'late'),
    'request:new': (q) => {
      scheduleReload('tasks');
      const what = `${requestType(q.type).label} · Room ${q.room_number}`;
      if (q.assigned_to === staff.id) staffAlert(`For you: ${what}`, [q.details, q.assign_note].filter(Boolean).join('. ') || 'Please accept it');
      else staffAlert(what, q.decline_note || q.details || `New ${DEPARTMENTS[q.department]} task`);
    },
    'request:updated': () => scheduleReload('tasks', 'late'),
    'request:escalated': (q) => {
      scheduleReload('tasks', 'late');
      const why = q.status === 'in_progress' && q.assigned_to === staff.id ? 'You accepted it, but it is not done' : q.why;
      staffAlert(`${q.alert_level === 2 ? 'Urgent' : 'Late'}: Room ${q.room_number}`, `${requestType(q.type).label}. ${why}`);
    },
    'order:new': (o) => {
      scheduleReload('orders');
      staffAlert(`New order · Room ${o.room_number}`, o.items.map((i) => `${i.quantity}× ${i.name}`).join(', '));
    },
    'order:updated': () => scheduleReload('orders', 'late'),
    // Changed or cancelled before the kitchen accepted it. Whoever did it needs no alert.
    'order:changed': (o) => {
      if (o.by_staff_id === staff.id) return;
      const title = `Order ${o.status === 'cancelled' ? 'cancelled' : 'changed'} · Room ${o.room_number}`;
      const body = `#${o.id}: ${o.change}${o.by_guest ? ' (by the guest)' : ''}`;
      staffAlert(title, body);
      toast(`${title}. ${body}`);
    },
    'order:escalated': (o) => {
      scheduleReload('orders', 'late');
      staffAlert(`${o.alert_level === 2 ? 'Urgent' : 'Late'} order · Room ${o.room_number}`, `Order #${o.id}. ${o.why}`);
    },
    'payment:submitted': (p) => {
      scheduleReload('payments');
      if (desk) staffAlert(`UPI payment · Room ${p.roomNumber}`, `${p.guestName} says they paid ${rupees(p.amountPaise)}. Check your UPI app and confirm in Bills.`);
    },
    'bill:updated': () => scheduleReload('payments'),
    'feedback:new': (f) => {
      if (!desk) return;
      // Unhappy guests get an alert so the manager can call them back the same day.
      if (f.happy) toast(`${'★'.repeat(f.rating)} from ${f.guestName} (Room ${f.roomNumber})`, 'success');
      else staffAlert(`${f.rating}★ feedback · Room ${f.roomNumber}`, f.comment || `${f.guestName} was not happy with the stay`);
    },
    'table:booked': (t) => { if (can('tables')) alertTableBooked(t); },
    'vehicle:booked': (v) => {
      if (desk) staffAlert(`Vehicle booked · Room ${v.roomNumber}`, `${v.vehicle.name || v.vehicle.type}, ${rangeLabel(v.startLocal, v.endLocal)}`);
    },
    'facility:booked': (b) => { if (desk) alertFacilityBooked(b); },
    'room:updated': () => scheduleReload('rooms'),
    // The server decides who hears this (a housekeeper or the manager).
    'hk:alert': ({ title, body }) => { scheduleReload('tasks', 'rooms'); staffAlert(title, body); toast(`${title}. ${body}`); },
    'hk:changed': () => scheduleReload('hk', 'tasks', 'rooms'),
    // The first connect comes right after the page loaded everything; only a
    // reconnect (after Wi-Fi drops) needs a fresh copy of every list.
    connect: () => {
      if (firstConnect.current) firstConnect.current = false;
      else scheduleReload(...Object.keys(loaders));
    },
  }, [scheduleReload, applyMessage, loaders, desk, role, staff.id]);

  const unread = conversations.reduce((n, c) => n + c.unread, 0);
  useEffect(() => {
    const total = unread + counts.tasks + counts.orders + counts.payments;
    const name = hotelName || 'Hotel Concierge';
    document.title = total ? `(${total}) Staff · ${name}` : `Staff · ${name}`;
  }, [unread, counts, hotelName]);

  const badge = { inbox: unread, tasks: counts.tasks, orders: counts.orders, housekeeping: counts.rooms, bills: counts.payments };
  const pageOrder = ORDER_FOR_ROLE[role] ?? Object.keys(PAGES);
  const nav = pageOrder.filter(can).map((key) => ({ key, ...PAGES[key], badge: badge[key] }));
  const home = HOME[role] ?? 'tasks';

  return (
    <div className="desk">
      <aside className="desk-nav">
        <div className="desk-brand">
          <div className="brand">{hotelName || 'Hotel Concierge'}</div>
          <span className="brand-by">Hotel Concierge by Signmozo</span>
          <span className={`presence ${connected ? 'on' : ''}`}>{connected ? 'Live' : 'Reconnecting…'}</span>
        </div>
        <nav>
          {nav.map(({ key, label, Icon, badge: n }) => (
            <NavLink key={key} to={`/desk/${key}`} className={({ isActive }) => `desk-link ${isActive ? 'active' : ''}`}>
              <Icon size={20} />
              <span>{label}</span>
              {n > 0 && <b className="badge">{n}</b>}
            </NavLink>
          ))}
          <button className="desk-link desk-logout" onClick={() => logout('')}>
            <LogOut size={20} /><span>Log out</span>
          </button>
        </nav>
        {!alertsOn && (
          <button className="alerts-off" onClick={() => enableAlerts().then(setAlertsOn)}>
            <BellRing size={16} /> Turn on alerts
          </button>
        )}
        <div className="desk-user">
          <div>
            <strong>{staff.name}</strong>
            <small>{ROLES[role] ?? role}</small>
          </div>
          <button className="icon-btn" onClick={() => logout('')} aria-label="Log out" title="Log out"><LogOut size={18} /></button>
        </div>
      </aside>

      <main className="desk-main">
        <LateBar items={late} desk={desk} />
        {desk && <RenewalBanner call={call} />}
        {role === 'housekeeping' && <DutyBar call={call} duty={hk.duty} onChange={(duty) => setHk((h) => ({ ...h, duty }))} />}
        <div className="desk-body">
        <Routes>
          {can('inbox') && <Route path="inbox" element={<Inbox call={call} socket={socket} conversations={conversations} />} />}
          <Route path="tasks" element={<Tasks call={call} socket={socket} role={role} staffId={staff.id} hk={hk} onHk={setHk} />} />
          {can('orders') && <Route path="orders" element={<KitchenOrders call={call} socket={socket} role={role} />} />}
          {can('housekeeping') && <Route path="housekeeping" element={<Housekeeping call={call} socket={socket} role={role} staffId={staff.id} hk={hk} onHk={setHk} />} />}
          {can('housekeepers') && <Route path="housekeepers" element={<Housekeepers call={call} socket={socket} hk={hk} onHk={setHk} />} />}
          {can('rooms') && <Route path="rooms" element={<Rooms call={call} socket={socket} isAdmin={role === 'admin'} />} />}
          {can('bills') && <Route path="bills/*" element={<Bills call={call} socket={socket} />} />}
          {can('tables') && <Route path="tables" element={<TableBookings call={call} socket={socket} canManage={desk} />} />}
          {can('vehicles') && <Route path="vehicles" element={<Vehicles call={call} socket={socket} />} />}
          {can('facilities') && <Route path="facilities" element={<Facilities call={call} socket={socket} />} />}
          {can('menu') && <Route path="menu" element={<MenuEditor call={call} role={role} />} />}
          {can('answers') && <Route path="answers" element={<FaqEditor call={call} />} />}
          {can('feedback') && <Route path="feedback" element={<FeedbackPage call={call} socket={socket} />} />}
          {can('history') && <Route path="history" element={<History call={call} socket={socket} token={session.token} />} />}
          {can('team') && <Route path="team" element={<Team call={call} staffId={staff.id} />} />}
          {can('settings') && <Route path="settings" element={<Settings call={call} />} />}
          <Route path="*" element={<Navigate to={`/desk/${home}`} replace />} />
        </Routes>
        </div>
      </main>
    </div>
  );
}
