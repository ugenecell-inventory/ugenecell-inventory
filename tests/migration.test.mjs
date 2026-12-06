// 구버전 스키마(승인 단계 있던 주문) 위에 현재 schema.sql 을 다시 실행해도 데이터가 유지·변환되는지
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

test('주문 상태 마이그레이션: 승인→요청, 주문완료→주문중, 반려→취소', async (t) => {
  let oldSchema;
  try { oldSchema = execSync('git show 258030d:supabase/schema.sql', { cwd: new URL('..', import.meta.url), encoding: 'utf8' }); }
  catch { t.skip('git 기록 없음'); return; }
  const newSchema = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
  const prelude = fs.readFileSync(new URL('../js/backend.js', import.meta.url), 'utf8').match(/const DEMO_PRELUDE = `([\s\S]*?)`;/)[1];
  const db = await PGlite.create();
  await db.exec(prelude);
  await db.exec(oldSchema);
  const uid = (await db.query(`insert into auth.users(email, demo_password) values ('a@t','x') returning id`)).rows[0].id;
  await db.query(`update public.profiles set active = true, role = 'admin'`);
  for (const st of ['요청', '승인', '주문완료', '반려', '입고완료', '취소']) {
    await db.query(`insert into public.orders(item_name, company, cat_no, unit, qty, status, requested_by) values ($1,'C','X','ea',2,$1,$2)`, [st, uid]);
  }
  await db.exec(newSchema);
  const rows = (await db.query(`select item_name, status, requested_qty from public.orders order by id`)).rows;
  assert.deepEqual(rows.map((r) => [r.item_name, r.status]), [['요청', '요청'], ['승인', '요청'], ['주문완료', '주문중'], ['반려', '취소'], ['입고완료', '입고완료'], ['취소', '취소']]);
  assert.ok(rows.every((r) => Number(r.requested_qty) === 2));
  await assert.rejects(db.query(`update public.orders set status = '승인' where id = 1`), /check/);
});
