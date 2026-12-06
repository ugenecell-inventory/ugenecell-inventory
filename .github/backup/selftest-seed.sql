-- 시험 모드 원본 데이터 (실제 데이터 아님)
insert into auth.users(email, raw_user_meta_data) values
  ('admin@selftest.local', '{"name":"관리자"}'), ('user@selftest.local', '{"name":"연구원"}');
update public.profiles set active = true;
update public.profiles set role = 'admin' where email = 'admin@selftest.local';
select set_config('request.jwt.claim.sub', (select id::text from public.profiles where email = 'admin@selftest.local'), false);
select public.import_rows('[
  {"category":"시약","name":"Master Mix","company":"T","cat_no":"MM-1","unit":"병","qty":3,"lot_no":"A1","expiry_date":"2030-01-31","status":"미개봉","location":"냉동고 > 1칸","min_stock":2},
  {"category":"소모품","name":"Filter tip 200","company":"A","cat_no":"TIP-200","unit":"rack","qty":10,"status":"미개봉","location":"상온 선반"},
  {"category":"시료","subcategory":"대조물질","name":"양성 대조","company":"자체","cat_no":"PC-1","unit":"tube","qty":12,"status":"소분","location":"냉동고 > 1칸"}
]'::jsonb);
select public.consume(p_lot => (select l.id from public.lots l join public.products p on p.id = l.product_id where p.cat_no = 'MM-1'),
                      p_location => (select s.location_id from public.stock s join public.lots l on l.id = s.lot_id join public.products p on p.id = l.product_id where p.cat_no = 'MM-1'),
                      p_qty => 1, p_purpose => 'selftest');
select public.create_order('{"product_id": null, "item_name": "새 효소", "company": "N", "cat_no": "E-1", "unit": "vial", "qty": 2}'::jsonb);
