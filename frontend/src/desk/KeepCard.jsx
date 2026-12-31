import { useEffect, useState } from 'react';

/** Settings: what stays in the hotel's Google Sheet and what is deleted from the app after 7 days. */
export default function KeepCard({ call }) {
  const [s, setS] = useState(null);
  useEffect(() => { call('/api/staff/history/keep').then(setS).catch(() => {}); }, [call]);
  if (!s) return null;

  return (
    <section className="settings-card">
      <h2>Old records</h2>
      <p className="muted">Your Google Sheet keeps every finished stay permanently. This app keeps it for 7 days after check-out.</p>
      <ul className="sheet-steps">
        <li><strong>Permanent in the sheet:</strong> guest, room, dates, bill, payments, and who did what in every department.</li>
        <li><strong>Permanent in the app:</strong> logins, menu, rooms and settings. Guests who are still here and unpaid bills also stay.</li>
        <li><strong>Only in the sheet after 24 hours:</strong> guest requests (24 hours after check-out) and room cleaning, in the tab of the department.</li>
        <li><strong>Deleted, not in the sheet:</strong> chats and order notes 24 hours after check-out, and ratings together with the stay.</li>
      </ul>
      {!s.sheet && <p className="alert alert-info">No Google Sheet is connected, so no stays are deleted. This starts when you connect one.</p>}
      {s.last?.error && <p className="alert alert-error">{s.last.error}</p>}
      {s.last?.kept > 0 && <p className="alert alert-info">{s.last.kept} old {s.last.kept === 1 ? 'stay was' : 'stays were'} kept, because the sheet does not have the same bill.</p>}
      <p className="muted small">The app checks the sheet first. A stay that is not in the sheet is not deleted.</p>
    </section>
  );
}
