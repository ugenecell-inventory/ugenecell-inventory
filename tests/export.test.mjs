// 엑셀 내보내기/양식 파일 검사: 실제 내보내기 코드로 파일을 만들어 다시 읽어 확인
import { test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { setupDb, isoDate } from './helpers.mjs';

const { store, refreshBootstrap } = await import('../js/ui.js');
const { setSaver } = await import('../js/xlsx.js');
const ex = await import('../js/exports.js');
const { downloadTemplate } = await import('../js/pages/excel.js');

const files = {};
setSaver((name, buf) => { files[name] = buf; });
const open = async (prefix) => {
  const name = Object.keys(files).find((n) => n.startsWith(prefix));
  assert.ok(name, `${prefix} 파일 생성`);
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(files[name]); return wb;
};
const fonts = (wb) => { const s = new Set(); wb.worksheets.forEach((ws) => ws.eachRow((r) => r.eachCell((c) => s.add(c.font?.name)))); return [...s]; };
const ymd = (d) => d.toISOString().slice(0, 10); // 엑셀 날짜는 UTC 자정으로 저장됨

const t = await setupDb();
globalThis.window = { ExcelJS }; // DB 생성 후에 설정 (PGlite 가 브라우저로 오인하지 않도록)
store.api = { rpc: t.rpc };
const fz = await t.loc('냉동고 > 1칸'), shelf = await t.loc('상온 선반');
const pA = await t.product({ name: '마스터믹스', company: 'T', cat_no: 'MM1', min_stock: 5 });
const pB = await t.product({ name: 'Filter tip', company: 'A', cat_no: 'TIP', unit: 'rack', category: '소모품' });
await t.rpc('receive', { p: { product_id: pA, lot_no: 'OLD', expiry_date: isoDate(-3), qty: 1, location_id: fz } });
await t.rpc('receive', { p: { product_id: pA, lot_no: 'SOON', expiry_date: isoDate(10), qty: 2, location_id: shelf } });
await t.rpc('receive', { p: { product_id: pB, qty: 10, location_id: shelf } });
await t.rpc('create_order', { p: { product_id: pA, qty: 5, urgency: '긴급' } });
await t.db.query(`update public.lots set note = '뚜껑 교체함' where lot_no = 'SOON'`);
{ // 상온 선반 실사: SOON 2 → 1 (파손), tip 일치
  const st = (await t.rpc('list_stock')).filter((s) => s.location_id === shelf);
  await t.rpc('submit_stocktake', { p: { location_id: shelf, note: '정기 실사', items: st.map((s) => ({ lot_id: s.lot_id, location_id: shelf, expected: Number(s.qty),
    counted: s.lot_no === 'SOON' ? 1 : Number(s.qty), reason: s.lot_no === 'SOON' ? '파손/분실' : undefined })) } });
}
await refreshBootstrap();

test('현재 재고: 요약·위치순 상세(실사칸)·제품별 합계, 맑은 고딕, 날짜/숫자 형식, 색 표시', async () => {
  await ex.exportStock();
  const wb = await open('현재재고_');
  assert.deepEqual(wb.worksheets.map((w) => w.name), ['요약', '재고 상세', '제품별 합계']);
  assert.deepEqual(fonts(wb), ['맑은 고딕']);
  const ws = wb.getWorksheet('재고 상세');
  assert.match(String(ws.getCell('A1').value), /재고 상세/);
  assert.match(String(ws.getCell('A2').value), /3건/);
  assert.equal(ws.views[0].ySplit, 3);
  const head = ws.getRow(3).values.slice(1);
  assert.ok(head.includes('실사 수량(기입)') && head[0] === '보관위치');
  const col = (h) => head.indexOf(h) + 1;
  const soon = ws.getRows(4, ws.rowCount - 3).find((r) => r.getCell(col('Lot')).value === 'SOON');
  assert.equal(soon.getCell(col('Lot 메모')).value, '뚜껑 교체함');
  // 요약: 위치별 최근 실사
  const sum = wb.getWorksheet('요약');
  const kv = Object.fromEntries(sum.getRows(1, sum.rowCount).map((r) => [String(r.getCell(1).value || '').trim(), r.getCell(2).value]));
  const { today } = await import('../js/ui.js');
  assert.equal(kv['상온 선반'], today(), '한국 날짜 기준 (자정~오전 9시에도 하루 전으로 밀리지 않음)');
  assert.equal(kv['냉동고'], '기록 없음');
  // 위치 트리 순서: 냉동고 > 1칸 이 상온 선반보다 먼저
  assert.equal(ws.getRow(4).getCell(1).value, '냉동고 > 1칸');
  const exp = ws.getRow(4).getCell(col('유효기간'));
  assert.ok(exp.value instanceof Date); assert.equal(ymd(exp.value), isoDate(-3)); assert.equal(exp.numFmt, 'yyyy-mm-dd');
  assert.equal(typeof ws.getRow(4).getCell(col('수량')).value, 'number');
  assert.equal(ws.getRow(4).getCell(1).fill.fgColor.argb, 'FFFDECEE', '만료 행 빨강');
  assert.equal(ws.pageSetup.orientation, 'landscape');
  const totals = wb.getWorksheet('제품별 합계');
  const th = totals.getRow(3).values;
  const mm = totals.getRows(4, totals.rowCount - 3).find((r) => r.getCell(th.indexOf('제품명')).value === '마스터믹스');
  assert.equal(mm.getCell(th.indexOf('재고 상태')).value, '부족');
});

test('제품 / 기록 / 주문 / 경고 / 전체 자료 내보내기', async () => {
  await ex.exportProducts();
  await ex.exportTransactions(await t.rpc('list_transactions', {}), isoDate(-30), isoDate(0));
  await ex.exportOrders(await t.rpc('list_orders'));
  await ex.exportAlerts(await t.rpc('get_alerts'));
  await ex.exportBackup();
  for (const prefix of ['제품목록_', '입출고기록_', '주문목록_', '경고목록_', '재고관리_전체자료_']) {
    const wb = await open(prefix);
    assert.deepEqual(fonts(wb), ['맑은 고딕'], prefix);
    for (const ws of wb.worksheets.filter((w) => w.name !== '요약')) assert.equal(ws.views[0].ySplit, 3, `${prefix} ${ws.name} 틀 고정`);
  }
  const bk = await open('재고관리_전체자료_');
  const sumRows = bk.getWorksheet('요약').getRows(1, bk.getWorksheet('요약').rowCount).map((r) => [String(r.getCell(1).value || '').trim(), String(r.getCell(2).value || '')]);
  assert.ok(sumRows.some(([k, v]) => k === '용도' && /복원/.test(v)), '엑셀은 DB 복원용이 아님을 명시');
  assert.ok(sumRows.some(([k, v]) => k === '기록 기간' && /입출고 \d+건/.test(v)));
  assert.deepEqual(bk.worksheets.map((w) => w.name),
    ['요약', '제품', '재고', '기록', '주문', '변경 이력', '실사 기록', '실사 상세', '경고', '보관위치', '분류', '사용자']);
  const rowsOf = (ws) => { const h = ws.getRow(3).values; return ws.getRows(4, ws.rowCount - 3).map((r) => Object.fromEntries(h.map((k, i) => [k, r.getCell(i).value]).filter(([k]) => k))); };
  const det = rowsOf(bk.getWorksheet('실사 상세'));
  const broken = det.find((r) => r.Lot === 'SOON');
  assert.deepEqual([broken['장부 수량'], broken['실제 수량'], broken.차이, broken.결과, broken.사유], [2, 1, -1, '실사조정', '파손/분실']);
  assert.equal(rowsOf(bk.getWorksheet('실사 기록'))[0]['차이 건수'], 1);
  assert.ok(rowsOf(bk.getWorksheet('분류')).some((r) => r.대분류 === '시료' && r.세부분류 === '표준물질'));
  const us = rowsOf(bk.getWorksheet('사용자'));
  assert.ok(us.some((r) => r.아이디 === 'admin@t' && r.권한 === '관리자'));
  assert.ok(!Object.keys(us[0]).some((k) => /비밀번호/.test(k)));
  assert.ok(rowsOf(bk.getWorksheet('보관위치')).find((r) => r.보관위치 === '상온 선반')['최근 실사']);
  // 일반 사용자가 받으면 사용자 시트 없음
  t.as('member'); await refreshBootstrap(); await ex.exportBackup(); t.as('admin'); await refreshBootstrap();
  const bk2 = await open('재고관리_전체자료_');   // 같은 파일 이름이라 방금 만든 것으로 덮어씀
  assert.ok(!bk2.worksheets.some((w) => w.name === '사용자'));
  // 실사 화면의 엑셀
  await ex.exportStocktakes(await t.rpc('list_stocktakes', {}));
  const sx = await open('실사기록_');
  assert.deepEqual(sx.worksheets.map((w) => w.name), ['실사 기록', '실사 상세']);
  assert.deepEqual(fonts(sx), ['맑은 고딕']);
  const tx = (await open('입출고기록_')).worksheets[0];
  assert.ok(tx.getRow(4).getCell(1).value instanceof Date, '일시는 날짜시간 형식');
  const od = (await open('주문목록_')).worksheets[0];
  assert.equal(od.getRow(4).getCell(3).value, '긴급');
});

test('일괄등록 양식: 맑은 고딕(빈 입력칸 포함), 드롭다운, 틀 고정', async () => {
  await downloadTemplate();
  const wb = await open('재고_일괄등록_양식');
  assert.deepEqual(fonts(wb), ['맑은 고딕']);
  const ws = wb.getWorksheet('입고목록');
  assert.equal(ws.getCell('A300').font?.name, '맑은 고딕', '드롭다운 입력칸');
  for (let c = 1; c <= ws.columnCount; c++) assert.equal(ws.getColumn(c).font?.name, '맑은 고딕', `${c}열 기본 글꼴`);
  assert.equal(ws.views[0].ySplit, 1);
  const th = ws.getRow(1).values;
  assert.match(ws.getCell(2, th.indexOf('보관위치')).dataValidation.formulae[0], /보관위치/);
  assert.match(ws.getCell(2, th.indexOf('분류 (필수)')).dataValidation.formulae[0], /'분류'!/);
  assert.match(ws.getCell(2, th.indexOf('세부분류')).dataValidation.formulae[0], /'분류'!\$D/);
  const cs = wb.getWorksheet('분류');
  assert.deepEqual(cs.getColumn(1).values.slice(2), ['시약', '소모품', '시료', '기타']);
  assert.deepEqual(cs.getColumn(4).values.slice(2), ['검체', '표준물질', '대조물질', '간섭물질']);
  assert.deepEqual(wb.getWorksheet('보관위치').getColumn(1).values.slice(2), ['냉동고', '냉동고 > 1칸', '상온 선반']);
});

test('엑셀 제목행 글자 대비(흰 글자 유지)와 필수 열 표시', async () => {
  const { headerKey } = await import('../js/pages/excel.js');
  const wb = await open('재고_일괄등록_양식');
  // 모든 시트 제목행: 색 배경 위 흰 글자
  for (const ws of wb.worksheets) {
    ws.getRow(1).eachCell((c) => {
      assert.equal(c.font?.color?.argb, 'FFFFFFFF', `${ws.name} ${c.address} 제목 글자색`);
      assert.equal(c.font?.bold, true);
    });
  }
  const ws = wb.getWorksheet('입고목록');
  const head = ws.getRow(1).values.slice(1);
  const req = head.map((h, i) => [h, i + 1]).filter(([h]) => String(h).includes('(필수)'));
  assert.deepEqual(req.map(([h]) => h), ['분류 (필수)', '제품명 (필수)', '회사 (필수)', '단위 (필수)', '수량 (필수)']);
  for (const [, c] of req) {
    assert.equal(ws.getCell(1, c).fill.fgColor.argb, 'FFC2410C', '필수 제목 주황');
    assert.equal(ws.getCell(250, c).fill.fgColor.argb, 'FFFFF8E1', '필수 입력칸 노랑');
  }
  assert.equal(ws.getCell(1, head.indexOf('Lot') + 1).fill.fgColor.argb, 'FF147FB3', '선택 제목 파랑');
  const optFill = ws.getCell(250, head.indexOf('Lot') + 1).fill;
  assert.ok(!optFill || optFill.pattern === 'none', '선택 입력칸은 흰색(채우기 없음)');
  // 업로드 시 "(필수)" 제목도 인식
  assert.equal(headerKey('제품명 (필수)'), 'name');
  assert.equal(headerKey('Cat#*'), 'cat_no');
  // 내보내기 파일 제목행도 흰 글자
  for (const prefix of ['현재재고_', '재고관리_전체자료_']) {
    for (const w of (await open(prefix)).worksheets.filter((x) => x.name !== '요약')) {
      w.getRow(3).eachCell((c) => assert.equal(c.font?.color?.argb, 'FFFFFFFF', `${prefix} ${w.name} ${c.address}`));
    }
  }
});

test('제품 목록 내보내기 파일은 그대로 일괄등록에 올릴 수 있음 (열 이름이 잘못 인식되지 않음)', async () => {
  const { headerKey } = await import('../js/pages/excel.js');
  const wb = await open('제품목록_');
  const head = wb.worksheets[0].getRow(3).values.slice(1);
  const keys = head.map(headerKey).filter(Boolean);
  assert.deepEqual(keys.sort(), ['cas_no', 'cat_no', 'category', 'company', 'description', 'gtin', 'hazard', 'min_stock', 'name', 'note', 'spec', 'subcategory', 'unit'].sort());
  assert.ok(!keys.includes('status') && !keys.includes('qty'), '관리상태·수량으로 잘못 인식되는 열 없음');
});

test('엑셀 미리보기: Cat# 비움은 회사+제품명으로 같은 제품 판단, 앞 행이 만든 제품도 반영', async () => {
  const { planImport, normKey } = await import('../js/pages/excel.js');
  assert.equal(normKey(' Filter  Tip 200 '), 'filtertip200');
  const products = [
    { company: 'Axygen', name: 'Filter tip 200', cat_no: 'TF-200', unit: 'ea' },
    { company: 'Bio-Rad', name: 'Plate', cat_no: 'P1', unit: 'ea' }, { company: 'Bio-Rad', name: 'Plate', cat_no: 'P2', unit: 'ea' },
    { company: '자체', name: '대조 DNA', cat_no: 'NC-AB12', unit: 'ea' },
  ];
  const row = (o) => ({ category: '소모품', subcategory: '', unit: 'ea', qty: '1', location: '선반', lot_no: '', expiry_date: '', status: '', min_stock: '', cat_no: '', ...o });
  const res = planImport([
    row({ name: 'filter TIP 200', company: 'Axygen' }),          // 기존 1개 → 추가
    row({ name: 'Plate', company: 'Bio-Rad' }),                  // 기존 2개 → 오류
    row({ name: 'New Tube', company: 'E' }),                     // 없음 → 새 제품(자동 코드)
    row({ name: 'New  tube', company: 'E' }),                    // 앞 행이 만든 제품에 추가
    row({ name: 'Plate', company: 'Bio-Rad', cat_no: 'P3' }),    // Cat# 다름 → 새 제품
    row({ name: 'Plate', company: 'Bio-Rad', cat_no: 'P1' }),    // 회사+Cat# 같음 → 추가
    row({ name: '대조 DNA', company: '자체', cat_no: 'PC-1' }),  // 이름 같은 NC- 제품 있음 → 경고
  ].map((r, i) => ({ ...r, _row: i + 2 })), products);
  assert.equal(res[0].plan, '기존 제품에 추가 (Cat# TF-200)');
  assert.match(res[1].errs.join(), /2개 \(Cat# P1, Cat# P2\)/);
  assert.equal(res[2].plan, '새 제품 (자동 코드)');
  assert.equal(res[3].plan, '4행의 새 제품에 추가');
  assert.equal(res[4].plan, '새 제품');
  assert.equal(res[5].plan, '기존 제품에 추가');
  assert.equal(res[6].plan, '새 제품');
  assert.match(res[6].warn, /NC-AB12/);
});

test('엑셀 미리보기: 단위 "box > 10 pkg" 환산 표시, 개수 없음·기본 단위 다름·행마다 다른 개수는 오류', async () => {
  const { planImport, parseUnit } = await import('../js/pages/excel.js');
  assert.deepEqual(parseUnit('box > 10 pkg > 5 tube'), { base: 'box', unit: 'tube', factor: 50 });
  assert.deepEqual(parseUnit('box'), { base: 'box', unit: 'box', factor: 1 });
  assert.match(parseUnit('box > pkg').err, /개수 필요/);
  const products = [{ company: 'K', name: 'Kit', cat_no: 'K1', unit: 'box' }];
  const row = (o) => ({ category: '소모품', subcategory: '', name: 'Kit', company: 'K', cat_no: 'K1', qty: '1', location: '선반', lot_no: '', expiry_date: '', status: '', min_stock: '', ...o });
  const res = planImport([
    row({ unit: 'box > 10 pkg', qty: '4' }),
    row({ unit: 'pkg' }),
    row({ unit: 'box > pkg' }),
    row({ cat_no: 'N1', name: 'New', unit: 'case > 12 ea', qty: '6' }),
    row({ cat_no: 'N1', name: 'New', unit: 'case > 10 ea', qty: '1' }),
  ].map((r, i) => ({ ...r, _row: i + 2 })), products);
  assert.equal(res[0].plan, '기존 제품에 추가 · 4 pkg = 0.4 box (1 box = 10 pkg)');
  assert.match(res[1].errs.join(), /기본 단위는 "box"/);
  assert.match(res[2].errs.join(), /개수 필요/);
  assert.match(res[3].errs.join(), /행마다 다름 \(5행 case > 12 ea, 6행 case > 10 ea\)/);
  assert.equal(res[4].errs.length, 1);
});
