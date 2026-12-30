import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Star, ExternalLink, Heart } from 'lucide-react';
import { api } from '../lib/api.js';
import QuickTexts from '../components/QuickTexts.jsx';

const WORDS = ['', 'Very poor', 'Poor', 'Okay', 'Good', 'Excellent'];

// Opened from the guest's phone right after checkout (or by scanning the QR
// at the front desk). No login: the link itself is the key, and it takes one answer.
export default function Feedback() {
  const { token } = useParams();
  const [form, setForm] = useState(null);
  const [error, setError] = useState('');
  const [rating, setRating] = useState(0);
  const [hover, setHover] = useState(0);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api(`/api/feedback/${token}`).then(setForm).catch((e) => setError(e.message));
  }, [token]);

  const submit = async (e) => {
    e.preventDefault();
    if (!rating) return setError('Please choose 1 to 5 stars.');
    setBusy(true);
    setError('');
    try {
      setForm(await api(`/api/feedback/${token}`, { method: 'POST', body: { rating, comment } }));
    } catch (err) {
      setError(err.message);
    }
    setBusy(false);
  };

  const shown = hover || rating;
  return (
    <div className="center-screen">
      <div className="card auth-card feedback-card">
        <div className="brand brand-lg">{form?.hotelName || 'Hotel Concierge'}</div>
        <p className="eyebrow">Guest feedback</p>

        {!form && !error && <div className="chat-empty"><span className="spinner" /></div>}
        {!form && error && <p className="alert alert-error">{error}</p>}

        {form?.expired && <p className="alert alert-info">This feedback link has expired. Thank you for staying with us!</p>}

        {form && !form.expired && form.submitted && (
          <div className="feedback-done">
            <Heart size={34} />
            <h2>Thank you{form.guestName ? `, ${form.guestName}` : ''}!</h2>
            {form.rating >= 4 ? (
              <>
                <p>We are so glad you enjoyed your stay.</p>
                {form.reviewUrl && (
                  <>
                    <p className="muted">Would you share it with other travellers? It takes a minute and helps us a lot.</p>
                    <a className="btn btn-primary btn-block" href={form.reviewUrl} target="_blank" rel="noopener noreferrer">
                      <ExternalLink size={18} /> Write a review
                    </a>
                  </>
                )}
              </>
            ) : (
              <p>We are sorry your stay was not perfect. The manager reads every answer personally and will use it to do better.</p>
            )}
          </div>
        )}

        {form && !form.expired && !form.submitted && (
          <form onSubmit={submit}>
            <p className="feedback-ask">How was your stay{form.guestName ? `, ${form.guestName}` : ''}?</p>
            <div className="stars" role="radiogroup" aria-label="Rating" onMouseLeave={() => setHover(0)}>
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n} type="button" role="radio" aria-checked={rating === n} aria-label={`${n} star${n > 1 ? 's' : ''}`}
                  className={`star ${n <= shown ? 'on' : ''}`}
                  onClick={() => { setRating(n); setError(''); }} onMouseEnter={() => setHover(n)}
                >
                  <Star size={38} />
                </button>
              ))}
            </div>
            <p className="star-word">{WORDS[shown] || ' '}</p>
            {rating > 0 && rating < 4 && <QuickTexts kind="feedback" value={comment} onChange={setComment} maxLength={1000} label="Choose what went wrong" />}
            <label className="field">
              <span className="field-label">{rating && rating < 4 ? 'What could we have done better?' : 'Anything you would like to tell us? (optional)'}</span>
              <textarea className="input" rows={4} maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} />
            </label>
            {error && <p className="alert alert-error">{error}</p>}
            <button className="btn btn-primary btn-block" disabled={busy}>{busy ? <span className="spinner spinner-light" /> : 'Send feedback'}</button>
          </form>
        )}
        <p className="by-signmozo">Hotel Concierge by Signmozo</p>
      </div>
    </div>
  );
}
