// 장비 엑셀: 일괄등록 양식 · 올리기(미리보기 → 등록) · 장비 목록 내려받기 · 라벨용 코드 목록
// 시약 양식과 열이 전혀 달라(수량·Lot·유효기간 없음) 파일도 화면 구역도 따로 둔다.
import { store, esc, fmtDate, fmtDateTime, today, modal, toast, loadXLSX, refreshBootstrap, locationTree } from './ui.js';
import { loadExcelJS, applyFont, saveWorkbook, exportXlsx } from './xlsx.js';
import { EQ_USABLE, equipmentCounts, groupEquipment, eqModel } from './equipment.js';

const BRAND = 'FF147FB3', REQUIRED = 'FFC2410C', LINE = { style: 'thin', color: { argb: 'FFD5DDE5' } };
const ROWS = 500;   // 양식에서 드롭다운이 적용되는 행 수

// [엑셀 제목, 내부 이름, 필수, 폭]
export const EQ_COLUMNS = [
  ['장비명', 'name', true, 28], ['코드', 'code', false, 16], ['모델', 'model', false, 18], ['제조사', 'maker', false, 16], ['시리얼', 'serial_no', false, 18],
  ['보관위치', 'location', false, 30], ['세부 위치', 'place_note', false, 24], ['담당자', 'owner', false, 12], ['상태', 'status', false, 12],
  ['도입일', 'acquired_on', false, 13], ['GTIN', 'gtin', false, 17], ['메모', 'note', false, 30],
];
const ALIASES = { 장비: 'name', 품명: 'name', 이름: 'name', 'qr': 'code', 'qr코드': 'code', 'qr값': 'code', 자산번호: 'code', 관리번호: 'code', 모델명: 'model', 회사: 'maker', 제조회사: 'maker',
  'serial': 'serial_no', 's/n': 'serial_no', 시리얼번호: 'serial_no', 일련번호: 'serial_no', 위치: 'location', 세부위치: 'place_note', 담당: 'owner', 사용자: 'owner', 관리상태: 'status',
  도입일자: 'acquired_on', 구입일: 'acquired_on', 비고: 'note' };
const squash = (s) => String(s ?? '').replace(/\(필수\)/g, '').replace(/[\s\u00a0\u3000]+/g, '').toLowerCase();
export function eqHeaderKey(h) {
  const k = squash(h);
  if (!k) return '';
  return EQ_COLUMNS.find(([label, key]) => squash(label) === k || key === k)?.[1] || ALIASES[k] || '';
}
const headerText = (label, req) => (req ? `${label} (필수)` : label);

// 엑셀 날짜(숫자·여러 표기) → YYYY-MM-DD. 읽지 못하면 'INVALID:원래 값'
export function eqDate(v) {
  if (v === '' || v === null || v === undefined) return '';
  const pad = (n) => String(n).padStart(2, '0');
  if (typeof v === 'number') { const d = new Date(Math.round((v - 25569) * 86400000)); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; }
  const m = String(v).trim().match(/^(\d{4})[-./년\s]+(\d{1,2})[-./월\s]+(\d{1,2})일?$/);
  if (!m) return `INVALID:${v}`;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= new Date(y, mo, 0).getDate() ? `${y}-${pad(mo)}-${pad(d)}` : `INVALID:${v}`;
}

// 시트의 값(2차원 배열) → 행 목록. 제목 행은 "장비명"이 있는 첫 행
export function readEquipmentRows(aoa) {
  const hi = aoa.findIndex((row) => row.map(eqHeaderKey).includes('name'));
  if (hi < 0) throw new Error('첫 시트에서 제목 행(장비명, 코드, 모델 …)을 찾지 못했습니다. 장비 양식을 사용해 주세요.');
  const keys = aoa[hi].map(eqHeaderKey);
  return aoa.slice(hi + 1).map((row, k) => [row, hi + 2 + k])
    .filter(([row]) => row.some((c) => String(c).trim() !== ''))
    .map(([row, excelRow]) => {
      const r = Object.fromEntries(EQ_COLUMNS.map(([, key]) => [key, '']));
      keys.forEach((key, i) => { if (key) r[key] = key === 'acquired_on' && typeof row[i] === 'number' ? row[i] : String(row[i] ?? '').trim(); });
      r.acquired_on = eqDate(r.acquired_on);
      r._row = excelRow;
      return r;
    });
}

// 등록 전 검사. existing: 이미 등록된 장비, products: 제품(Cat# 와 겹치는 코드 확인), locations: 보관위치 경로 목록
// → [{ r, errs: [사유], warn }]. DB 도 같은 규칙으로 다시 검사한다(여기는 올리기 전에 미리 알려 주는 용도).
export function checkEquipmentRows(rows, { existing = [], products = [], locations = [] } = {}) {
  const lc = (s) => String(s ?? '').trim().toLowerCase();
  const taken = new Map(existing.map((e) => [lc(e.code), e]));
  const cats = new Map(products.filter((p) => p.cat_no).map((p) => [lc(p.cat_no), p]));
  const locSet = new Set(locations.map((p) => lc(p).replace(/\s*>\s*/g, '>')));
  const seen = new Map();   // 이 파일 안에서 같은 코드
  // 같은 모델 + 같은 시리얼 = 같은 장비를 두 번 올린 것 (시리얼을 비운 줄은 검사하지 않음). DB 의 _equipment_serial 과 같은 규칙
  const serialKey = (model, serial) => `${lc(model)}|${lc(serial)}`;
  const serials = new Map(existing.filter((e) => lc(e.serial_no)).map((e) => [serialKey(e.model, e.serial_no), e]));
  const seenSerial = new Map();
  return rows.map((r) => {
    const errs = [], warns = [];
    if (!r.name) errs.push('장비명이 비어 있습니다');
    const code = lc(r.code);
    if (code) {
      if (r.code.length > 64) errs.push('코드는 64자까지입니다');
      else if (/^\d{8}$|^\d{12,14}$|^\(?01\)?\d{14}/.test(r.code)) errs.push('코드가 제품 바코드(GTIN) 형식입니다. 글자를 섞은 값(예: EQ-0001)으로 정하세요');
      else if (cats.has(code)) errs.push(`코드가 제품 "${cats.get(code).name}"의 Cat#와 같습니다`);
      else if (taken.has(code)) errs.push(`코드가 이미 등록된 장비 "${taken.get(code).name}"에 지정되어 있습니다`);
      else if (seen.has(code)) errs.push(`${seen.get(code)}행과 코드가 같습니다`);
      else seen.set(code, r._row);
    }
    if (lc(r.serial_no)) {
      const k = serialKey(r.model, r.serial_no);
      if (serials.has(k)) errs.push(`시리얼 "${r.serial_no}"이(가) 같은 모델의 장비 "${serials.get(k).name}" (${serials.get(k).code})에 이미 등록되어 있습니다. 같은 파일을 두 번 올린 것이 아닌지 확인하세요`);
      else if (seenSerial.has(k)) errs.push(`${seenSerial.get(k)}행과 모델 · 시리얼이 같습니다`);
      else seenSerial.set(k, r._row);
    }
    if (r.status && !EQ_USABLE.includes(r.status)) errs.push(`상태 "${r.status}"은(는) 쓸 수 없습니다 (${EQ_USABLE.join(', ')})`);
    if (String(r.acquired_on).startsWith('INVALID:')) errs.push(`도입일 "${String(r.acquired_on).slice(8)}"을(를) 날짜로 읽을 수 없습니다 (예: 2026-03-15)`);
    if (r.gtin && ![8, 12, 13, 14].includes(String(r.gtin).replace(/\D/g, '').length)) errs.push('GTIN 자릿수가 맞지 않습니다 (모르면 비워 두세요)');
    if (r.location && !locSet.has(lc(r.location).replace(/\s*>\s*/g, '>'))) warns.push('없는 보관위치 → 새로 만듭니다');
    if (!r.location && !r.place_note) warns.push('위치 미지정');
    return { r, errs, plan: code ? `코드 ${r.code}` : '코드 자동 (다음 번호)', warn: warns.join(' · ') };
  });
}

function headerRow(row, required = []) {
  row.height = 26;
  row.eachCell((c, i) => {
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: required.includes(i) ? REQUIRED : BRAND } };
    c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    c.border = { top: LINE, bottom: LINE, left: LINE, right: LINE };
  });
}
function sheet(wb, name, columns, rows, { color, required = [] } = {}) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }], properties: color ? { tabColor: { argb: color } } : {} });
  ws.columns = columns.map(([header, key, width]) => ({ header, key, width }));
  headerRow(ws.getRow(1), required);
  rows.forEach((r) => ws.addRow(r));
  return ws;
}
const textCols = (ws, cols, keys) => { for (const k of keys) ws.getColumn(cols.findIndex(([, key]) => key === k) + 1).numFmt = '@'; };

export async function downloadEquipmentTemplate() {
  const ExcelJS = await loadExcelJS();
  await refreshBootstrap();
  const locs = locationTree().map((l) => l.path);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'UGENECELL 재고관리';
  const cols = EQ_COLUMNS.map(([label, key, req, width]) => [headerText(label, req), key, width]);
  const ws = sheet(wb, '장비목록', cols, [
    { name: '(예시) 원심분리기', code: 'EQ-0001', model: '5424R', maker: 'Eppendorf', serial_no: '5404XX123456', location: locs[0] || '실험실', place_note: '창가 쪽 실험대', owner: '김OO', status: '정상', acquired_on: '2024-03-15', note: '이 줄은 지우고 쓰세요' },
    { name: '(예시) 피펫 P200', code: '', model: 'P200', maker: 'Gilson', note: '코드를 비우면 지금 쓰는 번호 다음 번호가 자동으로 붙습니다' },
  ], { required: [1] });
  textCols(ws, cols, ['code', 'serial_no', 'gtin']);
  const col = (k) => cols.findIndex(([, key]) => key === k) + 1;
  for (let r = 2; r <= ROWS + 1; r++) {
    ws.getCell(r, col('status')).dataValidation = { type: 'list', allowBlank: true, formulae: [`"${EQ_USABLE.join(',')}"`] };
    if (locs.length) ws.getCell(r, col('location')).dataValidation = { type: 'list', allowBlank: true, formulae: [`보관위치!$A$2:$A$${locs.length + 1}`], showErrorMessage: false };
  }
  sheet(wb, '보관위치', [['보관위치 (지금 등록된 것)', 'path', 44]], locs.map((path) => ({ path })), { color: 'FF6A7785' });
  const guide = sheet(wb, '작성방법', [['항목', 'k', 16], ['설명', 'v', 96]], [
    ['이 양식은', '장비 전용입니다. 시약 · 소모품은 엑셀 메뉴 왼쪽의 "엑셀 일괄등록" 양식을 쓰세요.'],
    ['한 줄 = 한 대', '같은 모델이 3대면 3줄로 적습니다. 수량 칸은 없습니다(대수는 사이트가 모델별 · 위치별로 세어 줍니다).'],
    ['장비명 (필수)', '예: 원심분리기, 피펫 P200. 이 칸만 채워도 등록됩니다.'],
    ['코드', 'QR 라벨에 담을 값입니다. 이미 만든 라벨이 있으면 그 값을, 없으면 비워 두세요 → 지금 쓰는 번호 체계의 다음 번호가 자동으로 붙습니다(예: UGC-0012 까지 있으면 UGC-0013, 0014 … 등록된 장비가 없으면 EQ-0001 부터). 숫자만으로 된 8 · 12~14자리(제품 바코드 형식)와 제품의 Cat# 와 같은 값은 쓸 수 없습니다.'],
    ['보관위치', '"보관위치" 시트의 경로를 그대로 적습니다(예: 실험실 > 선반 1). 없는 위치를 적으면 새로 만들어집니다. 모르면 비워 두세요(위치 미지정으로 등록, 나중에 채움).'],
    ['세부 위치', '보관위치로 표현하기 어려운 자리를 글로 적습니다. 예: 창가 쪽 실험대 왼편'],
    ['상태', `${EQ_USABLE.join(' / ')} 중 하나. 비우면 정상.`],
    ['도입일', '2026-03-15 형식. 모르면 비워 두세요.'],
    ['GTIN', '제조사 라벨의 제품코드(참고용). 모르면 비워 두세요.'],
    ['냉장고 · 냉동고', '보관위치이기도 한 장비는 일단 등록한 뒤, 사이트의 장비 > 정보 수정에서 "보관위치와 연동"을 고릅니다.'],
    ['이미 등록된 장비', '같은 코드가 이미 있거나, 모델과 시리얼이 모두 같은 장비가 이미 있으면 그 줄은 오류로 빠집니다(덮어쓰지 않음). 같은 파일을 실수로 두 번 올려도 시리얼을 적은 줄은 다시 등록되지 않습니다. 등록된 장비를 고칠 때는 사이트의 장비 > 일괄 수정을 쓰세요.'],
  ].map(([k, v]) => ({ k, v })), { color: 'FF6A7785' });
  for (let r = 2; r <= guide.rowCount; r++) { guide.getCell(r, 1).font = { bold: true }; guide.getCell(r, 2).alignment = { wrapText: true, vertical: 'top' }; }
  wb.worksheets.forEach((w) => applyFont(w, w.name === '장비목록' ? ROWS : 0));
  await saveWorkbook(wb, '장비_일괄등록_양식.xlsx');
}

// 등록되지 않은 줄만: 앞의 두 열(원본 행 · 오류 사유)을 보고 고쳐 그대로 다시 올릴 수 있는 파일
export async function downloadEquipmentErrors(items) {
  const ExcelJS = await loadExcelJS();
  const wb = new ExcelJS.Workbook();
  const cols = [['원본 행', '_row', 8], ['오류 사유', '_err', 60], ...EQ_COLUMNS.map(([label, key, req, width]) => [headerText(label, req), key, width])];
  const ws = sheet(wb, '오류 행', cols, items.map(({ r, message }) => ({ ...r, _err: message, acquired_on: String(r.acquired_on ?? '').replace(/^INVALID:/, '') })), { color: REQUIRED, required: [1, 2] });
  ws.views = [{ state: 'frozen', ySplit: 1, xSplit: 2 }];
  textCols(ws, cols, ['code', 'serial_no', 'gtin']);
  for (let r = 2; r <= ws.rowCount; r++) ws.getCell(r, 2).alignment = { wrapText: true, vertical: 'top' };
  applyFont(ws);
  await saveWorkbook(wb, '장비_일괄등록_오류행.xlsx');
}

// 파일을 읽어 미리보기 창을 띄우고, 등록까지. 등록한 것이 있으면 true
export async function importEquipmentFile(file) {
  const XLSX = await loadXLSX();
  const wb = XLSX.read(await file.arrayBuffer(), { cellDates: false });
  const rows = readEquipmentRows(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '', raw: true }))
    .filter((r) => !/^\(예시\)/.test(r.name));
  if (!rows.length) throw new Error('등록할 줄이 없습니다. (양식의 예시 줄은 건너뜁니다)');
  await refreshBootstrap();
  const [existing, products] = await Promise.all([store.api.rpc('list_equipment'), store.api.rpc('list_products')]);
  const checked = checkEquipmentRows(rows, { existing, products, locations: locationTree().map((l) => l.path) });
  const bad = checked.filter((c) => c.errs.length), good = checked.length - bad.length;
  let done = false;
  await modal({
    title: `장비 일괄등록 · ${file.name}`, wide: true, cancelLabel: '닫기', submitLabel: bad.length ? `오류 ${bad.length}행 빼고 ${good}행 등록` : `${good}행 등록`,
    body: `<p>${rows.length}행 ${bad.length ? `<span class="badge red">오류 ${bad.length}행</span>` : '<span class="badge green">오류 없음</span>'}
        ${bad.length ? '<button type="button" class="btn sm" id="eqx-err">오류 행 엑셀로 받기</button>' : ''}</p>
      ${bad.length ? '<p class="hint">빨간 행은 등록되지 않습니다. 오류 행만 엑셀로 받아 고친 뒤 그 파일을 그대로 다시 올리면 됩니다.</p>' : ''}
      <div class="table-wrap tall"><table class="table compact">
        <thead><tr><th>행</th><th>장비명</th><th>코드</th><th>모델</th><th>시리얼</th><th>보관위치</th><th>담당자</th><th>상태</th><th>처리</th></tr></thead>
        <tbody>${checked.map(({ r, errs, plan, warn }) => `<tr class="${errs.length ? 'err' : ''}">
          <td>${r._row}</td><td>${esc(r.name)}</td><td>${r.code ? esc(r.code) : '<span class="muted">(자동)</span>'}</td><td>${esc([r.model, r.maker].filter(Boolean).join(' · '))}</td><td>${esc(r.serial_no)}</td>
          <td class="small">${esc(r.location)}${r.place_note ? `<div class="muted">${esc(r.place_note)}</div>` : ''}</td><td>${esc(r.owner)}</td><td>${esc(r.status || '정상')}</td>
          <td class="small">${errs.length ? `<span class="low">${esc(errs.join(', '))}</span>` : `${esc(plan)}${warn ? `<div class="warn-text">${esc(warn)}</div>` : ''}`}</td></tr>`).join('')}</tbody>
      </table></div>`,
    onOpen: (dlg) => {
      dlg.querySelector('#eqx-err')?.addEventListener('click', () => downloadEquipmentErrors(bad.map(({ r, errs }) => ({ r, message: errs.join(', ') }))).catch((err) => toast(err.message, 'error')));
      if (!good) dlg.querySelector('button[type=submit]').disabled = true;
    },
    onSubmit: async () => {
      const payload = checked.filter((c) => !c.errs.length).map(({ r }) => r);
      const res = await store.api.rpc('import_equipment', { p_rows: payload });
      done = res.ok > 0;
      await refreshBootstrap();   // 새로 만들어진 보관위치
      if (res.errors.length) {
        // 미리보기를 통과했지만 DB 에서 걸린 줄: 사유와 함께 파일로 받을 수 있게
        const failed = res.errors.map((x) => ({ r: payload.find((r) => r._row === x.row) || { _row: x.row }, message: x.message }));
        toast(`${res.ok}행 등록, ${res.errors.length}행은 등록하지 못했습니다. 오류 행 파일을 내려받습니다.`, 'error');
        await downloadEquipmentErrors(failed).catch(() => {});
      } else toast(`장비 ${res.ok}대를 등록했습니다.`);
      return true;
    },
  });
  return done;
}

// ---------- 내려받기 ----------
export function equipmentRows(list) {
  return list.map((e) => ({
    코드: e.code, 장비명: e.name, 모델: e.model, 제조사: e.maker, 시리얼: e.serial_no, 보관위치: e.location_path, '세부 위치': e.place_note,
    '보관위치 연동': e.linked_location_id ? '연동' : '', 담당자: e.owner, 상태: e.status, 소재: e.whereabouts, '소재 확인': e.check_needed ? `필요${e.check_note ? ` (${e.check_note})` : ''}` : '', '반출처 · 수리처': e.out_to, '반입 예정일': e.out_due ? fmtDate(e.out_due) : '',
    도입일: e.acquired_on ? fmtDate(e.acquired_on) : '', GTIN: e.gtin, 메모: e.note,
    _tone: e.status === '폐기' ? 'gray' : e.overdue || e.check_needed || e.status === '고장' ? 'red' : e.whereabouts !== '제자리' || e.status === '점검 필요' ? 'orange' : null,
  }));
}
export function equipmentEventRows(events) {
  return events.map((v) => ({ 일시: fmtDateTime(v.created_at), 코드: v.code, 장비명: v.name, 구분: v.type, 이전: v.from_path, 이후: v.to_path, 내용: v.detail, 사용자: v.user_name || '' }));
}
export function equipmentSheets(list, events, counts = null) {
  const live = list.filter((e) => e.status !== '폐기');
  const c = equipmentCounts(list);
  return [
    { name: '장비', title: '장비 목록', rows: equipmentRows(list), freezeCols: 2, center: ['상태', '소재', '보관위치 연동'], note: '빨강 = 고장 · 반입 예정일 지남 · 소재 확인 필요, 주황 = 반출 · 수리 중 · 점검 필요, 회색 = 폐기' },
    { name: '장비 모델별', title: `장비 모델별 대수 (폐기 제외 ${c.total}대)`, note: '모델 + 제조사가 같은 것끼리. 모델을 적지 않은 장비는 장비명으로 묶음', widths: { 장비명: 40 }, center: ['대수', '정상', '점검 필요', '고장', '반출·수리 중'],
      rows: groupEquipment(live, 'model').map((g) => ({ 모델: g.noModel ? '(모델 미입력)' : g.model, 제조사: g.maker, 장비명: g.names.join(', '), 대수: g.items.length, 정상: g.items.filter((e) => e.status === '정상').length || '',
        '점검 필요': g.items.filter((e) => e.status === '점검 필요').length || '', 고장: g.items.filter((e) => e.status === '고장').length || '',
        '반출·수리 중': g.items.filter((e) => e.whereabouts !== '제자리').length || '', 위치: [...new Set(g.items.map((e) => e.location_path || '위치 미지정'))].join(', ') })) },
    ...(counts ? [{ name: '장비 실사', title: '장비 실사 기록', center: ['확인', '못 찾음', '반출·수리 중', '다른 위치에서', '사용자'],
      rows: counts.map((c) => ({ 일시: fmtDateTime(c.created_at), 위치: c.location, 확인: c.found, '못 찾음': c.missing || '', '반출·수리 중': c.away || '', '다른 위치에서': c.extra || '', 사용자: c.user_name || '', 메모: c.note, _tone: c.missing ? 'orange' : null })) }] : []),
    { name: '장비 이력', title: '장비 이력 (이동 · 반출 · 반입 · 수리 · 상태 변경 · 폐기)', rows: equipmentEventRows(events), freezeCols: 3, center: ['구분', '사용자'] },
  ];
}
export async function exportEquipment() {
  const [list, events, counts] = await Promise.all([store.api.rpc('list_equipment'), store.api.rpc('list_equipment_events', { p_limit: 1000000 }),
    store.api.rpc('list_equipment_counts', { p_limit: 100000 }).catch(() => null)]);   // 장비 실사는 이전 DB 에 없음
  await exportXlsx(`장비목록_${today()}.xlsx`, equipmentSheets(list, events, counts));
}
// 라벨기 앱에 넣을 값 목록: 첫 열이 QR 에 담을 값. 제목 줄 하나에 자료만 있는 단순한 표 (라벨 앱의 엑셀 가져오기에 맞춤)
export async function exportLabelCodes() {
  const list = (await store.api.rpc('list_equipment')).filter((e) => e.status !== '폐기');
  if (!list.length) throw new Error('등록된 장비가 없습니다.');
  const ExcelJS = await loadExcelJS();
  const wb = new ExcelJS.Workbook();
  const cols = [['코드', 'code', 18], ['장비명', 'name', 30], ['모델', 'model', 24], ['보관위치', 'location_path', 34]];
  const ws = sheet(wb, '라벨', cols, list.map((e) => ({ code: e.code, name: e.name, model: eqModel(e), location_path: e.location_path })));
  textCols(ws, cols, ['code']);
  applyFont(ws);
  await saveWorkbook(wb, `장비_라벨용_코드_${today()}.xlsx`);
}
