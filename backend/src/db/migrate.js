// Creates/updates all database tables.  Run: npm run db:migrate
import { readFile } from 'node:fs/promises';
import { pool } from './pool.js';

const sql = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
// During an update the old server is still working in the same tables. If the two block each
// other, the database stops this one (nothing is changed): try again.
for (let tries = 1; ; tries++) {
  try {
    await pool.query(sql);
    break;
  } catch (err) {
    if (err.code !== '40P01' || tries === 5) throw err;
    await new Promise((r) => { setTimeout(r, 1000 * tries); });
  }
}
console.log('Database schema is up to date.');
await pool.end();
