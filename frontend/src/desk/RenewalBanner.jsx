import { useEffect } from 'react';
import { CalendarClock } from 'lucide-react';

const fmt = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
const days = (n) => `${n} day${n === 1 ? '' : 's'}`;

// Front-desk reminder in the last 7 days before the hotel's paid-until date
// and during the grace period after it. Only Signmozo can change the date.
export default function RenewalBanner({ sub, onRefresh }) {
  useEffect(() => {
    const t = setInterval(() => onRefresh('subscription'), 60 * 60 * 1000);
    return () => clearInterval(t);
  }, [onRefresh]);

  if (!sub || (sub.status !== 'expiring' && sub.status !== 'grace')) return null;
  const n = sub.daysLeft;
  let text;
  if (n > 0) text = `Your Hotel Concierge plan is paid until ${fmt(sub.paidUntil)} (${days(n)} left).`;
  else if (n === 0) text = `Your Hotel Concierge plan ends today (${fmt(sub.paidUntil)}).`;
  else {
    const stopIn = sub.graceDays + n + 1;
    text = `Your Hotel Concierge plan ended on ${fmt(sub.paidUntil)}. The service stops in ${days(stopIn)} for staff and guests.`;
  }
  return (
    <div className={`renew-banner ${sub.status === 'grace' ? 'renew-urgent' : ''}`} role="status">
      <CalendarClock size={18} />
      <span>{text} Please contact Signmozo to renew.</span>
    </div>
  );
}
