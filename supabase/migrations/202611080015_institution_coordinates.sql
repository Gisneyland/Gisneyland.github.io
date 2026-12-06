begin;

alter table public.screening_institutions
  add column if not exists coordinates double precision[]
    check (coordinates is null or (cardinality(coordinates) = 2 and coordinates[1] between -180 and 180 and coordinates[2] between -90 and 90));

comment on column public.screening_institutions.coordinates is E'[longitude, latitude] of the institution, picked on the map.';

commit;
