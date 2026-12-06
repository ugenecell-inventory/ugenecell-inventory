// 서식 있는 엑셀 내보내기 (ExcelJS). 모든 글꼴 맑은 고딕.
import { store } from './ui.js';
import { CONFIG } from './config.js';

export const FONT_NAME = '맑은 고딕';
export const BRAND = 'FF147FB3';
const BRAND_DARK = 'FF0B5F87';
const LINE = { style: 'thin', color: { argb: 'FFD5DDE5' } };
const TONE = { red: 'FFFDECEE', orange: 'FFFFF3E0', green: 'FFE4F5EA', gray: 'FFF1F3F5', blue: 'FFE6F5FC' };
const TONE_TEXT = { red: 'FFC62828', orange: 'FFB45F06' };

let excelJsPromise;
export function loadExcelJS() {
  if (globalThis.window?.ExcelJS) return Promise.resolve(globalThis.window.ExcelJS);
  excelJsPromise ??= new Promise((resolve, reject) => {
    const sc = document.createElement('script');
    sc.src = 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js';
    sc.onload = () => resolve(window.ExcelJS);
    sc.onerror = () => { excelJsPromise = null; reject(new Error('엑셀 라이브러리를 불러오지 못했습니다. 인터넷 연결을 확인하세요.')); };
    document.head.append(sc);
  });
  return excelJsPromise;
}

export const font = (extra = {}) => ({ name: FONT_NAME, size: 10, ...extra });

// 시트의 모든 셀(빈 입력칸 포함)을 맑은 고딕으로 (굵기·색 등은 유지)
export function applyFont(ws, emptyRows = 0) {
  // 열 기본 글꼴을 지정하면 그 열의 기존 셀 서식(흰 글자·굵게 등)이 덮어써지므로, 먼저 보관했다가 복원
  const saved = [];
  ws.eachRow({ includeEmpty: true }, (row) => row.eachCell({ includeEmpty: true }, (cell) => saved.push([cell, { ...(cell.font || {}) }])));
  ws.columns.forEach((c) => { c.font = font(); });
  for (const [cell, f] of saved) cell.font = font({ ...f, name: FONT_NAME });
  const start = ws.rowCount + 1, end = ws.rowCount + emptyRows; // 반복 중 rowCount 가 늘어나므로 미리 고정
  for (let r = start; r <= end; r++) ws.getRow(r).font = font();
}

export function styleHeaderRow(row, darkCols = []) {
  row.height = 28;
  row.eachCell((c, i) => {
    c.font = font({ bold: true, color: { argb: 'FFFFFFFF' } });
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: darkCols.includes(i) ? BRAND_DARK : BRAND } };
    c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    c.border = { top: LINE, bottom: LINE, left: LINE, right: LINE };
  });
}

// 날짜는 시간대 영향 없이 엑셀 날짜로
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/, DT_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;
function toExcelDate(s) {
  const [d, t = '00:00'] = s.split(' ');
  const [y, m, dd] = d.split('-').map(Number), [hh, mm] = t.split(':').map(Number);
  return new Date(Date.UTC(y, m - 1, dd, hh, mm));
}
const textWidth = (v) => [...String(v ?? '')].reduce((w, ch) => w + (ch.charCodeAt(0) > 0x2e80 ? 2 : 1.1), 0);

function inferType(values) {
  const vals = values.filter((v) => v !== '' && v !== null && v !== undefined);
  if (!vals.length) return 'text';
  if (vals.every((v) => typeof v === 'number')) return 'number';
  if (vals.every((v) => typeof v === 'string' && DATE_RE.test(v))) return 'date';
  if (vals.every((v) => typeof v === 'string' && DT_RE.test(v))) return 'datetime';
  return 'text';
}

/**
 * sheets: [{ name, title?, rows: [{열이름: 값, _tone?: 'red'|'orange'|'green'|'gray'|'blue', _bold?: bool}],
 *            freezeCols?: n, widths?: {열: 폭}, center?: [열], note?: '설명', kv?: [[항목, 값], …] }]
 * kv 가 있으면 2열 요약 시트로 그림.
 */
export async function exportXlsx(filename, sheets) {
  const ExcelJS = await loadExcelJS();
  const wb = new ExcelJS.Workbook();
  wb.creator = `${CONFIG.COMPANY} ${CONFIG.APP_TITLE}`;
  wb.created = new Date();
  const now = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())}`;
  const who = store.me?.name || '';

  for (const sh of sheets) {
    if (sh.kv) { kvSheet(wb, sh, stamp, who); continue; }
    const rows = sh.rows || [];
    const cols = sh.columns || Object.keys(rows[0] || {}).filter((k) => !k.startsWith('_'));
    if (!cols.length) cols.push('내용');
    const types = Object.fromEntries(cols.map((c) => [c, inferType(rows.map((r) => r[c]))]));
    const ws = wb.addWorksheet(sh.name.slice(0, 31), {
      properties: { tabColor: { argb: sh.tab || BRAND } },
      views: [{ state: 'frozen', ySplit: 3, xSplit: sh.freezeCols || 0, showGridLines: false }],
      pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0,
        margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 }, printTitlesRow: '3:3' },
      headerFooter: { oddFooter: `&L&"${FONT_NAME}"&8${CONFIG.COMPANY} ${CONFIG.APP_TITLE} · ${sh.title || sh.name}&R&"${FONT_NAME}"&8&P / &N` },
    });
    // 1행 제목, 2행 정보, 3행 헤더
    ws.mergeCells(1, 1, 1, Math.max(cols.length, 1));
    ws.getCell(1, 1).value = sh.title || sh.name;
    ws.getCell(1, 1).font = font({ size: 14, bold: true, color: { argb: BRAND } });
    ws.getRow(1).height = 26;
    ws.mergeCells(2, 1, 2, Math.max(cols.length, 1));
    ws.getCell(2, 1).value = `${CONFIG.COMPANY} ${CONFIG.APP_TITLE}  ·  생성 ${stamp}${who ? `  ·  ${who}` : ''}  ·  ${rows.length.toLocaleString('ko-KR')}건${sh.note ? `  ·  ${sh.note}` : ''}`;
    ws.getCell(2, 1).font = font({ size: 9, color: { argb: 'FF6A7785' } });
    ws.getRow(2).height = 18;
    const header = ws.getRow(3);
    cols.forEach((c, i) => { header.getCell(i + 1).value = c; });
    styleHeaderRow(header);

    rows.forEach((r, ri) => {
      const row = ws.getRow(ri + 4);
      cols.forEach((c, i) => {
        const cell = row.getCell(i + 1);
        let v = r[c];
        if (v === null || v === undefined) v = '';
        if ((types[c] === 'date' || types[c] === 'datetime') && typeof v === 'string' && v) v = toExcelDate(v);
        cell.value = v;
        cell.font = font(r._bold ? { bold: true } : {});
        cell.border = { bottom: { style: 'hair', color: { argb: 'FFE3E8EE' } } };
        cell.alignment = { vertical: 'middle', wrapText: types[c] === 'text', horizontal: (sh.center || []).includes(c) ? 'center' : undefined };
        if (types[c] === 'number') cell.numFmt = '#,##0.###';
        if (types[c] === 'date') cell.numFmt = 'yyyy-mm-dd';
        if (types[c] === 'datetime') cell.numFmt = 'yyyy-mm-dd hh:mm';
        if (types[c] === 'text' && typeof v === 'string' && /^\d{6,}$/.test(v)) cell.numFmt = '@';
        const tone = r._tone || (ri % 2 ? 'zebra' : null);
        if (tone === 'zebra') cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF7FAFC' } };
        else if (tone && TONE[tone]) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TONE[tone] } };
          if (TONE_TEXT[tone]) cell.font = font({ color: { argb: TONE_TEXT[tone] }, bold: !!r._bold });
        }
      });
      row.height = 18;
    });

    cols.forEach((c, i) => {
      const w = sh.widths?.[c] ?? Math.min(48, Math.max(textWidth(c) + 3, ...rows.slice(0, 300).map((r) => textWidth(r[c]) + 2), 8));
      ws.getColumn(i + 1).width = types[c] === 'date' ? Math.max(w, 11) : types[c] === 'datetime' ? Math.max(w, 16) : w;
    });
    if (rows.length) ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3 + rows.length, column: cols.length } };
  }
  await save(wb, filename);
}

function kvSheet(wb, sh, stamp, who) {
  const ws = wb.addWorksheet(sh.name, { properties: { tabColor: { argb: 'FF01ACEE' } }, views: [{ showGridLines: false }] });
  ws.getColumn(1).width = 26; ws.getColumn(2).width = 40;
  ws.mergeCells('A1:B1');
  ws.getCell('A1').value = sh.title || sh.name;
  ws.getCell('A1').font = font({ size: 14, bold: true, color: { argb: BRAND } });
  ws.getRow(1).height = 26;
  ws.mergeCells('A2:B2');
  ws.getCell('A2').value = `${CONFIG.COMPANY} ${CONFIG.APP_TITLE}  ·  생성 ${stamp}${who ? `  ·  ${who}` : ''}`;
  ws.getCell('A2').font = font({ size: 9, color: { argb: 'FF6A7785' } });
  let r = 4;
  for (const [k, v, tone] of sh.kv) {
    if (k === '') { r++; continue; }
    const a = ws.getCell(r, 1), b = ws.getCell(r, 2);
    a.value = k; b.value = v;
    a.font = font({ bold: true, color: { argb: 'FF334155' } });
    b.font = font(TONE_TEXT[tone] ? { bold: true, color: { argb: TONE_TEXT[tone] } } : {});
    a.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3FAFD' } };
    [a, b].forEach((c) => { c.border = { top: LINE, bottom: LINE, left: LINE, right: LINE }; c.alignment = { vertical: 'middle' }; });
    if (typeof v === 'number') b.numFmt = '#,##0.###';
    ws.getRow(r).height = 20;
    r++;
  }
}

// 테스트에서 파일 저장 대신 버퍼를 받기 위한 훅
let saver = null;
export function setSaver(fn) { saver = fn; }

export async function saveWorkbook(wb, filename) { return save(wb, filename); }

async function save(wb, filename) {
  const buf = await wb.xlsx.writeBuffer();
  if (saver) return saver(filename, buf);
  const url = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
