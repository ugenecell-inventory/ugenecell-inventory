// 아이디·짧은 비밀번호 변환 (js/login-id.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { toLoginEmail, displayId, idRuleError, authPw, passwordRuleError } from '../js/login-id.js';

test('아이디 → 내부 이메일, 예전 이메일 계정은 그대로', () => {
  assert.equal(toLoginEmail(' KimSJ '), 'kimsj@ugenecell.invalid');
  assert.equal(toLoginEmail('Old@Company.com'), 'old@company.com');
  assert.equal(displayId('kimsj@ugenecell.invalid'), 'kimsj');
  assert.equal(displayId('old@company.com'), 'old@company.com');
  assert.equal(displayId(null), '');
});

test('아이디 규칙', () => {
  assert.equal(idRuleError('kimsj'), '');
  assert.equal(idRuleError('lee.2'), '');
  assert.match(idRuleError('k'), /2~20자/);
  assert.match(idRuleError('김선'), /영문 소문자/);
  assert.match(idRuleError('-abc'), /영문 소문자/);
  assert.match(idRuleError('a b'), /영문 소문자/);
});

test('비밀번호: 숫자 4자리 허용, 6자 미만은 고정 문자를 붙여 6자 이상으로 보냄', () => {
  assert.equal(passwordRuleError('1234'), '');
  assert.match(passwordRuleError('123'), /4자 이상/);
  assert.ok(authPw('1234').length >= 6 && authPw('1234').startsWith('1234'));
  assert.ok(authPw('12345').length >= 6);
  assert.equal(authPw('demo1234'), 'demo1234');      // 6자 이상은 그대로 (기존 비밀번호 유지)
  assert.notEqual(authPw('1234'), authPw('1235'));
});

test('로그인 화면과 비밀번호 변경이 변환을 거친다', () => {
  const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  assert.match(app, /signIn\(toLoginEmail\(d\.login_id\), authPw\(d\.password\)\)/);
  assert.match(app, /signUp\(toLoginEmail\(d\.login_id\), authPw\(d\.password\)/);
  assert.match(app, /p_current: authPw\(current\), p_new: authPw\(d\.new_pw\)/);
  assert.doesNotMatch(app, /type="email"/);
});

test('버전 알림: 화면이 예전 코드면 새로고침 먼저, 그다음 DB 갱신, 체험 모드는 DB 알림 없음', async () => {
  const { versionState } = await import('../js/version-check.js');
  const base = { latest: { app: 'aaa' }, appVersion: 'aaa', schemaVersion: 3, dbVersion: 3, demo: false };
  assert.equal(versionState(base), 'ok');
  assert.equal(versionState({ ...base, dbVersion: 0 }), 'db-old');                       // 이전 DB (버전 정보 없음)
  assert.equal(versionState({ ...base, dbVersion: 2 }), 'db-old');
  assert.equal(versionState({ ...base, latest: { app: 'bbb' }, dbVersion: 2 }), 'site-old'); // 둘 다면 새로고침 먼저
  assert.equal(versionState({ ...base, dbVersion: 4 }), 'ok');                           // 사이트는 최신, DB 만 더 최신: 알림 없음
  assert.equal(versionState({ ...base, latest: null, dbVersion: 4 }), 'site-old');       // 최신 버전을 못 읽었는데 DB 가 더 최신 → 화면이 예전 코드
  assert.equal(versionState({ ...base, latest: null, dbVersion: 2 }), 'db-old');
  assert.equal(versionState({ ...base, demo: true, dbVersion: 0 }), 'ok');
  assert.equal(versionState({ ...base, demo: true, latest: { app: 'bbb' } }), 'site-old');
});
