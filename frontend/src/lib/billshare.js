// Sending a bill to the guest on WhatsApp. It opens the WhatsApp of the person at the desk with the
// message ready (the server writes it), and they press Send: no outside service, no cost.
import { apiUrl } from './api.js';

export const pdfUrl = (bill) => apiUrl() + bill.pdf;

/** Saves the bill's PDF in this device's Downloads. The server draws it now, so it is the newest bill. */
export function downloadPdf(bill) {
  const a = document.createElement('a');
  a.href = pdfUrl(bill);
  a.download = bill.pdfName;
  a.click();
}

/** A phone number the way WhatsApp links need it: digits with the country code. Ten-digit mobile numbers are Indian. '' when it can't be one. */
export function waNumber(value) {
  const text = String(value ?? '').trim();
  let digits = text.replace(/\D/g, '');
  if (!text.startsWith('+')) {
    digits = digits.replace(/^0+/, '');
    if (digits.length === 10) digits = /^[6-9]/.test(digits) ? `91${digits}` : '';
  }
  return digits.length >= 11 && digits.length <= 15 ? digits : '';
}

export const waLink = (number, bill) => `https://wa.me/${number}?text=${encodeURIComponent(bill.whatsappText)}`;

/** Phones and most computers can hand a file to another app, WhatsApp among them. */
export const canSharePdf = () => {
  try { return Boolean(navigator.canShare?.({ files: [new File(['x'], 'bill.pdf', { type: 'application/pdf' })] })); } catch { return false; }
};

let ready = { key: '', file: null };
/** Hands the PDF file itself to the device's share screen, where the person picks WhatsApp and the guest. */
export async function sharePdf(bill) {
  const key = bill.pdf + bill.whatsappText + bill.items.map((i) => i.id);
  if (ready.key !== key) {
    const res = await fetch(pdfUrl(bill));
    if (!res.ok) throw new Error('The PDF could not be made. Please try again.');
    ready = { key, file: new File([await res.blob()], bill.pdfName, { type: 'application/pdf' }) };
  }
  try {
    await navigator.share({ files: [ready.file] });
  } catch (err) {
    if (err.name === 'AbortError') return; // closed without sending
    // A slow connection can use up the time a browser allows after a tap. The file is kept, so the next tap works.
    throw new Error(err.name === 'NotAllowedError' ? 'The PDF is ready. Please tap the button again.' : 'This device could not share the file. Use "Open WhatsApp" instead.');
  }
}
