import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Heart, Star } from 'lucide-react';
import { api } from '../lib/api.js';
import Modal from '../components/Modal.jsx';

// Opens on the guest's phone right after checkout: thank you, with a popup asking
// for a rating on Google when the hotel has saved its link in Settings.
export default function Feedback() {
  const { token } = useParams();
  const [page, setPage] = useState(null);
  const [error, setError] = useState('');
  const [asking, setAsking] = useState(true);
  const close = useCallback(() => setAsking(false), []);

  useEffect(() => {
    api(`/api/feedback/${token}`).then(setPage).catch((e) => setError(e.message));
  }, [token]);

  const rate = page?.reviewUrl && (
    <a className="btn btn-primary btn-block btn-lg" href={page.reviewUrl} target="_blank" rel="noopener noreferrer" onClick={close}>
      <Star size={18} /> Rate us on Google
    </a>
  );
  return (
    <div className="center-screen">
      <div className="card auth-card feedback-card">
        <div className="brand brand-lg">{page?.hotelName || 'Hotel Concierge'}</div>
        {!page && !error && <div className="chat-empty"><span className="spinner" /></div>}
        {error && <p className="alert alert-error">{error}</p>}
        {page && (
          <div className="feedback-done">
            <Heart size={34} />
            <h2>Thank you, {page.guestName}!</h2>
            <p>You have been checked out. We hope to see you again.</p>
            {!asking && rate}
          </div>
        )}
        <p className="by-signmozo">Hotel Concierge by Signmozo</p>
      </div>
      {rate && asking && (
        <Modal title="How was your stay?" onClose={close}>
          <div className="rate-ask">
            <div className="stars" aria-hidden="true">{[1, 2, 3, 4, 5].map((n) => <Star key={n} size={34} />)}</div>
            <p>Please give {page.hotelName} a rating on Google. It takes a minute and helps us a lot.</p>
            {rate}
            <button type="button" className="btn btn-ghost btn-block" onClick={close}>Not now</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
