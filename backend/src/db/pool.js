import pg from 'pg';
import { config } from '../config.js';

// node-postgres lets ?sslmode= in the URL override the ssl option below, and
// treats "require" as full certificate checking, which fails on hosted
// databases that use their own certificate authority (Supabase, Aiven...).
// With DATABASE_SSL=true we drop it from the URL and use our own setting.
function connectionString() {
  if (!config.databaseSsl) return config.databaseUrl;
  const url = new URL(config.databaseUrl);
  for (const key of ['sslmode', 'sslrootcert', 'sslcert', 'sslkey']) url.searchParams.delete(key);
  return url.toString();
}

// A pool reuses a small set of DB connections across all requests.
export const pool = new pg.Pool({
  connectionString: connectionString(),
  max: Number(process.env.DB_POOL_MAX || 10),
  ssl: config.databaseSsl ? { rejectUnauthorized: false } : undefined,
  // Hosted databases and their poolers close idle connections; let them go
  // first, and give a sleeping database time to wake up.
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 15_000,
  keepAlive: true,
});

// A connection that the database closes while it sits idle in the pool would
// otherwise crash the whole server. The pool replaces it on the next query.
pool.on('error', (err) => console.error('[db] idle connection closed:', err.message));

export const query = (text, params) => pool.query(text, params);

// Runs several queries as one all-or-nothing transaction.
export async function transaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
