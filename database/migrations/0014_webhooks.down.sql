-- Reverts 0014_webhooks.
DROP FUNCTION IF EXISTS app_webhook_deliveries_cleanup();
DROP TABLE IF EXISTS webhook_deliveries, webhook_endpoints CASCADE;
