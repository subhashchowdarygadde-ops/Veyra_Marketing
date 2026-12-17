DROP FUNCTION IF EXISTS app_user_memberships(uuid), app_find_invitation(bytea), app_find_api_key(bytea),
  app_slug_taken(text), app_pending_outbox(integer), app_purge_expired_idempotency(timestamptz),
  app_touch_api_key(uuid, timestamptz);
DROP TABLE IF EXISTS idempotency_keys, outbox_consumptions, outbox_events, files, usage_counters, entitlements,
  api_key_brands, api_keys, audit_logs, invitation_brands, invitations, member_brands, organization_members,
  role_permissions, roles, brands, sessions, organizations, mfa_factors, user_tokens, users CASCADE;
DROP FUNCTION IF EXISTS set_updated_at(), app_current_org();
