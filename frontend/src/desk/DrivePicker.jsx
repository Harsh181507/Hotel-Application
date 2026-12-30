import { useCallback, useEffect, useState } from 'react';
import Field from '../components/Field.jsx';
import { Preview } from './DrivePhotos.jsx';

const plain = (s) => s.toLowerCase().replace(/\.(jpe?g|png|webp|heic|heif)$/, '').replace(/&/g, 'and').replace(/[^\p{L}\p{M}\p{N}]/gu, '');

/** Edit item: the photos of the hotel's Drive folder as a drop-down list. The folder is read once and kept in MenuEditor. */
export default function DrivePicker({ name, itemId, call, folder, setFolder, busy, onPick }) {
  const [link, setLink] = useState(folder?.link ?? '');
  const [loading, setLoading] = useState(!folder);
  const [asking, setAsking] = useState(false); // show the box for the folder's link
  const [error, setError] = useState('');
  const [find, setFind] = useState('');

  const open = useCallback(async (from) => {
    setLoading(true);
    setError('');
    try {
      setFolder({ link: from, photos: await call('/api/staff/dining/drive', { method: 'POST', body: { link: from } }) });
      setAsking(false);
    } catch (err) {
      setError(err.message);
      setAsking(true);
    }
    setLoading(false);
  }, [call, setFolder]);

  useEffect(() => {
    if (folder) return;
    call('/api/staff/dining/drive').then((r) => {
      setLink(r.link);
      if (r.link) return open(r.link);
      setAsking(true);
      setLoading(false);
    }).catch((err) => { setError(err.message); setAsking(true); setLoading(false); });
    // Only when the list opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (loading) return <div className="drive-list-box"><p className="muted small"><span className="spinner" /> Opening the Drive folder…</p></div>;

  if (asking || !folder) {
    const go = () => { if (link.trim()) open(link.trim()); };
    return (
      <div className="drive-list-box stack">
        <Field label="Link of the Google Drive folder" hint={'In Drive press Share and choose "Anyone with the link". Keep only menu photos in the folder.'}>
          <input
            className="input" inputMode="url" maxLength={300} placeholder="https://drive.google.com/drive/folders/..." value={link}
            onChange={(e) => setLink(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } }}
          />
        </Field>
        {error && <p className="alert alert-error">{error}</p>}
        <div className="sheet-actions">
          <button type="button" className="btn btn-secondary btn-sm" disabled={!link.trim()} onClick={go}>Show the photos</button>
          {folder && <button type="button" className="link-btn" onClick={() => { setAsking(false); setError(''); }}>Back to the photos</button>}
        </div>
      </div>
    );
  }

  const same = (p) => (itemId && p.itemId === itemId) || (name.trim() && plain(p.name) === plain(name));
  const word = plain(find);
  const photos = folder.photos.filter((p) => plain(p.name).includes(word)).sort((a, b) => Boolean(same(b)) - Boolean(same(a)));
  return (
    <div className="drive-list-box">
      {folder.photos.length > 8 && <input className="input" type="search" placeholder="Find a photo" aria-label="Find a photo" value={find} onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} />}
      <ul className="drive-list" aria-label="Photos in Google Drive">
        {photos.map((p) => (
          <li key={p.id}>
            <button type="button" disabled={busy} onClick={() => onPick(p.id)}>
              <Preview id={p.id} call={call} />
              <span>{p.name.replace(/\.\w+$/, '')}</span>
              {same(p) && <em>Same name</em>}
            </button>
          </li>
        ))}
      </ul>
      {!photos.length && <p className="muted small">{folder.photos.length ? 'No photo has this name.' : 'There are no photos in this folder. Add JPG or PNG photos to it, then press Refresh.'}</p>}
      <div className="sheet-actions">
        <button type="button" className="link-btn" disabled={busy} onClick={() => open(folder.link)}>Refresh</button>
        <button type="button" className="link-btn" disabled={busy} onClick={() => { setLink(folder.link); setAsking(true); }}>Use another folder</button>
      </div>
    </div>
  );
}
