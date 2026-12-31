// Draws a stay's bill as an A5 PDF: plain vector shapes and an embedded font, made here without any
// outside service or library. `bill` is what getBill (billing.js) returns.
import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const W = 419.53, H = 595.28, M = 30, R = W - M;
const INK = '#2e2620', SOFT = '#76695b', LINE = '#e6dfd2', PALE = '#f6f1e7', HEAD = '#2f5241', MAIN = '#7d3a3a', GOOD = '#0f7a40', BAD = '#b3261e', AMBER = '#8a5a00';
const PAID = { cash: 'Paid in cash', upi: 'Paid by UPI', card: 'Paid by card', advance: 'Advance paid', other: 'Paid' };

/** Reads the letters and widths of a TrueType font, and keeps only the parts a PDF needs. */
function font(name) {
  const b = readFileSync(new URL(`../fonts/${name}.ttf`, import.meta.url)), at = {};
  for (let i = 0; i < b.readUInt16BE(4); i++) { const o = 12 + i * 16; at[b.toString('latin1', o, o + 4)] = b.subarray(b.readUInt32BE(o + 8), b.readUInt32BE(o + 8) + b.readUInt32BE(o + 12)); }
  const glyphs = new Map(), c = at.cmap;
  for (let i = 0; i < c.readUInt16BE(2); i++) {
    const s = c.subarray(c.readUInt32BE(8 + i * 8)); if (s.readUInt16BE(0) !== 4) continue;
    const n = s.readUInt16BE(6), end = 14, start = 16 + n, delta = start + n, range = delta + n;
    for (let k = 0; k < n; k += 2) for (let ch = s.readUInt16BE(start + k); ch <= s.readUInt16BE(end + k) && ch < 0xffff; ch++) {
      const r = s.readUInt16BE(range + k), g = r ? s.readUInt16BE(range + k + r + 2 * (ch - s.readUInt16BE(start + k))) : ch;
      const id = r && !g ? 0 : (g + s.readUInt16BE(delta + k)) & 0xffff; if (id) glyphs.set(ch, id);
    }
  }
  const upm = at.head.readUInt16BE(18), many = at.hhea.readUInt16BE(34), width = (g) => (at.hmtx.readUInt16BE(Math.min(g, many - 1) * 4) * 1000) / upm;
  const keep = ['cvt ', 'fpgm', 'glyf', 'head', 'hhea', 'hmtx', 'loca', 'maxp', 'prep'].filter((t) => at[t]), dir = Buffer.alloc(12 + keep.length * 16), parts = [dir];
  let pos = dir.length; dir.writeUInt32BE(0x10000, 0); dir.writeUInt16BE(keep.length, 4);
  keep.forEach((t, i) => { const o = 12 + i * 16; dir.write(t, o, 'latin1'); dir.writeUInt32BE(pos, o + 8); dir.writeUInt32BE(at[t].length, o + 12); const pad = Buffer.alloc((4 - (at[t].length % 4)) % 4); parts.push(at[t], pad); pos += at[t].length + pad.length; });
  const k = 1000 / upm;
  return { name, glyphs, width, file: Buffer.concat(parts), box: [36, 38, 40, 42].map((o) => Math.round(at.head.readInt16BE(o) * k)), up: Math.round(at.hhea.readInt16BE(4) * k), down: Math.round(at.hhea.readInt16BE(6) * k) };
}
const FONTS = { r: font('dm_sans_regular'), b: font('dm_sans_bold') };
const clean = (s) => String(s ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
const known = (s) => [...clean(s)].every((c) => FONTS.r.glyphs.has(c.codePointAt(0)));
const wide = (s, f, size) => [...s].reduce((n, c) => n + FONTS[f].width(FONTS[f].glyphs.get(c.codePointAt(0)) ?? 0), 0) * size / 1000;
function wrap(s, f, size, max) {
  const lines = ['']; let fits = (x) => wide(x, f, size) <= max;
  for (let w of clean(s).split(' ')) {
    if (fits(`${lines.at(-1)} ${w}`.trim())) { lines[lines.length - 1] = `${lines.at(-1)} ${w}`.trim(); continue; }
    if (lines.at(-1)) lines.push('');
    while (!fits(w)) { let n = [...w].length; while (n > 1 && !fits([...w].slice(0, n).join(''))) n--; lines[lines.length - 1] = [...w].slice(0, n).join(''); w = [...w].slice(n).join(''); lines.push(''); }
    lines[lines.length - 1] = w;
  }
  return lines;
}

export const rupees = (p) => `${p < 0 ? '−' : ''}₹${(Math.abs(p) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const ONES = ' One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve Thirteen Fourteen Fifteen Sixteen Seventeen Eighteen Nineteen'.split(' '), TENS = '  Twenty Thirty Forty Fifty Sixty Seventy Eighty Ninety'.split(' ');
export function words(n) {
  if (n < 20) return ONES[n]; if (n < 100) return `${TENS[Math.floor(n / 10)]} ${ONES[n % 10]}`.trim();
  for (const [size, name] of [[1e7, 'Crore'], [1e5, 'Lakh'], [1000, 'Thousand'], [100, 'Hundred']]) if (n >= size) return `${words(Math.floor(n / size))} ${name} ${words(n % size)}`.trim();
}
const inWords = (p) => `Rupees ${words(Math.floor(p / 100)) || 'Zero'}${p % 100 ? ` and ${words(p % 100)} Paise` : ''} Only`;
const date = (t, timeZone, o = { day: 'numeric', month: 'short', year: 'numeric' }) => new Date(t).toLocaleString('en-IN', { timeZone, ...o }).replace(/\u202f/g, ' ');
/** False when a name uses letters this font does not have, such as Hindi. The bill then goes out as text only. */
export const canDraw = ({ hotel, stay, items }) => [hotel.name, hotel.address, stay.roomNumber, stay.guestName, ...items.map((i) => i.description)].every(known);
/** Room-101-Asha-Sample.pdf: plain letters only, so every phone and computer accepts it. */
export const billFileName = ({ stay }) => `Room-${stay.roomNumber}-${stay.guestName}`.normalize('NFD').replace(/\p{M}/gu, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/-$/, '') + '.pdf';

export function billPdf(bill) {
  const { hotel, stay } = bill, tz = hotel.timezone, day = (x) => date(x, tz, { day: 'numeric', month: 'short' });
  const draw = (page) => { // drawn from the top down; "page" is the height
    const out = [], hex = (c) => [1, 3, 5].map((i) => (parseInt(c.slice(i, i + 2), 16) / 255).toFixed(3)).join(' '), n = (x) => x.toFixed(2);
    const rect = (x, y, w, h, c, q = 0) => { const t = page - y, k = q * 0.4477; out.push(`${hex(c)} rg`, q ? `${n(x + q)} ${n(t)} m ${n(x + w - q)} ${n(t)} l ${n(x + w - k)} ${n(t)} ${n(x + w)} ${n(t - k)} ${n(x + w)} ${n(t - q)} c ${n(x + w)} ${n(t - h + q)} l ${n(x + w)} ${n(t - h + k)} ${n(x + w - k)} ${n(t - h)} ${n(x + w - q)} ${n(t - h)} c ${n(x + q)} ${n(t - h)} l ${n(x + k)} ${n(t - h)} ${n(x)} ${n(t - h + k)} ${n(x)} ${n(t - h + q)} c ${n(x)} ${n(t - q)} l ${n(x)} ${n(t - k)} ${n(x + k)} ${n(t)} ${n(x + q)} ${n(t)} c f` : `${n(x)} ${n(t - h)} ${n(w)} ${n(h)} re f`); };
    const say = (s, x, y, size = 9, c = INK, f = 'r', side = 'l') => { s = clean(s); const w = wide(s, f, size), g = [...s].map((ch) => (FONTS[f].glyphs.get(ch.codePointAt(0)) ?? 0).toString(16).padStart(4, '0')).join(''); out.push(`BT ${hex(c)} rg /${f} ${size} Tf ${n(side === 'r' ? x - w : side === 'c' ? x - w / 2 : x)} ${n(page - y)} Td <${g}> Tj ET`); return w; };
    const rule = (y, c = LINE) => rect(M, y, R - M, 0.7, c);

    // Name and address
    let size = 21; while (size > 14 && wide(clean(hotel.name), 'b', size) > R - M) size--;
    const name = wrap(hotel.name, 'b', size, R - M), about = [...(clean(hotel.address) ? wrap(hotel.address, 'r', 9, R - M) : []), hotel.phone && `Phone ${hotel.phone}`, hotel.gstin && `GSTIN ${hotel.gstin}`].filter(Boolean);
    const top = 26 + name.length * (size + 3) + about.length * 13 + 14; rect(0, 0, W, top, HEAD); rect(0, top, W, 4, MAIN);
    let y = 26 + size * 0.75; for (const l of name) { say(l, M, y, size, '#ffffff', 'b'); y += size + 3; } y -= 5; for (const l of about) { say(l, M, y, 9, '#dfe8e1'); y += 13; }

    // Which bill
    // Money the guest sent that the front desk still has to check is not asked for again.
    const due = bill.balancePaise < 0 ? bill.balancePaise : bill.dueNowPaise, checking = bill.pendingPaise; y = top + 36; say(stay.active ? 'Bill so far' : bill.taxPaise > 0 && hotel.gstin ? 'Tax invoice' : 'Bill', M, y, 16, INK, 'b');
    const [mark, back, front] = due > 0 ? ['TO PAY', '#fdeecb', AMBER] : checking ? ['PAYMENT BEING CHECKED', '#fdeecb', AMBER] : ['PAID', '#dcf3e5', GOOD], mw = wide(mark, 'b', 9.5) + 22; rect(R - mw, y - 15, mw, 21, back, 10.5); say(mark, R - 11, y - 1.2, 9.5, front, 'b', 'r');
    const cells = (list) => list.forEach(([k, v], i) => { const x = M + (i * (R - M)) / 4; say(k, x, y, 8, SOFT); say(wrap(v, 'b', 10, (R - M) / 4 - 6)[0], x, y + 14, 10, INK, 'b'); });
    y += 24; cells([['Bill no.', bill.billNo], ['Room', stay.roomNumber], ['Check-in', date(stay.checkedInAt, tz)], ['Check-out', stay.checkedOutAt ? date(stay.checkedOutAt, tz) : 'Not yet']]);
    y += 34; const gw = say('Guest', M, y, 9, SOFT); say(wrap(stay.guestName, 'b', 10, 270)[0], M + gw + 6, y, 10, INK, 'b');

    // Lines: amounts are before GST
    const A = R - 9, G = 306, T = M + 52, lines = bill.items;
    y += 14; rect(M, y, R - M, 22, PALE, 5); const by = y + 14.4; say('Date', M + 9, by, 8.5, SOFT, 'b'); say('Description', T, by, 8.5, SOFT, 'b'); say('GST', G, by, 8.5, SOFT, 'b', 'r'); say('Amount', A, by, 8.5, SOFT, 'b', 'r'); y += 22;
    lines.forEach((l, k) => {
      if (k) rule(y); y += 16.5; say(day(l.createdAt), M + 9, y, 9, SOFT); say(l.taxPct ? `${l.taxPct}%` : '-', G, y, 9, SOFT, 'r', 'r'); say(rupees(l.amountPaise), A, y, 10, INK, 'b', 'r');
      wrap(l.description, 'r', 10, G - T - 28).forEach((s, j) => { if (j) y += 12.5; say(s, T, y, 10); }); y += 7.5;
    });
    rule(y, '#d3c8b6');

    // Sums. The room is where the hotel is, so GST is always half CGST and half SGST.
    const sum = (k, v) => { y += 16; say(k, G, y, 9.5, SOFT, 'r', 'r'); say(v, A, y, 9.5, INK, 'r', 'r'); }; y += 3;
    sum('Subtotal', rupees(bill.subtotalPaise)); if (bill.discountPaise) sum('Discount', rupees(bill.discountPaise));
    for (const g of bill.taxes) { const p = Number((g.pct / 2).toFixed(3)), half = Math.floor(g.paise / 2); sum(`CGST ${p}%`, rupees(half)); sum(`SGST ${p}%`, rupees(g.paise - half)); }
    y += 12; rect(M, y, R - M, 38, HEAD, 8); say('Total', M + 14, y + 24, 13, '#ffffff', 'b'); say(rupees(bill.totalPaise), R - 14, y + 25, 18, '#ffffff', 'b', 'r'); y += 52;
    for (const l of wrap(inWords(bill.totalPaise), 'r', 8.5, R - M)) { say(l, M, y, 8.5, SOFT); y += 12; }

    // Payments
    bill.payments.filter((p) => p.status === 'confirmed').forEach((p) => { y += 13; const w = say(PAID[p.method], M, y, 10, GOOD, 'b'); say(date(p.createdAt, tz, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }), M + w + 8, y, 9, SOFT); say(rupees(p.amountPaise), A, y, 10, GOOD, 'b', 'r'); y += 4; });
    if (checking) { y += 13; say('UPI payment being checked', M, y, 10, AMBER, 'b'); say(rupees(checking), A, y, 10, AMBER, 'b', 'r'); y += 4; }
    if (due) { y += 14; say(due > 0 ? 'Left to pay' : 'To be returned', M, y, 10.5, AMBER, 'b'); say(rupees(Math.abs(due)), A, y, 10.5, AMBER, 'b', 'r'); if (due > 0 && hotel.upiId && known(hotel.upiId)) { y += 15; say(`Pay by UPI to ${hotel.upiId}`, M, y, 9.5); } }
    const end = Math.max(y + 62, H); rule(end - 42); say('Thank you for staying with us.', W / 2, end - 22, 10, INK, 'b', 'c');
    return { end, stream: out.join('\n') };
  };
  const height = draw(H).end, page = draw(height).stream; // a long bill gets a longer page, never cut lines

  const objs = [], add = (x) => objs.push(Buffer.isBuffer(x) ? x : Buffer.from(x, 'latin1'));
  const pack = (data, more = '') => { const z = deflateSync(data); return Buffer.concat([Buffer.from(`<< /Length ${z.length} /Filter /FlateDecode${more} >>\nstream\n`), z, Buffer.from('\nendstream')]); };
  const title = [...Buffer.from(`\ufeff${`Bill ${bill.billNo}, ${clean(hotel.name)}`}`, 'utf16le').swap16()].map((x) => x.toString(16).padStart(2, '0')).join('');
  add('<< /Type /Catalog /Pages 2 0 R /Lang (en-IN) /ViewerPreferences << /DisplayDocTitle true >> >>'); add('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${height.toFixed(2)}] /Contents 4 0 R /Resources << /Font << /r 6 0 R /b 11 0 R >> >> >>`); add(pack(Buffer.from(page))); add(`<< /Title <${title}> >>`);
  for (const f of Object.values(FONTS)) {
    const o = objs.length + 1, id = `BILL${f === FONTS.r ? 'RG' : 'BD'}+DMSans`, all = [...f.glyphs], hex = (x) => x.toString(16).padStart(4, '0'), rows = [];
    for (let i = 0; i < all.length; i += 100) { const part = all.slice(i, i + 100); rows.push(`${part.length} beginbfchar\n${part.map(([c, g]) => `<${hex(g)}> <${hex(c)}>`).join('\n')}\nendbfchar`); }
    add(`<< /Type /Font /Subtype /Type0 /BaseFont /${id} /Encoding /Identity-H /DescendantFonts [${o + 1} 0 R] /ToUnicode ${o + 4} 0 R >>`);
    add(`<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${id} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${o + 2} 0 R /CIDToGIDMap /Identity /W [${[...new Set(f.glyphs.values())].map((g) => `${g} [${Math.round(f.width(g))}]`).join(' ')}] >>`);
    add(`<< /Type /FontDescriptor /FontName /${id} /Flags 4 /FontBBox [${f.box.join(' ')}] /ItalicAngle 0 /Ascent ${f.up} /Descent ${f.down} /CapHeight 700 /StemV ${f === FONTS.r ? 80 : 140} /FontFile2 ${o + 3} 0 R >>`);
    add(f.packed ??= pack(f.file, ` /Length1 ${f.file.length}`));
    add(pack(Buffer.from(`/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapName /U def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <ffff>\nendcodespacerange\n${rows.join('\n')}\nendcmap\nend\nend`)));
  }
  const parts = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')], where = []; let pos = parts[0].length;
  objs.forEach((x, i) => { const o = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), x, Buffer.from('\nendobj\n')]); where.push(pos); pos += o.length; parts.push(o); });
  parts.push(Buffer.from(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${where.map((p) => `${String(p).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${pos}\n%%EOF\n`));
  return Buffer.concat(parts);
}
