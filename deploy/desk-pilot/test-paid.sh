#!/bin/bash
# Usage: bash test-paid.sh /copy/of/spawner /stable.tgz /pilot.tgz
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
export LAB=$(mktemp -d /tmp/deskpg.XXXXXXXX)
export OLD="$2" NEXT="$3" YX_BAKED_INVENTORY=1
test -f "$OLD" && test -f "$NEXT"
python3 "$here/paid-overlay.py" "$1" "$LAB/delta"
mkdir "$LAB/lab"
cp -RP "$1" "$LAB/lab/spawner"
cp -RP "$here/../../services/gateway-front" "$LAB/lab/gateway-front"
for pkg in shared image-quota; do ln -s "$1/../$pkg" "$LAB/lab/$pkg"; done
cd "$LAB/lab/spawner"
cp -R "$LAB/delta/src/." src/
cp "$here/integration.mjs" test/desk-pilot.test.mjs
cp "$here/pilot-install.mjs" test/
sed 's|platform/plugin-package.ts|platform/desk-package.ts|' test/platform.test.mjs > test/desk-package.test.mjs
cp "$here/check-billing.mjs" test/
sed -i.bak -e 's/0\.4\.12/0.4.15/g' -e '/const privileged=await cookie(admin),ordinary=await cookie(other);/a\
    await (await import("./check-billing.mjs")).checkBilling({origin,pool,config,target,other,fresh,calls,privateToken,common,privileged,ordinary});
' test/desk-pilot.test.mjs
export YX_DESK_REVIEW_TOKEN="$(openssl rand -hex 32)" YX_DESK_WORKER_TOKEN="$(openssl rand -hex 32)" YX_DESK_BILLING_TOKEN="$(openssl rand -hex 32)"
npm run typecheck
node_modules/.bin/tsc -p ../gateway-front/tsconfig.json --noEmit --typeRoots "$PWD/node_modules/@types"
initdb -D "$LAB/db" -A trust -U "$(whoami)" -E UTF8 --locale=C > "$LAB/init.log"
pg_ctl -D "$LAB/db" -o "-h '' -k $LAB -p 58813" -l "$LAB/db.log" start
trap 'pg_ctl -D "$LAB/db" -m fast stop' EXIT
export YX_TEST_DATABASE_URL="postgresql://$(whoami)@localhost:58813/postgres?host=$LAB"
unset YX_TEST_REDIS_URL YX_BUDGET_URL YX_BUDGET_TOKEN
port=$(python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])')
export DESK_TEST_REDIS="redis://127.0.0.1:$port"
redis-server --bind 127.0.0.1 --port "$port" --save '' --appendonly no --dir "$LAB" > "$LAB/redis.log" &
pid=$!
trap 'kill "$pid" || true; pg_ctl -D "$LAB/db" -m fast stop' EXIT
node --test --test-concurrency=1 test/{budget-token,config,auth-http,desk-package,desk-pilot}.test.mjs
