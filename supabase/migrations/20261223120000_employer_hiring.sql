-- High demand: which employers have many different roles open in one state right now (job search chip + filter,
-- lib/server/highDemand.js). One small table, rebuilt from public.job_search by refresh_employer_hiring(), which
-- api/cron-hiring-events.js calls four times a day, so no search ever counts listings itself. "Roles" are different job
-- titles, not postings: one title posted at 40 addresses counts once. The state is read the way
-- lib/jobs/highDemand.js stateOf reads it. Until this has run, the chip and the filter stay hidden.
-- Safe to run again.
create table if not exists public.employer_hiring (
  company text not null,
  state text not null,
  roles integer not null,
  updated_at timestamptz not null default now(),
  primary key (company, state)
);

alter table public.employer_hiring enable row level security;
revoke all on table public.employer_hiring from anon, authenticated;
grant select, insert, update, delete on table public.employer_hiring to service_role;

create or replace function public.refresh_employer_hiring()
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare n integer;
begin
  create temp table fresh_hiring on commit drop as
  with names(code, name) as (values
    ('AL','Alabama'),('AK','Alaska'),('AZ','Arizona'),('AR','Arkansas'),('CA','California'),('CO','Colorado'),
    ('CT','Connecticut'),('DE','Delaware'),('DC','District of Columbia'),('FL','Florida'),('GA','Georgia'),
    ('HI','Hawaii'),('ID','Idaho'),('IL','Illinois'),('IN','Indiana'),('IA','Iowa'),('KS','Kansas'),('KY','Kentucky'),
    ('LA','Louisiana'),('ME','Maine'),('MD','Maryland'),('MA','Massachusetts'),('MI','Michigan'),('MN','Minnesota'),
    ('MS','Mississippi'),('MO','Missouri'),('MT','Montana'),('NE','Nebraska'),('NV','Nevada'),('NH','New Hampshire'),
    ('NJ','New Jersey'),('NM','New Mexico'),('NY','New York'),('NC','North Carolina'),('ND','North Dakota'),
    ('OH','Ohio'),('OK','Oklahoma'),('OR','Oregon'),('PA','Pennsylvania'),('PR','Puerto Rico'),('RI','Rhode Island'),
    ('SC','South Carolina'),('SD','South Dakota'),('TN','Tennessee'),('TX','Texas'),('UT','Utah'),('VT','Vermont'),
    ('VA','Virginia'),('WA','Washington'),('WV','West Virginia'),('WI','Wisconsin'),('WY','Wyoming')
  ),
  places(place, code) as (select code, code from names union all select name, code from names),
  read as materialized (
    select distinct lower(btrim(company)) collate "C" as company, lower(btrim(title)) collate "C" as title,
           substring(location from ',\s*([A-Z][A-Z]|[A-Z][a-z]+(?: (?:of )?[A-Z][a-z]+)?)(?:\s+\d{5}(?:-\d{4})?)?\s*(?:[,;|/(]|$)') as place
      from public.job_search
     where expires_at > now() and company is not null and title is not null and location like '%,%'
  )
  select company, state, count(*)::integer as roles
    from (select distinct r.company, p.code as state, r.title from read r join places p on p.place = r.place where r.company <> '') t
   group by company, state
  having count(*) >= 20;

  -- Supabase refuses a DELETE with no WHERE on API connections, which is how the cron calls this.
  delete from public.employer_hiring where company is not null;
  insert into public.employer_hiring (company, state, roles) select company, state, roles from fresh_hiring;
  get diagnostics n = row_count;
  return n;
end
$function$;

revoke all on function public.refresh_employer_hiring() from public, anon, authenticated;
grant execute on function public.refresh_employer_hiring() to service_role;

select public.refresh_employer_hiring();
