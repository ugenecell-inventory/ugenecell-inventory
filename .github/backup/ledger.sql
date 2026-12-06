-- 복원된 DB 의 장부 대조 (입출고 기록으로 다시 계산한 재고 = 현재 재고). 관리자가 없으면 skip
select set_config('request.jwt.claim.sub',
  coalesce((select id::text from public.profiles where role = 'admin' and active order by created_at limit 1), ''), false) \g /dev/null
select case when (select count(*) from public.profiles where role = 'admin' and active) = 0 then 'skip'
            else (public.ledger_check() ->> 'ok') end;
