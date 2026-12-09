// 데이터 백엔드: Supabase(운영) 또는 브라우저 내장 PostgreSQL(체험 모드)
// 두 경우 모두 같은 SQL 함수(supabase/schema.sql)를 호출합니다.
import { CONFIG } from './config.js';

const SUPABASE_JS = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0/+esm';
const PGLITE_JS = 'https://cdn.jsdelivr.net/npm/@electric-sql/pglite@0.5.16/dist/index.js';

// 개발용: localhost 에서 주소에 ?demo 를 붙이면 Supabase 대신 체험 모드
const forceDemo = ['localhost', '127.0.0.1'].includes(location.hostname) && new URLSearchParams(location.search).has('demo');
export const isDemo = forceDemo || !CONFIG.SUPABASE_URL || !CONFIG.SUPABASE_ANON_KEY;

function koreanAuthError(msg) {
  const m = String(msg || '');
  if (/Invalid login credentials/i.test(m)) return '아이디 또는 비밀번호가 올바르지 않습니다.';
  if (/Email not confirmed/i.test(m)) return '이메일 인증이 완료되지 않았습니다. 메일함을 확인하세요.';
  if (/already registered/i.test(m)) return '이미 사용 중인 아이디입니다.';
  if (/Password should be at least/i.test(m)) return '비밀번호가 너무 짧습니다. 4자 이상으로 정하세요.';
  return m;
}

// ---------------------------------------------------------------- Supabase
async function createSupabaseBackend() {
  const { createClient } = await import(SUPABASE_JS);
  const sb = createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY);
  return {
    mode: 'supabase',
    async session() {
      const { data } = await sb.auth.getSession();
      return data.session ? { email: data.session.user.email } : null;
    },
    async signIn(email, password) {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw new Error(koreanAuthError(error.message));
    },
    async signUp(email, password, name) {
      const { data, error } = await sb.auth.signUp({
        email, password,
        options: { data: { name }, emailRedirectTo: location.origin + location.pathname },
      });
      if (error) throw new Error(koreanAuthError(error.message));
      return { needsConfirm: !data.session };
    },
    async signOut() { await sb.auth.signOut(); },
    async rpc(name, params = {}) {
      const { data, error } = await sb.rpc(name, params);
      if (error) {
        if (/deadlock|could not serialize|lock timeout/i.test(error.message)) throw new Error('다른 사용자의 작업과 동시에 처리되어 취소되었습니다. 다시 시도하세요.');
        if (/JWT|jwt|not authenticated|permission denied for function/i.test(error.message)) throw new Error('로그인이 만료되었습니다. 새로고침 후 다시 로그인하세요.');
        if (/Failed to fetch|NetworkError/i.test(error.message)) throw new Error('서버에 연결할 수 없습니다. 인터넷 연결을 확인하세요.');
        throw new Error(error.message);
      }
      return data;
    },
  };
}

// ---------------------------------------------------------------- 체험 모드
const DEMO_PRELUDE = `
do $$ begin
  if not exists (select from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
end $$;
create schema if not exists auth;
create table if not exists auth.users (
  id uuid primary key default gen_random_uuid(),
  email text unique not null,
  raw_user_meta_data jsonb not null default '{}',
  demo_password text not null
);
create or replace function auth.uid() returns uuid language sql stable as
  $f$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $f$;
`;

const DEMO_SEED = `
insert into auth.users(email, raw_user_meta_data, demo_password)
  values ('admin@ugenecell.invalid', '{"name":"관리자"}', 'demo1234'),
         ('user@ugenecell.invalid',  '{"name":"연구원1"}', 'demo1234');
update public.profiles set active = true;
update public.profiles set role = 'admin' where email = 'admin@ugenecell.invalid';
insert into public.locations(name, sort_order) values ('냉동고 -20℃', 1), ('냉장고 4℃', 2), ('초저온 -80℃', 3), ('상온 선반', 4), ('시약장', 5);
insert into public.locations(parent_id, name, sort_order) select id, '1칸', 1 from public.locations where name = '냉동고 -20℃';
insert into public.locations(parent_id, name, sort_order) select id, '2칸', 2 from public.locations where name = '냉동고 -20℃';
insert into public.locations(parent_id, name, sort_order) select id, '박스 A', 1 from public.locations where name = '냉장고 4℃';
insert into public.locations(name, sort_order, kind, scope) values ('장비실', 6, '공간', 'equipment');
insert into public.locations(parent_id, name, sort_order, kind, scope) select id, '벤치 1', 1, '', 'equipment' from public.locations where name = '장비실';
insert into public.equipment(code, name, model, maker, serial_no, location_id, place_note, linked_location_id, owner, status, whereabouts, out_to, out_due) values
  ('EQ-0001', '초저온 냉동고', 'TSX400', 'Thermo Fisher', 'TS-10021', (select id from public.locations where name = '초저온 -80℃'), '', (select id from public.locations where name = '초저온 -80℃'), '관리자', '정상', '제자리', '', null),
  ('EQ-0002', '원심분리기', '5424R', 'Eppendorf', '5404XX1001', (select id from public.locations where name = '벤치 1'), '', null, '연구원1', '정상', '제자리', '', null),
  ('EQ-0003', '피펫 P200', 'P200', 'Gilson', 'GL-200-01', (select id from public.locations where name = '상온 선반'), '', null, '연구원1', '정상', '제자리', '', null),
  ('EQ-0004', '피펫 P200', 'P200', 'Gilson', 'GL-200-02', null, '', null, '', '점검 필요', '제자리', '', null),
  ('EQ-0005', '피펫 P200', 'P200', 'Gilson', 'GL-200-03', (select id from public.locations where name = '상온 선반'), '', null, '', '정상', '반출 중', '2층 분석실 김OO', current_date - 3),
  ('EQ-0006', '볼텍스 믹서', 'Vortex-Genie 2', 'Scientific Industries', '', null, '', null, '', '고장', '수리 의뢰 중', '제조사 AS', current_date + 10);
insert into public.equipment_events(equipment_id, type, to_path, detail) select id, '등록', public._equipment_place(location_id, place_note), '체험용 예시' from public.equipment;
`;

const DEMO_SAMPLE_ROWS = [
  { category: '시약', name: 'TaqMan Fast Advanced Master Mix', company: 'Thermo Fisher', cat_no: '4444557', unit: '병', spec: '5 mL', min_stock: 2, qty: 3, lot_no: 'A1234', expiry_date: '', status: '미개봉', location: '냉동고 -20℃ > 1칸' },
  { category: '시약', name: 'QIAamp DNA Mini Kit', company: 'QIAGEN', cat_no: '51304', unit: 'kit', spec: '50 preps', min_stock: 1, qty: 1, lot_no: '172034', expiry_date: '', status: '미개봉', location: '상온 선반' },
  { category: '시약', name: 'Ethanol (absolute)', company: 'Merck', cat_no: '1.00983.2500', unit: '병', spec: '2.5 L', cas_no: '64-17-5', hazard: '인화성', min_stock: 1, qty: 2, lot_no: 'K5521', expiry_date: '', status: '미개봉', location: '시약장' },
  { category: '소모품', name: 'Filter tip 200 µL', company: 'Axygen', cat_no: 'TF-200-R-S', unit: 'rack', spec: '96/rack', min_stock: 10, qty: 8, lot_no: '', expiry_date: '', status: '미개봉', location: '상온 선반' },
  { category: '소모품', name: 'PCR tube 0.2 mL 8-strip', company: 'Bio-Rad', cat_no: 'TLS0801', unit: 'pack', spec: '120 strips', min_stock: 2, qty: 5, lot_no: '', expiry_date: '', status: '미개봉', location: '상온 선반' },
  { category: '소모품', name: 'Nitrile glove M', company: 'Kimberly-Clark', cat_no: '50602', unit: 'box', spec: '100매', min_stock: 5, qty: 4, lot_no: '', expiry_date: '', status: '미개봉', location: '상온 선반' },
  { category: '시료', name: '양성 대조 DNA', company: '자체', cat_no: 'PC-2026-01', unit: 'tube', spec: '100 µL', min_stock: 0, qty: 12, lot_no: '', expiry_date: '', status: '소분', location: '초저온 -80℃' },
];

function isoDate(daysFromToday) {
  const d = new Date(); d.setDate(d.getDate() + daysFromToday);
  return d.toISOString().slice(0, 10);
}

async function createDemoBackend() {
  const { PGlite } = await import(PGLITE_JS);
  const db = await PGlite.create('idb://lab-inventory-demo');
  const ready = await db.query(`select to_regclass('public.products') is not null as ok`);
  const schema = await (await fetch('supabase/schema.sql', { cache: 'no-store' })).text();
  let h = 0; for (let i = 0; i < schema.length; i++) h = (h * 31 + schema.charCodeAt(i)) | 0;
  const VER_KEY = 'lab-inventory-demo-schema';
  if (ready.rows[0].ok && localStorage.getItem(VER_KEY) !== String(h)) {
    await db.exec(schema); // 스키마 갱신 (데이터 유지)
  }
  localStorage.setItem(VER_KEY, String(h));
  if (!ready.rows[0].ok) {
    await db.exec(DEMO_PRELUDE);
    await db.exec(schema);
    await db.exec(DEMO_SEED);
    // 샘플 데이터 (유효기간은 오늘 기준으로 설정해서 경고 예시가 보이게)
    const rows = DEMO_SAMPLE_ROWS.map((r, i) => ({ ...r, expiry_date: i === 0 ? isoDate(20) : i === 1 ? isoDate(-3) : i === 2 ? isoDate(400) : '' }));
    const admin = await db.query(`select id from auth.users where email = 'admin@ugenecell.invalid'`);
    await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [admin.rows[0].id]);
    await db.query(`select public.import_rows($1::jsonb)`, [JSON.stringify(rows)]);
  }

  const KEY = 'lab-inventory-demo-session';
  let uid = localStorage.getItem(KEY) || '';
  let queue = Promise.resolve();
  const serial = (fn) => (queue = queue.then(fn, fn));

  return {
    mode: 'demo',
    async session() {
      if (!uid) return null;
      const r = await db.query(`select email from auth.users where id = $1::uuid`, [uid]);
      if (!r.rows.length) { uid = ''; localStorage.removeItem(KEY); return null; }
      return { email: r.rows[0].email };
    },
    async signIn(email, password) {
      const r = await db.query(`select id from auth.users where lower(email) = lower($1) and demo_password = $2`, [email, password]);
      if (!r.rows.length) throw new Error('아이디 또는 비밀번호가 올바르지 않습니다.');
      uid = r.rows[0].id; localStorage.setItem(KEY, uid);
    },
    async signUp(email, password, name) {
      try {
        const r = await db.query(`insert into auth.users(email, raw_user_meta_data, demo_password) values ($1, $2::jsonb, $3) returning id`,
          [email, JSON.stringify({ name }), password]);
        uid = r.rows[0].id; localStorage.setItem(KEY, uid);
      } catch (e) { throw new Error(/unique/i.test(e.message) ? '이미 사용 중인 아이디입니다.' : e.message); }
      return { needsConfirm: false };
    },
    async signOut() { uid = ''; localStorage.removeItem(KEY); },
    rpc(name, params = {}) {
      return serial(async () => {
        const keys = Object.keys(params).filter((k) => params[k] !== undefined);
        const args = keys.map((k, i) => `${k} => $${i + 1}`).join(', ');
        const vals = keys.map((k) => (params[k] !== null && typeof params[k] === 'object' ? JSON.stringify(params[k]) : params[k]));
        await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid]);
        try {
          const r = await db.query(`select public.${name}(${args}) as r`, vals);
          return r.rows[0]?.r ?? null;
        } catch (e) { throw new Error(e.message); }
      });
    },
    async resetDemo() {
      await db.close();
      await new Promise((res) => { const q = indexedDB.deleteDatabase('/pglite/lab-inventory-demo'); q.onsuccess = q.onerror = q.onblocked = res; });
      localStorage.removeItem(KEY);
    },
  };
}

export async function createBackend() {
  return isDemo ? createDemoBackend() : createSupabaseBackend();
}
