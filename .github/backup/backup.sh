#!/usr/bin/env bash
# DB 백업 → 빈 PostgreSQL 에 복원해 검증 → 암호화
# 환경변수: DB_URL(실제 DB, Session pooler 주소), PASSPHRASE(암호), SELFTEST(true 면 시험 데이터로)
# 결과: artifact/<이름>.tgz.gpg  (이름은 $GITHUB_OUTPUT 의 name)
set -euo pipefail
cd "$(dirname "$0")/../.."
OUT=out
rm -rf "$OUT" artifact bundle.tgz && mkdir -p "$OUT" artifact
pg() { docker run --rm -i --network host -e SRC -e VERIFY -v "$PWD:/w" -w /w postgres:17 "$@"; }
VERIFY='postgresql://postgres:verify@localhost:5432/postgres'
STAMP=$(TZ=Asia/Seoul date +%Y%m%d-%H%M)

if [ "${SELFTEST:-false}" = "true" ]; then
  echo "::notice::시험 모드 — 실제 DB 가 아닌 시험 데이터로 백업·복원 과정만 점검합니다."
  SRC='postgresql://postgres:source@localhost:5433/postgres'
  PASSPHRASE='selftest-passphrase-only'
  NAME="selftest-backup-$STAMP"
  pg psql "$SRC" -v ON_ERROR_STOP=1 -q -f .github/backup/stub-auth.sql -f supabase/schema.sql -f .github/backup/selftest-seed.sql > /dev/null
else
  if [ -z "${DB_URL:-}" ]; then
    echo "::error::저장소 Settings > Secrets 에 SUPABASE_DB_URL 이 없습니다. README 의 'DB 백업' 설정을 확인하세요."; exit 1
  fi
  if [ "${#PASSPHRASE}" -lt 12 ]; then
    echo "::error::Secrets 의 BACKUP_PASSPHRASE 가 없거나 12자 미만입니다."; exit 1
  fi
  SRC="$DB_URL"
  NAME="db-backup-$STAMP"
fi
export SRC VERIFY

# 접속 실패 시 주소 '모양'만 점검해 보여 준다 (비밀번호 자체는 출력하지 않음)
diagnose_url() {
  python3 - <<'PY'
import os, re, urllib.parse as u
raw = os.environ.get('SRC', '')
print('--- SUPABASE_DB_URL 점검 (비밀번호는 표시하지 않음) ---')
if raw != raw.strip(): print('! 주소 앞뒤에 공백/줄바꿈이 있습니다. 지우고 다시 저장하세요.')
s = raw.strip()
if not s.startswith(('postgresql://', 'postgres://')): print('! postgresql:// 로 시작하지 않습니다.')
rest = s.split('://', 1)[-1]
if rest.count('@') != 1: print(f'! @ 가 {rest.count("@")}개입니다 (1개여야 함). 비밀번호에 @ 가 있으면 %40 으로 바꾸세요.')
cred, _, hostpart = rest.rpartition('@')
user, _, pw = cred.partition(':')
print('사용자 :', user, '(정상: postgres.<프로젝트ID>)')
print('서버   :', hostpart)
if not pw: print('! 비밀번호가 비어 있습니다.')
if 'YOUR-PASSWORD' in pw.upper(): print('! [YOUR-PASSWORD] 를 실제 비밀번호로 바꾸지 않았습니다.')
if pw.startswith('[') or pw.endswith(']'): print('! 비밀번호 앞뒤에 대괄호 [ ] 가 남아 있습니다.')
if re.search(r'\s', pw): print('! 비밀번호 안에 공백이 있습니다.')
bad = sorted(set(c for c in pw if c in ':/?#[]@ '))
if bad: print('! 주소에서 문제가 되는 문자가 있습니다:', ' '.join(bad), '(% 인코딩 필요)')
if '%' in pw: print('* 비밀번호에 % 가 있습니다. %XX 인코딩이면 정상, 비밀번호 원래 문자라면 %25 로 써야 합니다.')
if not re.search(r'pooler\.supabase\.com:5432/', hostpart): print('! Session pooler 주소(…pooler.supabase.com:5432/postgres)가 아닙니다.')
print('위 경고가 없다면 비밀번호 자체가 틀린 것입니다: Supabase > Database > Reset database password 후 같은 값으로 주소를 다시 만드세요.')
PY
}

echo "== 1/4 원본 DB 확인"
if ! pg psql "$SRC" -At -v ON_ERROR_STOP=1 -c "show server_version" > "$OUT/server-version.txt"; then
  diagnose_url; exit 2
fi
echo "PostgreSQL $(cat "$OUT/server-version.txt")"
echo "== 2/4 덤프"
# 덤프 도중 누가 입출고·가입하면 집계와 덤프가 어긋나므로, 덤프 전후 행 수가 같을 때까지 최대 3번 시도
for try in 1 2 3; do
  pg psql "$SRC" -At -v ON_ERROR_STOP=1 -f .github/backup/counts.sql > "$OUT/counts.txt"
  pg pg_dump "$SRC" --schema-only --no-owner --no-privileges -n public -f "/w/$OUT/public-schema.sql"
  pg pg_dump "$SRC" --data-only --format=custom --no-owner --no-privileges \
    -t 'public.*' -t auth.users -t auth.identities -f "/w/$OUT/data.dump"
  pg psql "$SRC" -At -v ON_ERROR_STOP=1 -f .github/backup/counts.sql > counts-after.txt
  if cmp -s "$OUT/counts.txt" counts-after.txt; then break; fi
  echo "덤프 중 데이터가 바뀌어 다시 시도합니다 ($try/3)"
  if [ "$try" = 3 ]; then
    echo "::error::사용 중 변경이 계속되어 일관된 백업을 받지 못했습니다. 잠시 뒤 다시 실행하세요."; exit 1
  fi
  sleep 20
done
rm -f counts-after.txt
echo "표 $(wc -l < "$OUT/counts.txt")개, 행 $(awk '{s+=$2} END {print s}' "$OUT/counts.txt")개"
cp supabase/schema.sql "$OUT/schema-repo.sql"
{
  echo "백업 시각(한국): $(TZ=Asia/Seoul date '+%Y-%m-%d %H:%M')"
  echo "앱 버전(커밋): ${GITHUB_SHA:-local}"
  echo "원본 PostgreSQL: $(cat "$OUT/server-version.txt")"
  echo "시험 모드: ${SELFTEST:-false}"
  echo
  echo "파일: data.dump(데이터: public 전체 + auth.users/identities), public-schema.sql(백업 시점 구조),"
  echo "      schema-repo.sql(같은 시점 앱의 schema.sql), counts.txt(표별 행 수)"
  echo "복원 방법: README 의 'DB 백업 · 복원' 참고"
} > "$OUT/README.txt"
ls -la "$OUT"

echo "== 3/4 복원 검증 (빈 PostgreSQL 에 되살려 행 수·장부 대조)"
pg psql "$VERIFY" -v ON_ERROR_STOP=1 -q -c 'drop schema if exists public cascade' -f .github/backup/stub-auth.sql
pg psql "$VERIFY" -v ON_ERROR_STOP=1 -q -f "/w/$OUT/public-schema.sql" > /dev/null
{ echo 'set session_replication_role = replica;'
  pg pg_restore --data-only -n public -f - "/w/$OUT/data.dump"
  echo 'set session_replication_role = origin;'
} | pg psql "$VERIFY" -v ON_ERROR_STOP=1 -q --single-transaction > /dev/null
pg psql "$VERIFY" -At -v ON_ERROR_STOP=1 -f .github/backup/counts.sql > restored-counts.txt
if ! diff -u "$OUT/counts.txt" restored-counts.txt; then
  echo "::error::복원한 DB 의 행 수가 원본과 다릅니다."; exit 1
fi
LEDGER=$(pg psql "$VERIFY" -At -v ON_ERROR_STOP=1 -f .github/backup/ledger.sql | tail -1)
echo "장부 대조: $LEDGER"
if [ "$LEDGER" != "true" ] && [ "$LEDGER" != "skip" ]; then
  echo "::error::복원한 DB 의 장부 대조가 맞지 않습니다."; exit 1
fi
rm -f restored-counts.txt

if [ "${SELFTEST:-false}" = "true" ]; then
  echo "== (시험 모드) 실제 복원 절차(restore.sh)도 점검: 새 프로젝트처럼 비운 DB 에 schema-repo.sql → 복원"
  pg psql "$VERIFY" -v ON_ERROR_STOP=1 -q -c 'drop schema if exists public cascade' -c 'drop schema if exists auth cascade'     -c 'create schema public' -f .github/backup/stub-auth.sql -f "/w/$OUT/schema-repo.sql" > /dev/null
  bash .github/backup/restore.sh "$VERIFY" "$OUT"
  # 안전장치: 데이터가 있는 DB 에는 복원하지 않아야 함
  if bash .github/backup/restore.sh "$VERIFY" "$OUT" > /dev/null 2>&1; then
    echo "::error::데이터가 있는 DB 에 덮어쓰기를 막지 못했습니다."; exit 1
  fi
  echo "덮어쓰기 방지 확인"
fi

echo "== 4/4 암호화 (AES-256)"
tar -C "$OUT" -czf bundle.tgz .
printf '%s' "$PASSPHRASE" | gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 0 \
  --symmetric --cipher-algo AES256 -o "artifact/$NAME.tgz.gpg" bundle.tgz
# 암호로 다시 풀리는지 확인
A=$(sha256sum < bundle.tgz | cut -d' ' -f1)
B=$(printf '%s' "$PASSPHRASE" | gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 0 -d "artifact/$NAME.tgz.gpg" | sha256sum | cut -d' ' -f1)
[ "$A" = "$B" ] || { echo "::error::암호화 파일을 다시 풀어 보니 내용이 다릅니다."; exit 1; }
rm -rf "$OUT" bundle.tgz
echo "완료: artifact/$NAME.tgz.gpg ($(du -h "artifact/$NAME.tgz.gpg" | cut -f1))"
if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "name=$NAME" >> "$GITHUB_OUTPUT"; fi
