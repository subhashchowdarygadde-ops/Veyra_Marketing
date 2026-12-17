-- Reverts 0006_forms.
DELETE FROM role_permissions WHERE permission = 'forms.read';
DROP FUNCTION IF EXISTS app_find_double_opt_in(bytea);
DROP FUNCTION IF EXISTS app_find_form(text);
DROP TABLE IF EXISTS double_opt_in_tokens, form_submissions, form_versions, forms CASCADE;
DELETE FROM audit_logs WHERE actor_type = 'contact';
ALTER TABLE audit_logs DROP CONSTRAINT audit_logs_actor_type_check;
ALTER TABLE audit_logs ADD CONSTRAINT audit_logs_actor_type_check CHECK (actor_type IN ('user', 'api_key', 'system'));
