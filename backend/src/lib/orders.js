// In-room dining orders. Prices always come from the database (never from the
// guest's phone), and each order line keeps the price at the time of ordering.
import { z } from 'zod';
import { query, transaction } from '../db/pool.js';
import { broadcastMessage, saveMessage } from './chat.js';
import { emitOps } from './realtime.js';
import { HttpError } from './errors.js';
import { addCharge, billChanged, chargeHasPayment, rupees, updateOrderCharge, voidChargeFor } from './billing.js';
import { record } from './history.js';

export const ORDER_STATUSES = ['placed', 'preparing', 'on_the_way', 'delivered', 'cancelled'];

const ORDER_SELECT = `
  SELECT o.id, o.stay_id, o.status, o.note, o.total_paise, o.edits, o.escalated_at, o.alert_level, o.created_at, o.updated_at,
         r.number AS room_number, s.guest_name,
         COALESCE((SELECT c.tax_pct::float FROM charges c WHERE c.order_id = o.id), 0) AS tax_pct,
         EXISTS (SELECT 1 FROM charges c JOIN payment_charges pc ON pc.charge_id = c.id JOIN payments p ON p.id = pc.payment_id
                  WHERE c.order_id = o.id AND c.voided_at IS NULL AND p.status <> 'rejected') AS has_payment,
         COALESCE(json_agg(json_build_object('line', oi.id, 'menu_item_id', oi.menu_item_id, 'name', oi.name, 'quantity', oi.quantity,
                  'unit_price_paise', oi.unit_price_paise) ORDER BY oi.id) FILTER (WHERE oi.id IS NOT NULL), '[]') AS items
    FROM orders o
    JOIN stays s ON s.id = o.stay_id
    JOIN rooms r ON r.id = s.room_id
    LEFT JOIN order_items oi ON oi.order_id = o.id`;

export async function getOrder(hotelId, orderId) {
  const { rows: [order] } = await query(`${ORDER_SELECT} WHERE o.id = $1 AND o.hotel_id = $2 GROUP BY o.id, r.number, s.guest_name`, [orderId, hotelId]);
  return order ?? null;
}

export async function listOrders(hotelId, { stayId = null, active = false } = {}) {
  const { rows } = await query(
    `${ORDER_SELECT}
      WHERE o.hotel_id = $1
        AND ($2::int IS NULL OR o.stay_id = $2)
        AND (NOT $3 OR o.status IN ('placed', 'preparing', 'on_the_way')
             OR (o.status = 'delivered' AND o.updated_at > now() - interval '2 hours'))
      GROUP BY o.id, r.number, s.guest_name
      ORDER BY o.id DESC
      LIMIT 200`,
    [hotelId, stayId, active],
  );
  return rows;
}

// Running bill for a stay: every order that wasn't cancelled.
export async function stayBill(hotelId, stayId) {
  const orders = await listOrders(hotelId, { stayId });
  const charged = orders.filter((o) => o.status !== 'cancelled');
  return { orders, total_paise: charged.reduce((sum, o) => sum + o.total_paise, 0) };
}

const summaryOf = (items) => items.map((i) => `${i.quantity}× ${i.name}`).join(', ');
const chargeText = (orderId, summary) => `Room service #${orderId}: ${summary}`.slice(0, 300);
const taxText = (charge) => (charge?.tax_paise ? ` + ${Number(charge.tax_pct)}% GST ${rupees(charge.tax_paise)}` : '');

async function notify(hotelId, order, text) {
  const message = await saveMessage({ stayId: order.stay_id, sender: 'system', body: text });
  broadcastMessage(hotelId, message);
}

export async function placeOrder({ hotelId, stayId, lines, note }) {
  const ids = [...new Set(lines.map((l) => l.id))];
  const { rows: items } = await query(
    'SELECT id, name, price_paise, available FROM menu_items WHERE hotel_id = $1 AND id = ANY($2)', [hotelId, ids],
  );
  const byId = new Map(items.map((i) => [i.id, i]));
  const merged = new Map();
  for (const { id, quantity } of lines) {
    const item = byId.get(id);
    if (!item) throw new HttpError(400, 'An item in your order is no longer on the menu. Please refresh.');
    if (!item.available) throw new HttpError(409, `Sorry, ${item.name} is not available right now.`);
    merged.set(id, Math.min(50, (merged.get(id) ?? 0) + quantity));
  }
  const total = [...merged].reduce((sum, [id, qty]) => sum + byId.get(id).price_paise * qty, 0);

  const { orderId, charge } = await transaction(async (db) => {
    const { rows: [order] } = await db.query(
      'INSERT INTO orders (hotel_id, stay_id, note, total_paise) VALUES ($1, $2, $3, $4) RETURNING id',
      [hotelId, stayId, note, total],
    );
    const summary = [...merged].map(([id, qty]) => `${qty}× ${byId.get(id).name}`).join(', ');
    const charge = await addCharge({
      db, hotelId, stayId, kind: 'room_service', description: chargeText(order.id, summary),
      amountPaise: total, orderId: order.id,
    });
    for (const [id, qty] of merged) {
      const item = byId.get(id);
      await db.query(
        'INSERT INTO order_items (order_id, menu_item_id, name, unit_price_paise, quantity) VALUES ($1, $2, $3, $4, $5)',
        [order.id, id, item.name, item.price_paise, qty],
      );
    }
    await record({ db, hotelId, stayId, byGuest: true, action: `Order #${order.id} placed`, detail: `${summary}, ${rupees(total)}${note ? `. Note: ${note}` : ''}` });
    return { orderId: order.id, charge };
  });

  const order = await getOrder(hotelId, orderId);
  await notify(hotelId, order, `Order #${order.id} placed: ${summaryOf(order.items)}. Total ${rupees(order.total_paise)}${taxText(charge)}${note ? `. Note: ${note}` : ''}`);
  emitOps(hotelId, 'kitchen', 'order:new', order, stayId);
  billChanged(hotelId, stayId);
  return order;
}

const GUEST_UPDATES = {
  preparing: (id) => `The kitchen accepted your order #${id} and is preparing it.`,
  on_the_way: (id) => `Your order #${id} is on the way to your room.`,
  delivered: (id) => `Your order #${id} has been delivered. Enjoy your meal!`,
  cancelled: (id) => `Order #${id} was cancelled.`,
};

const DONE_WORD = { preparing: 'accepted by the kitchen', on_the_way: 'on the way', delivered: 'delivered', cancelled: 'cancelled' };

const ACCEPTED = {
  preparing: 'The kitchen has already accepted this order, so it can no longer be changed or cancelled.',
  on_the_way: 'This order is already on the way, so it can no longer be changed or cancelled.',
  delivered: 'This order was already delivered, so it can no longer be changed or cancelled.',
};
const CHANGED = 'This order was just changed by someone else. Please check it again.';

// The order, locked until the transaction ends: the kitchen accepting it and somebody changing
// or cancelling it can't both happen. The stay is locked first, as payments do (lib/billing.js).
async function lockOrder(db, hotelId, orderId, guestStayId) {
  const { rows: [found] } = await db.query('SELECT stay_id FROM orders WHERE id = $1 AND hotel_id = $2', [orderId, hotelId]);
  if (!found || (guestStayId && found.stay_id !== guestStayId)) throw new HttpError(404, 'Order not found');
  const { rows: [stay] } = await db.query('SELECT active FROM stays WHERE id = $1 FOR NO KEY UPDATE', [found.stay_id]);
  const { rows: [order] } = await db.query('SELECT id, stay_id, status, note, edits FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
  return { ...order, stay_active: stay.active };
}

// Tells the staff that an order they may be looking at was changed or cancelled, and by whom.
function tellStaff(hotelId, order, { staffId, byGuest, change }) {
  emitOps(hotelId, 'kitchen', 'order:changed', { ...order, change, by_guest: byGuest, by_staff_id: staffId });
}

/**
 * Orders only move forward (placed -> preparing -> on the way -> delivered). "preparing" means the
 * kitchen accepted it: from then on nobody can cancel or change it. With `edits` (what the
 * screen showed), an order changed in the meantime is not accepted unseen.
 */
export async function setOrderStatus(hotelId, orderId, status, { byGuestStayId = null, staffId = null, edits = null } = {}) {
  const stayId = await transaction(async (db) => {
    const current = await lockOrder(db, hotelId, orderId, byGuestStayId);
    if (current.status === status) return null;
    if (status === 'cancelled') {
      if (current.status !== 'placed') throw new HttpError(409, ACCEPTED[current.status]);
      if (byGuestStayId && await chargeHasPayment(db, 'order_id', orderId)) {
        throw new HttpError(409, 'This order is already paid. Please ask the front desk to cancel it.');
      }
    } else if (current.status === 'cancelled') {
      throw new HttpError(409, 'This order was cancelled.');
    } else if (ORDER_STATUSES.indexOf(status) < ORDER_STATUSES.indexOf(current.status)) {
      throw new HttpError(409, 'That status change is not allowed.');
    } else if (current.status === 'placed' && edits !== null && edits !== current.edits) {
      throw new HttpError(409, CHANGED);
    }
    await db.query('UPDATE orders SET status = $2, updated_at = now(), escalated_at = NULL, alert_level = 0, alerted_at = NULL WHERE id = $1', [orderId, status]);
    if (status === 'cancelled') await voidChargeFor(db, 'order_id', orderId);
    await record({ db, hotelId, stayId: current.stay_id, staffId, byGuest: Boolean(byGuestStayId), action: `Order #${orderId} ${DONE_WORD[status]}` });
    return current.stay_id;
  });
  const order = await getOrder(hotelId, orderId);
  if (!stayId) return order;
  if (status === 'cancelled') billChanged(hotelId, stayId);
  await notify(hotelId, order, GUEST_UPDATES[status](order.id));
  emitOps(hotelId, 'kitchen', 'order:updated', order, stayId);
  if (status === 'cancelled') tellStaff(hotelId, order, { staffId, byGuest: Boolean(byGuestStayId), change: 'cancelled' });
  return order;
}

/**
 * Changes the dishes, quantities or note of an order the kitchen has not accepted yet.
 * lines = the whole new order: { line, quantity } keeps a dish that is in it (at its old price),
 * { id, quantity } adds one from the menu (at today's price). Dishes left out are removed.
 */
export async function editOrder(hotelId, orderId, { lines, note = null, edits = null, byGuestStayId = null, staffId = null }) {
  const byGuest = Boolean(byGuestStayId);
  const done = await transaction(async (db) => {
    const current = await lockOrder(db, hotelId, orderId, byGuestStayId);
    if (current.status === 'cancelled') throw new HttpError(409, 'This order was cancelled.');
    if (current.status !== 'placed') throw new HttpError(409, ACCEPTED[current.status]);
    if (!current.stay_active) throw new HttpError(409, 'This guest has already checked out.');
    if (edits !== null && edits !== current.edits) throw new HttpError(409, CHANGED);
    if (await chargeHasPayment(db, 'order_id', orderId)) {
      throw new HttpError(409, 'This order already has a payment, so it can\'t be changed. Please place a new order for anything extra.');
    }

    const { rows: old } = await db.query('SELECT id, menu_item_id, name, unit_price_paise, quantity FROM order_items WHERE order_id = $1 ORDER BY id', [orderId]);
    const { rows: menu } = await db.query(
      'SELECT id, name, price_paise, available FROM menu_items WHERE hotel_id = $1 AND id = ANY($2)',
      [hotelId, [...lines.map((l) => l.id), ...old.map((o) => o.menu_item_id)].filter(Boolean)],
    );
    const onMenu = new Map(menu.map((m) => [m.id, m]));
    const kept = new Map(); // order line id -> new quantity
    const added = new Map(); // menu item id -> quantity
    for (const { line, id, quantity } of lines) {
      const existing = old.find((o) => (line ? o.id === line : o.menu_item_id === id));
      if (line && !existing) throw new HttpError(409, CHANGED);
      if (!existing && !onMenu.has(id)) throw new HttpError(400, 'An item in your order is no longer on the menu. Please refresh.');
      const [map, key] = existing ? [kept, existing.id] : [added, id];
      map.set(key, Math.min(50, (map.get(key) ?? 0) + quantity));
    }
    // Sold out: what was ordered can stay or be reduced, but not increased.
    const need = (item, name) => { if (!item?.available) throw new HttpError(409, `Sorry, ${name} is not available right now.`); };
    for (const o of old) if ((kept.get(o.id) ?? 0) > o.quantity) need(onMenu.get(o.menu_item_id), o.name);
    for (const id of added.keys()) need(onMenu.get(id), onMenu.get(id).name);

    const newNote = note ?? current.note;
    const changes = [
      ...[...added].map(([id, qty]) => `added ${qty}× ${onMenu.get(id).name}`),
      ...old.filter((o) => kept.has(o.id) && kept.get(o.id) !== o.quantity).map((o) => `${o.name} ${o.quantity} → ${kept.get(o.id)}`),
      ...old.filter((o) => !kept.has(o.id)).map((o) => `removed ${o.quantity}× ${o.name}`),
      ...(newNote === current.note ? [] : [newNote ? `note: ${newNote}` : 'note removed']),
    ];
    if (!changes.length) return null;

    await db.query('DELETE FROM order_items WHERE order_id = $1 AND NOT (id = ANY($2))', [orderId, [...kept.keys()]]);
    for (const [lineId, qty] of kept) await db.query('UPDATE order_items SET quantity = $2 WHERE id = $1', [lineId, qty]);
    for (const [id, qty] of added) {
      const item = onMenu.get(id);
      await db.query('INSERT INTO order_items (order_id, menu_item_id, name, unit_price_paise, quantity) VALUES ($1, $2, $3, $4, $5)', [orderId, id, item.name, item.price_paise, qty]);
    }
    const { rows: now } = await db.query('SELECT name, quantity, unit_price_paise FROM order_items WHERE order_id = $1 ORDER BY id', [orderId]);
    const total = now.reduce((sum, i) => sum + i.unit_price_paise * i.quantity, 0);
    // updated_at stays: it is when the kitchen's time to accept began.
    await db.query('UPDATE orders SET note = $2, total_paise = $3, edits = edits + 1 WHERE id = $1', [orderId, newNote, total]);
    const charge = await updateOrderCharge(db, orderId, { description: chargeText(orderId, summaryOf(now)), amountPaise: total });
    const change = changes.join('; ');
    await record({ db, hotelId, stayId: current.stay_id, staffId, byGuest, action: `Order #${orderId} changed`, detail: `${change}. Now ${rupees(total)}` });
    return { change, charge };
  });
  const order = await getOrder(hotelId, orderId);
  if (!done) return order;
  billChanged(hotelId, order.stay_id);
  await notify(hotelId, order, `${byGuest ? `Order #${order.id} changed` : `The hotel changed your order #${order.id}`}: ${summaryOf(order.items)}. New total ${rupees(order.total_paise)}${taxText(done.charge)}${order.note ? `. Note: ${order.note}` : ''}`);
  emitOps(hotelId, 'kitchen', 'order:updated', order, order.stay_id);
  tellStaff(hotelId, order, { staffId, byGuest, change: done.change });
  return order;
}

/** What the guest app and the staff screens send to change an order. */
const positive = z.number().int().positive();
export const editOrderSchema = z.object({
  items: z.array(z.object({ line: positive.optional(), id: positive.optional(), quantity: z.number().int().min(1).max(50) })
    .refine((i) => i.line || i.id, 'Each item needs a line or an id')).min(1).max(40),
  note: z.string().trim().max(300).optional(),
  edits: z.number().int().min(0).optional(),
}).transform(({ items, ...rest }) => ({ lines: items, ...rest }));
