// Sending a bill to the guest on WhatsApp: the message, and the private address of the bill's PDF.
// Nothing is stored: the PDF is drawn from the bill each time the address is opened.
// Whoever has the link can open that one bill (it is sent to
// the guest on WhatsApp); it can't be guessed or changed into another bill's link.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';
import { rupees } from './billpdf.js';

export const billPath = (stayId) => `/bill/${stayId}-${createHmac('sha256', config.jwtSecret).update(`bill ${stayId}`).digest('base64url').slice(0, 24)}.pdf`;

/** The stay a bill address belongs to, or null when the address is wrong. */
export function stayOfBillPath(path) {
  const stayId = Number(/^\/bill\/([1-9]\d{0,8})-[\w-]{24}\.pdf$/.exec(path)?.[1] ?? 0);
  return stayId && timingSafeEqual(Buffer.from(path), Buffer.from(billPath(stayId))) ? stayId : null;
}

const METHOD = { upi: 'by UPI', cash: 'in cash', card: 'by card', advance: 'in advance', other: '' };
const money = (paise) => rupees(paise).replace(/\.00$/, '');

/**
 * The WhatsApp message: a summary with the PDF's link, or every line written out where the guest
 * could not open the link (no PDF, or a server that is not on the internet).
 */
export function billText(bill, base = config.guestAppUrl) {
  const { stay, hotel } = bill;
  const date = (d) => new Date(d).toLocaleDateString('en-IN', { timeZone: hotel.timezone, day: 'numeric', month: 'short', year: 'numeric' });
  const pdf = bill.pdf && base.startsWith('https://') ? base + bill.pdf : '';
  return [
    `*${hotel.name}*`,
    ...(pdf ? [] : [hotel.address, hotel.gstin && `GSTIN ${hotel.gstin}`]),
    `${stay.active ? 'Bill so far' : `Bill no. ${bill.billNo}`}, Room ${stay.roomNumber}`,
    `${stay.guestName}, ${date(stay.checkedInAt)}${stay.checkedOutAt ? ` to ${date(stay.checkedOutAt)}` : ''}`,
    '',
    ...(pdf ? [] : [
      ...bill.items.filter((i) => i.kind !== 'discount').map((i) => `${i.description}: ${money(i.amountPaise)}`),
      '',
      bill.discountPaise !== 0 && `Discount: ${money(bill.discountPaise)}`,
      ...bill.taxes.map((t) => `GST ${t.pct}%: ${money(t.paise)}`),
    ]),
    `*Total: ${money(bill.totalPaise)}*`,
    ...bill.payments.filter((p) => p.status === 'confirmed').map((p) => `${`Paid ${METHOD[p.method]}`.trim()}: ${money(p.amountPaise)}`),
    bill.pendingPaise > 0 && `UPI payment being checked: ${money(bill.pendingPaise)}`,
    bill.dueNowPaise > 0 && `*Left to pay: ${money(bill.dueNowPaise)}*`,
    bill.dueNowPaise > 0 && hotel.upiId && `UPI ID: ${hotel.upiId}`,
    bill.balancePaise < 0 && `*To be returned to you: ${money(-bill.balancePaise)}*`,
    '',
    ...(pdf ? ['Your bill (PDF):', pdf, ''] : []),
    'Thank you for staying with us.',
    // Asked once the guest has left, not with a bill in the middle of the stay.
    ...(!stay.active && hotel.reviewUrl ? ['', 'Did you enjoy your stay? Please rate us on Google:', hotel.reviewUrl, ''] : []),
    hotel.phone && `Questions? Call us on ${hotel.phone}`,
  ].filter((l) => l || l === '').join('\n').replace(/\n{3,}/g, '\n\n');
}
