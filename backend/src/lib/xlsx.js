// A small writer for real Excel files. A cell is a number, a text, '' for empty, or { day: '2026-12-28' }.
// Written and compressed piece by piece, so a long list never stands in memory as a whole.
import { once } from 'node:events';
import { crc32, createDeflateRaw } from 'node:zlib';

// Text is always written as text, so whatever a customer typed never becomes a formula.
const esc = (s) => String(s).replace(/[^\t\n\r\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const col = (n) => (n > 25 ? col(Math.floor(n / 26) - 1) : '') + String.fromCharCode(65 + (n % 26));
const show = (v) => (v?.day ? v.day : String(v ?? ''));

/** rows: a list, or something that gives one list after the other (for await). The first list decides the column widths. */
async function* sheetXml({ rows, table }) {
  const lists = Array.isArray(rows) ? [rows] : rows; let at = 0, columns = 0;
  for await (const list of lists) {
    if (!at) { columns = list[0].length; yield start(list, table); }
    for (let i = 0; i < list.length; i += 1000) { yield list.slice(i, i + 1000).map((r) => rowXml(r, at++)).join(''); }
  }
  yield `</sheetData>${table ? `<autoFilter ref="A1:${col(columns - 1)}${at}"/>` : ''}</worksheet>`;
}
function start(rows, table) {
  const wide = []; for (const r of rows.slice(0, 2000)) r.forEach((v, i) => { wide[i] = Math.max(wide[i] ?? 8, Math.min(42, show(v).length + 3)); });
  return `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${table ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' : ''}<cols>${wide.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>`;
}
function rowXml(row, i) {
  const cell = (v, r, c, bold) => {
    const at = `r="${col(c)}${r + 1}"`;
    if (v === '' || v == null) return '';
    if (typeof v === 'number' && Number.isFinite(v)) return `<c ${at}${bold ? ' s="1"' : ''}><v>${v}</v></c>`;
    if (v.day) return `<c ${at} s="2"><v>${Date.parse(`${v.day}T00:00:00Z`) / 864e5 + 25569}</v></c>`;
    return `<c ${at}${bold ? ' s="1"' : ''} t="inlineStr"><is><t xml:space="preserve">${esc(show(v)).slice(0, 32000)}</t></is></c>`;
  };
  return `<row r="${i + 1}">${row.map((v, c) => cell(v, i, c, i === 0)).join('')}</row>`;
}

async function pack(pieces) {
  const z = createDeflateRaw(), out = [], end = once(z, 'end'); let crc = 0, size = 0; z.on('data', (b) => out.push(b));
  for await (const text of pieces) { const b = Buffer.from(text); crc = crc32(b, crc); size += b.length; if (!z.write(b)) await once(z, 'drain'); }
  z.end(); await end; return { data: Buffer.concat(out), crc, size };
}

/** tabs: [{ name, rows, table, first }]. table: the first row is a heading that stays in view and has filters. */
export async function xlsx(tabs) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', pkg = 'http://schemas.openxmlformats.org/package/2006', type = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const files = {
    '[Content_Types].xml': `<Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/>${tabs.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${type}.worksheet+xml"/>`).join('')}</Types>`,
    '_rels/.rels': `<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${rel}"><sheets>${tabs.map((t, i) => `<sheet name="${esc(t.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${pkg}/relationships">${tabs.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${rel}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${tabs.length + 1}" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="dd\\-mm\\-yyyy"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><name val="Arial"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf xfId="0"/><xf xfId="0" fontId="1" applyFont="1"/><xf xfId="0" numFmtId="164" applyNumberFormat="1"/></cellXfs></styleSheet>',
    ...Object.fromEntries(tabs.map((t, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(t), !t.first]).sort((a, b) => a[2] - b[2])), // a tab marked first is written first
  };
  const parts = [], list = []; let at = 0;
  for (const [name, body] of Object.entries(files)) {
    const { data, crc, size } = await pack(async function* () { yield head; if (typeof body === 'string') yield body; else yield* body; }()), n = Buffer.from(name), h = Buffer.alloc(30), c = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8); h.writeUInt16LE(0x21, 12); h.writeUInt32LE(crc, 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(size, 22); h.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50); c.writeUInt16LE(20, 4); h.copy(c, 6, 4, 30); c.writeUInt32LE(at, 42);
    parts.push(h, n, data); list.push(c, n); at += 30 + n.length + data.length;
  }
  const dir = Buffer.concat(list), end = Buffer.alloc(22), n = Object.keys(files).length;
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(n, 8); end.writeUInt16LE(n, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, dir, end]);
}
