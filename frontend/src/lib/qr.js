/** A plain QR picture of a link. The QR maker is loaded only when one is needed, so the guest page stays small. */
export const qrImage = (link, options) => import('qrcode').then(({ default: QRCode }) => QRCode.toDataURL(link, options));
