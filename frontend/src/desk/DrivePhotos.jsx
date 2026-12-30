import { useEffect, useRef, useState } from 'react';
import { ImageOff } from 'lucide-react';
import { toast } from '../lib/toast.js';
import Modal from '../components/Modal.jsx';
import Field from '../components/Field.jsx';

const count = (n) => `${n} ${n === 1 ? 'photo' : 'photos'}`;

/** Menu photos from a shared Google Drive folder, matched to dishes by file name. Nothing changes until Save. */
export default function DrivePhotos({ items, call, onClose, onSaved }) {
  const [link, setLink] = useState('');
  const [photos, setPhotos] = useState(null);
  const [use, setUse] = useState({}); // photo id -> dish id
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null); // how many are saved so far
  const [error, setError] = useState('');
  useEffect(() => { call('/api/staff/dining/drive').then((r) => setLink((l) => l || r.link)).catch(() => {}); }, [call]);

  const dish = (id) => items.find((i) => i.id === id);
  const saving = done !== null;
  const close = () => { if (!saving) onClose(); };
  // One photo for each dish.
  const pick = (photo, itemId) => setUse((u) => ({ ...Object.fromEntries(Object.entries(u).filter(([, i]) => i !== itemId)), [photo]: itemId || null }));

  const open = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const list = await call('/api/staff/dining/drive', { method: 'POST', body: { link } });
      // Dishes that already have a photo keep it unless someone picks a new one.
      const first = {};
      for (const p of list) if (p.itemId && !dish(p.itemId)?.image_id && !Object.values(first).includes(p.itemId)) first[p.id] = p.itemId;
      setUse(first);
      setPhotos(list);
    } catch (err) { setError(err.message); }
    setBusy(false);
  };

  const chosen = (photos ?? []).filter((p) => use[p.id]);
  const save = async (e) => {
    e.preventDefault();
    setError('');
    setDone(0);
    const left = [...chosen];
    const failed = [];
    let saved = 0;
    await Promise.all([1, 2, 3].map(async () => {
      for (let p = left.shift(); p; p = left.shift()) {
        try {
          await call(`/api/staff/dining/items/${use[p.id]}/drive`, { method: 'POST', body: { photo: p.id } });
          setUse((u) => ({ ...u, [p.id]: null }));
          setDone(++saved);
        } catch { failed.push(p.name); }
      }
    }));
    setDone(null);
    await onSaved();
    if (failed.length) return setError(`Not saved: ${failed.join(', ')}. Please press Save again.`);
    toast(`${count(saved)} saved`, 'success');
    onClose();
  };

  if (!photos) {
    return (
      <Modal title="Get photos from Drive" onClose={close}>
        <form className="stack" onSubmit={open}>
          <ol className="sheet-steps">
            <li>Put the menu photos in one Google Drive folder. Name each photo like its dish, such as <strong>{items[0].name}.jpg</strong>.</li>
            <li>Press Share on the folder and choose &quot;Anyone with the link&quot;. Keep only menu photos in it.</li>
            <li>Paste the link of the folder here.</li>
          </ol>
          <Field label="Link of the folder">
            <input className="input" type="url" required maxLength={300} placeholder="https://drive.google.com/drive/folders/..." value={link} onChange={(e) => setLink(e.target.value)} />
          </Field>
          {error && <p className="alert alert-error">{error}</p>}
          <button className="btn btn-primary btn-block btn-lg" disabled={busy}>{busy ? 'Opening…' : 'Show the photos'}</button>
        </form>
      </Modal>
    );
  }

  if (!photos.length) {
    return (
      <Modal title="Get photos from Drive" onClose={close}>
        <div className="stack">
          <p>There are no photos in this folder. Add JPG or PNG photos to it. Folders inside it are not opened.</p>
          <button className="btn btn-secondary" onClick={() => setPhotos(null)}>Try again</button>
        </div>
      </Modal>
    );
  }

  const without = items.filter((i) => !i.image_id && !chosen.some((p) => use[p.id] === i.id));
  return (
    <Modal title="Get photos from Drive" wide onClose={close}>
      <form className="stack" onSubmit={save}>
        <div className="drive-grid">
          {photos.map((p) => {
            const match = dish(p.itemId);
            return (
              <div key={p.id} className={`drive-photo ${use[p.id] ? 'on' : ''}`}>
                <Preview id={p.id} call={call} />
                <Field label={p.name}>
                  <select className="input" value={use[p.id] ?? ''} disabled={saving} onChange={(e) => pick(p.id, Number(e.target.value))}>
                    <option value="">Don&apos;t use</option>
                    {items.map((i) => <option key={i.id} value={i.id}>{i.name}{i.image_id ? ' (replaces its photo)' : ''}</option>)}
                  </select>
                </Field>
                {!use[p.id] && match?.image_id && <button type="button" className="link-btn" disabled={saving} onClick={() => pick(p.id, match.id)}>Replace the photo of {match.name}</button>}
                {!use[p.id] && !match && <span className="muted small">No dish has this name</span>}
              </div>
            );
          })}
        </div>
        {without.length > 0 && <p className="alert alert-info">Still without a photo: {without.map((i) => i.name).join(', ')}</p>}
        {error && <p className="alert alert-error">{error}</p>}
        <button className="btn btn-primary btn-block btn-lg" disabled={saving || !chosen.length}>
          {saving ? `Saving ${done} of ${chosen.length + done}…` : `Save ${count(chosen.length)}`}
        </button>
      </form>
    </Modal>
  );
}

/** Loaded only when it scrolls into view: a folder can hold a hundred photos. */
export function Preview({ id, call }) {
  const ref = useRef(null);
  const [src, setSrc] = useState(null); // null = not yet, '' = failed
  useEffect(() => {
    const seen = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return;
      seen.disconnect();
      call(`/api/staff/dining/drive/${id}`).then((r) => setSrc(r.dataUrl)).catch(() => setSrc(''));
    }, { rootMargin: '200px' });
    seen.observe(ref.current);
    return () => seen.disconnect();
  }, [id, call]);
  return <div ref={ref} className="drive-preview">{src ? <img src={src} alt="" /> : src === null ? <span className="spinner" /> : <ImageOff size={22} />}</div>;
}
