import { useEffect, useState } from 'react';
import { rupees } from '../lib/money.js';
import { upiLink } from '../lib/booking.js';
import { qrImage } from '../lib/qr.js';

/** UPI QR for an exact amount, made here from the hotel's UPI ID (no payment company involved). */
export default function UpiQr({ payment, amount, note }) {
  const [src, setSrc] = useState('');
  const link = upiLink(payment, amount, note);
  useEffect(() => {
    let current = true;
    qrImage(link, { width: 480, margin: 2 })
      .then((url) => { if (current) setSrc(url); }).catch(() => {});
    return () => { current = false; };
  }, [link]);
  return (
    <div className="pay-qr">
      {src ? <img src={src} alt={`UPI QR code for ${rupees(amount)}`} /> : <div className="pay-qr-wait"><span className="spinner" /></div>}
      <span className="muted small">Scan with any UPI app: GPay, PhonePe, Paytm, BHIM</span>
    </div>
  );
}
