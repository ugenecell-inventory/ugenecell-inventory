// 아이디·비밀번호 변환
// 로그인 서비스(Supabase Auth)는 이메일과 6자 이상 비밀번호만 받는다.
// - 아이디 kimsj → kimsj@ugenecell.invalid 로 바꿔 보낸다 (.invalid 는 메일이 갈 수 없는 예약 주소).
//   '@' 가 들어간 입력(예전 이메일 계정)은 그대로 보낸다.
// - 6자 미만 비밀번호(예: 숫자 4자리)는 뒤에 고정 문자를 붙여 보낸다.
//   ※ 붙이는 문자는 비밀이 아니며 보안을 높이지 않는다. 숫자 4자리는 조합이 1만 개뿐이다.
export const ID_DOMAIN = 'ugenecell.invalid';
const PW_PAD = '#ugc';

export const toLoginEmail = (id) => {
  const v = String(id || '').trim().toLowerCase();
  return v.includes('@') ? v : `${v}@${ID_DOMAIN}`;
};

export const displayId = (email) => {
  const e = String(email || '');
  const suf = `@${ID_DOMAIN}`;
  return e.toLowerCase().endsWith(suf) ? e.slice(0, -suf.length) : e;
};

export const idRuleError = (id) => {
  const v = String(id || '').trim().toLowerCase();
  if (v.length < 2 || v.length > 20) return '아이디는 2~20자로 정하세요.';
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(v)) return '아이디는 영문 소문자·숫자로 정하세요 (가운데에 . _ - 사용 가능).';
  return '';
};

export const authPw = (pw) => (String(pw).length < 6 ? String(pw) + PW_PAD : String(pw));

export const passwordRuleError = (pw) =>
  String(pw).length < 4 ? '비밀번호는 4자 이상이어야 합니다 (숫자 4자리 가능).'
    : new TextEncoder().encode(String(pw)).length > 60 ? '비밀번호가 너무 깁니다.' : '';
