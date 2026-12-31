// Background jobs without constant checking. A job runs shortly after something changed in the app,
// says when it is needed next (a late order, a chat to delete), and sleeps until exactly then.
// With nothing to wait for it only looks once every maxMs, in case a change was missed.
const jobs = new Set();

/**
 * run() does the work and returns the milliseconds until it is needed again, or null.
 * gapMs = changes make it run no more often than this, however busy the hotel is. on = 'change' or 'owner'.
 */
export function startJob(name, run, { gapMs, maxMs, on = 'change', firstMs = 5_000 }) {
  let timer = null;
  let at = Infinity;
  let last = -Infinity;
  let running = false;

  const plan = (ms) => {
    const due = Date.now() + ms;
    if (timer && at <= due) return;
    clearTimeout(timer);
    at = due;
    timer = setTimeout(fire, ms);
    timer.unref();
  };
  async function fire() {
    timer = null;
    at = Infinity;
    running = true;
    last = Date.now();
    let next = null;
    try {
      next = await run();
    } catch (err) {
      console.error(`[${name}]`, err.message);
      next = 60_000;
    } finally {
      running = false;
    }
    // A time in the future is kept to the second. 0 = something is still due: again after the gap.
    plan(Math.min(maxMs, next === null ? maxMs : next > 0 ? Math.max(1_000, next) : gapMs));
  }
  const job = {
    on,
    // A change during a run is seen by the next one.
    wake: () => plan(Math.min(maxMs, Math.max(Math.min(gapMs, 2_000), last + gapMs - Date.now(), running ? gapMs : 0))),
  };
  jobs.add(job);
  plan(Math.min(firstMs, maxMs));
  return job;
}

/** Something was saved. Called after every request that changes data and after every live event. */
export const changed = () => { for (const job of jobs) if (job.on === 'change') job.wake(); };
/** Signmozo changed a hotel (paused, renewed...). */
export const ownerChanged = () => { for (const job of jobs) job.wake(); };

/** Express: wakes the jobs when a request that can change something has finished. */
export function wakeAfterChanges(req, res, next) {
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS' && !req.path.endsWith('/read')) {
    const owner = req.path.startsWith('/api/owner');
    res.on('finish', () => { if (res.statusCode < 400) (owner ? ownerChanged : changed)(); });
  }
  next();
}
