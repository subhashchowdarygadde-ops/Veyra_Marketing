# 1M-contact load test

The Phase 2 exit criterion (PRODUCT_ROADMAP.md) asks for a load test of import and segment refresh at
one million contacts. This page records how the test works, the results, and what it changed.

## How to run it

```sh
LOAD_CONTACTS=1000000 pnpm --filter @veyra-marketing/api run load-test
```

The script is `apps/api/load/load-test.ts`. It needs the local PostgreSQL roles from the
[developer guide](../development/DEVELOPER_GUIDE.md). It **drops and recreates** the database named by
`LOAD_DATABASE_OWNER_URL` (default `veyra_marketing_load`), so never point it at a database you want
to keep. `LOAD_SAMPLES` (default 20) sets how many times each read is timed, and `LOAD_RESULTS` names
the JSON file the results are written to.

What it does, through the real services (HTTP goes through Fastify's in-process injection, so the
numbers are service and database time without a network):

1. Migrates a fresh database and signs up an owner. The contact limit is lifted for the test org.
2. Creates custom fields (`plan`, `orders`, `signup_date`) and a list.
3. Generates a deterministic CSV of N contacts: email, names, country (a quarter in
   India), company, the custom fields and comma-separated tags.
4. Uploads and imports it with email consent (opted in, with an attestation) into the list, and checks
   every row was created.
5. Creates four segments, and times the estimate, the first refresh and a repeat refresh of each.
6. Times the reads the audience screens make (median, 95th percentile and maximum).

The upload limit is raised to 512 MB for the test. The 1M-row CSV is 60 MB, within the default 100 MB
limit for import files (`MAX_IMPORT_UPLOAD_BYTES`, raised from 25 MB after this test).

## Results (17 Dec 2026)

Container with 4 CPU cores and 15 GB of memory, PostgreSQL 16 with its default settings
(`shared_buffers` 128 MB, `work_mem` 4 MB), Node 22. A production database would be tuned and larger,
so these are conservative.

**Import:** 1,000,000 rows created, 0 failed, in 478 s (2,092 rows per second), including consent
records, subscriptions, list memberships, tags, audit entries and outbox events for every contact.
Table sizes afterwards: outbox events 1,153 MB, consent records 584 MB, contacts 515 MB, list
memberships 329 MB, identifiers 302 MB, subscriptions 238 MB, contact tags 128 MB.

**Segments:**

| Segment | Members | Estimate | First refresh | Repeat refresh |
|---|---|---|---|---|
| Marketable by email, country India | 249,693 | 1.6 s | 18.3 s | 5.2 s |
| VIP tag, or 30 or more orders | 139,056 | 1.9 s | 11.2 s | 2.5 s |
| Paid plan, signed up in the last 90 days, no newsletter tag, in five EU countries or last name starting with K | 9,048 | 1.2 s | 1.7 s | 1.5 s |
| Everyone in the list | 1,000,000 | 1.2 s | 68.0 s | 9.7 s |

A first refresh writes one membership row and one `segment.entered` outbox event per member, so a
segment that takes in every contact at once is the slowest case. Later refreshes only write changes.
Refreshes run in the worker, never in a request, and stop after 5 minutes.

**Reads** (20 samples each):

| Read | p50 | p95 |
|---|---|---|
| Contacts, first page | 9 ms | 13 ms |
| Search by a whole email address | 5 ms | 8 ms |
| Search by name | 254 ms | 275 ms |
| Filter by tag | 38 ms | 45 ms |
| Filter by segment | 16 ms | 21 ms |
| Contact detail | 5 ms | 9 ms |
| Contact timeline | 4 ms | 5 ms |
| Segment members, first page | 5 ms | 8 ms |

## What the test found and changed

| Finding (first run) | Cause | Change |
|---|---|---|
| Import at 165 rows per second (would take 1.7 hours) | About 24 statements per row | New contacts in a batch are created with multi-row inserts (contacts, identifiers, consent, subscriptions, lists, tags, audit, events). Existing contacts and rows with problems still go one by one. 2,000+ rows per second |
| The first refresh of the "marketable in India" segment hit the 5-minute limit | Two causes. Country was compared as text, so PostgreSQL could not use its statistics and expected 2,500 rows instead of 250,000. And new members were added with `NOT EXISTS` over the membership table itself: when that table looked empty, the plan rescanned it, growing, for every contact | Country is compared as `char`; new members are added with `ON CONFLICT DO NOTHING`. 18 s |
| Search by email took 1.7 s | A pattern search cannot use the trigram index under row-level security, because `ILIKE` is not leak-proof, so it read the whole table | A whole email address is matched exactly through the identifier index (any of the contact's addresses, any letter case). Part of an address is still a pattern search. 5 ms |
| Segment members page took 0.7 s | Sorted every membership of the segment | Index `(org, segment_id, entered_at desc, contact_id desc)`, migration `0007_load_indexes`. 5 ms |

## Known limitations

- **Upload size.** Import files can be up to 100 MB by default (`MAX_IMPORT_UPLOAD_BYTES`), which holds
  1M rows of a file like the test's. Wider files with many custom columns may need splitting. Other
  files keep the 25 MB limit (`MAX_UPLOAD_BYTES`).
- **Pattern searches** (part of a name, company or address) read the whole contacts table: 254 ms
  at 1M. They stay usable, but grow with the organization. A search service, or a search function that
  applies the tenant filter itself so the trigram indexes can be used, is the next step if this
  becomes slow.
- Totals in the contacts list stop counting at 10,000.
- The test runs one organization at a time on one machine. Concurrency (several imports and refreshes
  at once) and the sending pipeline are tested in later phases (TESTING.md).
