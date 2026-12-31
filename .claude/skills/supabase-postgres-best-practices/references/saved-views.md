# Private saved views

This example assumes Supabase Auth, the `anon` and `authenticated` roles and a disposable database. On plain PostgreSQL, use the application's trusted identity mechanism. A caller-supplied owner ID alone cannot authorize a request.

## Keep reads and writes scoped to the owner

```sql
create table public.saved_views (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid(),
  scene_id text not null,
  title text not null,
  created_at timestamptz not null default now()
);

alter table public.saved_views enable row level security;
revoke all on public.saved_views from public, anon, authenticated;
grant select, insert (scene_id, title), update (title)
  on public.saved_views to authenticated;

create policy read_own on public.saved_views for select to authenticated
  using (owner_id = (select auth.uid()));
create policy create_own on public.saved_views for insert to authenticated
  with check (owner_id = (select auth.uid()));
create policy edit_own on public.saved_views for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));
```

Only the database supplies the owner, ID and timestamp. Check that Alice can create and rename her view, Bob cannot read or update it, and neither can transfer ownership. Repeat as an anonymous user and expect no access. Keep privileged service credentials out of the browser.

## Use the same ordering for the index, cursor and query

```sql
create index saved_views_owner_time_idx
  on public.saved_views (owner_id, created_at desc, id desc);
```

For the first page, omit the tuple comparison. For later pages, bind the last returned row's timestamp and ID as `$1` and `$2`. Preserve the full timestamp precision when encoding the cursor. Converting through a JavaScript `Date` can lose microseconds.

```sql
select id, scene_id, title, created_at
from public.saved_views
where owner_id = (select auth.uid())
  and (created_at, id) < ($1::timestamptz, $2::uuid)
order by created_at desc, id desc
limit 21;
```

Return up to 20 rows. If a 21st exists, issue the cursor for row 20. Test several rows created in a single transaction, where `now()` is identical. The next page should start with row 21, with no gaps or repeated IDs.

See [Supabase row-level security](https://supabase.com/docs/guides/database/postgres/row-level-security) and [PostgreSQL multicolumn indexes](https://www.postgresql.org/docs/current/indexes-multicolumn.html).
