#!/usr/bin/env bash
# The demo seed must end in the SAME state whether `riderIncentivesEnabled` is off or already ON before it runs, and a second run must add
# nothing. This runs both orders on a THROWAWAY local MySQL database and compares them (R8 fix: the live credit hook used to write its own
# lines while the seed ran with the setting already on).
#
#   cd api && source <your env file: DB_*, JWT_*, DATA_ENCRYPTION_KEY, UPLOAD_DIR, PRIVATE_UPLOAD_DIR, PUBLIC_API_URL, DEMO_CREDENTIALS_FILE>
#   (npm run build && npm run migration:run && npm run bootstrap:prod:dev, and an API started with `node dist/main.js` on $API_URL)
#   API_URL=http://localhost:3101 bash test/demo-seed-incentives-order.sh
#
# Steps (each seed is `npm run seed:demo`, ~2 min; each check `node test/demo-seed-check.cjs`):
#   remove -> setting ON (with the two rates) -> seed -> check -> seed again (row counts equal) -> remove (back to the empty base)
#   remove -> setting OFF -> seed -> check -> seed again (row counts equal) -> `--with-incentives` run -> check -> remove (back to base)
# Prints one line per step and exits 1 on the first difference. Never run it against a database you care about: it removes the demo.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$HERE/.."
: "${DB_DATABASE:?source your env file first}" "${API_URL:?set API_URL to the running API of that database}"
[[ "${DB_HOST:-127.0.0.1}" == "127.0.0.1" || "${DB_HOST:-}" == "localhost" ]] || { echo "refusing: DB_HOST is not local" >&2; exit 2; }
[[ "$DB_DATABASE" != "somba" ]] || { echo "refusing: DB_DATABASE is the production name 'somba'" >&2; exit 2; }
MYSQL=(mysql -u"${DB_USERNAME:-root}" ${DB_PASSWORD:+-p"$DB_PASSWORD"} "$DB_DATABASE")
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
fail=0
say() { printf '%s\n' "$*"; }
bad() { say "FAIL $*"; fail=1; }

counts() { # every table except the setting store itself
  for t in $("${MYSQL[@]}" -N -e "select table_name from information_schema.tables where table_schema='$DB_DATABASE' order by 1"); do
    [[ "$t" == settings || "$t" == migrations || "$t" == typeorm_metadata ]] && continue
    echo "$t $("${MYSQL[@]}" -N -e "select count(*) from \`$t\`")"
  done
}
seed() { npm run --silent seed:demo > "$WORK/seed.log" 2>&1 || { bad "seed:demo failed"; tail -5 "$WORK/seed.log"; return 1; }; grep -E '✓ incentives|✓ rider profile' "$WORK/seed.log" | cut -c1-200; }
check() { API_URL="$API_URL" node test/demo-seed-check.cjs > "$WORK/check.log" 2>&1; local rc=$?; say "  check: $(grep -E '^[0-9]+ passed' "$WORK/check.log")"; [[ $rc -eq 0 ]] || { bad "demo-seed-check.cjs failed: $(grep '^Failed' "$WORK/check.log" | cut -c1-400)"; }; }
remove() { npm run --silent seed:demo:remove -- --yes > "$WORK/remove.log" 2>&1 || bad "seed:demo:remove failed"; }
clear_incentives() { "${MYSQL[@]}" -e "DELETE FROM settings WHERE \`key\` IN ('riderIncentivesEnabled','riderRatePickupUsd','riderRateDeliveryUsd')"; }
put() { "${MYSQL[@]}" -e "INSERT INTO settings (\`key\`, value) VALUES ('$1','$2') ON DUPLICATE KEY UPDATE value='$2'"; }
# Rows the check script itself writes (logins make refresh tokens and fraud/audit lines) are not the seed's: counts are taken right
# before the second seed run and right after it, with no check in between.
same_after_second_run() {
  counts > "$WORK/c1"; seed > "$WORK/out"; counts > "$WORK/c2"
  local out; out="$(cat "$WORK/out")"
  say "$out"
  grep -q "incentives: 0 line(s) added" <<<"$out" || bad "the second run added incentive lines"
  if diff -q "$WORK/c1" "$WORK/c2" > /dev/null; then say "  second run added no rows"; else bad "the second run changed row counts:"; diff "$WORK/c1" "$WORK/c2"; fi
}

say "== base"
remove; clear_incentives; counts > "$WORK/base"

say "== A. incentives ALREADY ON before the seed"
put riderIncentivesEnabled true; put riderRatePickupUsd 0.5; put riderRateDeliveryUsd 1
seed; check; same_after_second_run
remove; counts > "$WORK/after"; diff -q "$WORK/base" "$WORK/after" > /dev/null && say "  remove left nothing behind" || { bad "remove left rows behind:"; diff "$WORK/base" "$WORK/after"; }

say "== B. incentives OFF before the seed, then the --with-incentives run"
clear_incentives
seed; DEMO_CHECK_EXPECT_INCENTIVES=0 check; same_after_second_run
DEMO_WITH_INCENTIVES=1 seed; DEMO_CHECK_EXPECT_INCENTIVES=1 check
remove; counts > "$WORK/after"; diff -q "$WORK/base" "$WORK/after" > /dev/null && say "  remove left nothing behind" || { bad "remove left rows behind:"; diff "$WORK/base" "$WORK/after"; }

[[ $fail -eq 0 ]] && say "OK: both orders pass the check, second runs add nothing, remove leaves nothing" || say "FAILED"
exit $fail
