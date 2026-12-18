-- Accounting codes: use the currently applicable 商業會計項目表
-- (112 年度及以後適用) instead of adopting the 117 年度 version early.
-- Version-update mechanism: every code records which standard version it
-- belongs to (standard_version) and, when a newer standard renumbers it,
-- its successor_code. The 117 年度 codes stay in the table disabled, so a
-- future version update only flips enabled flags and remaps references --
-- history (old codes, labels, account mappings) is never deleted.
begin;

alter table public.accounting_codes
  add column if not exists standard_version text,
  add column if not exists successor_code text
    references public.accounting_codes(code) on update cascade;

-- Reasonable range for the version tag; re-runnable constraint swap.
alter table public.accounting_codes
  drop constraint if exists accounting_codes_standard_version_check;
alter table public.accounting_codes
  add constraint accounting_codes_standard_version_check
  check (standard_version is null
    or standard_version in ('112', '117', '增列', '舊種子'));

-- The three codes that differ between the 112 and 117 tables. In a fresh
-- CI database the 112 codes may not exist yet (migration 202612180008
-- seeded the 117 numbering), so insert them if missing.
insert into public.accounting_codes (code, label, enabled) values
  ('2171', '應付帳款', true),
  ('2222', '預收收入', true),
  ('2392', '存入保證金', true)
on conflict (code) do update set enabled = true;

-- 117 年度 counterparts: keep as the future-version reference, disabled
-- until the 117 standard takes effect.
insert into public.accounting_codes (code, label, enabled) values
  ('2181', '應付帳款', false),
  ('2162', '預收收入', false),
  ('2402', '存入保證金', false)
on conflict (code) do update set enabled = false;

update public.accounting_codes set standard_version = '117'
  where code in ('2181', '2162', '2402');
update public.accounting_codes set
    standard_version = '112',
    successor_code = case code
      when '2171' then '2181'
      when '2222' then '2162'
      when '2392' then '2402'
    end
  where code in ('2171', '2222', '2392');

-- Center-specific additions (商業會計法第27條增列項目).
update public.accounting_codes set standard_version = '增列'
  where code in ('1116', '723A');

-- Retired pre-standard seed codes (disabled in 202612180008).
update public.accounting_codes set standard_version = '舊種子'
  where code in (
    '410101', '410102', '410103', '410104', '410105',
    '410203', '410204', '410208',
    '510101', '510102', '510103', '510104', '510105', '510106',
    '510203', '510204', '510205', '510209',
    '519805', '519806', '519901'
  );

-- Everything else still enabled is part of the 112 年度 subset.
update public.accounting_codes set standard_version = '112'
  where standard_version is null and enabled;

commit;
