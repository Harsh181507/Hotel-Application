// Menu photos, kept in the server's memory after the first look so that every new guest phone
// does not download them from the database again. The oldest ones make room for new ones.
import { query } from '../db/pool.js';

const MAX_BYTES = 24 * 1024 * 1024;
const kept = new Map(); // id -> { hotel_id, mime, data }
let bytes = 0;

export async function getPhoto(id) {
  let img = kept.get(id);
  if (img) {
    kept.delete(id); // used last: moves to the end
    kept.set(id, img);
    return img;
  }
  ({ rows: [img] } = await query('SELECT hotel_id, mime, data FROM images WHERE id = $1', [id]));
  if (!img || kept.has(id)) return img;
  kept.set(id, img);
  bytes += img.data.length;
  for (const [old, { data }] of kept) {
    if (bytes <= MAX_BYTES) break;
    kept.delete(old);
    bytes -= data.length;
  }
  return img;
}

/** Deleted from the database: forget it here as well. */
export function forgetPhoto(id) {
  bytes -= kept.get(id)?.data.length ?? 0;
  kept.delete(id);
}
