-- 0007 indexes found by the 1M-contact load test (Phase 2, slice 2d part 3).
--
-- A segment's members page lists the newest entries first. Without this index, the first page of a
-- 250k-member segment sorted every membership row (0.7 s); with it the page reads 51 index entries.
CREATE INDEX segment_memberships_entered_idx
  ON segment_memberships (organization_id, segment_id, entered_at DESC, contact_id DESC);
