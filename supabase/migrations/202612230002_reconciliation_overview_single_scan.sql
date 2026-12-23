begin;

-- Reuse the expensive reconciliation result within one overview request.
-- The previous implementation invoked reconciliation_items three times:
-- once for open counts and once per kit for pending-use counts.
create or replace function public.get_reconciliation_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  result jsonb;
begin
  perform public.require_screening_document_admin();

  with items as materialized (
    select * from public.reconciliation_items(null, null)
  ),
  open_counts as (
    select item.item_kind, count(*) as total
    from items as item
    where not item.resolved
    group by item.item_kind
  ),
  pending_counts as (
    select case
        when item.subject_key = 'syphilis' then 'syphilis_1_month'
        when response.response_data ->> 'hiv_window_period' = '1_month' then 'hiv_1_month'
        else 'hiv_3_months'
      end as kit,
      count(*) as total
    from items as item
    join public.questionnaire_responses as response on response.id = item.response
    where item.item_kind = 'stock_unrecorded' and not item.resolved
    group by 1
  ),
  kit_counts as (
    select kit.kit,
      coalesce((select sum(lot.available)
        from public.screening_stock_lots as lot where lot.kit = kit.kit), 0) as available,
      coalesce(pending.total, 0) as pending_use
    from (values ('hiv_1_month'), ('hiv_3_months'), ('syphilis_1_month')) as kit(kit)
    left join pending_counts as pending on pending.kit = kit.kit
  ),
  stock_variances as materialized (
    select count(*) as total
    from public.stock_count_rows() as stock_count
    where stock_count.variance <> 0
  )
  select jsonb_build_object(
    'open_items', (
      select coalesce(jsonb_object_agg(open_counts.item_kind, open_counts.total), '{}'::jsonb)
      from open_counts
    ),
    'changed_items', (select count(*) from items as item where item.changed),
    'unclassified_methods', (
      select coalesce(jsonb_agg(method.label order by method.sort_order, method.id), '[]'::jsonb)
      from public.payment_methods as method where method.settlement is null
    ),
    'kits', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'kit', kit_counts.kit,
        'available', kit_counts.available,
        'pending_use', kit_counts.pending_use
      ) order by kit_counts.kit), '[]'::jsonb)
      from kit_counts
    ),
    'unresolved_stock_variances', (select total from stock_variances),
    'center_health', jsonb_build_array(
      jsonb_build_object('key', 'methods_unclassified', 'count',
        (select count(*) from public.payment_methods where settlement is null), 'fix', 'payments'),
      jsonb_build_object('key', 'methods_without_account', 'count',
        (select count(*) from public.payment_methods where enabled and account_id is null), 'fix', 'payments'),
      jsonb_build_object('key', 'accounts_without_code', 'count',
        (select count(*) from public.finance_accounts where enabled and accounting_code is null), 'fix', 'finance'),
      jsonb_build_object('key', 'methods_on_retired_account', 'count',
        (select count(*) from public.payment_methods as method
          join public.finance_accounts as account on account.id = method.account_id
          where method.enabled and not account.enabled), 'fix', 'payments'),
      jsonb_build_object('key', 'lots_without_product', 'count',
        (select count(*) from public.screening_stock_lots where catalog_item_id is null and available > 0), 'fix', 'inventory'),
      jsonb_build_object('key', 'stock_on_retired_product', 'count',
        (select count(*) from public.screening_stock_lots as lot
          join public.catalog_items as item on item.id = lot.catalog_item_id
          where lot.available > 0 and not item.enabled), 'fix', 'inventory'),
      jsonb_build_object('key', 'stock_variances', 'count',
        (select total from stock_variances), 'fix', 'reconciliation'),
      jsonb_build_object('key', 'open_reconciliation_items', 'count',
        (select coalesce(sum(open_counts.total), 0) from open_counts), 'fix', 'reconciliation'),
      jsonb_build_object('key', 'links_to_retired_resources', 'count',
        (select count(*) from public.resource_links as link
          where (link.resource_type = 'catalog_item' and not exists
            (select 1 from public.catalog_items as item where item.id = link.resource_id and item.enabled))
            or (link.resource_type = 'finance_account' and not exists
            (select 1 from public.finance_accounts as account where account.id = link.resource_id and account.enabled))
            or (link.resource_type = 'material' and not exists
            (select 1 from public.activity_materials as material where material.id = link.resource_id and material.enabled))), 'fix', 'links'),
      jsonb_build_object('key', 'events_without_category', 'count',
        (select count(*) from public.site_content as event
          where event.content_type = 'event' and event.is_published
            and not exists (select 1 from public.activity_profiles as profile
              where profile.content_id = event.id and profile.category_id is not null)), 'fix', 'activities')
    ),
    'closed_months', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'month', closed.month, 'closed_at', closed.closed_at, 'open_items', closed.open_items
      ) order by closed.month desc), '[]'::jsonb)
      from (select * from public.screening_reconciliation_closes order by month desc limit 12) as closed
    )
  ) into result;

  return result;
end;
$$;

commit;
