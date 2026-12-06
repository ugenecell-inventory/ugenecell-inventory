// 테스트용: 실제 schema.sql 을 PGlite(PostgreSQL WASM)에 올리고 Supabase와 같은 방식으로 RPC 호출
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';

const root = new URL('../', import.meta.url);
const schema = fs.readFileSync(new URL('supabase/schema.sql', root), 'utf8');
const backendSrc = fs.readFileSync(new URL('js/backend.js', root), 'utf8');
const PRELUDE = backendSrc.match(/const DEMO_PRELUDE = `([\s\S]*?)`;/)[1];

export async function setupDb() {
  const db = await PGlite.create();
  await db.exec(PRELUDE);
  await db.exec(schema);
  await db.exec(schema); // 재실행해도 안전한지 (업데이트 시나리오)
  const mk = async (email, name) => (await db.query(
    `insert into auth.users(email, raw_user_meta_data, demo_password) values ($1, $2::jsonb, 'x') returning id`,
    [email, JSON.stringify({ name })])).rows[0].id;
  const users = { admin: await mk('admin@t', '관리자'), member: await mk('member@t', '연구원') };
  await db.query(`update public.profiles set active = true`);
  await db.query(`update public.profiles set role = 'admin' where id = $1`, [users.admin]);
  users.pending = await mk('pending@t', '대기자');

  let uid = users.admin;
  // Supabase 와 동일하게 authenticated 역할로 호출
  async function rpc(name, params = {}) {
    const keys = Object.keys(params);
    const args = keys.map((k, i) => `${k} => $${i + 1}`).join(', ');
    const vals = keys.map((k) => (params[k] !== null && typeof params[k] === 'object' ? JSON.stringify(params[k]) : params[k]));
    await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid]);
    await db.exec('set role authenticated');
    try {
      return (await db.query(`select public.${name}(${args}) as r`, vals)).rows[0]?.r ?? null;
    } finally { await db.exec('reset role'); }
  }
  const as = (who) => { uid = users[who]; };

  const loc = async (path) => {
    as('admin');
    const parts = path.split('>').map((s) => s.trim());
    let parent = null;
    for (const name of parts) {
      const found = (await rpc('bootstrap')).locations.find((l) => l.name === name && (l.parent_id ?? null) === parent);
      parent = found ? found.id : Number(await rpc('save_location', { p: { name, parent_id: parent } }));
    }
    return parent;
  };
  const product = (p) => rpc('save_product', { p: { category: '시약', unit: '병', min_stock: 0, ...p } }).then(Number);
  const stockOf = async (productId) => (await rpc('list_stock')).filter((s) => s.product_id === productId);
  const qtyAt = async (lotId, locId) => Number((await rpc('list_stock')).find((s) => s.lot_id === Number(lotId) && s.location_id === locId)?.qty ?? 0);
  const total = async (productId) => Number((await rpc('list_products')).find((p) => p.id === productId).total);
  const ledgerOk = async () => { const r = await rpc('ledger_check'); if (!r.ok) console.error(r.mismatches); return r.ok; };

  return { db, rpc, as, users, loc, product, stockOf, qtyAt, total, ledgerOk };
}

export function isoDate(days) {
  const d = new Date(); d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}
