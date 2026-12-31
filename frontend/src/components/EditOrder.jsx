import { useEffect, useMemo, useState } from 'react';
import { Minus, Plus, Search } from 'lucide-react';
import { rupees } from '../lib/money.js';
import { toast } from '../lib/toast.js';
import Modal from './Modal.jsx';
import QuickTexts from './QuickTexts.jsx';

const MAX = 50;

// Changing an order the kitchen has not accepted yet: quantities, dishes and the note.
// The guest, the kitchen and the front desk all use this window. `order` is the live order,
// so the window closes itself to changes the moment the kitchen accepts it.
export default function EditOrder({ order, call, path, menuPath, onClose, onSaved }) {
  const [start] = useState(order);
  const [lines, setLines] = useState(() => start.items.map((i) => ({
    key: `l${i.line}`, line: i.line, itemId: i.menu_item_id, name: i.name, price: i.unit_price_paise, was: i.quantity, qty: i.quantity,
  })));
  const [note, setNote] = useState(start.note);
  const [menu, setMenu] = useState(null);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { call(menuPath).then(setMenu).catch(() => setMenu([])); }, [call, menuPath]);
  const available = useMemo(() => new Set((menu || []).filter((m) => m.available).map((m) => m.id)), [menu]);

  const closed = order?.status !== 'placed'
    ? (order?.status === 'cancelled' ? 'This order was cancelled.' : 'The kitchen has accepted this order, so it can no longer be changed.')
    : order.edits !== start.edits && !busy ? 'This order was just changed by someone else. Please close this and open it again.' : '';

  const setQty = (key, qty) => setLines((all) => all.map((l) => (l.key === key ? { ...l, qty: Math.max(0, Math.min(MAX, qty)) } : l)));
  const add = (m) => setLines((all) => {
    const has = all.find((l) => l.itemId === m.id);
    if (has) return all.map((l) => (l === has ? { ...l, qty: Math.min(MAX, l.qty + 1) } : l));
    return [...all, { key: `m${m.id}`, itemId: m.id, name: m.name, price: m.price_paise, was: 0, qty: 1 }];
  });

  const kept = lines.filter((l) => l.qty > 0);
  const total = kept.reduce((n, l) => n + l.price * l.qty, 0);
  const tax = Math.round((total * order.tax_pct) / 100);
  const changed = lines.some((l) => l.qty !== l.was) || note.trim() !== start.note;
  const word = search.trim().toLowerCase();
  const found = (menu || []).filter((m) => m.available && (!word || `${m.name} ${m.category}`.toLowerCase().includes(word)));

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const saved = await call(path, {
        method: 'PUT',
        body: { items: kept.map((l) => (l.line ? { line: l.line, quantity: l.qty } : { id: l.itemId, quantity: l.qty })), note: note.trim(), edits: start.edits },
      });
      toast(`Order #${order.id} changed`, 'success');
      onSaved(saved);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <Modal title={`Change order #${start.id}`} onClose={onClose}>
      <div className="checkout-lines">
        {lines.map((l) => (
          <div key={l.key} className={`checkout-line ${l.qty ? '' : 'edit-removed'}`}>
            <span className="checkout-name">{l.name}</span>
            <div className="stepper stepper-sm">
              <button onClick={() => setQty(l.key, l.qty - 1)} disabled={!l.qty} aria-label={`One less ${l.name}`}><Minus size={14} /></button>
              <span>{l.qty}</span>
              {/* A dish that sold out meanwhile can stay or be reduced, but not increased. */}
              <button onClick={() => setQty(l.key, l.qty + 1)} disabled={l.qty >= l.was && !available.has(l.itemId)} aria-label={`One more ${l.name}`}><Plus size={14} /></button>
            </div>
            <span className="checkout-price">{l.qty ? rupees(l.price * l.qty) : 'Removed'}</span>
          </div>
        ))}
      </div>

      <details className="edit-add">
        <summary><Plus size={16} /> Add another dish</summary>
        <label className="edit-search"><Search size={16} /><input placeholder="Search the menu" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
        <div className="edit-menu">
          {menu === null ? <span className="spinner" /> : found.map((m) => (
            <div key={m.id} className="edit-menu-row">
              <span>{m.name}</span>
              <span className="muted">{rupees(m.price_paise)}</span>
              <button className="add-btn" onClick={() => add(m)} aria-label={`Add ${m.name}`}>ADD</button>
            </div>
          ))}
          {menu !== null && !found.length && <p className="muted small">No dish found.</p>}
        </div>
      </details>

      <QuickTexts kind="food" value={note} onChange={setNote} maxLength={300} label="Common cooking instructions" />
      <textarea className="input" rows={2} maxLength={300} placeholder="Any instructions? e.g. less spicy, no onion" value={note} onChange={(e) => setNote(e.target.value)} />
      {tax > 0 && <div className="bill-line"><span>GST {order.tax_pct}%</span><span>{rupees(tax)}</span></div>}
      <div className="checkout-total"><span>New total (on the room bill)</span><strong>{rupees(total + tax)}</strong></div>
      {!kept.length && <p className="alert alert-error">Nothing is left in the order. To stop it completely, close this and use Cancel order.</p>}
      {(closed || error) && <p className="alert alert-error">{closed || error}</p>}
      <button className="btn btn-primary btn-block btn-lg" disabled={busy || !changed || !kept.length || Boolean(closed)} onClick={save}>
        {busy ? <span className="spinner spinner-light" /> : 'Save changes'}
      </button>
    </Modal>
  );
}
