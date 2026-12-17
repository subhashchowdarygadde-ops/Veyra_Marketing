# ADR-0005: Event storage, analytics and search without extra infrastructure

Status: **Proposed** (17 Dec 2026)

**Context.** Marketing produces high event volume (message events, clicks, page views, custom events). The brief warns against adding Redis, Kafka or Elasticsearch because they are popular [§38] and against a premature warehouse [§28].

**Decision.** PostgreSQL only at launch:
- `contact_events`, `message_events`, `messages`, `campaign_recipients`, `journey_run_steps` are **range-partitioned by month**; a cron job creates partitions 3 months ahead and drops/archives partitions past retention (archived to S3 as Parquet when the org's retention requires it).
- Reports read **rollup tables** updated incrementally; never scan raw events on page load.
- Search uses `pg_trgm` and `tsvector` indexes.
- Segment membership is materialised (`segment_memberships`) and refreshed by events and schedules.

**Thresholds that trigger re-evaluation** (measured, not guessed): raw event inserts > 5k/s sustained; any rollup job lag > 15 min at p95; segment refresh on 1M contacts > 2 min; search p95 > 500 ms; primary DB storage > 2 TB. Candidates then: ClickHouse/Redshift for analytics, OpenSearch for search, SQS/Kinesis for ingestion.
