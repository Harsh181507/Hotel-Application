// Lists that are kept up to date from the live messages, without downloading them again.
import { createClient } from './api.js';

const STEPS = ['placed', 'preparing', 'on_the_way', 'delivered', 'cancelled'];
const step = (o) => STEPS.indexOf(o.status);
const byId = (a, b) => b.id - a.id;

/** Puts one order in its list. An older copy never replaces a newer one, in whatever order they arrive. */
export function putOrder(list, order, { keepCancelled = false } = {}) {
  if (!list) return list;
  const old = list.find((o) => o.id === order.id);
  if (old ? step(old) > step(order) || (old.edits ?? 0) > (order.edits ?? 0) : !order.items) return list;
  const rest = list.filter((o) => o !== old);
  return order.status === 'cancelled' && !keepCancelled ? rest : [...rest, { ...old, ...order }].sort(byId);
}

export const isActive = (q) => q.status === 'open' || q.status === 'in_progress';
const late = (q) => Number(Boolean(q.escalated_at) && isActive(q));

/** The same for a request. belongs(request) says whether it is shown in this list. */
export function putRequest(list, request, belongs) {
  if (!list) return list;
  const old = list.find((q) => q.id === request.id);
  if (old && old.updated_at > request.updated_at) return list;
  const next = { ...old, ...request };
  const rest = list.filter((q) => q !== old);
  return belongs(next) ? [...rest, next].sort((a, b) => late(b) - late(a) || byId(a, b)) : rest;
}

/**
 * A client whose first calls for `parts` ({ address: name }) are answered by one request to startPath.
 * If that fails, each is loaded on its own.
 */
export function createStartClient(token, onExpired, startPath, parts) {
  const call = createClient(token, onExpired);
  const left = new Map(Object.entries(parts));
  let start;
  return (path, options) => {
    if (options || !left.has(path)) return call(path, options);
    const name = left.get(path);
    left.delete(path);
    start ??= call(startPath);
    return start.then((d) => d[name], (err) => { if (err.status === 401) throw err; return call(path); });
  };
}
