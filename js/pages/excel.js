// 엑셀 일괄등록 / 내보내기
import { store, esc, $, fmtQty, fmtDate, categoryNames, subNames, STATUSES, normStatus, loadXLSX, downloadXlsx, toast, refreshBootstrap, refreshAlertBadge, locationPath, locationTree, confirmBox } from '../ui.js';
import { exportStock, exportProducts, exportBackup } from '../exports.js';
import { loadExcelJS, applyFont, saveWorkbook } from '../xlsx.js';
import { equipmentReady } from '../equipment.js';

// 양식 생성은 ExcelJS (틀 고정·드롭다운·서식 지원), 읽기는 SheetJS

const BRAND = 'FF147FB3', REQUIRED = 'FFC2410C', REQUIRED_CELL = 'FFFFF8E1', BORDER = { style: 'thin', color: { argb: 'FFD5DDE5' } };
const REQ_BORDER = { style: 'thin', color: { argb: 'FFE8C77A' } };
const headerText = (label, req) => (req ? `${label} (필수)` : label);
const ROWS = 500; // 입력 가능 행 수 (드롭다운 적용 범위)

function styleHeader(row, required = []) {
  row.height = 26;
  row.eachCell((c, i) => {
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: required.includes(i) ? REQUIRED : BRAND } };
    c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    c.border = { top: BORDER, bottom: BORDER, left: BORDER, right: BORDER };
  });
}
function simpleSheet(wb, name, columns, rows, { color, required = [] } = {}) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }], properties: color ? { tabColor: { argb: color } } : {} });
  ws.columns = columns.map(([header, key, width]) => ({ header, key, width }));
  styleHeader(ws.getRow(1), required);
  rows.forEach((r) => ws.addRow(r));
  if (rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  return ws;
}

export async function downloadTemplate() {
  const [ExcelJS, products] = await Promise.all([loadExcelJS(), store.api.rpc('list_products')]);
  await refreshBootstrap();
  const locs = locationTree().map((l) => l.path);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'UGENECELL 재고관리';

  // 1) 입고목록 (첫 시트 = 업로드 시 읽는 시트)
  const WIDTH = { category: 10, subcategory: 12, name: 34, company: 18, cat_no: 16, unit: 8, qty: 8, lot_no: 14, expiry_date: 13, status: 11, location: 30,
    spec: 14, cas_no: 12, hazard: 12, description: 24, min_stock: 10, note: 20, gtin: 17 };
  const ws = wb.addWorksheet('입고목록', { views: [{ state: 'frozen', ySplit: 1, xSplit: 2 }], properties: { tabColor: { argb: BRAND } } });
  ws.columns = COLUMNS.map(([label, key, req]) => ({ header: headerText(label, req), key, width: (WIDTH[key] || 12) + (req ? 4 : 0) }));
  const reqCols = COLUMNS.map(([, , req], i) => (req ? i + 1 : 0)).filter(Boolean);
  styleHeader(ws.getRow(1), reqCols);
  ws.getRow(1).height = 34;
  // 필수 입력칸: 연한 노란 배경 + 테두리
  for (let r = 2; r <= ROWS + 1; r++) {
    for (const c of reqCols) {
      const cell = ws.getCell(r, c);
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: REQUIRED_CELL } };
      cell.border = { top: REQ_BORDER, bottom: REQ_BORDER, left: REQ_BORDER, right: REQ_BORDER };
    }
  }
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: COLUMNS.length } };
  const col = (key) => COLUMNS.findIndex(([, k]) => k === key) + 1;
  const letter = (key) => ws.getColumn(col(key)).letter;
  ws.getColumn(col('expiry_date')).numFmt = 'yyyy-mm-dd';
  for (const k of ['gtin', 'cat_no', 'lot_no']) ws.getColumn(col(k)).numFmt = '@';
  const validate = (key, v) => { for (let r = 2; r <= ROWS + 1; r++) ws.getCell(`${letter(key)}${r}`).dataValidation = v; };
  const cats = categoryNames();
  const allSubs = [...new Set(cats.flatMap((c) => subNames(c)))];
  validate('category', { type: 'list', allowBlank: true, formulae: [`'분류'!$A$2:$A$${cats.length + 1}`], showErrorMessage: true, errorTitle: '분류', error: `${cats.join(' / ')} 중에서 고르세요. (분류 추가는 앱의 관리 > 분류)` });
  if (allSubs.length) {
    validate('subcategory', { type: 'list', allowBlank: true, formulae: [`'분류'!$D$2:$D$${allSubs.length + 1}`], showErrorMessage: true, errorStyle: 'warning',
      errorTitle: '세부분류', error: '목록에 없는 세부분류입니다. 비워 두거나 "분류" 시트에서 확인하세요.' });
  }
  validate('status', { type: 'list', allowBlank: true, formulae: [`"${STATUSES.join(',')}"`], showErrorMessage: true, errorTitle: '관리상태', error: `${STATUSES.join(' / ')} 중에서 고르세요.` });
  if (locs.length) {
    validate('location', { type: 'list', allowBlank: true, formulae: [`'보관위치'!$A$2:$A$${locs.length + 1}`], showErrorMessage: true,
      errorStyle: 'warning', errorTitle: '보관위치', error: '목록에 없는 위치입니다. 계속하면 새 위치로 자동 생성됩니다. (형식: 상위 > 하위)' });
  }
  for (const key of ['qty', 'min_stock']) {
    validate(key, { type: 'decimal', operator: 'greaterThanOrEqual', allowBlank: true, formulae: [0], showErrorMessage: true, errorTitle: '숫자', error: '0 이상의 숫자를 입력하세요.' });
  }
  ws.getCell(`${letter('location')}1`).note = '드롭다운에서 고르거나, "상위 > 하위" 형식으로 입력하면 새 위치가 생성됩니다.';
  ws.getCell(`${letter('unit')}1`).note = '보통은 box, 병, kit 처럼 하나만 적습니다. 낱개(하위 단위)로 넣으려면 "box > 10 pkg"처럼 상위 1개에 든 개수와 함께 적고, 수량은 pkg 개수로 적습니다.';
  ws.getCell(`${letter('qty')}1`).note = '0이면 제품만 등록하고 입고하지 않습니다.';

  // 2) 분류: A 대분류 / B 선택 가능한 세부분류 / D 세부분류 드롭다운 목록
  const cs = simpleSheet(wb, '분류', [['대분류', 'cat', 14], ['이 대분류의 세부분류 (선택)', 'subs', 44], ['', 'gap', 3], ['세부분류 (드롭다운용)', 'sub', 20]],
    cats.map((c) => ({ cat: c, subs: subNames(c).join(' / ') })), { color: 'FF01ACEE' });
  allSubs.forEach((x, i) => { cs.getCell(i + 2, 4).value = x; });
  // 3) 보관위치
  simpleSheet(wb, '보관위치', [['보관위치 (현재 설정된 목록)', 'path', 44]], locs.map((path) => ({ path })), { color: 'FF01ACEE' });
  // 4) 등록된 제품
  simpleSheet(wb, '등록된 제품', [['분류', 'category', 9], ['세부분류', 'subcategory', 11], ['제품명', 'name', 34], ['회사', 'company', 18], ['Cat#', 'cat_no', 16],
    ['단위', 'unit', 8], ['규격/농도', 'spec', 14], ['GTIN', 'gtin', 17], ['현재 재고', 'total', 10]],
    products.filter((p) => p.active).map((p) => ({ ...p, total: Math.round(Number(p.total) * 1000) / 1000 })), { color: 'FF01ACEE' });
  // 4) 작성예시
  const loc0 = locs[0] || '냉동고 -20℃ > 1칸', loc1 = locs[1] || '상온 선반';
  const ex = simpleSheet(wb, '작성예시', COLUMNS.map(([label, key, req]) => [headerText(label, req), key, (WIDTH[key] || 12) + (req ? 4 : 0)]), [
    { category: '시약', name: 'TaqMan Fast Advanced Master Mix', company: 'Thermo Fisher', cat_no: '4444557', unit: '병', qty: 3, lot_no: 'A1234', expiry_date: new Date(Date.UTC(2027, 2, 31)), status: '미개봉', location: loc0, spec: '5 mL', min_stock: 2 },
    { category: '소모품', name: 'Filter tip 200 µL', company: 'Axygen', cat_no: 'TF-200-R-S', unit: 'rack', qty: 10, status: '미개봉', location: loc1, spec: '96/rack', min_stock: 5 },
    { category: '시료', subcategory: subNames('시료').includes('대조물질') ? '대조물질' : '', name: '양성 대조 DNA', company: '자체', cat_no: 'PC-2026-01', unit: 'tube', qty: 12, status: '소분', location: loc0, spec: '100 µL', description: '환자정보 입력 금지', min_stock: 0 },
    // 자주 묻는 경우: Cat#·Lot 을 모를 때 / 같은 제품을 박스와 낱개로 / 같은 제품이 다른 위치에도 있을 때
    { category: '소모품', name: 'Microtube 1.5 mL', company: 'Eppendorf', cat_no: '', unit: 'bag', qty: 4, location: loc1, note: '예시: Cat#·Lot·유효기간을 모르면 비워 둠 (Cat#는 자동 코드)' },
    { category: '시약', name: 'DNA Extraction Kit', company: 'QIAGEN', cat_no: '51304', unit: 'box', qty: 3, status: '미개봉', location: loc0, min_stock: 2, note: '예시: 박스째 3 box' },
    { category: '시약', name: 'DNA Extraction Kit', company: 'QIAGEN', cat_no: '51304', unit: 'box > 10 pkg', qty: 4, status: '개봉(사용중)', location: loc1, note: '예시: 같은 제품의 낱개 4 pkg (1 box = 10 pkg), 다른 위치 → 한 제품의 재고로 합쳐짐' },
  ], { color: 'FFB0BCC8', required: COLUMNS.map(([, , req], i) => (req ? i + 1 : 0)).filter(Boolean) });
  ex.getColumn(col('expiry_date')).numFmt = 'yyyy-mm-dd';
  // 5) 작성방법
  const guide = simpleSheet(wb, '작성방법', [['항목', 'k', 22], ['설명', 'v', 90]], [
    ['사용법', '"입고목록" 시트에 바로 입력하세요. 제목행은 고정되어 있고, 분류·관리상태·보관위치는 셀을 누르면 드롭다운이 나옵니다.'],
    ['색 표시', '주황색 제목 + 연한 노란 칸 = 필수 입력 / 파란색 제목 + 흰 칸 = 선택 입력'],
    ['분류 (필수)', categoryNames().join(' / ') + '  (분류 추가·이름 변경은 앱의 관리 > 분류, "분류" 시트 참고)'],
    ['세부분류 (선택)', '필요할 때만 입력, 평소에는 비워 두기. 대분류에 속한 세부분류만 가능 (예: 시료 > 표준물질)'],
    ['제품명·회사 (필수)', '이미 있는 제품은 "등록된 제품" 시트에서 복사하면 중복 등록을 막을 수 있습니다. 시료는 회사=출처(예: 자체). 회사를 모르면 "미상"처럼 하나로 정해 적으세요'],
    ['Cat# (선택)', '회사+Cat# 조합으로 같은 제품을 구분합니다. Cat#가 다르면 이름이 같아도 다른 제품. 시료는 내부코드'],
    ['Cat# 비울 때', '회사+제품명(대소문자·띄어쓰기 무시)이 같은 제품이 있으면 그 제품에 추가, 없으면 NC- 자동 코드로 새 제품. 같은 이름의 제품이 Cat#별로 여러 개면 오류이니 Cat#를 적으세요. 나중에 Cat#를 알게 되면 앱의 제품 메뉴에서 고치면 됩니다'],
    ['Lot·유효기간', '모르면 비워 두세요. Lot 없는 재고로 등록되고, 이후 입고부터 Lot을 넣어 관리하면 됩니다'],
    ['단위 (필수)', '병, kit, box, rack, tube 등. 최소재고의 기준 단위. 그 제품의 가장 큰 포장 단위(예: box)로 적고, 여러 사람이 나눠 적을 때도 같은 제품은 같은 단위로 적으세요. 이미 있는 제품은 "등록된 제품" 시트의 단위를 따릅니다'],
    ['단위가 섞였을 때', '같은 제품을 한 사람은 box, 다른 사람은 pkg로 적으면 올릴 때 "단위가 섞인 제품"으로 묶여 표시됩니다. 미리보기의 "단위 맞추기"에서 기본 단위와 "1 box = 몇 pkg"만 넣으면 그 자리에서 맞춰집니다'],
    ['하위 단위로 넣기', '단위를 "box > 10 pkg"처럼 적으면(1 box = 10 pkg) 수량은 pkg 개수로 들어갑니다. 재고 현황에는 pkg로 보이고, 총 재고·최소재고는 box로 환산됩니다(4 pkg = 0.4 box). 맨 앞 단위(box)가 제품의 기본 단위이며, 이미 있는 제품은 기본 단위와 같아야 합니다. 여러 단계도 가능: box > 10 pkg > 5 tube'],
    ['수량 (필수)', '입고 수량. 0이면 제품만 등록'],
    ['유효기간', 'YYYY-MM-DD (YYYY-MM 이면 그 달 말일로 처리)'],
    ['관리상태', STATUSES.join(' / ') + ' (비우면 미개봉). 예전 양식의 "개봉" · "사용중"은 "개봉(사용중)"으로 들어갑니다'],
    ['보관위치', '드롭다운에서 선택. 새 위치는 "상위 > 하위" 형식으로 입력하면 자동 생성'],
    ['최소재고', '총 재고가 이 값 이하이면 경고. 0이면 사용 안 함'],
    ['GTIN', '제조사 바코드 제품코드(선택). 입고 화면에서 스캔으로 연결해도 됩니다'],
    ['주의', '시료에 환자 이름, 등록번호 등 개인정보를 절대 입력하지 마세요'],
  ].map(([k, v]) => ({ k, v })));
  // 열 단위 서식은 제목행까지 덮어쓰므로 내용 행에만 적용
  for (let r = 2; r <= guide.rowCount; r++) {
    guide.getCell(r, 1).font = { bold: true };
    guide.getCell(r, 2).alignment = { wrapText: true, vertical: 'top' };
  }

  wb.worksheets.forEach((w) => applyFont(w, w.name === '입고목록' ? ROWS : 0));
  await saveWorkbook(wb, '재고_일괄등록_양식.xlsx');
}

// 엑셀 열 이름 ↔ 내부 필드
const COLUMNS = [
  ['분류', 'category', true], ['세부분류', 'subcategory'], ['제품명', 'name', true], ['회사', 'company', true], ['Cat#', 'cat_no'],
  ['단위', 'unit', true], ['수량', 'qty', true], ['Lot', 'lot_no'], ['유효기간', 'expiry_date'], ['관리상태', 'status'],
  ['보관위치', 'location'], ['규격/농도', 'spec'], ['CAS', 'cas_no'], ['유해성', 'hazard'], ['설명', 'description'],
  ['최소재고', 'min_stock'], ['비고', 'note'], ['GTIN', 'gtin'],
];
const ALIASES = { 'cat no': 'cat_no', 'cat.no': 'cat_no', 'catalog': 'cat_no', '카탈로그번호': 'cat_no', '제조사': 'company', '품명': 'name',
  'lot no': 'lot_no', 'lot번호': 'lot_no', '유효기한': 'expiry_date', '사용기한': 'expiry_date', '위치': 'location', '상태': 'status',
  'description': 'description', 'cas no': 'cas_no', 'cas no.': 'cas_no', '규격': 'spec', '농도': 'spec' };

// 등록되지 않은 행만 엑셀로: 앞의 두 열(원본 행·오류 사유)을 보고 고친 뒤 그대로 다시 올릴 수 있는 파일
// (제목은 양식과 같아 그대로 읽히고, 앞의 두 열은 올릴 때 무시됨). 단위를 맞췄던 행도 원래 적은 값으로 내보냄.
export async function downloadErrorRows(items) {
  const ExcelJS = await loadExcelJS();
  const wb = new ExcelJS.Workbook();
  wb.creator = 'UGENECELL 재고관리';
  const cols = [['원본 행', '_row', 8], ['오류 사유', '_err', 60], ...COLUMNS.map(([label, key, req]) => [headerText(label, req), key, key === 'name' ? 34 : key === 'location' ? 30 : 14])];
  const num = (v) => (v !== '' && v !== null && v !== undefined && !isNaN(Number(v)) ? Number(v) : v);
  const ws = simpleSheet(wb, '오류 행', cols, items.map(({ r, message }) => ({
    ...r, ...(r._orig || {}), _err: message, expiry_date: String(r.expiry_date ?? '').replace(/^INVALID:/, ''),
    qty: num(r._orig?.qty ?? r.qty), min_stock: num(r.min_stock),
  })), { color: REQUIRED, required: [1, 2] });
  ws.views = [{ state: 'frozen', ySplit: 1, xSplit: 2 }];
  for (const k of ['gtin', 'cat_no', 'lot_no']) ws.getColumn(cols.findIndex(([, key]) => key === k) + 1).numFmt = '@';
  for (let r = 2; r <= ws.rowCount; r++) ws.getCell(r, 2).alignment = { wrapText: true, vertical: 'top' };
  applyFont(ws);
  await saveWorkbook(wb, '일괄등록_오류행.xlsx');
}

export function headerKey(h) {
  const s = String(h || '').replace(/\(필수\)|\*/g, '').trim();
  const hit = COLUMNS.find(([label]) => label.toLowerCase() === s.toLowerCase());
  return hit ? hit[1] : ALIASES[s.toLowerCase()] ?? null;
}

function toDate(v) {
  if (v === null || v === undefined || v === '') return '';
  const p = (n) => String(n).padStart(2, '0');
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    // 엑셀 날짜 일련번호 → 날짜 (시간대 영향 없이 UTC 기준, 반올림으로 시차 보정)
    const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000);
    return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
  }
  if (v instanceof Date) return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())}`;
  const s = String(v).trim().replace(/[./]/g, '-');
  const m = s.match(/^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/);
  if (!m || +m[2] < 1 || +m[2] > 12) return 'INVALID:' + v;
  const last = new Date(+m[1], +m[2], 0).getDate(); // 일자 없으면 그 달 말일
  if (m[3] && (+m[3] < 1 || +m[3] > last)) return 'INVALID:' + v;
  return `${m[1]}-${m[2].padStart(2, '0')}-${String(m[3] ?? last).padStart(2, '0')}`;
}

function validate(r) {
  const errs = [];
  for (const [label, key, req] of COLUMNS) if (req && (r[key] === '' || r[key] === undefined)) errs.push(`${label} 누락`);
  const cats = categoryNames();
  if (r.category && !cats.includes(r.category)) errs.push(`분류는 ${cats.join('/')} 중 하나 ("${r.category}"를 새로 쓰려면 관리 > 분류에서 먼저 추가)`);
  if (r.subcategory && r.category && cats.includes(r.category) && !subNames(r.category).includes(r.subcategory)) errs.push(`"${r.category}"에 "${r.subcategory}" 세부분류 없음 (비워 두거나, 관리 > 분류에서 먼저 추가)`);
  if (r.status && !STATUSES.includes(r.status)) errs.push(`관리상태는 ${STATUSES.join('/')} 중 하나`);
  if (r.qty !== '' && (isNaN(Number(r.qty)) || Number(r.qty) < 0)) errs.push('수량은 0 이상 숫자');
  if (r.min_stock !== '' && isNaN(Number(r.min_stock))) errs.push('최소재고는 숫자');
  if (String(r.expiry_date).startsWith('INVALID')) errs.push('유효기간 형식(YYYY-MM-DD, 모르면 비워 두기)');
  if (Number(r.qty) > 0 && !r.location) errs.push('수량이 있으면 보관위치 필요 (없는 위치는 "상위 > 하위"로 적으면 자동 생성)');
  return errs;
}

// 이름 비교용: 대소문자·띄어쓰기 차이 무시 (DB 의 _norm_key 와 같은 규칙)
export const normKey = (s) => String(s ?? '').replace(/[\s\u00a0\u3000]+/g, '').toLowerCase();

// 단위: "box" 또는 위치처럼 "box > 10 pkg" (상위 단위 1개에 든 개수 + 하위 단위, 여러 단계 가능).
// 맨 앞이 제품의 기본 단위, 수량은 맨 끝 단위 기준. DB(import_rows)와 같은 규칙.
export function parseUnit(s) {
  const parts = String(s ?? '').split('>').map((x) => x.trim());
  const base = parts[0];
  let unit = base, factor = 1;
  for (const part of parts.slice(1)) {
    const m = part.match(/^(\d+(?:\.\d+)?)\s*(\S.*)$/);
    if (!m || !(Number(m[1]) > 0)) return { base, err: `단위 "${String(s).trim()}": 하위 단위 앞에 상위 단위 1개에 든 개수 필요 (예: box > 10 pkg)` };
    factor *= Number(m[1]);
    unit = m[2].trim();
  }
  return { base, unit, factor };
}

// 미리보기: 행마다 DB(import_rows)와 같은 규칙으로 "기존 제품에 추가 / 새 제품"을 미리 판단.
// 위에서부터 차례로 보며, 앞 행이 새로 만들 제품도 뒤 행 판단에 반영한다.
//   Cat# 있음 → 회사 + Cat# 가 같으면 같은 제품 (Cat# 가 다르면 이름이 같아도 다른 제품)
//   Cat# 없음 → 회사 + 제품명이 같은 제품이 1개면 그 제품, 0개면 새 제품(NC- 자동 코드), 2개 이상이면 오류
//   단위 → 한 제품의 행들은 맨 앞 단위(기본 단위)가 같아야 한다. 섞여 있으면 conflicts 로 묶어 돌려주고
//          (화면의 "단위 맞추기"에서 해결), 같은 하위 단위를 행마다 다른 개수로 적으면 그 행들 모두 오류.
// 반환: { checked: [{ r, errs, plan, warn }], conflicts: [{ name, company, cat_no, registered, base, units, rows, hints }] }
const lc = (s) => String(s ?? '').trim().toLowerCase();
const rowList = (list) => {   // "box 5·9행, pkg 212행" (단위별 행 번호, 많으면 줄임)
  const by = new Map();
  for (const x of list) by.set(lc(x.u.base), [...(by.get(lc(x.u.base)) ?? []), x]);
  return [...by.values()].map((g) => `${g[0].u.base} ${g.slice(0, 5).map((x) => x.r._row).join('·')}행${g.length > 5 ? ` 외 ${g.length - 5}행` : ''}`).join(', ');
};
export function checkImport(rows, products) {
  const known = products.map((p) => ({ id: p.id, company: p.company, name: p.name, cat_no: p.cat_no, unit: p.unit, merged_into: p.merged_into ?? null }));
  // 다른 제품에 합쳐진 제품: 회사 + Cat# 로는 찾아지지만 남긴 제품으로 연결되고, 이름으로 찾을 때는 제외 (DB 의 _resolve_product 와 같은 규칙)
  const byId = new Map(known.filter((p) => p.id != null).map((p) => [p.id, p]));
  const resolve = (p) => { let x = p; for (let i = 0; x.merged_into != null && byId.has(x.merged_into) && i < 20; i++) x = byId.get(x.merged_into); return x; };
  const label = (p) => (p.row ? `${p.row}행의 새 제품${p.cat_no ? ` Cat# ${p.cat_no}` : ''}` : `Cat# ${p.cat_no}`);
  const out = rows.map((r) => {
    const errs = validate(r);
    const u = parseUnit(r.unit);
    if (r.unit && u.err) errs.push(u.err);
    let plan = '', warn = '', prod = null;
    if (!errs.length) {
      const cat = String(r.cat_no ?? '').trim(), company = String(r.company).trim();
      const sameName = known.filter((p) => p.merged_into == null && normKey(p.company) === normKey(company) && normKey(p.name) === normKey(r.name));
      if (cat) {
        const hit = known.find((p) => p.company === company && p.cat_no === cat);
        prod = hit ? resolve(hit) : null;
        if (prod) plan = prod.row ? `${prod.row}행의 새 제품에 추가` : prod === hit ? '기존 제품에 추가' : `기존 제품에 추가 (합쳐진 제품 → ${prod.company} · Cat# ${prod.cat_no})`;
        else {
          plan = '새 제품';
          const nc = sameName.filter((p) => p.auto || /^NC-/i.test(p.cat_no));
          if (nc.length) warn = `이름이 같은 Cat# 없는 제품(${nc.map(label).join(', ')})과 따로 등록됩니다. 같은 제품이면 ${nc.some((p) => p.row) ? '그 행에도 Cat#를 적거나, ' : ''}그 제품의 Cat#를 제품 메뉴에서 먼저 고치세요.`;
          known.push(prod = { company, name: r.name, cat_no: cat, unit: u.base, row: r._row });
        }
      } else if (sameName.length > 1) {
        errs.push(`회사·제품명이 같은 제품이 ${sameName.length}개 (${sameName.map(label).join(', ')}): Cat#를 적어 주세요`);
      } else if (sameName.length === 1) {
        prod = sameName[0];
        plan = prod.row ? `${prod.row}행의 새 제품에 추가` : `기존 제품에 추가 (Cat# ${prod.cat_no})`;
      } else {
        plan = '새 제품 (자동 코드)';
        known.push(prod = { company, name: r.name, cat_no: '', auto: true, unit: u.base, row: r._row });
      }
    }
    return { r, errs, plan, warn, prod, u };
  });

  // 한 제품에 기본 단위가 섞임 (예: 한 사람은 box, 다른 사람은 pkg)
  //  - 이미 등록된 제품: 등록된 단위가 기준이므로 다르게 적은 행만 오류
  //  - 이 파일에서 새로 만드는 제품: 어느 쪽이 기준인지 정해지지 않았으므로 그 제품의 행 모두 오류 (위에 적힌 행이 우연히 기준이 되지 않도록)
  const byProd = new Map();
  for (const x of out) if (!x.errs.length && x.prod) byProd.set(x.prod, [...(byProd.get(x.prod) ?? []), x]);
  const conflicts = [];
  for (const [prod, list] of byProd) {
    const registered = !prod.row;
    const units = registered ? [prod.unit] : [];
    for (const x of list) if (!units.some((b) => lc(b) === lc(x.u.base))) units.push(x.u.base);
    if (units.length < 2) continue;
    const hit = registered ? list.filter((x) => lc(x.u.base) !== lc(prod.unit)) : list;
    // 같은 파일에 "box > 10 pkg"처럼 적힌 행이 있으면 그 개수를 입력칸에 미리 채움
    const hints = list.filter((x) => x.u.factor !== 1 && String(x.r.unit).split('>').length === 2).map((x) => ({ base: x.u.base, unit: x.u.unit, n: x.u.factor }));
    conflicts.push({ name: prod.name, company: prod.company, cat_no: prod.cat_no, registered, base: registered ? prod.unit : null, units, hints,
      summary: rowList(hit), rows: hit.map((x) => ({ row: x.r._row, unit: x.r.unit, base: x.u.base })) });
    for (const x of hit) {
      x.errs.push(registered
        ? `단위가 등록된 제품과 다름 (등록된 기본 단위 "${prod.unit}", 이 행 "${x.u.base}"): "단위 맞추기"에서 1 ${prod.unit}가 몇 ${x.u.base}인지 넣거나, 단위를 "${prod.unit} > 개수 ${x.u.base}"처럼 적으세요`
        : `같은 제품의 단위가 행마다 다름 (${rowList(list)}): "단위 맞추기"에서 기본 단위를 정하거나, 작은 단위 쪽을 "큰 단위 > 개수 작은 단위"처럼 적으세요`);
    }
  }
  for (const x of out) {
    if (x.errs.length || !x.prod || x.u.factor === 1) continue;
    const q = Number(x.r.qty || 0);
    x.plan += ` · ${fmtQty(q)} ${x.u.unit} = ${fmtQty(Math.round((q / x.u.factor) * 1000) / 1000)} ${x.prod.unit} (1 ${x.prod.unit} = ${fmtQty(x.u.factor)} ${x.u.unit})`;
  }
  // 같은 제품·같은 하위 단위인데 행마다 개수가 다르면 어느 쪽이 맞는지 알 수 없으므로 그 행들 모두 오류
  const groups = new Map();
  for (const x of out) {
    if (x.errs.length || !x.prod || x.u.factor === 1) continue;
    const g = groups.get(x.prod) ?? new Map();
    groups.set(x.prod, g);
    const k = x.u.unit.toLowerCase();
    g.set(k, [...(g.get(k) ?? []), x]);
  }
  for (const g of groups.values()) for (const list of g.values()) {
    const factors = [...new Set(list.map((x) => x.u.factor))];
    if (factors.length < 2) continue;
    const rowsTxt = list.map((x) => `${x.r._row}행 ${x.r.unit}`).join(', ');
    for (const x of list) x.errs.push(`같은 제품의 하위 단위 개수가 행마다 다름 (${rowsTxt}): 하나로 맞추세요`);
  }
  return { conflicts, checked: out.map(({ r, errs, plan, warn }) => ({ r, errs, plan: errs.length ? '' : plan, warn: errs.length ? '' : warn })) };
}
export const planImport = (rows, products) => checkImport(rows, products).checked;

// "단위 맞추기": 단위가 섞인 제품의 행들을 기본 단위(base) 기준으로 고친 새 행 목록을 돌려줌 (원래 값은 _orig 에 보관)
//   rel[단위] = { n, big }
//     big 아님: 1 base = n 단위 (단위가 더 작음) → 단위를 "base > n 단위"로 (수량 그대로, 하위 단위 재고로 입고)
//     big:      1 단위 = n base (단위가 더 큼)   → 수량 × n, 단위는 base  (등록된 제품의 기본 단위가 더 작을 때)
export function applyUnitFix(rows, conflict, { base, rel }) {
  const targets = new Set(conflict.rows.map((x) => x.row));
  return rows.map((r) => {
    if (!targets.has(r._row)) return r;
    const parts = String(r.unit).split('>').map((s) => s.trim());
    if (lc(parts[0]) === lc(base)) return r;
    const c = rel[lc(parts[0])];
    if (!c || !(Number(c.n) > 0)) return r;
    const _orig = r._orig ?? { unit: r.unit, qty: r.qty };
    if (c.big) {
      if (parts.length > 1) return r;   // 더 큰 단위의 하위 단위는 환산할 수 없음 → 오류로 남겨 엑셀에서 고치게 함
      return { ...r, unit: base, qty: String(Math.round(Number(r.qty) * Number(c.n) * 1000) / 1000), _orig };
    }
    return { ...r, unit: [base, `${Number(c.n)} ${parts[0]}`, ...parts.slice(1)].join(' > '), _orig };
  });
}

export async function render(root) {
  root.innerHTML = `
    <div class="cols">
      <section class="card">
        <h3>엑셀 일괄등록</h3>
        <ol class="steps">
          <li><button class="btn" id="x-template">양식 다운로드</button> 후 내용을 채웁니다.</li>
          <li>필수: <b>분류, 제품명, 회사, 단위, 수량</b>. 수량이 0이면 제품만 등록합니다. Lot·유효기간은 몰라도 비워 두면 됩니다.</li>
          <li>보관위치는 <code>냉동고 -20℃ &gt; 1칸</code>처럼 <code>&gt;</code>로 구분합니다. 없는 위치는 자동으로 만들어집니다.</li>
          <li>낱개(하위 단위)로 넣으려면 단위를 <code>box &gt; 10 pkg</code>처럼(1 box = 10 pkg) 적고, 수량은 pkg 개수로 적습니다.</li>
          <li>단위는 그 제품의 <b>가장 큰 포장 단위</b>로 적습니다. 같은 제품의 단위가 행마다 다르면(box / pkg) 미리보기 위쪽 <b>단위 맞추기</b>에서 바로 맞출 수 있습니다.</li>
          <li>같은 회사 + Cat# 제품이 이미 있으면 기존 제품에 입고만 추가합니다. Cat#가 다르면 이름이 같아도 다른 제품입니다.</li>
          <li><b>Cat#를 비우면</b> 회사 + 제품명(대소문자·띄어쓰기 무시)이 같은 제품에 추가하고, 없으면 <code>NC-</code> 자동 코드로 새 제품을 만듭니다. 등록 전 미리보기의 "처리" 칸에서 확인하세요.</li>
        </ol>
        <label class="file-drop" id="x-drop">
          <input type="file" id="x-file" accept=".xlsx,.xls,.csv" hidden>
          <span>여기를 눌러 파일 선택 또는 파일을 끌어다 놓기<br><small class="muted">.xlsx / .xls / .csv</small></span>
        </label>
        <div id="x-preview"></div>
      </section>
      <section class="card">
        <h3>내보내기</h3>
        <div class="export-list">
          <button class="btn" data-exp="stock"><b>현재 재고</b><span class="muted small">요약 · 위치순 상세(실사 점검표) · 제품별 합계</span></button>
          <button class="btn" data-exp="products"><b>제품 목록</b><span class="muted small">총 재고 · 최소재고 · 부족 표시</span></button>
          <button class="btn" data-exp="all"><b>전체 자료</b><span class="muted small">모든 기간 · 제품 · 재고 · 기록 · 주문 · 실사 · 변경 이력 · 분류 (보관·열람용, DB 복원은 별도 DB 백업)</span></button>
        </div>
        <p class="hint">입출고 기록은 <a href="#/history">기록</a> 메뉴에서 기간을 정해 내보낼 수 있습니다.</p>
        ${equipmentReady() ? `<h3 class="eq-x-head">장비</h3>
        <p class="hint">장비는 시약과 양식이 다릅니다(수량 · Lot 없음, 한 줄 = 한 대). 아래 장비 전용 양식만 쓰세요.</p>
        <div class="export-list">
          ${store.me.role === 'admin' ? `<button class="btn" data-eqx="template"><b>장비 양식 다운로드</b><span class="muted small">장비명만 필수 · 코드를 비우면 자동(EQ-0001 …)</span></button>
          <label class="btn eq-x-file"><input type="file" id="eqx-file" accept=".xlsx,.xls,.csv" hidden><b>장비 엑셀 올리기</b><span class="muted small">미리보기에서 오류를 확인한 뒤 등록</span></label>` : ''}
          <button class="btn" data-eqx="export"><b>장비 목록</b><span class="muted small">장비 · 모델별 대수 · 이력(이동 · 반출 · 수리)</span></button>
          <button class="btn" data-eqx="labels"><b>라벨용 코드 목록</b><span class="muted small">QR 라벨에 넣을 값(코드)과 장비명 · 라벨기 앱에 불러올 단순한 표</span></button>
        </div>` : ''}
      </section>
    </div>`;

  // 장비 엑셀 (필요할 때만 불러옴)
  root.querySelectorAll('[data-eqx]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try {
      const m = await import('../equipment-excel.js');
      await { template: m.downloadEquipmentTemplate, export: m.exportEquipment, labels: m.exportLabelCodes }[b.dataset.eqx]();
    } catch (err) { toast(err.message, 'error'); } finally { b.disabled = false; }
  }));
  $('#eqx-file')?.addEventListener('change', async (e) => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    try { await (await import('../equipment-excel.js')).importEquipmentFile(file); } catch (err) { toast(err.message, 'error'); }
  });

  $('#x-template').addEventListener('click', async (e) => {
    e.target.disabled = true;
    try { await downloadTemplate(); } catch (err) { toast(err.message, 'error'); } finally { e.target.disabled = false; }
  });

  const handleFile = async (file) => {
    if (!file) return;
    try {
      const XLSX = await loadXLSX();
      const wb = XLSX.read(await file.arrayBuffer(), { cellDates: false });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: true });
      const hi = aoa.findIndex((row) => row.filter((c) => headerKey(c)).length >= 3);
      if (hi < 0) throw new Error('첫 시트에서 제목 행(분류, 제품명, 회사, Cat# …)을 찾지 못했습니다. 양식을 사용해 주세요.');
      const keys = aoa[hi].map(headerKey);
      const rows = aoa.slice(hi + 1).map((row, k) => [row, hi + 2 + k])
        .filter(([row]) => row.some((c) => String(c).trim() !== ''))
        .map(([row, excelRow]) => {
          const r = Object.fromEntries(COLUMNS.map(([, k]) => [k, '']));
          keys.forEach((k, i) => { if (k) r[k] = k === 'expiry_date' && typeof row[i] === 'number' ? row[i] : String(row[i] ?? '').trim(); });
          r.expiry_date = toDate(r.expiry_date);
          r.status = normStatus(r.status);   // 예전 양식의 '개봉' · '사용중' 도 받음
          r._row = excelRow;
          if (r.qty === '') r.qty = '0';
          return r;
        });
      preview(rows, file.name, await store.api.rpc('list_products'));
    } catch (err) { toast(err.message, 'error'); }
  };
  $('#x-file').addEventListener('change', (e) => { handleFile(e.target.files[0]); e.target.value = ''; });
  const drop = $('#x-drop');
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); handleFile(e.dataTransfer.files[0]); });

  let onlyErr = false;   // "오류만 보기" (단위를 맞춰 다시 그려도 유지)
  // 단위 맞추기 입력칸: 기본 단위(base)가 아닌 단위마다 "1 box = [ ] pkg"
  //  - 새 제품: 가장 큰 단위를 기본으로 고르게 하므로 항상 "1 기본 = n 단위"
  //  - 등록된 제품: 기본 단위를 바꿀 수 없으므로, 적힌 단위가 더 클 때는 왼쪽을 그 단위로 바꿔 "1 단위 = n 기본"
  const relsHtml = (c, base) => c.units.map((x, j) => {
    if (lc(x) === lc(base)) return '';
    const hint = c.hints.find((h) => lc(h.base) === lc(base) && lc(h.unit) === lc(x))?.n ?? '';
    const left = c.registered ? `<select name="big${j}" aria-label="더 큰 단위"><option value="">${esc(base)}</option><option value="1">${esc(x)}</option></select>` : `<b>${esc(base)}</b>`;
    return `<label class="unit-rel">1 ${left} = <input type="number" name="n${j}" min="0" step="any" required value="${esc(hint)}" aria-label="개수"> <b data-other="${j}">${esc(x)}</b></label>`;
  }).join('');

  const preview = (rows, name, products) => {
    const { checked, conflicts } = checkImport(rows, products);
    const bad = checked.filter((c) => c.errs.length).length;
    const good = rows.length - bad;
    const fixed = rows.filter((r) => r._orig).length;
    const cfRows = conflicts.reduce((n, c) => n + c.rows.length, 0);
    const errItems = () => checked.filter((c) => c.errs.length).map(({ r, errs }) => ({ r, message: errs.join(', ') }));
    $('#x-preview').innerHTML = `
      <div class="row-between"><h3>${esc(name)} · ${rows.length}행 ${bad ? `<span class="badge red">오류 ${bad}행</span>` : '<span class="badge green">오류 없음</span>'}</h3>
        <button class="btn primary" id="x-import" ${!good ? 'disabled' : ''}>${bad ? `오류 ${bad}행 빼고 ${good}행 등록` : `${good}행 등록`}</button></div>
      ${conflicts.length ? `<div class="unit-fix">
        <div><b>단위가 섞인 제품 ${conflicts.length}개 (${cfRows}행)</b> — 같은 제품을 서로 다른 단위로 적었습니다. 여기서 맞추면 엑셀을 고치지 않아도 됩니다.</div>
        ${conflicts.map((c, i) => `<form class="unit-fix-item" data-cf="${i}">
          <div><b>${esc(c.name)}</b> <span class="muted">${esc(c.company)} · ${c.cat_no ? `Cat# ${esc(c.cat_no)}` : 'Cat# 없음'}</span>
            ${c.registered ? `<span class="badge blue">등록된 제품 · 기본 단위 ${esc(c.base)}</span>` : '<span class="badge gray">이 파일의 새 제품</span>'}</div>
          <div class="small muted">${c.registered ? '다르게 적힌 행' : '적힌 단위'}: ${esc(c.summary)}</div>
          <div class="unit-fix-row">
            ${c.registered ? '' : `<label class="unit-rel">기본 단위(가장 큰 포장) <select name="base" required><option value="">고르세요</option>${c.units.map((x) => `<option ${lc(x) === lc(c.hints[0]?.base) ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label>`}
            <span data-rels>${c.registered ? relsHtml(c, c.base) : c.hints[0] ? relsHtml(c, c.units.find((x) => lc(x) === lc(c.hints[0].base))) : ''}</span>
            <button class="btn sm primary">적용</button>
          </div>
          ${c.registered ? '<div class="small muted">적힌 단위가 기본 단위보다 큰 포장이면 "1" 뒤의 단위를 바꾸세요. 그 행의 수량이 기본 단위로 환산됩니다.</div>' : ''}
        </form>`).join('')}
      </div>` : ''}
      ${bad ? `<div class="row-between"><p class="hint">빨간 행은 등록되지 않습니다. 오류 행만 엑셀로 받아 고친 뒤, 그 파일을 그대로 다시 올리면 됩니다.</p>
        <div class="row"><label class="check"><input type="checkbox" id="x-only-err" ${onlyErr ? 'checked' : ''}> 오류만 보기</label>
        <button class="btn sm" id="x-err-xlsx">오류 ${bad}행 엑셀로 받기</button></div></div>` : ''}
      ${fixed ? `<p class="hint">단위를 맞춘 행 ${fixed}개 — 단위·수량 칸에 원래 값이 함께 표시됩니다.</p>` : ''}
      <div class="table-wrap tall"><table class="table compact ${bad && onlyErr ? 'only-err' : ''}" id="x-table">
        <thead><tr><th>행</th><th>분류</th><th>제품명</th><th>회사</th><th>Cat#</th><th class="num">수량</th><th>단위</th><th>Lot</th><th>유효기간</th><th>보관위치</th><th>처리</th></tr></thead>
        <tbody>${checked.map(({ r, errs, plan, warn }) => `<tr class="${errs.length ? 'err' : ''}">
          <td>${r._row}</td><td>${esc(r.category)}${r.subcategory ? `<div class="muted small">${esc(r.subcategory)}</div>` : ''}</td><td>${esc(r.name)}</td><td>${esc(r.company)}</td><td>${r.cat_no ? esc(r.cat_no) : '<span class="muted">(없음)</span>'}</td>
          <td class="num">${esc(r.qty)}${r._orig && r._orig.qty !== r.qty ? `<div class="muted small">원래 ${esc(r._orig.qty)}</div>` : ''}</td>
          <td>${esc(r.unit)}${r._orig && r._orig.unit !== r.unit ? `<div class="muted small">원래 ${esc(r._orig.unit)}</div>` : ''}</td>
          <td>${esc(r.lot_no)}</td><td>${esc(r.expiry_date)}</td><td class="small">${esc(r.location)}</td>
          <td class="small">${errs.length ? `<span class="low">${esc(errs.join(', '))}</span>`
            : `${plan.startsWith('기존') ? '' : '<b>'}${esc(plan)}${plan.startsWith('기존') ? '' : '</b>'}${warn ? `<div class="warn-text">⚠ ${esc(warn)}</div>` : ''}`}</td></tr>`).join('')}</tbody>
      </table></div>`;

    // 단위 맞추기
    const fix = $('#x-preview .unit-fix');
    fix?.addEventListener('change', (e) => {
      const form = e.target.closest('form'), c = conflicts[Number(form.dataset.cf)];
      if (e.target.name === 'base') form.querySelector('[data-rels]').innerHTML = e.target.value ? relsHtml(c, e.target.value) : '';
      else if (e.target.name.startsWith('big')) {   // "1 pkg = n box" 로 방향 바꿈: 오른쪽 단위 이름도 바꿔 표시
        const j = Number(e.target.name.slice(3));
        form.querySelector(`[data-other="${j}"]`).textContent = e.target.value ? c.base : c.units[j];
      }
    });
    fix?.addEventListener('submit', (e) => {
      e.preventDefault();
      const form = e.target, c = conflicts[Number(form.dataset.cf)];
      const base = c.registered ? c.base : form.elements.base.value;
      const rel = {};
      c.units.forEach((x, j) => { const el = form.elements[`n${j}`]; if (el) rel[lc(x)] = { n: Number(el.value), big: !!form.elements[`big${j}`]?.value }; });
      if (Object.values(rel).some((v) => !(v.n > 0))) { toast('개수는 0보다 큰 숫자로 넣으세요.', 'error'); return; }
      const next = applyUnitFix(rows, c, { base, rel });
      const changed = next.filter((r, i) => r !== rows[i]).length;
      toast(changed ? `${changed}행의 단위를 맞췄습니다.` : '바뀐 행이 없습니다. 하위 단위가 더 있는 행은 엑셀에서 고쳐 주세요.', changed ? 'ok' : 'error');
      preview(next, name, products);
    });
    $('#x-only-err')?.addEventListener('change', (e) => { onlyErr = e.target.checked; $('#x-table').classList.toggle('only-err', onlyErr); });
    $('#x-err-xlsx')?.addEventListener('click', async (e) => {
      e.target.disabled = true;
      try { await downloadErrorRows(errItems()); } catch (err) { toast(err.message, 'error'); } finally { e.target.disabled = false; }
    });

    $('#x-import')?.addEventListener('click', async (e) => {
      const msg = `${good}행을 등록합니다.${bad ? ` 오류 ${bad}행은 제외됩니다.` : ''}${conflicts.length ? `<br><b>단위가 섞인 제품 ${conflicts.length}개(${cfRows}행)가 제외됩니다.</b> 위의 "단위 맞추기"로 먼저 맞추면 함께 등록됩니다.` : ''}<br><span class="muted small">등록 중 문제가 생긴 행도 건너뛰고 결과에 표시합니다.</span>`;
      if (!(await confirmBox('일괄등록', msg, { label: '등록' }))) return;
      e.target.disabled = true;
      try {
        const payload = checked.filter((c) => !c.errs.length).map(({ r }) => { const { _orig, ...x } = r; return { ...x, qty: Number(r.qty || 0), min_stock: r.min_stock === '' ? 0 : Number(r.min_stock), status: r.status || '미개봉', subcategory: r.subcategory || null }; });
        const res = await store.api.rpc('import_rows', { rows: payload, p_skip_errors: true });
        await refreshBootstrap(); refreshAlertBadge();
        const skipped = [...checked.filter((c) => c.errs.length).map(({ r, errs }) => ({ row: r._row, message: errs.join(', ') })), ...res.errors].sort((a, b) => a.row - b.row);
        toast(`완료: ${res.ok}행 등록 (신규 제품 ${res.new_products}개, 입고 ${res.received}건)${skipped.length ? `, ${skipped.length}행 제외` : ''}`);
        if (!root.isConnected) return;   // 등록하는 사이 다른 화면으로 이동함
        $('#x-preview').innerHTML = `<p class="ok-box">✔ ${res.ok}행 등록 — 신규 제품 ${res.new_products}개, 입고 ${res.received}건. <a href="#/stock">재고 현황 보기</a></p>
          ${skipped.length ? `<div class="warn-box"><div><b>등록되지 않은 행 ${skipped.length}개</b> — 아래 버튼으로 이 행들만 엑셀로 받아 고친 뒤, 그 파일을 그대로 다시 올려 주세요.
            <div><button class="btn sm" id="x-skip-xlsx">등록되지 않은 ${skipped.length}행 엑셀로 받기</button></div>
            <ul class="list small">${skipped.map((x) => `<li>${x.row}행: ${esc(x.message)}</li>`).join('')}</ul></div></div>` : ''}`;
        $('#x-skip-xlsx')?.addEventListener('click', async (ev) => {
          ev.target.disabled = true;
          const byRow = new Map(rows.map((r) => [r._row, r]));
          try { await downloadErrorRows(skipped.filter((x) => byRow.has(x.row)).map((x) => ({ r: byRow.get(x.row), message: x.message }))); }
          catch (err) { toast(err.message, 'error'); } finally { ev.target.disabled = false; }
        });
      } catch (err) { toast(err.message, 'error'); e.target.disabled = false; }
    });
  };

  // 내보내기
  root.querySelector('.export-list').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-exp]'); if (!b) return;
    b.disabled = true;
    try {
      if (b.dataset.exp === 'stock') await exportStock();
      if (b.dataset.exp === 'products') await exportProducts();
      if (b.dataset.exp === 'all') await exportBackup();
    } catch (err) { toast(err.message, 'error'); } finally { b.disabled = false; }
  });
}
