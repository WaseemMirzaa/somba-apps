#!/usr/bin/env bash
# Tries the flags of deploy/seed-demo.sh (--with-express, --with-incentives, --with-2fa, any order) with a stub `npm` and temp
# folders only: no database, no API, nothing real is touched.
#   bash deploy/tests/seed-demo-flags.test.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/../seed-demo.sh"
DIR="$(mktemp -d)"
trap 'rm -rf "$DIR"' EXIT
mkdir -p "$DIR/app/api" "$DIR/conf" "$DIR/bin"
printf 'UPLOAD_DIR=%s/up\nPRIVATE_UPLOAD_DIR=%s/priv\nPUBLIC_API_URL=http://localhost:1\n' "$DIR" "$DIR" >"$DIR/app/api/.env"
# The stub records the environment the seed would see and writes the credentials file the script expects.
cat >"$DIR/bin/npm" <<'STUB'
#!/usr/bin/env bash
printf 'args=%s express=%s incentives=%s twofa=%s\n' "$*" "${DEMO_WITH_EXPRESS:-}" "${DEMO_WITH_INCENTIVES:-}" "${DEMO_WITH_2FA:-}" >>"$SEEN"
printf '[x@demo.komoriko.test]\n' >"$DEMO_CREDENTIALS_FILE"
STUB
chmod +x "$DIR/bin/npm"
export SOMBA_TEST_MODE=1 SKIP_RELOAD=1 APP_DIR="$DIR/app" CONF_DIR="$DIR/conf" SEEN="$DIR/seen" PATH="$DIR/bin:$PATH"
pass=0 fail=0
ok() { pass=$((pass + 1)); printf 'ok   %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL %s\n' "$1"; }
run() { : >"$SEEN"; bash "$SCRIPT" "$@" 2>&1; }

out="$(run)"; seen="$(cat "$SEEN")"
[[ "$seen" == *"express= incentives= twofa="* ]] && ok "no flag: nothing is switched on" || bad "plain run: $seen"
[[ "$out" != *"SWITCHED ON"* ]] && ok "no flag: no warning" || bad "plain run warned: $out"

out="$(run --with-incentives)"; seen="$(cat "$SEEN")"
[[ "$seen" == *"incentives=1"* && "$seen" == *"express= "* ]] && ok "--with-incentives sets only DEMO_WITH_INCENTIVES" || bad "incentives flag: $seen"
[[ "$out" == *"--with-incentives: rider incentives will be SWITCHED ON"* && "$out" == *"every REAL rider"* ]] && ok "--with-incentives prints the warning" || bad "incentives warning: $out"
[[ "$seen" == *"seed:demo:prod"* && "$seen" != *"--with-incentives"* ]] && ok "the flag is not passed on to npm" || bad "flag leaked: $seen"

out="$(run --with-express --with-incentives)"; seen="$(cat "$SEEN")"
[[ "$seen" == *"express=1 incentives=1"* ]] && ok "both flags together" || bad "both flags: $seen"
out="$(run --with-incentives --with-2fa --with-express)"; seen="$(cat "$SEEN")"
[[ "$seen" == *"express=1 incentives=1 twofa=1"* ]] && ok "any order, three flags" || bad "three flags: $seen"

out="$(run reset --with-incentives)"; seen="$(cat "$SEEN")"
[[ "$seen" == *"incentives=1"* ]] && ok "the flag works after the command word" || bad "reset + flag: $seen"

out="$(DEMO_WITH_INCENTIVES=1 run)"; seen="$(cat "$SEEN")"
[[ "$seen" == *"incentives=1"* ]] && ok "DEMO_WITH_INCENTIVES=1 in the environment works too" || bad "env var: $seen"

out="$(run nonsense)"
[[ "$out" == *"--with-incentives"* ]] && ok "the usage text names the flag" || bad "usage: $out"

printf '\n%d passed, %d failed\n' "$pass" "$fail"
[[ $fail -eq 0 ]]
