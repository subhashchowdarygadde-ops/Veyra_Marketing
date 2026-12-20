# Backup and restore

Targets ([DEPLOYMENT.md §6](../deployment/DEPLOYMENT.md)): **RPO 5 minutes, RTO 1 hour.**

## Production plan (not provisioned)

- **RDS automated backups with point-in-time recovery**, 35 days in production and 7 in staging. These are physical, so row-level security does not affect them. They give the 5-minute RPO.
- A **daily snapshot copied to a second region in the same jurisdiction** (Hyderabad `ap-south-2` for Mumbai).
- **S3 versioning** on private buckets (imports, exports, assets) with a lifecycle rule that keeps old versions 30 days.
- A **restore drill every quarter** and after any change to the database setup, timed against the RTO.

## The drill script

`scripts/backup-restore-drill.sh` takes a logical backup, restores it into a new scratch database on the same server and proves the copy is whole and still safe:

1. every table has the same number of rows as the source,
2. the migration history matches,
3. row-level security is still forced on every tenant table and the app role still cannot bypass it,
4. the app role can connect to the copy and sees no tenant rows without a tenant.

It prints the backup and restore times and drops the scratch database unless `KEEP_RESTORE=1`. It never writes to the source.

```bash
set -a && . ./.env && set +a
DRILL_ADMIN_URL=postgres://postgres:<password>@localhost/postgres scripts/backup-restore-drill.sh
```

`DRILL_ADMIN_URL` must be a role that can create databases and bypass row-level security. **Finding from the first drill:** `pg_dump` as the owner role fails, because every tenant table forces row-level security and `pg_dump` refuses to dump a table it would only partly see. RDS snapshots are not affected. Any logical export in production needs a dedicated backup role with `BYPASSRLS` (kept in Secrets Manager, used only by the export job), or `pg_dump --enable-row-security` as the owner, whose policy sees every row.

On RDS the drill is: restore the latest snapshot or a point in time to a **new** instance, run checks 1–4 against it with the same queries, time it, delete the instance.

## Drill results

| Date | Where | Data | Backup | Restore | Result |
|---|---|---|---|---|---|
| 20 Dec 2026 | Local PostgreSQL 16 (CI-size e2e database) | 79 tables, 4,145 rows | 0.2 s | 0.6 s | Pass (all four checks) |
| 20 Dec 2026 | Local PostgreSQL 16 (load-test database) | 53 tables, 13,254,812 rows | 52 s | 76 s | Pass (all four checks) |

The 13-million-row restore took 76 seconds on a small container, well inside the 1-hour RTO. An RDS point-in-time restore adds instance creation time (typically 10–30 minutes), which the first staging drill will measure.

## Restoring for real

Follow runbook D3 in [RUNBOOKS.md](RUNBOOKS.md): choose the restore point, restore to a new instance, run checks 1–4, then point the services' `DATABASE_URL` at it. Never restore over the running database.
