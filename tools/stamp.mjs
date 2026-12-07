// 버전 도장: 사이트 파일이나 schema.sql 의 내용이 바뀌면 버전을 갱신한다 (npm test 앞에 자동 실행, 직접은 npm run stamp)
//   version.json   : 사이트가 지금 올라가 있는 버전 (브라우저가 캐시 없이 읽어, 열려 있는 화면이 옛 버전인지 확인)
//   js/version.js  : 화면이 불러온 코드의 버전 + 이 코드가 기대하는 DB 버전
//   schema.sql     : _schema_version() 의 숫자 (내용이 바뀌면 +1 → 화면에 "schema.sql 다시 실행" 알림)
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const raw = (p) => readFileSync(join(ROOT, p), 'utf8');
const text = (p) => raw(p).replaceAll('\r\n', '\n');   // 줄바꿈 방식(CRLF/LF)에 상관없이 같은 값
const sha = (s) => createHash('sha256').update(s).digest('hex');
const walk = (dir) => readdirSync(join(ROOT, dir), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));

const VERSION_LINE = /(create or replace function public\._schema_version\(\) returns int language sql immutable as \$\$ select )(\d+)( \$\$;)/;

// 주석 줄 · 빈 줄 · 버전 줄은 빼고 계산 (설명만 고친 것으로는 DB 갱신 알림이 뜨지 않게)
export function schemaHash() {
  return sha(text('supabase/schema.sql').split('\n').map((l) => l.trim())
    .filter((l) => l && !l.startsWith('--') && !VERSION_LINE.test(l)).join('\n')).slice(0, 16);
}
export const schemaVersion = () => Number(raw('supabase/schema.sql').match(VERSION_LINE)?.[2] ?? NaN);
const PAGES = ['index.html', 'guide.html', 'admin-guide.html', 'overview.html'];   // 사이트의 HTML 페이지 (새로 만들면 여기에 추가)
export const siteFiles = () => [...PAGES.filter((f) => existsSync(join(ROOT, f))), ...walk('js'), ...walk('css')].filter((f) => f !== 'js/version.js').sort();
export const appHash = () => sha(siteFiles().map((f) => `${f}\n${text(f)}`).join('\n')).slice(0, 10);

const versionJs = (app, schema) => `// tools/stamp.mjs 가 만드는 파일 (직접 고치지 않음)
export const APP_VERSION = '${app}';   // 사이트 파일 내용의 지문
export const SCHEMA_VERSION = ${schema};        // 이 코드가 기대하는 DB 버전 (supabase/schema.sql 의 _schema_version)
`;
const versionJson = (app, schema, hash) => `${JSON.stringify({ app, schema, schemaHash: hash, files: siteFiles().concat('js/version.js') }, null, 1)}\n`;

// 지금 파일들과 기록된 버전이 맞는지 (테스트용). 문제가 없으면 빈 배열
export function check() {
  const out = [];
  const j = existsSync(join(ROOT, 'version.json')) ? JSON.parse(raw('version.json')) : {};
  const v = schemaVersion();
  if (!(v >= 1)) out.push('schema.sql 에서 _schema_version() 줄을 찾지 못했습니다.');
  if (j.schemaHash !== schemaHash()) out.push('schema.sql 이 바뀌었는데 DB 버전을 올리지 않았습니다.');
  if (j.schema !== v) out.push('version.json 의 DB 버전이 schema.sql 과 다릅니다.');
  if (j.app !== appHash()) out.push('사이트 파일이 바뀌었는데 version.json 이 예전 값입니다.');
  if (!existsSync(join(ROOT, 'js/version.js')) || text('js/version.js') !== versionJs(j.app, j.schema)) out.push('js/version.js 가 version.json 과 다릅니다.');
  return out;
}

export function stamp() {
  const prev = existsSync(join(ROOT, 'version.json')) ? JSON.parse(raw('version.json')) : {};
  const hash = schemaHash();
  let v = schemaVersion();
  if (!(v >= 1)) throw new Error('schema.sql 에서 _schema_version() 줄을 찾지 못했습니다.');
  if (prev.schemaHash && prev.schemaHash !== hash) {   // schema.sql 내용이 바뀜 → DB 버전 +1
    v = Math.max(v, prev.schema ?? 0) + 1;
    writeFileSync(join(ROOT, 'supabase/schema.sql'), raw('supabase/schema.sql').replace(VERSION_LINE, `$1${v}$3`));
  }
  const app = appHash();
  const write = (p, body) => { if (!existsSync(join(ROOT, p)) || text(p) !== body) writeFileSync(join(ROOT, p), body); };
  write('js/version.js', versionJs(app, v));
  write('version.json', versionJson(app, v, hash));
  return { app, schema: v, bumped: !!prev.schemaHash && prev.schemaHash !== hash };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const r = stamp();
  console.log(`사이트 ${r.app} · DB 버전 ${r.schema}${r.bumped ? ' (schema.sql 변경 → 올림)' : ''}`);
}
