// 실제 PostgreSQL(Supabase)에서 동시 출고/입고를 검증하는 스크립트
//
// ⚠ 테스트용 제품·위치·기록이 DB에 남습니다 (기록은 삭제 불가 설계).
//   운영 DB가 아닌 "테스트용 Supabase 프로젝트"에서 실행하거나, 실제 데이터를 넣기 전에 실행하세요.
//
// 실행 (PowerShell):
//   $env:DATABASE_URL = "postgresql://postgres.[ref]:[DB비밀번호]@[host]:5432/postgres"   # Supabase > Connect > Session pooler
//   npm run test:concurrency -- --yes
//
// 전제: schema.sql 실행 완료, 앱에서 관리자 계정 1개 이상 가입.
import pg from 'pg';
import assert from 'node:assert/strict';

if (!process.env.DATABASE_URL || !process.argv.includes('--yes')) {
  console.log('DATABASE_URL 환경변수와 --yes 옵션이 필요합니다. 파일 상단 설명을 읽어 주세요.');
  process.exit(1);
}
const cfg = { connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function client(uid) {
  const c = new pg.Client(cfg);
  await c.connect();
  await c.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid]);
  await c.query('set role authenticated');
  return c;
}
const call = (c, sql, args = []) => c.query(sql, args).then((r) => r.rows[0]?.r);

const admin = new pg.Client(cfg);
await admin.connect();
const uid = (await admin.query(`select id from public.profiles where role = 'admin' and active order by created_at limit 1`)).rows[0]?.id;
if (!uid) { console.log('활성 관리자 계정이 없습니다. 앱에서 먼저 가입하세요.'); process.exit(1); }

const A = await client(uid);
const tag = '__동시성테스트_' + Date.now();
const loc = Number(await call(A, `select public.save_location(p => $1::jsonb) as r`, [JSON.stringify({ name: tag })]));
const pid = Number(await call(A, `select public.save_product(p => $1::jsonb) as r`,
  [JSON.stringify({ category: '기타', name: tag, company: '__TEST__', cat_no: tag, unit: 'ea' })]));
const receive = (c, qty, lot_no = 'T') => call(c, `select public.receive(p => $1::jsonb) as r`,
  [JSON.stringify({ product_id: pid, lot_no, qty, location_id: loc })]);
const qty = async (lot) => Number((await admin.query(`select coalesce(sum(qty),0) q from public.stock where lot_id = $1`, [lot])).rows[0].q);

try {
  // 1) 잠금 대기: A가 출고 중(미커밋)일 때 B의 출고는 기다렸다가 최신 수량으로 판단해야 함
  const lot = Number(await receive(A, 10));
  const B = await client(uid);
  await A.query('begin');
  await A.query(`select public.consume(p_lot => $1, p_location => $2, p_qty => 7)`, [lot, loc]);
  await B.query('begin');
  let bDone = false;
  const bPromise = B.query(`select public.consume(p_lot => $1, p_location => $2, p_qty => 7)`, [lot, loc])
    .then(() => 'ok', (e) => e.message).finally(() => { bDone = true; });
  await sleep(800);
  assert.equal(bDone, false, 'B는 A가 끝날 때까지 대기해야 함');
  await A.query('commit');
  const bResult = await bPromise;
  await B.query('rollback');
  assert.match(bResult, /재고가 부족/, 'B는 최신 수량(3) 기준으로 거부돼야 함: ' + bResult);
  assert.equal(await qty(lot), 3);
  console.log('✔ 1) 동시 출고 잠금 대기 → 두 번째 출고 거부, 남은 수량 3');

  // 2) 20명이 동시에 1개씩 출고: 재고 13이면 정확히 13건만 성공
  await receive(A, 10);
  const clients = await Promise.all(Array.from({ length: 20 }, () => client(uid)));
  const results = await Promise.all(clients.map((c) =>
    c.query(`select public.consume(p_lot => $1, p_location => $2, p_qty => 1)`, [lot, loc]).then(() => 1, () => 0)));
  const success = results.reduce((s, x) => s + x, 0);
  assert.equal(success, 13);
  assert.equal(await qty(lot), 0);
  console.log(`✔ 2) 동시 출고 20건 → 성공 ${success}건, 남은 수량 0 (음수 없음)`);

  // 3) 같은 Lot 동시 입고 10건 → 재고단위 1개, 합계 정확
  const lots = await Promise.all(clients.slice(0, 10).map((c) => receive(c, 2, 'SAME')));
  assert.equal(new Set(lots.map(Number)).size, 1, '같은 Lot 은 하나의 재고단위');
  assert.equal(await qty(Number(lots[0])), 20);
  console.log('✔ 3) 동시 입고 10건 → 재고단위 1개, 합계 20');

  // 4) FEFO 동시 출고 10건 x 2 = 20 → 0, 추가 요청은 거부
  const fefo = await Promise.all(clients.slice(0, 11).map((c) =>
    c.query(`select public.issue_fefo(p_product => $1, p_qty => 2)`, [pid]).then(() => 1, () => 0)));
  assert.equal(fefo.reduce((s, x) => s + x, 0), 10);
  console.log('✔ 4) FEFO 동시 출고 11건 → 10건 성공, 1건 재고 부족으로 거부');

  const ledger = await call(A, `select public.ledger_check() as r`);
  assert.equal(ledger.ok, true, JSON.stringify(ledger.mismatches));
  console.log(`✔ 장부 대조 일치 (${ledger.checked}개 위치)`);

  await Promise.all([...clients, B].map((c) => c.end()));
} finally {
  // 테스트 제품 숨김 + 위치 숨김(기록 보존)
  await A.query(`select public.save_product(p => $1::jsonb)`, [JSON.stringify({ id: pid, category: '기타', name: tag, company: '__TEST__', cat_no: tag, unit: 'ea', active: false })]).catch(() => {});
  await A.query(`select public.delete_location(p_id => $1)`, [loc]).catch(() => {});
  await A.end(); await admin.end();
}
console.log('모든 동시성 테스트 통과');
