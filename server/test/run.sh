#!/usr/bin/env bash
# Runs test/e2e.mjs against `wrangler dev` with a throwaway local D1 and the
# mocks in test/mock.mjs. Nothing touches the real D1, Anthropic or PayOS.
#   cd server && bash test/run.sh
set -u
cd "$(dirname "$0")/.."
node --test test/pro-admin.test.mjs || exit $?
WORK="$(mktemp -d)"
PORT=${PORT:-8791}
export BASE="http://127.0.0.1:$PORT" PERSIST="$WORK/state" MAIL_LOG="$WORK/wrangler.log" MOCK_PORT=${MOCK_PORT:-8799} CHECKSUM=test-checksum
npx wrangler d1 execute quick-translate-stats --local --persist-to "$PERSIST" --file schema.sql >/dev/null 2>&1 || exit $?
npx wrangler d1 execute quick-translate-stats --local --persist-to "$PERSIST" --file pro-admin.sql >/dev/null 2>&1 || exit $?
npx wrangler d1 execute swipelate-mobile-beta --local --persist-to "$PERSIST" --file mobile-beta.sql >/dev/null 2>&1 || exit $?
node test/mock.mjs & MOCK=$!
npx wrangler dev --port $PORT --persist-to "$PERSIST" \
  --var MAIL_PROVIDER:log --var ANTHROPIC_KEY:test-key --var ANTHROPIC_URL:http://127.0.0.1:$MOCK_PORT/v1/messages \
  --var PAYOS_CLIENT_ID:test-client --var PAYOS_API_KEY:test-api --var PAYOS_CHECKSUM_KEY:$CHECKSUM \
  --var ADMIN_PIN:local-test-pin --var PAYOS_API:http://127.0.0.1:$MOCK_PORT/v2/payment-requests >"$MAIL_LOG" 2>&1 & DEV=$!
for _ in $(seq 1 60); do curl -s -o /dev/null $BASE/ && break; sleep 1; done
node test/e2e.mjs; STATUS=$?
[ $STATUS -ne 0 ] && tail -25 "$MAIL_LOG"
kill $DEV $MOCK 2>/dev/null
# npx starts node, which starts (and restarts) workerd: stop the wrangler processes
# first, then whatever still listens on the ports.
if command -v powershell >/dev/null; then
  powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { \$_.CommandLine -match 'wrangler.*dev --port $PORT' } | ForEach-Object { Stop-Process -Id \$_.ProcessId -Force -ErrorAction SilentlyContinue }" >/dev/null 2>&1
fi
for port in $PORT $MOCK_PORT; do
  if command -v taskkill >/dev/null; then
    for pid in $(netstat -ano | grep "127.0.0.1:$port " | grep LISTEN | awk '{print $NF}' | sort -u); do taskkill //F //T //PID "$pid" >/dev/null 2>&1; done
  else
    fuser -k "$port/tcp" >/dev/null 2>&1
  fi
done
sleep 2; rm -rf "$WORK" 2>/dev/null
exit $STATUS
