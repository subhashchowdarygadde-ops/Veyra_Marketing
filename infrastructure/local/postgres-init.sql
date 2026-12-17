-- Local roles, matching AWS: the owner runs migrations and is NOT a superuser, so row-level security
-- behaves as in production. The application role (veyra_marketing_app) is created by the migrations.
CREATE ROLE veyra_marketing_owner LOGIN CREATEDB CREATEROLE PASSWORD 'owner_dev';
CREATE DATABASE veyra_marketing_dev OWNER veyra_marketing_owner;
