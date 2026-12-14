// 각 화면의 엑셀 내보내기 정의 (서식은 xlsx.js)
import { store, categoryNames, fmtDate, fmtDateTime, today, daysUntil, warnDays, locationPath, locationTree, refreshBootstrap, availableOf, isLowStock } from './ui.js';
import { exportXlsx } from './xlsx.js';
import { displayId } from './login-id.js';
import { equipmentReady } from './equipment.js';

const num = (v) => (v === null || v === undefined || v === '' ? '' : Math.round(Number(v) * 1000) / 1000);
const locOrder = () => new Map(locationTree(true).map((l, i) => [l.id, i]));

function expiryTone(date) {
  const d = daysUntil(date);
  if (d === null) return null;
  if (d < 0) return 'red';
  if (d <= warnDays()) return 'orange';
  return null;
}
const daysText = (date) => { const d = daysUntil(date); return d === null ? '' : d; };

// ---------- 재고 ----------
function stockDetail(stock) {
  const order = locOrder();
  return [...stock]
    .sort((a, b) => (order.get(a.location_id) ?? 1e9) - (order.get(b.location_id) ?? 1e9) || a.name.localeCompare(b.name, 'ko') || String(a.expiry_date || '9').localeCompare(String(b.expiry_date || '9')))
    .map((s) => ({
      보관위치: locationPath(s.location_id), 분류: s.category, 세부분류: s.subcategory || '', 제품명: s.name, 회사: s.company, 'Cat#': s.cat_no, '규격/농도': s.spec,
      Lot: s.lot_no, 유효기간: fmtDate(s.expiry_date), '남은 일수': daysText(s.expiry_date), 관리상태: s.status,
      수량: num(s.qty), 단위: s.unit, 소분: s.parent_lot_id ? '소분' : '', 입고일: fmtDate(s.received_date), 'Lot 메모': s.lot_note || '',
      '실사 수량(기입)': '', '확인 메모': '',
      _tone: expiryTone(s.expiry_date),
    }));
}
function productTotals(products, stock) {
  return products.filter((p) => p.active).map((p) => {
    const mine = stock.filter((s) => s.product_id === p.id);
    const earliest = mine.map((s) => s.expiry_date).filter(Boolean).sort()[0];
    const low = isLowStock(p);
    return {
      분류: p.category, 세부분류: p.subcategory || '', 제품명: p.name, 회사: p.company, 'Cat#': p.cat_no, '규격/농도': p.spec, 단위: p.unit,
      '사용 가능': num(availableOf(p)), '총 재고': num(p.total), '입고 예정': num(p.incoming) || '', 최소재고: num(p.min_stock) || '', '재고 상태': low ? '부족' : '', 'Lot·위치 수': mine.length,
      '가장 빠른 유효기간': fmtDate(earliest), 'GTIN': p.gtin || '',
      _tone: low ? 'red' : expiryTone(earliest) === 'red' ? 'orange' : null,
    };
  });
}
function stockSummary(products, stock, alerts) {
  const active = products.filter((p) => p.active);
  const by = (k) => alerts.filter((a) => a.kind === k).length;
  const cats = categoryNames(true).map((c) => [`  ${c}`, active.filter((p) => p.category === c).length]).filter(([, n]) => n);
  return [
    ['기준 일시', fmtDateTime(new Date())],
    ['', ''],
    ['등록 제품 (사용 중)', active.length], ...cats,
    ['재고 항목 (Lot·위치별)', stock.length],
    ['보관위치 수', store.locations.filter((l) => l.active).length],
    ['', ''],
    ['유효기간 만료', by('expired'), by('expired') ? 'red' : null],
    [`유효기간 임박 (${warnDays()}일 이내)`, by('expiring'), by('expiring') ? 'orange' : null],
    ['재고 부족 (최소재고 이하)', by('low'), by('low') ? 'red' : null],
    ['', ''],
    ['색 표시', '빨강 = 만료/부족, 주황 = 임박'],
    ['실사 방법', '"재고 상세"를 위치순으로 인쇄 → "실사 수량" 칸에 기입 → 차이는 앱의 실사 모드나 실사 조정으로 반영'],
    ['', ''],
    ['위치별 최근 실사', '(하위 위치 포함 실사 기준)'],
    ...locationTree().map((l) => [`${'   '.repeat(l.depth + 1)}${l.name}`, l.last_count ? fmtDate(l.last_count) : '기록 없음']),
  ];
}

export async function exportStock() {
  await refreshBootstrap();   // 최근 실사일 등 최신 위치 정보
  const [stock, products, alerts] = await Promise.all([store.api.rpc('list_stock'), store.api.rpc('list_products'), store.api.rpc('get_alerts')]);
  await exportXlsx(`현재재고_${today()}.xlsx`, [
    { name: '요약', title: '재고 현황 요약', kv: stockSummary(products, stock, alerts) },
    { name: '재고 상세', title: '재고 상세 (보관위치순 · 실사 점검표)', rows: stockDetail(stock), freezeCols: 4,
      center: ['관리상태', '소분', '단위', '남은 일수'], widths: { '실사 수량(기입)': 14, '확인 메모': 22 } },
    { name: '제품별 합계', title: '제품별 재고 합계', rows: productTotals(products, stock), freezeCols: 2, center: ['분류', '재고 상태', '단위'] },
  ]);
}

// ---------- 제품 ----------
function productRows(products) {
  return products.map((p) => {
    const low = isLowStock(p);
    return {
      분류: p.category, 세부분류: p.subcategory || '', 제품명: p.name, 회사: p.company, 'Cat#': p.cat_no, '규격/농도': p.spec, 단위: p.unit,
      '사용 가능': num(availableOf(p)), '총 재고': num(p.total), '입고 예정': num(p.incoming) || '', 최소재고: num(p.min_stock) || '', '재고 상태': !p.active ? '미사용' : low ? '부족' : '',
      CAS: p.cas_no, 유해성: p.hazard, GTIN: p.gtin || '', 설명: p.description, 비고: p.note,
      _tone: !p.active ? 'gray' : low ? 'red' : null,
    };
  });
}
export async function exportProducts() {
  const products = await store.api.rpc('list_products');
  await exportXlsx(`제품목록_${today()}.xlsx`, [
    { name: '제품', title: '제품 목록', rows: productRows(products), freezeCols: 2, center: ['분류', '재고 상태', '단위'], note: '빨강 = 재고 부족, 회색 = 미사용' },
  ]);
}

// ---------- 기록 ----------
export function txRows(tx) {
  return tx.map((t) => ({
    일시: fmtDateTime(t.created_at), 유형: t.type, 제품명: t.product_name, 회사: t.company, 'Cat#': t.cat_no, Lot: t.lot_no,
    수량: num(t.qty), 단위: t.unit, '소분 결과': t.type === '소분' ? `${num(t.child_qty)} ${t.child_unit}` : '', '용도/프로젝트': t.purpose || '',
    출발위치: t.from_path ?? '', 도착위치: t.to_path && t.to_path !== t.from_path ? t.to_path : '', 비고: t.note, 사용자: t.user_name,
    _tone: t.type === '폐기' ? 'red' : t.type === '입고' ? 'green' : t.type === '실사조정' ? 'orange' : t.type === '반납' ? 'blue' : null,
  }));
}
export async function exportTransactions(tx, from, to) {
  await exportXlsx(`입출고기록_${from || '처음'}_${to || today()}.xlsx`, [
    { name: '기록', title: `입출고 기록 (${from || '처음'} ~ ${to || today()})`, rows: txRows(tx), freezeCols: 3,
      center: ['유형', '단위', '사용자'], note: '초록 = 입고, 파랑 = 반납, 주황 = 실사조정, 빨강 = 폐기' },
  ]);
}

// ---------- 주문 ----------
export function orderRows(orders) {
  return orders.map((o) => ({
    번호: o.id, 상태: o.status, 긴급: o.urgency === '긴급' ? '긴급' : '', 분류: o.category, 품목: o.item_name, 회사: o.company, 'Cat#': o.cat_no,
    규격: o.spec, 수량: num(o.qty), 단위: o.unit, 입고수량: num(o.received_qty), 단가: o.unit_price ?? '',
    합계: o.unit_price !== null && o.unit_price !== undefined ? num(o.unit_price * o.qty) : '',
    구매처: o.vendor, 주문번호: o.po_no, 도착예정: fmtDate(o.expected_date), 요청자: o.requester, 요청일시: fmtDateTime(o.requested_at),
    '요청 수량': o.requested_qty !== null && Number(o.requested_qty) !== Number(o.qty) ? num(o.requested_qty) : '', 발주자: o.orderer ?? '', 발주일시: fmtDateTime(o.ordered_at), 사유: o.reason, 비고: o.note,
    _tone: ['취소', '삭제'].includes(o.status) ? 'gray' : o.status === '입고완료' ? 'green' : o.urgency === '긴급' ? 'red' : o.status === '요청' ? 'orange' : o.status === '주문중' ? 'blue' : null,
  }));
}
export async function exportOrders(orders, label = '주문 목록') {
  await exportXlsx(`주문목록_${today()}.xlsx`, [
    { name: '주문', title: label, rows: orderRows(orders), freezeCols: 2, center: ['번호', '상태', '긴급', '분류', '단위'],
      note: '빨강 = 긴급, 주황 = 요청 대기, 파랑 = 주문중, 초록 = 입고완료' },
  ]);
}

// ---------- 경고 ----------
const KIND = { expired: '유효기간 만료', expiring: '유효기간 임박', low: '재고 부족' };
function alertRows(alerts) {
  return alerts.map((a) => ({
        구분: KIND[a.kind], 제품명: a.name, 회사: a.company, 'Cat#': a.cat_no, Lot: a.lot_no ?? '', 유효기간: fmtDate(a.expiry_date),
        '남은 일수': a.days_left ?? '', 수량: num(a.kind === 'low' ? (a.available ?? a.total) : a.total), 단위: a.unit, 최소재고: a.min_stock !== undefined ? num(a.min_stock) : '', 위치: a.locations ?? '',
        확인: a.ack ? '확인' : '', 확인자: a.ack?.user_name ?? '', 확인일시: a.ack ? fmtDateTime(a.ack.acked_at) : '', 확인메모: a.ack?.note ?? '',
        _tone: a.ack ? 'gray' : a.kind === 'expiring' ? 'orange' : 'red',
      }));
}
export async function exportAlerts(alerts) {
  await exportXlsx(`경고목록_${today()}.xlsx`, [
    { name: '경고', title: '경고 목록', freezeCols: 2, center: ['구분', '단위', '남은 일수', '확인'], rows: alertRows(alerts), note: '회색 = 확인 완료' },
  ]);
}

// ---------- 실사 ----------
const RESULT_TONE = { 출고: 'blue', 실사조정: 'orange', '추가 발견': 'green' };
function stocktakeRows(list) {
  return list.map((s) => ({
    실사번호: s.id, 일시: fmtDateTime(s.created_at), '실사 위치': s.location, '확인 건수': s.checked, '차이 건수': s.diffs, '추가 발견': s.found,
    메모: s.note || '', 사용자: s.user_name || '', _tone: s.diffs ? 'orange' : null,
  }));
}
function stocktakeItemRows(items) {
  return items.map((i) => ({
    실사번호: i.stocktake_id, 일시: fmtDateTime(i.created_at), '실사 위치': i.st_location, 제품명: i.product || '', 회사: i.company || '', 'Cat#': i.cat_no || '',
    Lot: i.lot_no || '', 위치: i.location || '', '장부 수량': num(i.expected), '실제 수량': num(i.counted), 차이: num(i.delta), 단위: i.unit || '',
    결과: i.result, 사유: i.reason || '', 메모: i.note || '', 사용자: i.user_name || '', _tone: RESULT_TONE[i.result] || null,
  }));
}
const stocktakeSheets = (list, items, period) => [
  { name: '실사 기록', title: `실사 기록${period}`, rows: stocktakeRows(list), freezeCols: 3, center: ['실사번호', '확인 건수', '차이 건수', '추가 발견', '사용자'],
    note: '주황 = 차이 있음' },
  { name: '실사 상세', title: `실사 항목별 결과${period}`, rows: stocktakeItemRows(items), freezeCols: 4, center: ['실사번호', '단위', '결과'],
    note: '파랑 = 출고 처리, 주황 = 실사조정, 초록 = 추가 발견' },
];
export async function exportStocktakes(list) {
  const items = await store.api.rpc('list_stocktake_items');
  await exportXlsx(`실사기록_${today()}.xlsx`, stocktakeSheets(list, items, ''));
}

// ---------- 분류 / 사용자 ----------
function categoryRows() {
  return store.categories.flatMap((c) => [
    { 대분류: c.name, 세부분류: '', 순서: c.sort_order, 상태: c.active ? '' : '숨김', '제품 수': c.product_count, _tone: c.active ? null : 'gray', _bold: true },
    ...c.subs.map((s) => ({ 대분류: c.name, 세부분류: s.name, 순서: s.sort_order, 상태: s.active ? '' : '숨김', '제품 수': s.product_count, _tone: s.active ? null : 'gray' })),
  ]);
}
function userRows(users) {
  return users.map((u) => ({ 이름: u.name, 아이디: displayId(u.email), 권한: u.role === 'admin' ? '관리자' : '일반', 상태: u.active ? '사용' : '사용 안 함(승인 대기)',
    가입일: fmtDateTime(u.created_at), _tone: u.active ? null : 'gray' }));
}

// ---------- 전체 자료 (모든 기간, 보관·열람용. DB 복원은 GitHub 의 DB 백업으로) ----------
const ALL = 1000000;   // 엑셀 한 시트 최대 약 104만 행
export async function exportBackup() {
  await refreshBootstrap();
  const isAdmin = store.me?.role === 'admin';
  const [products, stock, alerts, tx, orders, audit, stAll, users] = await Promise.all([
    store.api.rpc('list_products'), store.api.rpc('list_stock'), store.api.rpc('get_alerts'),
    store.api.rpc('list_transactions', { p_limit: ALL }), store.api.rpc('list_orders'),
    store.api.rpc('list_audit', { p_limit: ALL }), store.api.rpc('list_stocktakes', { p_limit: ALL }),
    isAdmin ? store.api.rpc('list_users') : Promise.resolve(null),
  ]);
  const stList = stAll;
  // 장비 (이전 DB 에는 없음 → 시트를 넣지 않음)
  const eqSheets = equipmentReady() ? await Promise.all([import('./equipment-excel.js'), store.api.rpc('list_equipment'), store.api.rpc('list_equipment_events', { p_limit: ALL }),
    store.api.rpc('list_equipment_counts', { p_limit: 100000 }).catch(() => null)])
    .then(([m, list, events, counts]) => m.equipmentSheets(list, events, counts), () => []) : [];
  const stItems = await store.api.rpc('list_stocktake_items');
  const first = [...tx, ...audit].map((r) => fmtDate(r.created_at)).filter(Boolean).sort()[0] || today();
  const cut = tx.length >= ALL || audit.length >= ALL;
  await exportXlsx(`재고관리_전체자료_${today()}.xlsx`, [
    { name: '요약', title: '전체 자료 요약 (모든 기간)', kv: [
      ['용도', '보관·열람용 엑셀 자료입니다. DB 를 되살리는(복원) 용도가 아닙니다 — 복원은 GitHub 의 DB 백업 파일로 합니다.'],
      ...(cut ? [['주의', '기록이 엑셀 한도(약 100만 행)를 넘어 일부가 빠졌습니다. 기간별로 나눠 내보내세요.', 'red']] : []),
      ['', ''], ...stockSummary(products, stock, alerts), ['', ''], ['기록 기간', `${first} ~ ${today()} (입출고 ${tx.length}건 · 변경 이력 ${audit.length}건)`],
      ['주문', `${orders.length}건`], ...(eqSheets.length ? [['장비', `${eqSheets[0].rows.length}대 (이력 ${eqSheets.at(-1).rows.length}건)`]] : []), ['실사', `${stList.length}건 (항목 ${stItems.length}건)`], ['경고', `${alerts.length}건 (확인 ${alerts.filter((a) => a.ack).length}건)`],
      ['사용자 목록', users ? `${users.length}명 (관리자가 내려받을 때만 포함)` : '관리자가 내려받을 때만 포함']] },
    { name: '제품', title: '제품 목록', rows: productRows(products), freezeCols: 2, center: ['분류', '재고 상태', '단위'] },
    { name: '재고', title: '재고 상세 (보관위치순)', rows: stockDetail(stock), freezeCols: 3, center: ['분류', '관리상태', '소분', '단위', '남은 일수'] },
    { name: '기록', title: `입출고 기록 (${first} ~ ${today()})`, rows: txRows(tx), freezeCols: 3, center: ['유형', '단위', '사용자'] },
    { name: '주문', title: '주문 목록', rows: orderRows(orders), freezeCols: 2, center: ['번호', '상태', '긴급', '분류', '단위'] },
    { name: '변경 이력', title: `변경 이력 (${first} ~ ${today()})`, rows: auditRows(audit), freezeCols: 3, center: ['대상', '작업', '사용자'], widths: { '변경 내용': 60 } },
    ...stocktakeSheets(stList, stItems, ' (모든 기간)'),
    ...eqSheets,
    { name: '경고', title: '경고 목록 (현재)', rows: alertRows(alerts), freezeCols: 2, center: ['구분', '단위', '남은 일수', '확인'], note: '회색 = 확인 완료' },
    { name: '보관위치', title: '보관위치', rows: locationTree(true).map((l) => ({ 보관위치: l.path, 메모: l.note, 상태: l.active ? '' : '숨김',
      '최근 실사': l.last_count ? fmtDate(l.last_count) : '', _tone: l.active ? null : 'gray' })) },
    { name: '분류', title: '분류 (대분류 · 세부분류)', rows: categoryRows(), center: ['순서', '상태', '제품 수'] },
    ...(users ? [{ name: '사용자', title: '사용자 목록', rows: userRows(users), center: ['권한', '상태'], note: '비밀번호 정보는 포함하지 않음' }] : []),
  ]);
}

// ---------- 변경 이력 ----------
export function auditRows(rows) {
  return rows.map((a) => ({
    일시: fmtDateTime(a.created_at), 대상: a.entity, 항목: a.entity_label, 작업: a.action,
    '변경 내용': (a.detail || '').replaceAll(' / ', '\n'), 사용자: a.user_name || '',
  }));
}
export async function exportAudit(rows, from, to) {
  await exportXlsx(`변경이력_${from || '처음'}_${to || today()}.xlsx`, [
    { name: '변경 이력', title: `변경 이력 (${from || '처음'} ~ ${to || today()})`, rows: auditRows(rows), freezeCols: 3,
      center: ['대상', '작업', '사용자'], widths: { '변경 내용': 60 }, note: '제품·Lot·보관위치·분류·사용자·설정 변경' },
  ]);
}

// ---------- Lot 추적 ----------
export async function exportLotTrace(tr) {
  const p = tr.product;
  const lotName = new Map(tr.lots.map((l) => [Number(l.id), `${l.lot_no || '-'}${l.parent_lot_id ? ' (소분)' : ''}${l.status !== '미개봉' ? ` · ${l.status}` : ''}`]));
  const events = [
    ...tr.events.map((e) => ({ at: e.created_at, row: {
      일시: fmtDateTime(e.created_at), 구분: e.type, Lot: lotName.get(Number(e.lot_id)) || '', 수량: num(e.qty), 단위: e.unit,
      '결과(소분·상태)': e.child_lot_id ? `${num(e.child_qty)} ${e.child_unit} (${lotName.get(Number(e.child_lot_id)) || ''})` : '',
      출발위치: e.from_path || '', 도착위치: e.to_path && e.to_path !== e.from_path ? e.to_path : '', '용도/프로젝트': e.purpose || '',
      비고: e.note || '', 사용자: e.user_name || '',
      _tone: e.type === '입고' ? 'green' : e.type === '폐기' ? 'red' : e.type === '실사조정' ? 'orange' : e.type === '반납' ? 'blue' : null } })),
    ...tr.audits.map((a) => ({ at: a.created_at, row: {
      일시: fmtDateTime(a.created_at), 구분: '정보 수정', Lot: lotName.get(Number(a.entity_id)) || '', 수량: '', 단위: '', '결과(소분·상태)': '',
      출발위치: '', 도착위치: '', '용도/프로젝트': '', 비고: (a.detail || '').replaceAll(' / ', '\n'), 사용자: a.user_name || '', _tone: 'blue' } })),
  ].sort((x, y) => String(x.at).localeCompare(String(y.at))).map((x) => x.row);
  const mainLot = tr.lots.find((l) => Number(l.id) === Number(tr.start));
  await exportXlsx(`Lot추적_${(mainLot?.lot_no || 'lot').replace(/[\/:*?"<>|]/g, '_')}_${today()}.xlsx`, [
    { name: '요약', title: `Lot 추적 — ${p.name}`, kv: [
      ['제품', p.name], ['분류', p.subcategory ? `${p.category} > ${p.subcategory}` : p.category], ['회사 / Cat#', `${p.company} / ${p.cat_no}`],
      ['기준 Lot', mainLot ? lotName.get(Number(mainLot.id)) : ''], ['연결된 재고단위', `${tr.lots.length}개`], ['이력', `${events.length}건`]] },
    { name: '재고단위', title: '연결된 재고단위', rows: tr.lots.map((l) => ({
      Lot: l.lot_no || '-', 구분: l.parent_lot_id ? `소분 ← ${lotName.get(Number(l.parent_lot_id)) || ''}` : '', 유효기간: fmtDate(l.expiry_date),
      관리상태: l.status, '현재 수량': num(l.qty), 단위: l.unit, 위치: l.locations || '', 입고일: fmtDate(l.received_date), 비고: l.note || '' })) },
    { name: '이력', title: 'Lot 이력 (시간순)', rows: events, freezeCols: 2, center: ['구분', '단위', '사용자'], widths: { 비고: 40 } },
  ]);
}
