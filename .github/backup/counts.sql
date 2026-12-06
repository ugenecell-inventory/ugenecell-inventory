-- public 스키마의 표별 행 수 ("표이름 행수" 한 줄씩). 백업 원본과 복원본 비교용
select format('select %L || '' '' || count(*) from %I.%I', table_name, table_schema, table_name)
from information_schema.tables
where table_schema = 'public' and table_type = 'BASE TABLE'
order by table_name
\gexec
