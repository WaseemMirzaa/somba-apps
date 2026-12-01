#!/usr/bin/env bash
# deploy/seed-demo.sh must run the seed and the removal with the keys the API runs with (/etc/somba/secrets.env), even when
# /etc/somba/api.extra.env put a DIFFERENT second set of JWT_SECRET / JWT_REFRESH_SECRET / DATA_ENCRYPTION_KEY into api/.env.
# Stub `sudo` (it emulates `sudo -u somba --preserve-env=LIST cmd`: only the listed variables and PATH survive) and stub `npm` (it emulates
# dotenv: api/.env is read, the LAST duplicate wins, but a variable that is already set is never overridden). Nothing real is touched.
#   bash deploy/tests/seed-demo-keys.test.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/../seed-demo.sh"
DIR="$(mktemp -d)"
trap 'rm -rf "$DIR"' EXIT
mkdir -p "$DIR/app/api" "$DIR/conf" "$DIR/bin"

SEC_ENC=aaaa1111secretsfileenc; SEC_JWT=bbbb2222secretsfilejwt; SEC_REF=cccc3333secretsfileref
EXT_ENC=zzzz9999extrafileenc;   EXT_JWT=yyyy8888extrafilejwt;   EXT_REF=xxxx7777extrafileref
printf 'JWT_SECRET=%s\nJWT_REFRESH_SECRET=%s\nDATA_ENCRYPTION_KEY=%s\nDB_PASSWORD=dbpass-only-in-secrets\nADMIN_PASSWORD=adminpass-only-in-secrets\n' "$SEC_JWT" "$SEC_REF" "$SEC_ENC" >"$DIR/conf/secrets.env"
# api/.env as droplet-deploy.sh wrote it BEFORE the fix: the base keys, then the extra file with a second set.
printf 'UPLOAD_DIR=%s/up\nPRIVATE_UPLOAD_DIR=%s/priv\nPUBLIC_API_URL=http://localhost:1\nJWT_SECRET=%s\nJWT_REFRESH_SECRET=%s\nDATA_ENCRYPTION_KEY=%s\nDB_PASSWORD=dbpass-only-in-secrets\nJWT_SECRET=%s\nJWT_REFRESH_SECRET=%s\nDATA_ENCRYPTION_KEY=%s\n' \
  "$DIR" "$DIR" "$SEC_JWT" "$SEC_REF" "$SEC_ENC" "$EXT_JWT" "$EXT_REF" "$EXT_ENC" >"$DIR/app/api/.env"

# sudo stub: -u USER --preserve-env=LIST CMD...  -> env -i with the listed variables only (plus PATH), like sudo's env_reset.
cat >"$DIR/bin/sudo" <<'STUB'
#!/usr/bin/env bash
[[ "$1" == "-u" ]] || exit 99; shift 2
list=""; [[ "$1" == --preserve-env=* ]] && { list="${1#--preserve-env=}"; shift; }
args=("PATH=$PATH" "SEEN=$SEEN" "HOME=$HOME")
IFS=, read -ra names <<<"$list"
for n in "${names[@]}"; do [[ -n "${!n+x}" ]] && args+=("$n=${!n}"); done
exec env -i "${args[@]}" "$@"
STUB
# npm stub: dotenv emulation (api/.env, last wins, never overrides an existing variable), then record what the seed would see.
cat >"$DIR/bin/npm" <<'STUB'
#!/usr/bin/env bash
if [[ -f .env ]]; then
  while IFS= read -r l; do
    k="${l%%=*}"; [[ -z "${!k+x}" ]] && export "$k=${l#*=}"
  done < <(awk '/^[A-Z_]+=/{v[substr($0,1,index($0,"=")-1)]=substr($0,index($0,"=")+1)} END{for(k in v)print k"="v[k]}' .env)
fi
printf 'args=%s enc=%s jwt=%s ref=%s dbpass=%s admin=%s\n' "$*" "${DATA_ENCRYPTION_KEY:-}" "${JWT_SECRET:-}" "${JWT_REFRESH_SECRET:-}" "${DB_PASSWORD:-}" "${ADMIN_PASSWORD:-}" >>"$SEEN"
case "$*" in *seed:demo:prod*) printf '[x@demo.komoriko.test]\n' >"$DEMO_CREDENTIALS_FILE";; esac
STUB
chmod +x "$DIR/bin/sudo" "$DIR/bin/npm"
export SOMBA_TEST_MODE=1 SOMBA_TEST_SUDO=1 SKIP_RELOAD=1 APP_DIR="$DIR/app" CONF_DIR="$DIR/conf" SEEN="$DIR/seen" PATH="$DIR/bin:$PATH"
pass=0 fail=0
ok() { pass=$((pass + 1)); printf 'ok   %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL %s\n' "$1"; }
run() { : >"$SEEN"; bash "$SCRIPT" "$@" 2>&1; }

for cmd in seed reset "remove" "remove --yes"; do
  # shellcheck disable=SC2086
  out="$(run $cmd)"; seen="$(cat "$SEEN")"
  [[ "$seen" == *"enc=$SEC_ENC jwt=$SEC_JWT ref=$SEC_REF"* ]] && ok "$cmd: the app sees the secrets.env keys" || bad "$cmd: wrong keys: $seen"
  [[ "$seen" != *"$EXT_ENC"* && "$seen" != *"$EXT_JWT"* && "$seen" != *"$EXT_REF"* ]] && ok "$cmd: none of the api.extra.env keys is used" || bad "$cmd: extra key leaked: $seen"
  [[ "$seen" != *"adminpass-only-in-secrets"* ]] && ok "$cmd: ADMIN_PASSWORD of secrets.env is not handed to the app user" || bad "$cmd: passwords passed on: $seen"
done

# Control: without secrets.env the emulated dotenv picks the extra file's key (that is the bug this fixes), and the script says so.
mv "$DIR/conf/secrets.env" "$DIR/conf/secrets.env.off"
out="$(run seed)"; seen="$(cat "$SEEN")"
[[ "$seen" == *"enc=$EXT_ENC"* ]] && ok "control: without secrets.env the duplicate in api/.env wins (the emulation reproduces the bug)" || bad "control: $seen"
[[ "$out" == *"WARNING"*"secrets.env not found"* ]] && ok "control: a missing secrets.env is warned about" || bad "control warning: $out"
mv "$DIR/conf/secrets.env.off" "$DIR/conf/secrets.env"

# An incomplete secrets.env is refused, nothing runs.
printf 'JWT_SECRET=only-this\n' >"$DIR/conf/secrets.env"
out="$(run seed)"; rc=$?; seen="$(cat "$SEEN")"
[[ "$out" == *"must define DATA_ENCRYPTION_KEY"* && -z "$seen" ]] && ok "an incomplete secrets.env stops the script before anything runs" || bad "incomplete: $out / $seen"

printf '\n%d passed, %d failed\n' "$pass" "$fail"
[[ $fail -eq 0 ]]
