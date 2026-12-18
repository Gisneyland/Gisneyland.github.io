-- Accounting codes subset based on the Ministry of Economic Affairs
-- 商業會計項目表 (117 年度及以後適用), trimmed to what the center uses.
-- Per 商業會計法第27條 items may be added as needed: 1116 電子支付帳戶
-- (LINE Pay balance) and 723A 政府補助收入 are center-specific additions.
begin;

insert into public.accounting_codes (code, label) values
  -- 資產
  ('1111', '庫存現金'),
  ('1112', '零用金／週轉金'),
  ('1113', '銀行存款'),
  ('1116', '電子支付帳戶'),
  ('1191', '應收帳款'),
  ('1213', '其他應收款—其他'),
  ('1231', '商品存貨'),
  ('1240', '物料'),
  ('1262', '預付租金'),
  ('1263', '預付保險費'),
  ('1265', '其他預付費用'),
  ('1284', '存出保證金'),
  ('1431', '辦公設備—成本'),
  ('1432', '累計折舊—辦公設備'),
  -- 負債
  ('2162', '預收收入'),
  ('2181', '應付帳款'),
  ('2191', '應付薪資'),
  ('2192', '應付租金'),
  ('2197', '其他應付費用'),
  ('2252', '代收款'),
  ('2402', '存入保證金'),
  -- 收入
  ('4111', '銷貨收入'),
  ('4113', '銷貨退回'),
  ('4114', '銷貨折讓'),
  ('4121', '勞務收入'),
  ('4141', '其他營業收入'),
  ('7111', '利息收入'),
  ('7231', '捐贈收入'),
  ('723A', '政府補助收入'),
  -- 成本與費用
  ('5111', '銷貨成本'),
  ('5121', '進貨'),
  ('5611', '勞務成本'),
  ('5911', '其他營業成本'),
  ('6111', '薪資支出'),
  ('6112', '租金支出'),
  ('6113', '文具用品'),
  ('6114', '旅費'),
  ('6115', '運費'),
  ('6116', '郵電費'),
  ('6117', '修繕費'),
  ('6118', '廣告費'),
  ('6119', '水電瓦斯費'),
  ('6120', '保險費'),
  ('6123', '稅捐'),
  ('6125', '折舊'),
  ('6128', '伙食費'),
  ('6129', '職工福利'),
  ('6131', '佣金支出'),
  ('6132', '訓練費'),
  ('6133', '勞務費'),
  ('6134', '其他營業費用'),
  ('7243', '手續費支出')
on conflict (code) do nothing;

-- The three finance accounts were all mapped to 410204 服務收入 (revenue);
-- point them at the matching asset codes instead. Only touch rows still on
-- the old mapping (or unmapped) so a deliberate later choice is not undone
-- if this migration is re-run.
update public.finance_accounts set accounting_code = '1111'
  where kind = 'cash' and (accounting_code is null or accounting_code = '410204');
update public.finance_accounts set accounting_code = '1113'
  where kind = 'bank' and (accounting_code is null or accounting_code = '410204');
update public.finance_accounts set accounting_code = '1116'
  where kind = 'line_pay' and (accounting_code is null or accounting_code = '410204');

-- Retire the previous seed codes that do not match the official table.
-- Disabled, not deleted, so staff can re-enable any of them from the admin.
update public.accounting_codes set enabled = false
  where code in (
    '410101', '410102', '410103', '410104', '410105',
    '410203', '410204', '410208',
    '510101', '510102', '510103', '510104', '510105', '510106',
    '510203', '510204', '510205', '510209',
    '519805', '519806', '519901'
  );

commit;
