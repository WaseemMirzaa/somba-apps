#!/usr/bin/env bash
# droplet-deploy.sh: lines of /etc/somba/api.extra.env that redefine a key owned by secrets.env are kept OUT of api/.env and reported loudly
# (key names only, never values), every other line is kept. Loads only the filter_extra_env function (between the markers); nothing runs.
#   bash deploy/tests/extra-env-shadow.test.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
DEPLOY="$HERE/../droplet-deploy.sh"
DIR="$(mktemp -d)"
trap 'rm -rf "$DIR"' EXIT
eval "$(sed -n '/^# >>> extra-env-shadow/,/^# <<< extra-env-shadow/p' "$DEPLOY")"
declare -f filter_extra_env >/dev/null || { echo "FAIL filter_extra_env not found between the markers"; exit 1; }
pass=0 fail=0
ok() { pass=$((pass + 1)); printf 'ok   %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL %s\n' "$1"; }

printf 'JWT_SECRET=s1\nJWT_REFRESH_SECRET=s2\nDATA_ENCRYPTION_KEY=s3\nDB_PASSWORD=s4\nADMIN_PASSWORD=s5\n' >"$DIR/secrets.env"

# 1. A second set of the three keys (the live incident): dropped, warned, the rest kept in order.
printf 'SMTP_HOST=mail.example\nJWT_SECRET=OTHER-jwt-value\nSTRIPE_SECRET_KEY=sk_test_x\nJWT_REFRESH_SECRET=OTHER-ref-value\nDATA_ENCRYPTION_KEY=OTHER-enc-value\nMM_PROVIDER=manual\n' >"$DIR/extra1.env"
kept="$(filter_extra_env "$DIR/secrets.env" "$DIR/extra1.env" 2>"$DIR/err1")"; err="$(cat "$DIR/err1")"
[[ "$kept" == $'SMTP_HOST=mail.example\nSTRIPE_SECRET_KEY=sk_test_x\nMM_PROVIDER=manual' ]] && ok "the three shadowing lines are not copied, the others are, in order" || bad "kept: $kept"
[[ "$err" == *"redefines key(s)"*"JWT_SECRET"*"JWT_REFRESH_SECRET"*"DATA_ENCRYPTION_KEY"* ]] && ok "the warning names the three keys" || bad "warning: $err"
[[ "$err" == *"FIX: delete those lines"* && "$err" == *"secrets.env"* ]] && ok "the warning says how to fix it" || bad "fix hint: $err"
[[ "$err" != *"OTHER-"* && "$err" != *"s3"$'\n'* ]] && ok "the warning never prints a value" || bad "value leaked: $err"

# 2. Every key secrets.env owns counts (DB_PASSWORD, ADMIN_PASSWORD), also with `export` and spaces; a similar name does not.
printf 'DB_PASSWORD=x\n  export ADMIN_PASSWORD=y\nJWT_SECRET_OLD=keep-me\nDATA_ENCRYPTION_KEY_NEW=keep-me-too\n# JWT_SECRET=commented\nFOO=bar=baz\n' >"$DIR/extra2.env"
kept="$(filter_extra_env "$DIR/secrets.env" "$DIR/extra2.env" 2>"$DIR/err2")"; err="$(cat "$DIR/err2")"
[[ "$kept" == $'JWT_SECRET_OLD=keep-me\nDATA_ENCRYPTION_KEY_NEW=keep-me-too\n# JWT_SECRET=commented\nFOO=bar=baz' ]] && ok "owned keys dropped (also exported, indented), look-alikes and comments kept" || bad "kept: $kept"
[[ "$err" == *"DB_PASSWORD"*"ADMIN_PASSWORD"* ]] && ok "DB_PASSWORD and ADMIN_PASSWORD are reported too" || bad "warning: $err"

# 3. The same key twice is reported once.
printf 'JWT_SECRET=a\nJWT_SECRET=b\n' >"$DIR/extra3.env"
filter_extra_env "$DIR/secrets.env" "$DIR/extra3.env" >/dev/null 2>"$DIR/err3"
[[ "$(grep -o 'JWT_SECRET' "$DIR/err3" | head -1)" == JWT_SECRET && "$(head -1 "$DIR/err3" | grep -o 'JWT_SECRET' | wc -l | tr -d ' ')" == 1 ]] && ok "a key repeated in the extra file is listed once" || bad "dup: $(cat "$DIR/err3")"

# 4. A clean extra file (or an empty one, or no trailing newline): everything kept, no warning, exit 0.
printf 'SMTP_HOST=mail.example\nSMTP_PORT=587' >"$DIR/extra4.env"
kept="$(filter_extra_env "$DIR/secrets.env" "$DIR/extra4.env" 2>"$DIR/err4")"; rc=$?
[[ $rc -eq 0 && "$kept" == $'SMTP_HOST=mail.example\nSMTP_PORT=587' && ! -s "$DIR/err4" ]] && ok "a clean file passes through untouched with no warning (even without a final newline)" || bad "clean: rc=$rc kept=$kept err=$(cat "$DIR/err4")"
: >"$DIR/extra5.env"
kept="$(filter_extra_env "$DIR/secrets.env" "$DIR/extra5.env" 2>"$DIR/err5")"; rc=$?
[[ $rc -eq 0 && -z "$kept" && ! -s "$DIR/err5" ]] && ok "an empty extra file is fine" || bad "empty: rc=$rc"

# 5. Under the deploy's `set -euo pipefail`, an empty secrets.env must not abort the deploy.
: >"$DIR/empty-secrets.env"
( set -euo pipefail; filter_extra_env "$DIR/empty-secrets.env" "$DIR/extra4.env" >/dev/null 2>&1 ) && ok "set -e / pipefail safe with an empty secrets.env" || bad "set -e aborted"

# 6. The deploy script really uses the filter when it writes api/.env (not a bare cat of the extra file).
grep -q 'filter_extra_env "\$SECRETS" "\$EXTRA"' "$DEPLOY" && ! grep -q '^  cat "\$EXTRA"' "$DEPLOY" && ok "droplet-deploy.sh writes api/.env through filter_extra_env" || bad "droplet-deploy.sh does not use the filter"

printf '\n%d passed, %d failed\n' "$pass" "$fail"
[[ $fail -eq 0 ]]
