// Menu photos from a Google Drive folder that anyone with the link can open. No Google key is
// needed. The app keeps its own small copy of each photo, so Drive isn't used afterwards.
import { HttpError } from './errors.js';

// Another address is only used by the tests.
const DRIVE_URL = (process.env.GOOGLE_DRIVE_URL || 'https://drive.google.com').replace(/\/$/, '');
const MAX_BYTES = 1_000_000;
const PICTURE = /\.(jpe?g|png|webp|heic|heif)$/i;

const get = (url) => fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(20_000) });

export function folderId(link) {
  const id = /^https:\/\/drive\.google\.com\/(?:drive\/(?:u\/\d+\/)?folders\/|open\?id=)([\w-]{15,100})/.exec(link)?.[1];
  if (!id) throw new HttpError(400, 'Please paste the full link of a Google Drive folder.');
  return id;
}

const plain = (s) => s.replace(/&#(\d{1,6});/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** The photos in a shared folder: [{ id, name }]. Folders inside it are not opened. */
export async function listPhotos(folder) {
  const res = await get(`${DRIVE_URL}/embeddedfolderview?id=${folder}`)
    .catch(() => { throw new HttpError(502, 'Google Drive is not answering. Please try again.'); });
  if (res.status === 429 || res.status >= 500) throw new HttpError(502, 'Google Drive is busy. Please try again in a few minutes.');
  const page = res.ok ? await res.text() : '';
  if (!page.includes('flip-entries')) {
    throw new HttpError(400, 'The app cannot open that folder. In Google Drive, press Share and choose "Anyone with the link".');
  }
  return page.split('id="entry-').slice(1).flatMap((part) => {
    const id = /^([\w-]{15,100})"/.exec(part)?.[1];
    const name = plain(/flip-entry-title">([^<]*)</.exec(part)?.[1] ?? '').trim();
    return id && part.includes('/file/d/') && PICTURE.test(name) ? [{ id, name }] : [];
  });
}

const mimeOf = (d) => (d.subarray(0, 3).equals(Buffer.from([255, 216, 255])) ? 'image/jpeg'
  : d.subarray(1, 4).toString() === 'PNG' ? 'image/png'
    : d.subarray(8, 12).toString() === 'WEBP' ? 'image/webp' : null);

const isGoogle = (url) => url.origin === new URL(DRIVE_URL).origin
  || (url.protocol === 'https:' && url.hostname.endsWith('.googleusercontent.com'));

/** A small copy of one photo, made by Google: { mime, data }. Only Google's addresses are followed. */
export async function fetchPhoto(id) {
  const failed = () => new HttpError(502, 'Google Drive did not give this photo. Please try again.');
  let url = new URL(`${DRIVE_URL}/thumbnail?id=${id}&sz=w480`);
  for (let hop = 0; hop < 4; hop++) {
    const res = await get(url).catch(() => { throw failed(); });
    if (res.status >= 300 && res.status < 400) {
      url = new URL(res.headers.get('location') ?? '', url);
      if (!isGoogle(url)) throw failed();
      continue;
    }
    if (!res.ok || Number(res.headers.get('content-length')) > MAX_BYTES) throw failed();
    const data = Buffer.from(await res.arrayBuffer().catch(() => { throw failed(); }));
    const mime = mimeOf(data);
    if (!mime || data.length > MAX_BYTES) throw failed();
    return { mime, data };
  }
  throw failed();
}

const same = (s) => s.normalize('NFKC').toLowerCase().replace(/&/g, 'and').replace(/[^\p{L}\p{M}\p{N}]/gu, '');
const noBrackets = (s) => s.replace(/\s*\([^)]*\)\s*$/, '');

/**
 * Finds the dish for a photo's file name: "Paneer_tikka (1).JPG" is "Paneer Tikka", and
 * "Gulab Jamun.jpg" is "Gulab Jamun (2 pcs)" unless two dishes could be meant.
 */
export function dishFinder(dishes) {
  return (fileName) => {
    const file = fileName.replace(PICTURE, '');
    const short = same(noBrackets(file));
    const exact = dishes.find((d) => same(d.name) === same(file)) ?? dishes.find((d) => same(d.name) === short);
    if (exact) return exact.id;
    const close = short ? dishes.filter((d) => same(noBrackets(d.name)) === short) : [];
    return close.length === 1 ? close[0].id : null;
  };
}
