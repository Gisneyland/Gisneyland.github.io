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
    'unresolved_stock_variances', (
      select count(*) from public.stock_count_rows() as stock_count
      where stock_count.variance <> 0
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
