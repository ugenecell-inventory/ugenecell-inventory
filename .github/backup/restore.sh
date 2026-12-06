#!/usr/bin/env bash
# 백업(복호화한 폴더)을 "새로 만든" Supabase 프로젝트에 되살림
# 사용: restore.sh <대상 DB 주소(Session pooler)> <백업 폴더>
# 전제: 대상 프로젝트 SQL Editor 에서 백업 폴더의 schema-repo.sql 을 먼저 실행, 대상에서 아직 아무도 가입하지 않았을 것
set -euo pipefail
cd "$(dirname "$0")/../.."
TARGET="$1"; DIR="$2"
export TARGET
pg() { docker run --rm -i --network host -e TARGET -v "$PWD:/w" -w /w postgres:17 "$@"; }

echo "== 대상 DB 확인"
STATE=$(pg psql "$TARGET" -At -v ON_ERROR_STOP=1 -c "
  select case when to_regclass('public.transactions') is null then 'noschema'
              when exists (select 1 from public.products) or exists (select 1 from public.lots)
                or exists (select 1 from public.transactions) then 'notempty'
              when exists (select 1 from auth.users) then 'hasusers'
              else 'ok' end")
case "$STATE" in
  noschema) echo "::error::대상에 앱 구조가 없습니다. 대상 프로젝트 SQL Editor 에서 백업 속 schema-repo.sql 을 먼저 실행하세요."; exit 1;;
  notempty) echo "::error::대상 DB 에 이미 재고 데이터가 있습니다. 덮어쓰지 않도록 중단합니다 (새 프로젝트에 복원하세요)."; exit 1;;
  hasusers) echo "::error::대상 프로젝트에 이미 가입한 계정이 있습니다. 복원 전에는 가입하지 마세요 (Authentication > Users 에서 삭제 후 다시 실행)."; exit 1;;
esac

echo "== 데이터 넣기 (한 트랜잭션: 실패하면 아무것도 바뀌지 않음)"
{ echo 'set session_replication_role = replica;'
  echo "do \$\$ declare t text; begin
          for t in select format('%I.%I', schemaname, tablename) from pg_tables where schemaname = 'public' loop
            execute 'truncate ' || t || ' restart identity cascade';
          end loop; end \$\$;"
  pg pg_restore --data-only -f - "/w/$DIR/data.dump"
  echo 'set session_replication_role = origin;'
} | pg psql "$TARGET" -v ON_ERROR_STOP=1 -q --single-transaction > /dev/null

echo "== 검증"
pg psql "$TARGET" -At -v ON_ERROR_STOP=1 -f .github/backup/counts.sql > restored-counts.txt
BAD=$(awk 'NR==FNR { got[$1]=$2; next } got[$1] != $2 { print $1 " 원본 " $2 " / 복원 " got[$1] }' restored-counts.txt "$DIR/counts.txt")
rm -f restored-counts.txt
if [ -n "$BAD" ]; then echo "$BAD"; echo "::error::복원한 행 수가 원본과 다릅니다."; exit 1; fi
LEDGER=$(pg psql "$TARGET" -At -v ON_ERROR_STOP=1 -f .github/backup/ledger.sql | tail -1)
echo "행 수 일치 · 장부 대조: $LEDGER"
if [ "$LEDGER" != "true" ] && [ "$LEDGER" != "skip" ]; then echo "::error::장부 대조가 맞지 않습니다."; exit 1; fi
echo "복원 완료"
