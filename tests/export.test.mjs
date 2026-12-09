// 엑셀 내보내기/양식 파일 검사: 실제 내보내기 코드로 파일을 만들어 다시 읽어 확인
import { test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { setupDb, isoDate } from './helpers.mjs';

const { store, refreshBootstrap } = await import('../js/ui.js');
const { setSaver } = await import('../js/xlsx.js');
const ex = await import('../js/exports.js');
const { downloadTemplate, headerKey, planImport } = await import('../js/pages/excel.js');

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
    ['요약', '제품', '재고', '기록', '주문', '변경 이력', '실사 기록', '실사 상세', '장비', '장비 모델별', '장비 실사', '장비 이력', '경고', '보관위치', '분류', '사용자']);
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
  // 작성예시: 자주 묻는 경우(Cat# 비움, 박스와 낱개, 같은 제품의 다른 위치)가 예시 행으로 들어 있고, 그대로 올려도 오류가 없음
  const exs = wb.getWorksheet('작성예시');
  const eh = exs.getRow(1).values.map((h) => headerKey(h));
  const exRows = [];
  exs.eachRow((row, n) => { if (n > 1) exRows.push(Object.fromEntries(eh.map((k, i) => [k, row.getCell(i).value ?? '']).filter(([k]) => k))); });
  assert.ok(exRows.some((r) => r.cat_no === '' && r.lot_no === ''), 'Cat#·Lot 을 비운 예시');
  const kit = exRows.filter((r) => r.name === 'DNA Extraction Kit');
  assert.deepEqual(kit.map((r) => r.unit), ['box', 'box > 10 pkg']);
  assert.notEqual(kit[0].location, kit[1].location);
  const plan = planImport(exRows.map((r, i) => ({ subcategory: '', lot_no: '', expiry_date: '', status: '', min_stock: '', ...r, qty: String(r.qty), _row: i + 2,
    expiry_date: r.expiry_date instanceof Date ? r.expiry_date.toISOString().slice(0, 10) : '' })), []);
  assert.deepEqual(plan.flatMap((p) => p.errs), []);
  assert.equal(plan[5].plan, '6행의 새 제품에 추가 · 4 pkg = 0.4 box (1 box = 10 pkg)');
});

test('엑셀 오류 문구가 고칠 곳을 알려 줌, 자동 코드(Cat# 없음) 판별', async () => {
  const { isAutoCat } = await import('../js/ui.js');
  assert.deepEqual(['NC-AB12CD34', 'nc-1', 'TF-200', '', null].map(isAutoCat), [true, true, false, false, false]);
  const row = { category: '없는분류', subcategory: '', name: 'X', company: 'Y', cat_no: '', unit: 'ea', qty: '1', location: '', lot_no: '', expiry_date: 'INVALID:13월', status: '', min_stock: '', _row: 2 };
  const msg = planImport([row], [])[0].errs.join(' | ');
  assert.match(msg, /"없는분류"를 새로 쓰려면 관리 > 분류에서 먼저 추가/);
  assert.match(msg, /모르면 비워 두기/);
  assert.match(msg, /"상위 > 하위"로 적으면 자동 생성/);
  const sub = planImport([{ ...row, category: '시료', subcategory: '없는세부', location: '선반', expiry_date: '' }], [])[0].errs.join();
  assert.match(sub, /비워 두거나, 관리 > 분류에서 먼저 추가/);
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
  assert.match(res[1].errs.join(), /등록된 기본 단위 "box", 이 행 "pkg"/);
  assert.match(res[2].errs.join(), /개수 필요/);
  assert.match(res[3].errs.join(), /행마다 다름 \(5행 case > 12 ea, 6행 case > 10 ea\)/);
  assert.equal(res[4].errs.length, 1);
});

test('엑셀 미리보기: 같은 제품의 단위가 섞이면 묶어서 알려 주고, "단위 맞추기"로 그 자리에서 고침', async () => {
  const { checkImport, applyUnitFix } = await import('../js/pages/excel.js');
  const products = [{ company: 'K', name: 'Kit', cat_no: 'K1', unit: 'box' }, { company: 'S', name: 'Small', cat_no: 'S1', unit: 'pkg' }];
  const row = (o) => ({ category: '소모품', subcategory: '', name: 'Kit', company: 'K', cat_no: 'K1', qty: '1', location: '선반', lot_no: '', expiry_date: '', status: '', min_stock: '', ...o });
  const rows = [
    row({ cat_no: 'N1', name: 'New', unit: 'pkg', qty: '20' }),        // 2행: 새 제품, 한 사람은 pkg
    row({ cat_no: 'N1', name: 'New', unit: 'box', qty: '3' }),         // 3행: 다른 사람은 box
    row({ cat_no: 'N1', name: 'New', unit: 'BOX > 10 pkg', qty: '4' }),// 4행: 개수를 적은 행 (입력칸에 미리 채움)
    row({ unit: 'pkg', qty: '7' }),                                    // 5행: 등록된 제품(box)인데 pkg
    row({ unit: 'box', qty: '2' }),                                    // 6행: 정상
    row({ cat_no: 'S1', name: 'Small', company: 'S', unit: 'box', qty: '3' }),            // 7행: 등록 단위(pkg)보다 큰 포장
    row({ cat_no: 'S1', name: 'Small', company: 'S', unit: 'box > 5 bag', qty: '3' }),    // 8행: 큰 포장의 하위 단위 → 환산 불가
    row({ cat_no: 'O1', name: 'Other', unit: 'ea' }),                  // 9행: 무관
  ].map((r, i) => ({ ...r, _row: i + 2 }));
  const { checked, conflicts } = checkImport(rows, products);
  assert.equal(conflicts.length, 3);
  const [cNew, cKit, cSmall] = conflicts;
  // 새 제품: 위에 적힌 행이 우연히 기준이 되지 않도록 그 제품의 행 모두 오류, 상대 행 번호를 알려 줌
  assert.deepEqual([cNew.registered, cNew.base, cNew.units, cNew.rows.map((x) => x.row)], [false, null, ['pkg', 'box'], [2, 3, 4]]);
  for (const i of [0, 1, 2]) assert.match(checked[i].errs.join(), /단위가 행마다 다름 \(pkg 2행, box 3·4행\)/);
  assert.deepEqual(cNew.hints, [{ base: 'BOX', unit: 'pkg', n: 10 }]);
  // 등록된 제품: 등록된 단위가 기준 → 다르게 적은 행만 오류
  assert.deepEqual([cKit.registered, cKit.base, cKit.rows.map((x) => x.row)], [true, 'box', [5]]);
  assert.match(checked[3].errs.join(), /등록된 기본 단위 "box", 이 행 "pkg"/);
  assert.equal(checked[4].errs.length, 0);
  assert.deepEqual(cSmall.rows.map((x) => x.row), [7, 8]);
  assert.equal(checked[7].errs.length, 0);

  // 맞추기: 새 제품은 box 를 기본으로 1 box = 10 pkg, 등록된 Kit 도 1 box = 10 pkg, Small 은 1 box = 12 pkg (box 가 더 큼 → 수량 환산)
  let fixed = applyUnitFix(rows, cNew, { base: 'box', rel: { pkg: { n: 10 } } });
  fixed = applyUnitFix(fixed, cKit, { base: 'box', rel: { pkg: { n: 10 } } });
  fixed = applyUnitFix(fixed, cSmall, { base: 'pkg', rel: { box: { n: 12, big: true } } });
  assert.deepEqual(fixed.map((r) => [r.unit, r.qty]), [['box > 10 pkg', '20'], ['box', '3'], ['BOX > 10 pkg', '4'], ['box > 10 pkg', '7'], ['box', '2'], ['pkg', '36'], ['box > 5 bag', '3'], ['ea', '1']]);
  assert.deepEqual(fixed[0]._orig, { unit: 'pkg', qty: '20' });
  assert.deepEqual(fixed[5]._orig, { unit: 'box', qty: '3' });
  assert.equal(rows[0].unit, 'pkg');   // 원본 행은 그대로
  const after = checkImport(fixed, products);
  assert.deepEqual(after.conflicts.map((c) => c.rows.map((x) => x.row)), [[8]]);   // 환산할 수 없는 행만 남음
  assert.equal(after.checked[0].plan, '새 제품 · 20 pkg = 2 box (1 box = 10 pkg)');
  assert.equal(after.checked[1].plan, '2행의 새 제품에 추가');
  assert.equal(after.checked[3].plan, '기존 제품에 추가 · 7 pkg = 0.7 box (1 box = 10 pkg)');
  assert.equal(after.checked[5].plan, '기존 제품에 추가');
  assert.equal(after.checked.filter((c) => c.errs.length).length, 1);
});

test('오류 행 엑셀: 사유와 함께 받아 고친 뒤 그대로 다시 올릴 수 있는 형식 (맑은 고딕, 원래 적은 값)', async () => {
  const { downloadErrorRows, headerKey } = await import('../js/pages/excel.js');
  const r = { category: '소모품', subcategory: '', name: 'New', company: 'K', cat_no: '00123', unit: 'box > 10 pkg', qty: '20', lot_no: '0045', expiry_date: 'INVALID:2026-13', status: '', location: '선반',
    spec: '', cas_no: '', hazard: '', description: '', min_stock: '', note: '', gtin: '', _row: 7, _orig: { unit: 'pkg', qty: '20' } };
  await downloadErrorRows([{ r, message: '유효기간 형식(YYYY-MM-DD)' }]);
  const wb = await open('일괄등록_오류행');
  const ws = wb.worksheets[0];
  const head = ws.getRow(1).values.slice(1);
  assert.deepEqual(head.slice(0, 2), ['원본 행', '오류 사유']);
  assert.ok(head.filter((h) => headerKey(h)).length >= 15, '양식과 같은 제목이라 그대로 다시 읽힘');
  assert.equal(headerKey('원본 행'), null); assert.equal(headerKey('오류 사유'), null);
  const cell = (key) => ws.getRow(2).getCell(head.findIndex((h) => headerKey(h) === key) + 1).value;
  assert.deepEqual([ws.getCell('A2').value, ws.getCell('B2').value], [7, '유효기간 형식(YYYY-MM-DD)']);
  assert.deepEqual([cell('unit'), cell('qty'), cell('cat_no'), cell('lot_no'), cell('expiry_date')], ['pkg', 20, '00123', '0045', '2026-13']);
  assert.deepEqual(fonts(wb), ['맑은 고딕']);
});

test('엑셀 미리보기: 다른 제품에 합쳐진 제품의 회사 + Cat# 로 적으면 남긴 제품에 추가, 이름으로 찾을 때는 합쳐진 제품 제외', async () => {
  const { planImport } = await import('../js/pages/excel.js');
  const products = [
    { id: 1, company: 'Qiagen', name: 'Kit X', cat_no: 'K-1', unit: 'box', merged_into: null },
    { id: 2, company: 'qiagen', name: 'kit x', cat_no: 'NC-AAAA1111', unit: 'pkg', merged_into: 1 },
  ];
  const row = (o) => ({ category: '시약', subcategory: '', name: 'Kit X', company: 'Qiagen', cat_no: '', unit: 'box', qty: '1', location: '선반', lot_no: '', expiry_date: '', status: '', min_stock: '', ...o });
  const res = planImport([
    row({ company: 'qiagen', cat_no: 'NC-AAAA1111' }),   // 예전(합쳐진) 제품의 Cat# → 남긴 제품, 단위도 남긴 제품 기준
    row({}),                                             // Cat# 비움: 합쳐진 제품은 세지 않으므로 1개 → 모호하지 않음
    row({ company: 'qiagen', cat_no: 'NC-AAAA1111', unit: 'pkg' }),   // 예전 단위로 적으면 남긴 제품 단위와 달라 오류
  ].map((r, i) => ({ ...r, _row: i + 2 })), products);
  assert.equal(res[0].plan, '기존 제품에 추가 (합쳐진 제품 → Qiagen · Cat# K-1)');
  assert.equal(res[1].plan, '기존 제품에 추가 (Cat# K-1)');
  assert.match(res[2].errs.join(), /등록된 기본 단위 "box", 이 행 "pkg"/);
});

// ---------- 장비 엑셀 ----------
test('장비 엑셀: 양식(장비명만 필수, 드롭다운, 맑은 고딕) · 읽기(제목 별칭, 날짜) · 미리보기 검사 · 오류 행 · 목록 · 라벨용 코드', async () => {
  const x = await import('../js/equipment-excel.js');
  const eq = await import('../js/equipment.js');
  assert.ok(eq.equipmentReady(), '테스트 DB 는 장비 기능이 있는 버전');
  // 화면의 상태 목록 = DB 의 목록
  assert.deepEqual(eq.EQ_STATUSES, (await t.db.query(`select public._equipment_statuses() as s`)).rows[0].s);

  await x.downloadEquipmentTemplate();
  const tpl = await open('장비_일괄등록_양식');
  assert.deepEqual(fonts(tpl), ['맑은 고딕']);
  assert.deepEqual(tpl.worksheets.map((w) => w.name), ['장비목록', '보관위치', '작성방법']);
  const ws = tpl.getWorksheet('장비목록');
  const head = ws.getRow(1).values.slice(1);
  assert.equal(head[0], '장비명 (필수)');
  assert.deepEqual(head.map(x.eqHeaderKey), x.EQ_COLUMNS.map(([, k]) => k), '양식의 제목은 모두 그대로 읽힘');
  assert.ok(!head.some((h) => /수량|Lot|유효기간|단위/.test(h)), '시약 양식의 열이 없음');
  const statusCol = head.indexOf('상태') + 1;
  assert.equal(ws.getCell(50, statusCol).dataValidation.formulae[0], '"정상,점검 필요,고장"');
  assert.equal(ws.getColumn(head.indexOf('코드') + 1).numFmt, '@', '코드는 글자로 (앞의 0 이 사라지지 않게)');

  // 읽기: 제목 별칭, 엑셀 날짜 숫자, 빈 줄 건너뜀
  const rows = x.readEquipmentRows([
    ['장비 자산 대장'], [],
    ['품명', '관리번호', '모델명', 'S/N', '위치', '구입일', '비고', '모르는 열'],
    ['원심분리기', 'AS-001', '5424R', 'SN1', '상온 선반', 45000, '메모', 'x'],
    ['', '', '', '', '', '', '', ''],
    ['피펫', '', 'P200', '', '없는 방 > 선반', '2025.3.2', '', ''],
    ['저울', '', '', '', '', '어제', '', ''],
  ]);
  assert.equal(rows.length, 3);
  assert.deepEqual([rows[0].name, rows[0].code, rows[0].model, rows[0].serial_no, rows[0].location, rows[0].acquired_on, rows[0].note, rows[0]._row],
    ['원심분리기', 'AS-001', '5424R', 'SN1', '상온 선반', '2023-03-15', '메모', 4]);
  assert.equal(rows[1].acquired_on, '2025-03-02'); assert.equal(rows[1]._row, 6);
  assert.equal(rows[2].acquired_on, 'INVALID:어제');
  assert.throws(() => x.readEquipmentRows([['분류', '제품명', '회사']]), /장비 양식/);

  // 미리보기 검사
  const chk = x.checkEquipmentRows([
    { _row: 2, name: '원심분리기', code: 'AS-001', location: '상온 선반', status: '', acquired_on: '', gtin: '' },
    { _row: 3, name: '', code: 'AS-002', location: '', status: '', acquired_on: '', gtin: '' },
    { _row: 4, name: '중복', code: 'as-001', location: '', status: '', acquired_on: '', gtin: '' },
    { _row: 5, name: '이미 있음', code: 'eq-0001', location: '', status: '', acquired_on: '', gtin: '' },
    { _row: 6, name: '바코드', code: '8801234567893', location: '', status: '', acquired_on: '', gtin: '' },
    { _row: 7, name: 'Cat', code: 'mm1', location: '', status: '', acquired_on: '', gtin: '' },
    { _row: 8, name: '상태', code: '', location: '', status: '폐기', acquired_on: 'INVALID:어제', gtin: '123' },
    { _row: 9, name: '새 위치', code: '', location: '없는 방>선반', place_note: '', status: '고장', acquired_on: '', gtin: '' },
    { _row: 10, name: '자동', code: '', location: '냉동고 >  1칸', status: '', acquired_on: '', gtin: '' },
  ], { existing: [{ code: 'EQ-0001', name: '냉동고' }], products: [{ cat_no: 'MM1', name: '마스터믹스' }], locations: ['냉동고 > 1칸', '상온 선반'] });
  const err = (i) => chk[i].errs.join(' / ');
  assert.equal(err(0), ''); assert.equal(chk[0].plan, '코드 AS-001'); assert.equal(chk[0].warn, '');
  assert.match(err(1), /장비명이 비어/);
  assert.match(err(2), /2행과 코드가 같습니다/);
  assert.match(err(3), /이미 등록된 장비 "냉동고"/);
  assert.match(err(4), /제품 바코드\(GTIN\) 형식/);
  assert.match(err(5), /제품 "마스터믹스"의 Cat#/);
  assert.match(err(6), /상태 "폐기"/); assert.match(err(6), /도입일 "어제"/); assert.match(err(6), /GTIN 자릿수/);
  assert.equal(err(7), ''); assert.match(chk[7].warn, /없는 보관위치/);
  assert.equal(err(8), ''); assert.equal(chk[8].plan, '코드 자동 (다음 번호)'); assert.equal(chk[8].warn, '', '띄어쓰기가 달라도 같은 위치로 봄');

  // 오류 행 파일: 그대로 다시 올릴 수 있는 형식
  await x.downloadEquipmentErrors([{ r: { _row: 8, name: '상태', code: '', status: '폐기', acquired_on: 'INVALID:어제' }, message: err(6) }]);
  const ew = (await open('장비_일괄등록_오류행')).worksheets[0];
  const eh = ew.getRow(1).values.slice(1);
  assert.deepEqual(eh.slice(0, 3), ['원본 행', '오류 사유', '장비명 (필수)']);
  const back = x.readEquipmentRows([eh, ew.getRow(2).values.slice(1).map((v) => v ?? '')]);
  assert.deepEqual([back[0].name, back[0].status, back[0].acquired_on], ['상태', '폐기', 'INVALID:어제'], '앞의 두 열은 무시되고 원래 적은 값이 그대로');

  // 목록 · 라벨용 코드 내려받기
  const a = await t.rpc('save_equipment', { p: { name: '피펫 P200', model: 'P200', maker: 'Gilson', location_id: shelf } });
  await t.rpc('save_equipment', { p: { name: '피펫 P200', model: 'P200', maker: 'Gilson' } });
  const c = await t.rpc('save_equipment', { p: { name: '볼텍스', code: 'VX-1' } });
  await t.rpc('equipment_action', { p_id: a, p_action: 'out', p: { to: '2층', due: isoDate(-1) } });
  await t.rpc('equipment_action', { p_id: c, p_action: 'dispose', p: {} });
  await x.exportEquipment();
  const lw = await open('장비목록_');
  assert.deepEqual(fonts(lw), ['맑은 고딕']);
  assert.deepEqual(lw.worksheets.map((w) => w.name), ['장비', '장비 모델별', '장비 실사', '장비 이력']);
  const rowsOf = (w) => { const h = w.getRow(3).values; return w.getRows(4, w.rowCount - 3).map((r) => Object.fromEntries(h.map((k, i) => [k, r.getCell(i).value]).filter(([k]) => k))); };
  const list = rowsOf(lw.getWorksheet('장비'));
  assert.equal(list.length, 3);
  const outRow = list.find((r) => r.소재 === '반출 중');
  assert.deepEqual([outRow.코드, outRow.보관위치, outRow['반출처 · 수리처']], ['EQ-0001', '상온 선반', '2층']);
  assert.deepEqual(rowsOf(lw.getWorksheet('장비 모델별')).map((r) => [r.모델, r.제조사, r.장비명, r.대수, r['반출·수리 중']]), [['P200', 'Gilson', '피펫 P200', 2, 1]], '폐기한 장비는 대수에서 빠짐');
  assert.ok(rowsOf(lw.getWorksheet('장비 이력')).some((r) => r.구분 === '반출' && r.이후 === '2층'));
  await x.exportLabelCodes();
  const lab = (await open('장비_라벨용_코드_')).worksheets[0];
  assert.deepEqual(lab.getRow(1).values.slice(1), ['코드', '장비명', '모델', '보관위치'], '제목 한 줄 + 자료만 (라벨 앱에서 불러오기 쉽게)');
  assert.deepEqual(lab.getColumn(1).values.slice(2), ['EQ-0001', 'EQ-0002'], '폐기한 장비의 라벨은 만들지 않음');

  // 목록 화면의 판단: 검색 · 필터 · 묶음 · 대수
  const all = await t.rpc('list_equipment');
  assert.deepEqual(eq.equipmentCounts(all), { total: 2, out: 1, repair: 0, overdue: 1, check: 0, noLoc: 1, broken: 0 });
  assert.equal(eq.filterEquipment(all, {}).length, 2, '폐기는 기본으로 숨김');
  assert.equal(eq.filterEquipment(all, { disposed: true }).length, 3);
  assert.equal(eq.filterEquipment(all, { status: '폐기' }).length, 1);
  assert.deepEqual(eq.filterEquipment(all, { where: 'overdue' }).map((e) => e.code), ['EQ-0001']);
  assert.deepEqual(eq.filterEquipment(all, { loc: 'none' }).map((e) => e.code), ['EQ-0002']);
  assert.deepEqual(eq.filterEquipment(all, { loc: new Set([shelf]) }).map((e) => e.code), ['EQ-0001']);
  assert.deepEqual(eq.filterEquipment(all, { q: 'gilson eq-0002' }).map((e) => e.code), ['EQ-0002'], '띄어 쓴 검색어는 모두 들어 있어야 함');
  assert.deepEqual(eq.groupEquipment(eq.filterEquipment(all, {}), 'model').map((g) => [g.label, g.sub, g.items.length]), [['P200', 'Gilson · 피펫 P200', 2]]);
  // 모델별: 모델 + 제조사로 묶음. 장비명에 내부 구분을 붙여도("원심분리기 (A12)") 한 묶음
  const mk = (name, model = '', maker = '') => ({ name, model, maker, status: '정상', whereabouts: '제자리' });
  const g = eq.groupEquipment([mk('원심분리기 (A12)', '5424R', 'Eppendorf'), mk('원심분리기 (B03)', '5424r', 'eppendorf '), mk('소형 원심기', '5424R', 'Eppendorf'),
    mk('원심분리기 (A13)', '5810R', 'Eppendorf'), mk('원심분리기', '5424R', ''),
    mk('볼텍스 (1)'), mk('볼텍스 [2호]'), mk('볼텍스 #3'), mk('볼텍스'), mk('저울')], 'model');
  assert.deepEqual(g.map((x) => [x.label, x.items.length, x.sub]), [
    ['볼텍스', 4, '모델 미입력 · 볼텍스 (1), 볼텍스 [2호], 볼텍스 #3 외 1'],
    ['5424R', 3, 'Eppendorf · 원심분리기 (A12), 원심분리기 (B03), 소형 원심기'],
    ['5424R', 1, '원심분리기'],        // 제조사를 비운 것은 따로 (제조사까지 같아야 한 묶음)
    ['5810R', 1, 'Eppendorf · 원심분리기 (A13)'],
    ['저울', 1, '모델 미입력'],
  ]);
  assert.deepEqual(['원심분리기 (A12)', '원심분리기(A12) [2호]', '장비 #A-3', '(A12)', 'PCR', ' 피펫 （3） ', '#3'].map(eq.baseName), ['원심분리기', '원심분리기', '장비', '(A12)', 'PCR', '피펫', '#3']);
  assert.deepEqual(eq.groupEquipment(eq.filterEquipment(all, {}), 'location').map((g) => g.label), ['상온 선반', '위치 미지정']);
  assert.deepEqual([...eq.equipmentByLocation(all)], [[shelf, 1]]);
  // 끌어다 놓아 이동: 못 옮기는 장비는 이유를 알려 줌 (DB 와 같은 조건)
  const by = (code) => all.find((e) => e.code === code);
  assert.equal(eq.moveBlocked(by('EQ-0002')), '');
  assert.match(eq.moveBlocked(by('EQ-0001')), /반출 중인 장비입니다. 먼저 반입/);
  assert.match(eq.moveBlocked(by('VX-1')), /폐기된 장비/);
  assert.match(eq.moveBlocked({ status: '정상', whereabouts: '수리 의뢰 중' }), /먼저 수리 완료/);
  assert.match(eq.moveBlocked({ status: '정상', whereabouts: '제자리', linked_location_id: 3 }), /보관위치와 연동/);
  const acts = (code, admin) => eq.availableActions(all.find((e) => e.code === code), admin).map(([k]) => k);
  assert.deepEqual(acts('EQ-0001', false), ['in'], '반출 중에는 반입만');
  assert.deepEqual(acts('EQ-0002', false), ['move', 'out', 'repair_out', 'status']);
  assert.deepEqual(acts('EQ-0002', true), ['move', 'out', 'repair_out', 'status', 'edit', 'dispose']);
  assert.deepEqual(acts('VX-1', true), ['restore', 'edit']); assert.deepEqual(acts('VX-1', false), []);
});

test('장비 실사 화면의 판단: 대상 장비, 찍은 코드 분류, 보낼 내용, 못 찾은 장비 표시와 필터', async () => {
  const c = await import('../js/equipment-count.js');
  const eq = await import('../js/equipment.js');
  await refreshBootstrap();
  const room = await t.loc('장비실'); const bench = await t.loc('장비실 > 벤치');
  await refreshBootstrap();
  const mk = (p) => t.rpc('save_equipment', { p }).then(Number);
  const a = await mk({ name: '실사 A', code: 'CT-A', location_id: bench });
  const b = await mk({ name: '실사 B', code: 'CT-B', location_id: room });
  const out = await mk({ name: '실사 반출', code: 'CT-OUT', location_id: room });
  const far = await mk({ name: '실사 다른 곳', code: 'CT-FAR', location_id: shelf });
  const none = await mk({ name: '실사 미지정', code: 'CT-NONE' });
  const gone = await mk({ name: '실사 폐기', code: 'CT-GONE', location_id: room });
  await t.rpc('equipment_action', { p_id: out, p_action: 'out', p: { to: '2층' } });
  await t.rpc('equipment_action', { p_id: gone, p_action: 'dispose', p: {} });
  let list = await t.rpc('list_equipment');

  // 대상: 고른 위치와 하위 위치의 장비 (폐기 제외). 'none' 은 위치 미지정 장비
  const expected = c.countTargets(list, room);
  assert.deepEqual(expected.map((e) => e.code).sort(), ['CT-A', 'CT-B', 'CT-OUT']);
  assert.ok(c.countTargets(list, 'none').some((e) => e.code === 'CT-NONE'));
  assert.ok(!c.countTargets(list, 'none').some((e) => e.location_id));
  const ids = new Set(expected.map((e) => e.id));
  // 찍은 코드: 대소문자 · 앞뒤 빈칸 무시
  assert.equal(c.classifyScan(' ct-a ', list, ids).kind, 'expected');
  assert.equal(c.classifyScan('CT-FAR', list, ids).kind, 'extra');
  assert.equal(c.classifyScan('CT-GONE', list, ids).kind, 'disposed');
  assert.equal(c.classifyScan('NOPE-1', list, ids).kind, 'unknown');
  assert.equal(c.classifyScan('', list, ids).kind, 'unknown');

  // 보낼 내용: 표시한 것만 items, 표시하지 않은 것은 따로 돌려줌. 못 찾음의 메모만 보냄. 미등록 라벨은 메모로
  const d = { target: room, token: 'tk', note: ' 분기 ', unknown: ['X-9'], marks: { [a]: { r: 'found', note: '무시' }, [b]: { r: 'missing', note: ' 없음 ' } }, extras: { [far]: { move: true } } };
  const { payload, unmarked } = c.countPayload(d, expected);
  assert.deepEqual(unmarked.map((e) => e.code), ['CT-OUT']);
  assert.deepEqual(payload.items.map((i) => [i.equipment_id, i.result, i.note]).sort(), [[a, 'found', ''], [b, 'missing', '없음']].sort());
  assert.deepEqual(payload.extras, [{ equipment_id: far, move: true }]);
  assert.equal(payload.note, '분기 · 등록되지 않은 라벨: X-9'); assert.equal(payload.location_id, room); assert.equal(payload.token, 'tk');
  assert.equal(c.countPayload({ ...d, target: 'none' }, []).payload.location_id, null);
  assert.deepEqual(c.countSummary(d, expected), { found: 1, missing: 1, away: 0, left: 1, extra: 1, total: 3 });

  // 실제로 보내면: 못 찾은 장비에 표시가 붙고, 목록에서 걸러 볼 수 있고, "소재 확인됨" 동작이 생김
  d.marks[out] = { r: 'away' };
  await t.rpc('submit_equipment_count', { p: c.countPayload(d, expected).payload });
  list = await t.rpc('list_equipment');
  assert.deepEqual(eq.filterEquipment(list, { where: 'check' }).map((e) => e.code), ['CT-B']);
  assert.equal(eq.equipmentCounts(list).check, 1);
  assert.match(eq.eqCheckBadge(list.find((e) => e.code === 'CT-B')), /소재 확인 필요/); assert.match(eq.eqCheckBadge(list.find((e) => e.code === 'CT-B')), /없음/);
  assert.equal(eq.eqCheckBadge(list.find((e) => e.code === 'CT-A')), '');
  assert.equal(eq.availableActions(list.find((e) => e.code === 'CT-B'), false)[0][0], 'found');
  assert.equal(list.find((e) => e.code === 'CT-FAR').location_path, '장비실', '다른 위치에서 발견한 장비는 이 위치로 옮겨짐');
  // 장비 목록 엑셀에 실사 기록 시트와 소재 확인 열
  const x = await import('../js/equipment-excel.js');
  assert.equal(x.equipmentRows(list).find((r) => r.코드 === 'CT-B')['소재 확인'], '필요 (없음)');
  const sheets = x.equipmentSheets(list, [], await t.rpc('list_equipment_counts'));
  const cs = sheets.find((sh) => sh.name === '장비 실사');
  assert.deepEqual([cs.rows[0].위치, cs.rows[0].확인, cs.rows[0]['못 찾음'], cs.rows[0]['반출·수리 중'], cs.rows[0]['다른 위치에서']], ['장비실', 1, 1, 1, 1]);
});

test('장비 코드 칸: 입력하는 동안 겹침 · 바코드 형식 · 제품 Cat# 를 알려 줌 (DB 와 같은 규칙), 자기 자신의 코드는 문제 아님', async () => {
  const { codeProblem } = await import('../js/equipment.js');
  const known = { equipment: [{ id: 1, code: 'UGC-0012', name: '원심분리기', location_path: '실험실' }, { id: 2, code: 'UGC-0013', name: '볼텍스', location_path: '' }],
    products: [{ cat_no: 'MM1', name: '마스터믹스' }, { cat_no: '', name: 'Cat 없음' }] };
  assert.equal(codeProblem('', known), '');
  assert.equal(codeProblem('UGC-0014', known), '');
  assert.match(codeProblem(' ugc-0012 ', known), /이미 장비 "원심분리기" \(실험실\)에 지정된 코드/);
  assert.match(codeProblem('UGC-0013', known), /이미 장비 "볼텍스"에 지정된 코드/);
  assert.equal(codeProblem('UGC-0012', { ...known, selfId: 1 }), '', '수정 중인 장비 자신의 코드');
  assert.match(codeProblem('UGC-0013', { ...known, selfId: 1 }), /볼텍스/);
  assert.match(codeProblem('mm1', known), /제품 "마스터믹스"의 Cat#/);
  for (const c of ['12345678', '8801234567893', '(01)08801234567893']) assert.match(codeProblem(c, known), /바코드\(GTIN\) 형식/, c);
  assert.equal(codeProblem('1234567', known), '');
  assert.match(codeProblem('A'.repeat(65), known), /64자/);
  // DB 도 같은 판단을 함
  for (const c of ['UGC-0014', '12345678', 'mm1']) {
    const dbOk = await t.rpc('save_equipment', { p: { name: '코드 검사', code: c } }).then(() => true, () => false);
    assert.equal(dbOk, codeProblem(c, { equipment: await t.rpc('list_equipment').then((l) => l.filter((e) => e.name !== '코드 검사')), products: await t.rpc('list_products') }) === '', c);
  }
});

test('장비 신규 엑셀 미리보기: 같은 모델 + 같은 시리얼은 오류 (이미 등록된 것, 같은 파일 안), 시리얼이 없거나 모델이 다르면 통과', async () => {
  const x = await import('../js/equipment-excel.js');
  const row = (n, model, serial_no) => ({ _row: n, name: '피펫', code: '', model, serial_no, location: '', place_note: '자리', status: '', acquired_on: '', gtin: '' });
  const chk = x.checkEquipmentRows([row(2, 'P200', 'SN-1'), row(3, 'p200', ' sn-2'), row(4, 'P200', 'SN-2'), row(5, 'P20', 'SN-1'), row(6, 'P200', ''), row(7, 'P200', '')],
    { existing: [{ code: 'EQ-0001', name: '피펫 (A1)', model: 'P200', serial_no: 'sn-1' }, { code: 'EQ-0002', name: '시리얼 없음', model: 'P200', serial_no: '' }] });
  assert.match(chk[0].errs.join(), /시리얼 "SN-1"이\(가\) 같은 모델의 장비 "피펫 \(A1\)" \(EQ-0001\)에 이미 등록/);
  assert.deepEqual(chk[1].errs, []);
  assert.match(chk[2].errs.join(), /3행과 모델 · 시리얼이 같습니다/);
  assert.deepEqual([chk[3].errs, chk[4].errs, chk[5].errs], [[], [], []]);
});

test('장비 일괄 수정의 판단: 칸에서 고친 것 중 실제로 달라진 항목만 보내고, 골라서 바꾸기는 같은 값을 모든 장비에', async () => {
  const eq = await import('../js/equipment.js');
  const byId = new Map([[1, { id: 1, name: 'A', model: 'M1', maker: '', serial_no: 'S1', owner: '김', place_note: '' }], [2, { id: 2, name: 'B', model: '', maker: 'X', serial_no: '', owner: '', place_note: '창가' }]]);
  const edits = new Map([[1, { owner: ' 이 ', model: 'M1 ', name: 'A' }], [2, { place_note: '', maker: 'X', code: '무시' }], [3, { owner: '없는 장비' }]]);
  assert.deepEqual(eq.bulkEditRows(edits, byId), [{ id: 1, owner: '이' }, { id: 2, place_note: '' }], '앞뒤 빈칸만 다른 것 · 원래 값과 같은 것 · 고칠 수 없는 항목은 빠짐');
  assert.deepEqual(eq.bulkEditRows(new Map([[1, { owner: '김' }]]), byId), []);
  assert.deepEqual(eq.bulkSetRows(new Set([1, 2]), 'owner', ' 박 '), [{ id: 1, owner: '박' }, { id: 2, owner: '박' }]);
  assert.deepEqual(eq.bulkSetRows([1], 'owner', ''), [{ id: 1, owner: '' }], '빈 값은 지움');
  assert.deepEqual(eq.bulkSetRows([1, 2], 'location', { location_id: '7', place_note: ' 2단 ' }), [{ id: 1, location_id: 7, place_note: '2단' }, { id: 2, location_id: 7, place_note: '2단' }]);
  assert.deepEqual(eq.bulkSetRows([1], 'location', { location_id: '', place_note: '' }), [{ id: 1, location_id: null, place_note: '' }], '위치 미지정');
  assert.deepEqual(eq.bulkSetRows([1], 'status', '고장'), [{ id: 1, status: '고장' }]);
  assert.equal(eq.bulkResultText({ rows: 5, changed: 3, errors: [{}] }), '3대를 바꿨습니다. 1대는 이미 같은 값이라 그대로입니다. 1대는 바꾸지 못했습니다.');
  assert.equal(eq.bulkResultText({ rows: 2, changed: 2, errors: [] }), '2대를 바꿨습니다.');
  // 골라서 바꿀 수 있는 항목: 담당자 · 모델 · 제조사는 관리자만, 위치 · 상태는 누구나
  assert.deepEqual(eq.BULK_SET.filter(([, , adminOnly]) => !adminOnly).map(([k]) => k), ['location', 'status']);
  // 실제 DB 에 보내면 그대로 반영됨
  const id = await t.rpc('save_equipment', { p: { name: '일괄 대상', owner: '김' } });
  const res = await t.rpc('update_equipment_bulk', { p_rows: eq.bulkSetRows([id], 'owner', '박') });
  assert.equal(res.changed, 1);
  assert.equal((await t.rpc('list_equipment')).find((e) => e.id === id).owner, '박');
});
