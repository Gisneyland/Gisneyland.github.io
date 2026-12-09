-- Recurring events reuse the screening-plan rule shape: weekly weekdays or monthly ordinal weekday.
-- event_start/event_end describe the first occurrence; later occurrences repeat its length until recurrence_until.
alter table public.site_content
  add column if not exists recurrence_frequency text,
  add column if not exists recurrence_weekdays smallint[] not null default '{}',
  add column if not exists recurrence_ordinal smallint,
  add column if not exists recurrence_weekday smallint,
  add column if not exists recurrence_until date;

alter table public.site_content drop constraint if exists site_content_recurrence_check;
alter table public.site_content add constraint site_content_recurrence_check check (
  (
    recurrence_frequency is null
    and cardinality(recurrence_weekdays) = 0
    and recurrence_ordinal is null
    and recurrence_weekday is null
    and recurrence_until is null
  )
  or (
    content_type = 'event'
    and event_start is not null
    and (recurrence_until is null or recurrence_until >= event_start)
    and (
      (
        recurrence_frequency = 'weekly'
        and cardinality(recurrence_weekdays) between 1 and 7
        and recurrence_weekdays <@ array[0, 1, 2, 3, 4, 5, 6]::smallint[]
        and recurrence_ordinal is null
        and recurrence_weekday is null
        and extract(dow from event_start)::smallint = any (recurrence_weekdays)
      )
      or (
        recurrence_frequency = 'monthly'
        and cardinality(recurrence_weekdays) = 0
        and recurrence_ordinal in (1, 2, 3, 4, -1)
        and recurrence_weekday between 0 and 6
        and extract(dow from event_start)::smallint = recurrence_weekday
      )
    )
  )
);
