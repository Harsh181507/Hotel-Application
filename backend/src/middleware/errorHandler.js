import { ZodError } from 'zod';
import { HttpError } from '../lib/errors.js';

// Turns any thrown error into a JSON response: { error: "message" }.
export function errorHandler(err, req, res, _next) {
  if (err instanceof ZodError) {
    const issue = err.issues[0];
    return res.status(400).json({ error: `${issue.path.join('.') || 'input'}: ${issue.message}` });
  }
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message });
  }
  if (err.code === '23505') {
    return res.status(409).json({ error: 'That already exists' });
  }
  // A number too big for the database, such as /rooms/99999999999: there is no such thing.
  if (err.code === '22003') {
    return res.status(404).json({ error: 'Not found' });
  }
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON body' });
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'That is too long. Please make it shorter and try again.' });
  }
  console.error(`[${req.method} ${req.originalUrl}]`, err);
  res.status(500).json({ error: 'Something went wrong' });
}
