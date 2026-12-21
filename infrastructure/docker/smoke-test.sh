#!/usr/bin/env bash
# Runs the production images together and checks they work: migrations as a non-superuser owner, the
# API in production mode as the application role, the worker, and the web app proxying the API.
# Used by CI (containers job); runs locally too once the four images are built.
set -euo pipefail

cleanup() { docker rm -f vm-pg vm-api vm-worker vm-web >/dev/null 2>&1 || true; docker network rm vm-smoke >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup

APP_PASSWORD="$(openssl rand -hex 16)"
docker network create vm-smoke >/dev/null
docker run -d --name vm-pg --network vm-smoke -e POSTGRES_PASSWORD=postgres postgres:16 >/dev/null
for _ in $(seq 1 30); do docker exec vm-pg pg_isready -U postgres >/dev/null 2>&1 && break; sleep 2; done
sleep 2
docker exec vm-pg psql -U postgres -c "CREATE ROLE veyra_marketing_owner LOGIN CREATEDB CREATEROLE PASSWORD 'owner_smoke'" >/dev/null
docker exec vm-pg psql -U postgres -c "CREATE DATABASE veyra_marketing OWNER veyra_marketing_owner" >/dev/null

docker run --rm --network vm-smoke \
  -e DATABASE_OWNER_URL=postgres://veyra_marketing_owner:owner_smoke@vm-pg:5432/veyra_marketing \
  -e DATABASE_APP_PASSWORD="$APP_PASSWORD" veyra-marketing-migrate

APP_DB="postgres://veyra_marketing_app:${APP_PASSWORD}@vm-pg:5432/veyra_marketing"
# The API and the worker share the session secret: the worker signs links in campaign emails.
SESSION_SECRET="$(openssl rand -base64 48)"
docker run -d --name vm-api --network vm-smoke -p 4000:4000 \
  -e DATABASE_URL="$APP_DB" -e AWS_REGION=ap-south-1 -e CELL_ID=smoke \
  -e SESSION_SECRET="$SESSION_SECRET" -e MFA_ENCRYPTION_KEY="$(openssl rand -base64 32)" \
  -e API_PUBLIC_URL=https://marketing.example.test -e WEB_PUBLIC_URL=https://marketing.example.test \
  -e PAGES_PUBLIC_URL=https://pages.example.test \
  -e STORAGE_DRIVER=s3 -e S3_BUCKET=smoke-test-bucket veyra-marketing-api >/dev/null
docker run -d --name vm-worker --network vm-smoke -e DATABASE_URL="$APP_DB" -e EMAIL_TRANSPORT=smtp -e SMTP_URL=smtp://localhost:1025 \
  -e STORAGE_DRIVER=s3 -e S3_BUCKET=smoke-test-bucket -e AWS_REGION=ap-south-1 -e SESSION_SECRET="$SESSION_SECRET" \
  -e API_PUBLIC_URL=https://marketing.example.test -e WEB_PUBLIC_URL=https://marketing.example.test -e PAGES_PUBLIC_URL=https://pages.example.test veyra-marketing-worker >/dev/null
docker run -d --name vm-web --network vm-smoke -p 3000:3000 -e API_INTERNAL_URL=http://vm-api:4000 veyra-marketing-web >/dev/null

for _ in $(seq 1 30); do curl -fs http://localhost:4000/health/ready >/dev/null && break; sleep 2; done
curl -fsS http://localhost:4000/health/ready | grep -q '"cell":"smoke"'
for _ in $(seq 1 30); do curl -fs -o /dev/null http://localhost:3000/login && break; sleep 2; done
curl -fsS -D headers.txt -o login.html http://localhost:3000/login
grep -qi '^x-frame-options: DENY' headers.txt
grep -q 'VEYRA Marketing' login.html
# The web app proxies the API: an anonymous call reaches the API and is refused.
test "$(curl -s -o /dev/null -w '%{http_code}' http://localhost:3000/api/v1/brands)" = 401
# A sign-up through the proxy works end to end and sets the session cookie.
code=$(curl -s -o /dev/null -w '%{http_code}' -c cookies.txt -H 'content-type: application/json' \
  -d '{"name":"Smoke","email":"smoke@example.test","password":"correct horse battery staple","accept_terms":true}' http://localhost:3000/api/v1/auth/signup)
test "$code" = 201
grep -q vm_session cookies.txt
# The worker is running and connected.
sleep 3
docker logs vm-worker 2>&1 | grep -q "Worker connected"
test "$(docker inspect -f '{{.State.Running}}' vm-worker)" = true
rm -f headers.txt login.html cookies.txt
echo "Smoke test passed."
