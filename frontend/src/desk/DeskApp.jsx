import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import {
  Inbox as InboxIcon, BedDouble, ClipboardList, BookOpen, LogOut, LogIn, ChefHat, Sparkles, UtensilsCrossed,
  Users, Settings as SettingsIcon, BellRing, Receipt, Armchair, Car, UserCheck, Waves, History as HistoryIcon,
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
import { putOrder, putRequest } from '../lib/lists.js';

const ALL = '*'; // every list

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
  const [alertsOn, setAlertsOn] = useState(!alertsBlocked());
  // The lists behind the menu badges and the red bar. Live messages change them in place;
  // hk = Auto or Manual, and (for a housekeeper) whether they are on duty.
  const [data, setData] = useState({
    hotel: { name: staff.hotelName || '' }, subscription: null, conversations: [], payments: [], tasks: [], late: [], orders: null, rooms: [],
    hk: { mode: 'auto', manual: false, hasManager: false, duty: 'on' },
  });
  const { conversations, late, orders, hk } = data;
  const hotelName = data.hotel?.name || '';
  const pendingChatAlerts = useRef(new Map());
  const can = (page) => PAGES[page].roles.includes(role);

  // Changes one list. A list that is being downloaded at this moment gets the same change
  // again when it arrives, because the server may have read it just before.
  const loading = useRef(new Set());
  const patch = useCallback((name, change) => {
    loading.current.forEach((l) => l.changes.push([name, change]));
    setData((d) => ({ ...d, [name]: change(d[name]) }));
  }, []);
  const setHk = useCallback((v) => patch('hk', (h) => (typeof v === 'function' ? v(h) : v)), [patch]);

  // Many live messages can arrive together: collect which lists have to be downloaded
  // and get them all in one request, 300 ms after the last message.
  const pending = useRef(new Set());
  const timer = useRef();
  const wait = useRef(5_000);
  const load = useCallback(async (names) => {
    const mine = { changes: [] };
    loading.current.add(mine);
    try {
      const got = await call(`/api/staff/start${names ? `?lists=${names.join(',')}` : ''}`);
      setData((d) => mine.changes.reduce((next, [name, change]) => (name in got ? { ...next, [name]: change(next[name]) } : next), { ...d, ...got }));
      wait.current = 5_000;
    } catch (err) {
      if (err.status === 401) return;
      // No internet or a restarting server: try again, less and less often.
      (names ?? [ALL]).forEach((n) => pending.current.add(n));
      clearTimeout(timer.current);
      timer.current = setTimeout(() => flush.current(), wait.current);
      wait.current = Math.min(60_000, wait.current * 2);
    } finally {
      loading.current.delete(mine);
    }
  }, [call]);
  const flush = useRef();
  flush.current = () => {
    const due = [...pending.current];
    pending.current.clear();
    if (due.length) load(due.includes(ALL) ? null : due);
  };
  const scheduleReload = useCallback((...lists) => {
    lists.forEach((l) => pending.current.add(l));
    clearTimeout(timer.current);
    timer.current = setTimeout(() => flush.current(), 300);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);

  // Everything is loaded when the live connection is ready, so nothing that happens in between
  // is missed; and again whenever it comes back. A slow connection does not hold up the screen.
  const first = useRef();
  useEffect(() => {
    first.current = setTimeout(() => load(null), 1500);
    return () => clearTimeout(first.current);
  }, [load]);

  const putTask = useCallback((q) => {
    // Which jobs a housekeeper sees depends on who has them and on Auto or Manual: the server decides.
    if (role === 'housekeeping') scheduleReload('tasks');
    else patch('tasks', (list) => putRequest(list, q, (r) => r.status === 'open'));
  }, [role, patch, scheduleReload]);
  // The red bar: gone as soon as somebody acts. What is still late is worded by the server.
  const settle = useCallback((kind, x) => {
    if (x.escalated_at || x.hk_late_at) scheduleReload('late');
    else patch('late', (list) => list.filter((l) => l.key !== `${kind}-${x.id}`));
  }, [patch, scheduleReload]);
  const applyOrder = useCallback((o) => { patch('orders', (list) => putOrder(list, o)); settle('order', o); }, [patch, settle]);

  // A chat message updates the conversation list in place: no download.
  const applyMessage = useCallback((m) => {
    patch('conversations', (list) => {
      const i = list.findIndex((c) => c.stay_id === m.stay_id);
      if (i < 0) { scheduleReload('conversations'); return list; }
      if (m.created_at < list[i].last_at || (m.created_at === list[i].last_at && m.body === list[i].last_body)) return list; // it is in there already
      const c = {
        ...list[i], last_body: m.body, last_sender: m.sender, last_at: m.created_at,
        unread: list[i].unread + (m.sender === 'guest' ? 1 : 0),
      };
      return [c, ...list.slice(0, i), ...list.slice(i + 1)];
    });
  }, [patch, scheduleReload]);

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
    'messages:read': ({ stayId, by }) => {
      if (by === 'staff') patch('conversations', (list) => list.map((c) => (c.stay_id === Number(stayId) ? { ...c, unread: 0 } : c)));
    },
    'stay:updated': () => scheduleReload('conversations', 'rooms', 'payments', 'late', 'tasks', 'orders'),
    'request:new': (q) => {
      putTask(q);
      const what = `${requestType(q.type).label} · Room ${q.room_number}`;
      if (q.assigned_to === staff.id) staffAlert(`For you: ${what}`, [q.details, q.assign_note].filter(Boolean).join('. ') || 'Please accept it');
      else staffAlert(what, q.decline_note || q.details || `New ${DEPARTMENTS[q.department]} task`);
    },
    'request:updated': (q) => { putTask(q); settle('request', q); },
    'request:escalated': (q) => {
      scheduleReload('tasks', 'late');
      const why = q.status === 'in_progress' && q.assigned_to === staff.id ? 'You accepted it, but it is not done' : q.why;
      staffAlert(`${q.alert_level === 2 ? 'Urgent' : 'Late'}: Room ${q.room_number}`, `${requestType(q.type).label}. ${why}`);
    },
    'order:new': (o) => {
      applyOrder(o);
      staffAlert(`New order · Room ${o.room_number}`, o.items.map((i) => `${i.quantity}× ${i.name}`).join(', '));
    },
    'order:updated': applyOrder,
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
    'bill:updated': ({ payments }) => { if (payments !== false) scheduleReload('payments'); },
    'table:booked': (t) => { if (can('tables')) alertTableBooked(t); },
    'vehicle:booked': (v) => {
      if (desk) staffAlert(`Vehicle booked · Room ${v.roomNumber}`, `${v.vehicle.name || v.vehicle.type}, ${rangeLabel(v.startLocal, v.endLocal)}`);
    },
    'facility:booked': (b) => { if (desk) alertFacilityBooked(b); },
    'room:updated': (room) => patch('rooms', (list) => list.map((x) => (x.id === room.id ? room : x))),
    // The server decides who hears this (a housekeeper or the manager).
    'hk:alert': ({ title, body }) => { scheduleReload('tasks', 'rooms'); staffAlert(title, body); toast(`${title}. ${body}`); },
    'hk:changed': () => scheduleReload('hk', 'tasks', 'rooms'),
    connect: () => { clearTimeout(first.current); scheduleReload(ALL); flush.current(); },
  }, [scheduleReload, applyMessage, applyOrder, putTask, settle, patch, desk, role, staff.id]);

  const counts = {
    tasks: data.tasks.length,
    payments: data.payments.length,
    orders: (orders ?? []).filter((o) => o.status === 'placed').length,
    rooms: data.rooms.filter((x) => x.hk_status === 'dirty' && (desk || role === 'hk_manager' || x.hk_assigned_to === staff.id)).length,
  };
  const unread = conversations.reduce((n, c) => n + c.unread, 0);
  const total = unread + counts.tasks + counts.orders + counts.payments;
  useEffect(() => {
    const name = hotelName || 'Hotel Concierge';
    document.title = total ? `(${total}) Staff · ${name}` : `Staff · ${name}`;
  }, [total, hotelName]);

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
        {desk && <RenewalBanner sub={data.subscription} onRefresh={scheduleReload} />}
        {role === 'housekeeping' && <DutyBar call={call} duty={hk.duty} onChange={(duty) => setHk((h) => ({ ...h, duty }))} />}
        <div className="desk-body">
        <Routes>
          {can('inbox') && <Route path="inbox" element={<Inbox call={call} socket={socket} conversations={conversations} />} />}
          <Route path="tasks" element={<Tasks call={call} socket={socket} role={role} staffId={staff.id} hk={hk} onHk={setHk} />} />
          {can('orders') && <Route path="orders" element={<KitchenOrders call={call} orders={orders} onOrder={applyOrder} onReload={scheduleReload} />} />}
          {can('housekeeping') && <Route path="housekeeping" element={<Housekeeping call={call} socket={socket} role={role} staffId={staff.id} hk={hk} onHk={setHk} />} />}
          {can('housekeepers') && <Route path="housekeepers" element={<Housekeepers call={call} socket={socket} hk={hk} onHk={setHk} />} />}
          {can('rooms') && <Route path="rooms" element={<Rooms call={call} socket={socket} isAdmin={role === 'admin'} />} />}
          {can('bills') && <Route path="bills/*" element={<Bills call={call} socket={socket} />} />}
          {can('tables') && <Route path="tables" element={<TableBookings call={call} socket={socket} canManage={desk} />} />}
          {can('vehicles') && <Route path="vehicles" element={<Vehicles call={call} socket={socket} />} />}
          {can('facilities') && <Route path="facilities" element={<Facilities call={call} socket={socket} />} />}
          {can('menu') && <Route path="menu" element={<MenuEditor call={call} role={role} />} />}
          {can('answers') && <Route path="answers" element={<FaqEditor call={call} />} />}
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
