#!/bin/bash
# Usage: bash test-local.sh /copy/of/spawner /stable.tgz /pilot.tgz
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
export LAB=$(mktemp -d /tmp/deskpg.XXXXXXXX)
export OLD="$2" NEXT="$3" YX_BAKED_INVENTORY=1
test -f "$OLD" && test -f "$NEXT"
python3 "$here/manager.py" "$1" "$LAB/delta"
mkdir "$LAB/lab"
cp -RP "$1" "$LAB/lab/spawner"
for pkg in shared gateway-front image-quota; do ln -s "$1/../$pkg" "$LAB/lab/$pkg"; done
cd "$LAB/lab/spawner"
cp -R "$LAB/delta/src/." src/
cp "$here/integration.mjs" test/desk-pilot.test.mjs
cp "$here/pilot-install.mjs" test/
sed 's|platform/plugin-package.ts|platform/desk-package.ts|' test/platform.test.mjs > test/desk-package.test.mjs
npm run typecheck
initdb -D "$LAB/db" -A trust -U "$(whoami)" -E UTF8 --locale=C > "$LAB/init.log"
pg_ctl -D "$LAB/db" -o "-h '' -k $LAB -p 58813" -l "$LAB/db.log" start
trap 'pg_ctl -D "$LAB/db" -m fast stop' EXIT
export YX_TEST_DATABASE_URL="postgresql://$(whoami)@localhost:58813/postgres?host=$LAB"
unset YX_TEST_REDIS_URL YX_BUDGET_URL YX_BUDGET_TOKEN
node --test --test-concurrency=1 test/{budget-token,config,auth-http,desk-package,desk-pilot}.test.mjs
