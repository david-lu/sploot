---
name: supabase-postgres-best-practices
description: Use for PostgreSQL or Supabase schema design, SQL queries, migrations, indexes, connection pools, locking, row-level security and performance diagnosis.
license: MIT
---

# PostgreSQL best practices

Identify the database version, client, pooler mode, application role and migration runner before writing SQL. Sploot ships as a static site today. The [saved views example](references/saved-views.md) illustrates tenant access and cursor pagination if a feature needs persistent data.

## Design for the workload

- Write down a typical read and write, expected row counts, who owns each row and which invariants must hold even with two concurrent writers.
- Use primary keys, foreign keys, `NOT NULL` and unique constraints for those invariants. Check indexes on referencing columns separately. PostgreSQL does not create them automatically.
- Match a B-tree index to frequent equality filters followed by range or ordering columns. Check existing indexes first. Every extra index adds write and storage costs.
- Bound result sizes and select the columns the caller needs. Batch related lookups with a join or `ANY($1)`. For deep pages, use a cursor with a unique tie-breaker.

## Isolate users and transactions

Grant the application role only the operations it needs. For user-owned rows, pair grants with row-level security. Check both which rows a user can reach (`USING`) and which values they can write (`WITH CHECK`). Test with the actual application role. Owners and roles with `BYPASSRLS` can mask missing policies.

Use parameterized queries. Prefer `INSERT … ON CONFLICT` backed by a unique constraint for atomic insert-or-update operations. Keep transactions short, on one checked-out connection, and take locks in a consistent order. Keep network calls outside the transaction. For serialization failures or deadlocks, retry the whole transaction only when safe and with a bounded retry budget.

## Operate safely

| Problem | First check | Next step |
| --- | --- | --- |
| Slow query | Inspect `EXPLAIN` for scans, joins, sorts and row estimates. | On representative test data, compare actual rows, loops and buffer reads with `EXPLAIN (ANALYZE, BUFFERS)` before and after a change. `ANALYZE` executes the statement. |
| Connection exhaustion | Compare pool wait time, active sessions, idle transactions and database limits across instances. | Budget connections across all replicas with headroom for maintenance. Reuse a bounded pool. Check driver compatibility with transaction pooling before relying on session state or prepared statements. |
| Blocked writes | Identify blocking transactions and their age with `pg_stat_activity` and `pg_blocking_pids`. | Shorten lock scope, use appropriate lock and statement timeouts and test with concurrent clients. |

## Ship a migration

1. Rehearse on an empty database and on a representative previous schema with data. Check for rows that would violate new constraints.
2. Add compatible schema changes first. Backfill in bounded batches and validate constraints before switching readers. For large live tables, consider `CREATE INDEX CONCURRENTLY` outside a transaction block and check that the index is valid afterward.
3. Exercise the old and new code against the expanded schema. Test access as two different users. Plan recovery before removing old columns or constraints in a later release.
