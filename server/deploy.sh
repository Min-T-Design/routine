#!/usr/bin/env bash
# Triển khai Routine API lên Cloudflare bằng REST API.
# Cần: CF_ACCOUNT (account id) và token Cloudflare (header Authorization: Bearer ...).
# Tuỳ chọn, cho đăng nhập tài khoản:
#   GOOGLE_CLIENT_ID=xxx.apps.googleusercontent.com (OAuth Client ID từ Google Cloud Console)
#   RESEND_API_KEY=re_xxx (API key từ resend.com, dùng gửi mã đăng nhập qua email)
set -euo pipefail
cd "$(dirname "$0")"
C=https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT
AUTH=(-H "Authorization: Bearer ${CF_TOKEN:-proxy-injected}")
NAME=routine-api
j(){ python3 -c "import sys,json;d=json.load(sys.stdin);assert d.get('success'),d.get('errors');print($1)"; }

DB=$(curl -s "${AUTH[@]}" "$C/d1/database?name=routine" | j "next((x['uuid'] for x in d['result'] if x['name']=='routine'),'')")
if [ -z "$DB" ]; then DB=$(curl -s "${AUTH[@]}" -X POST "$C/d1/database" -H 'Content-Type: application/json' -d '{"name":"routine"}' | j "d['result']['uuid']"); fi
echo "D1: $DB"
python3 -c "import json;print(json.dumps({'sql':open('schema.sql').read()}))" | curl -s "${AUTH[@]}" -X POST "$C/d1/database/$DB/query" -H 'Content-Type: application/json' -d @- | j "'schema ok'"
META=$(DB="$DB" python3 -c "
import json, os
bindings = [{'type': 'd1', 'name': 'DB', 'id': os.environ['DB']}]
if os.environ.get('GOOGLE_CLIENT_ID'): bindings.append({'type': 'plain_text', 'name': 'GOOGLE_CLIENT_ID', 'text': os.environ['GOOGLE_CLIENT_ID']})
if os.environ.get('RESEND_API_KEY'): bindings.append({'type': 'secret_text', 'name': 'RESEND_API_KEY', 'text': os.environ['RESEND_API_KEY']})
print(json.dumps({'main_module': 'worker.js', 'compatibility_date': '2026-11-01', 'bindings': bindings}))
")
curl -s "${AUTH[@]}" -X PUT "$C/workers/scripts/$NAME" -F "metadata=$META;type=application/json" -F "worker.js=@worker.js;type=application/javascript+module" | j "'upload ok'"
curl -s "${AUTH[@]}" -X PUT "$C/workers/scripts/$NAME/schedules" -H 'Content-Type: application/json' -d '[{"cron":"* * * * *"}]' | j "'cron ok'"
curl -s "${AUTH[@]}" -X POST "$C/workers/scripts/$NAME/subdomain" -H 'Content-Type: application/json' -d '{"enabled":true,"previews_enabled":false}' | j "'workers.dev ok'"
SUBD=$(curl -s "${AUTH[@]}" "$C/workers/subdomain" | j "d['result']['subdomain']")
echo "URL: https://$NAME.$SUBD.workers.dev"
