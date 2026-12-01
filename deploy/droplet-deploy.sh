#!/usr/bin/env bash
# =============================================================================
# KOMORIKO — one-command deploy to a DigitalOcean droplet (Ubuntu 22.04/24.04)
#
# Run ON the droplet, as root, on a fresh box OR on every update (idempotent):
#
#   curl -fsSL https://raw.githubusercontent.com/waseemmirzaa/somba-apps/<branch>/deploy/droplet-deploy.sh -o deploy.sh
#   DOMAIN=shop.example.com ADMIN_EMAIL=you@example.com bash deploy.sh
#
# Required:  DOMAIN        hostname pointing at this droplet (or the droplet IP)
#            ADMIN_EMAIL   login of the first super-admin
# Optional:  BRANCH        git branch to deploy            (default: main)
#            REPO          git URL                          (default: the project repo)
#            SSL           1 = get a Let's Encrypt cert     (default: 1 if DOMAIN is a hostname)
#            ADMIN_NAME    display name of the admin        (default: Administrator)
#
# What it does:  installs Node 22 + nginx + MySQL 8 + pm2, creates the database,
# generates all secrets ONCE into /etc/somba/secrets.env (root-only), builds the
# API + web, applies migrations, creates the admin, starts both under pm2
# (auto-restart on reboot), configures nginx (+HTTPS) and the firewall, then
# checks health. It NEVER runs the destructive demo seed.
#
# Optional integrations (email, SMS, Firebase push): put KEY=VALUE lines in
# /etc/somba/api.extra.env — they are appended to the API env on every deploy
# and survive updates.  See docs/DEPLOYMENT.md.
# A line there that redefines a key owned by /etc/somba/secrets.env (JWT_SECRET, JWT_REFRESH_SECRET, DATA_ENCRYPTION_KEY, DB_PASSWORD,
# ADMIN_PASSWORD) is NOT copied into api/.env: the deploy warns and says how to fix it (function filter_extra_env).
# =============================================================================
set -euo pipefail

DOMAIN="${DOMAIN:?Set DOMAIN=your.domain (or the droplet IP)}"
ADMIN_EMAIL="${ADMIN_EMAIL:?Set ADMIN_EMAIL=you@example.com}"
BRANCH="${BRANCH:-main}"
REPO="${REPO:-https://github.com/waseemmirzaa/somba-apps.git}"
ADMIN_NAME="${ADMIN_NAME:-Administrator}"
APP_USER=somba
APP_DIR=/opt/somba
# Persistent data (uploads, KYC files): outside the project folder, never deleted by a deploy.
DATA_DIR=/var/lib/somba
CONF_DIR=/etc/somba
SECRETS="$CONF_DIR/secrets.env"
EXTRA="$CONF_DIR/api.extra.env"

# >>> extra-env-shadow
# api.extra.env is appended to api/.env. The running API gets the keys of secrets.env as process variables (exported before pm2 starts) and
# a process variable always beats api/.env, but anything that reads api/.env alone (the demo seed, scripts, dotenv) lets the LAST duplicate
# win, which would be the extra file's. So: lines that redefine a key owned by secrets.env are left out of api/.env and reported, by name only.
#   filter_extra_env SECRETS_FILE EXTRA_FILE   -> kept lines on stdout, the warning on stderr
filter_extra_env() {
  local secrets="$1" extra="$2" owned line shadowed=""
  owned=" $(grep -oE '^[[:space:]]*(export[[:space:]]+)?[A-Za-z_][A-Za-z0-9_]*=' "$secrets" | sed -E 's/^[[:space:]]*(export[[:space:]]+)?//; s/=$//' | tr '\n' ' ' || true) "
  while IFS= read -r line || [[ -n "$line" ]]; do
    if [[ "$line" =~ ^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)= && "$owned" == *" ${BASH_REMATCH[2]} "* ]]; then
      case " $shadowed " in *" ${BASH_REMATCH[2]} "*) ;; *) shadowed="$shadowed ${BASH_REMATCH[2]}";; esac
      continue
    fi
    printf '%s\n' "$line"
  done < "$extra"
  if [[ -n "$shadowed" ]]; then
    {
      printf '\033[1;31m⚠⚠ %s redefines key(s) that %s owns:%s\033[0m\n' "$extra" "$secrets" "$shadowed"
      printf '   Those lines were NOT copied into the API environment: the API keeps using the values in %s, so sessions and encrypted data stay valid.\n' "$secrets"
      printf '   FIX: delete those lines from %s (they are ignored on every deploy and would only confuse tools that read api/.env).\n' "$extra"
      printf '   To really change a key, change it in %s (and re-run this deploy). Do NOT change DATA_ENCRYPTION_KEY once data exists: it makes every encrypted e-mail, phone and address unreadable.\n' "$secrets"
    } >&2
  fi
}
# <<< extra-env-shadow

is_ip() { [[ "$1" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; }
if is_ip "$DOMAIN"; then SSL="${SSL:-0}"; else SSL="${SSL:-1}"; fi
SCHEME=http; [[ "$SSL" == "1" ]] && SCHEME=https
BASE_URL="$SCHEME://$DOMAIN"

log() { printf '\n\033[1;34m▶ %s\033[0m\n' "$*"; }
die() { printf '\033[1;31m✖ %s\033[0m\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "Run as root (sudo -i)."
[[ -r /etc/os-release ]] && . /etc/os-release
[[ "${ID:-}" == "ubuntu" ]] || die "This script targets Ubuntu (found: ${ID:-unknown})."
[[ "$SSL" == "1" ]] && is_ip "$DOMAIN" && die "SSL=1 needs a hostname, not an IP."

# ── 1. System packages ───────────────────────────────────────────────────────
log "Installing system packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg git nginx ufw build-essential openssl mysql-server unattended-upgrades >/dev/null
[[ "$SSL" == "1" ]] && apt-get install -y -qq certbot python3-certbot-nginx >/dev/null

if ! command -v node >/dev/null || [[ "$(node -p 'process.versions.node.split(".")[0]')" != "22" ]]; then
  log "Installing Node.js 22"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
command -v pm2 >/dev/null || npm install -g pm2 >/dev/null 2>&1

# ── 2. App user + secrets (generated once, never overwritten) ────────────────
id "$APP_USER" >/dev/null 2>&1 || useradd -m -s /bin/bash "$APP_USER"
mkdir -p "$CONF_DIR"; chmod 700 "$CONF_DIR"
if [[ ! -f "$SECRETS" ]]; then
  log "Generating secrets → $SECRETS"
  umask 077
  cat > "$SECRETS" <<EOF
JWT_SECRET=$(openssl rand -hex 32)
JWT_REFRESH_SECRET=$(openssl rand -hex 32)
DATA_ENCRYPTION_KEY=$(openssl rand -hex 32)
DB_PASSWORD=$(openssl rand -hex 16)
ADMIN_PASSWORD=$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-20)Aa1!
EOF
  FIRST_RUN=1
else
  FIRST_RUN=0
fi
touch "$EXTRA"; chmod 600 "$EXTRA"
set -a
# shellcheck source=/dev/null
. "$SECRETS"
set +a

# ── 3. MySQL: database + dedicated user (idempotent) ─────────────────────────
log "Configuring MySQL"
systemctl enable --now mysql >/dev/null 2>&1
mysql <<SQL
CREATE DATABASE IF NOT EXISTS somba CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS 'somba'@'localhost' IDENTIFIED BY '${DB_PASSWORD}';
ALTER USER 'somba'@'localhost' IDENTIFIED BY '${DB_PASSWORD}';
GRANT ALL PRIVILEGES ON somba.* TO 'somba'@'localhost';
FLUSH PRIVILEGES;
SQL

# ── 4. Code ──────────────────────────────────────────────────────────────────
log "Fetching code ($BRANCH)"
if [[ -d "$APP_DIR/.git" ]]; then
  git -C "$APP_DIR" fetch --quiet origin "$BRANCH"
  git -C "$APP_DIR" reset --hard --quiet "origin/$BRANCH"
else
  git clone --quiet --branch "$BRANCH" "$REPO" "$APP_DIR"
fi
chown -R "$APP_USER:$APP_USER" "$APP_DIR"

# ── 5. Environment files ─────────────────────────────────────────────────────
log "Writing environment"
install -m 600 -o "$APP_USER" -g "$APP_USER" /dev/null "$APP_DIR/api/.env"
{
  cat <<EOF
NODE_ENV=production
PORT=3001
CORS_ORIGINS=$BASE_URL
WEB_URL=$BASE_URL
PUBLIC_API_URL=$BASE_URL
UPLOAD_DIR=$DATA_DIR/uploads
PRIVATE_UPLOAD_DIR=$DATA_DIR/uploads-private
JWT_SECRET=$JWT_SECRET
JWT_REFRESH_SECRET=$JWT_REFRESH_SECRET
DATA_ENCRYPTION_KEY=$DATA_ENCRYPTION_KEY
DB_TYPE=mysql
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USERNAME=somba
DB_PASSWORD=$DB_PASSWORD
DB_DATABASE=somba
DB_SYNCHRONIZE=false
EOF
  filter_extra_env "$SECRETS" "$EXTRA"
} > "$APP_DIR/api/.env"
# Uploads live OUTSIDE the project folder ($DATA_DIR), so a redeploy, a git reset or a manual
# removal of $APP_DIR can never delete customer photos or KYC documents.
mkdir -p "$DATA_DIR/uploads" "$DATA_DIR/uploads-private"
# Files written by an older deploy inside the project folder are copied across, never moved or deleted.
# Once you have checked them, remove the old folders yourself.
for old in uploads uploads-private; do
  if [[ -d "$APP_DIR/$old" && -n "$(ls -A "$APP_DIR/$old" 2>/dev/null)" ]]; then
    cp -an "$APP_DIR/$old/." "$DATA_DIR/$old/"
    echo "Copied old $APP_DIR/$old into $DATA_DIR/$old (originals kept)."
  fi
done
chown -R "$APP_USER:$APP_USER" "$DATA_DIR"
# Store KYC documents are served only through the authenticated API, never from a public folder.
chmod 700 "$DATA_DIR/uploads-private"

# NEXT_PUBLIC_* are baked into the web bundle at BUILD time.
# Firebase web settings (incl. NEXT_PUBLIC_FIREBASE_VAPID_KEY, needed for web push) and the Google Maps browser key
# (NEXT_PUBLIC_GOOGLE_MAPS_API_KEY, optional NEXT_PUBLIC_GOOGLE_MAPS_MAP_ID) live in $WEB_EXTRA, root-only, so they
# survive redeploys. Only NEXT_PUBLIC_FIREBASE_* and those two NEXT_PUBLIC_GOOGLE_MAPS_* lines are copied.
WEB_EXTRA="$CONF_DIR/web.env"
{
  cat <<EOF
NEXT_PUBLIC_API_URL=$BASE_URL
NEXT_PUBLIC_SOCKET_URL=$BASE_URL
NEXT_PUBLIC_DEMO_MODE=false
EOF
  if [[ -f "$WEB_EXTRA" ]]; then grep -E '^(NEXT_PUBLIC_FIREBASE_[A-Z_]+|NEXT_PUBLIC_GOOGLE_MAPS_API_KEY|NEXT_PUBLIC_GOOGLE_MAPS_MAP_ID)=[^"[:space:]]*$' "$WEB_EXTRA" || true; fi
} > "$APP_DIR/web/.env.local"
chown "$APP_USER:$APP_USER" "$APP_DIR/web/.env.local"
chmod 600 "$APP_DIR/web/.env.local"

# ── 6. Build ─────────────────────────────────────────────────────────────────
log "Building API"
sudo -u "$APP_USER" bash -c "cd '$APP_DIR/api' && npm ci --no-audit --no-fund && npm run build"
log "Building web (takes a few minutes)"
sudo -u "$APP_USER" bash -c "cd '$APP_DIR/web' && npm ci --no-audit --no-fund && npm run build"

# ── 7. Start (the API applies pending migrations on boot) ────────────────────
log "Starting services"
sudo -u "$APP_USER" bash -c "cd '$APP_DIR' && pm2 startOrReload deploy/ecosystem.config.cjs --update-env && pm2 save" >/dev/null
env PATH="$PATH:/usr/bin" pm2 startup systemd -u "$APP_USER" --hp "/home/$APP_USER" >/dev/null 2>&1 || true

log "Waiting for the API to be healthy (migrations run on first boot)"
for _ in $(seq 1 60); do
  curl -fsS http://127.0.0.1:3001/api/v1/health >/dev/null 2>&1 && break || sleep 2
done
curl -fsS http://127.0.0.1:3001/api/v1/health >/dev/null 2>&1 \
  || die "API did not become healthy. Check: sudo -u $APP_USER pm2 logs somba-api"

# ── 8. First admin + base data (idempotent, never deletes) ───────────────────
log "Creating admin + base data"
sudo -u "$APP_USER" bash -c "cd '$APP_DIR/api' && ADMIN_EMAIL='$ADMIN_EMAIL' ADMIN_PASSWORD='$ADMIN_PASSWORD' ADMIN_NAME='$ADMIN_NAME' npm run bootstrap:prod"

# ── 9. nginx ─────────────────────────────────────────────────────────────────
log "Configuring nginx"
sed -e "s/yourdomain.com www.yourdomain.com/$DOMAIN/" -e "s/yourdomain.com/$DOMAIN/g" \
  "$APP_DIR/deploy/nginx/somba.conf" > /etc/nginx/sites-available/somba.conf
ln -sf /etc/nginx/sites-available/somba.conf /etc/nginx/sites-enabled/somba.conf
rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl reload nginx

# ── 9b. Nightly backups + automatic security updates ────────────────────────
log "Backups (daily 03:15, 14 days kept) and unattended security updates"
install -m 755 "$APP_DIR/deploy/backup.sh" /usr/local/bin/somba-backup
printf 'UPLOAD_DIR=%s/uploads\nPRIVATE_UPLOAD_DIR=%s/uploads-private\n15 3 * * * root /usr/local/bin/somba-backup >> /var/log/somba-backup.log 2>&1\n' "$DATA_DIR" "$DATA_DIR" > /etc/cron.d/somba-backup
chmod 644 /etc/cron.d/somba-backup
printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' > /etc/apt/apt.conf.d/20auto-upgrades
/usr/local/bin/somba-backup >/dev/null 2>&1 || printf '\033[1;33m⚠ first backup failed — run somba-backup by hand to see why\033[0m\n'

# ── 10. Firewall + HTTPS ─────────────────────────────────────────────────────
log "Firewall"
ufw allow OpenSSH >/dev/null; ufw allow 'Nginx Full' >/dev/null; ufw --force enable >/dev/null

if [[ "$SSL" == "1" ]]; then
  log "HTTPS (Let's Encrypt)"
  certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos -m "$ADMIN_EMAIL" --redirect \
    || printf '\033[1;33m⚠ certbot failed — is the DNS A record for %s pointing at this droplet? Re-run later: certbot --nginx -d %s\033[0m\n' "$DOMAIN" "$DOMAIN"
fi

# ── 11. Verify through nginx ─────────────────────────────────────────────────
log "Verifying"
curl -fsS -H "Host: $DOMAIN" "http://127.0.0.1/api/v1/health" && echo
curl -fsS -o /dev/null -w "web → HTTP %{http_code}\n" -H "Host: $DOMAIN" "http://127.0.0.1/"

cat <<EOF

══════════════════════════════════════════════════════════════════════════════
 ✅  KOMORIKO is live:  $BASE_URL
──────────────────────────────────────────────────────────────────────────────
 Admin login:   $ADMIN_EMAIL
EOF
if [[ "$FIRST_RUN" == "1" ]]; then
  cat <<EOF
 Admin password (shown ONCE — save it now, then change it in the app):
                $ADMIN_PASSWORD
EOF
else
  echo " Admin password: unchanged (stored in $SECRETS)"
fi
cat <<EOF

 🔐 BACK UP $SECRETS off this server.  DATA_ENCRYPTION_KEY protects every
    customer's email/phone/address — if it is lost, that data is unrecoverable.

 Optional (edit $EXTRA, then re-run this script):
    SMTP_HOST SMTP_PORT SMTP_USER SMTP_PASS MAIL_FROM      → reset/verify emails
    TWILIO_ACCOUNT_SID TWILIO_AUTH_TOKEN TWILIO_FROM        → SMS OTP
    FIREBASE_SERVICE_ACCOUNT_JSON                           → push notifications
    MM_PROVIDER MM_WEBHOOK_SECRET                           → mobile money (without it, mobile
                                                              money is refused; only wallet works)
    Aggregator webhook URL: $BASE_URL/api/v1/payments/webhook/mobile-money
    pawaPay callback URL:   $BASE_URL/api/v1/payments/webhook/pawapay
    Stripe webhook URL:     $BASE_URL/api/v1/payments/webhook/stripe
    Payment keys (Stripe, pawaPay): set them with  bash $APP_DIR/deploy/set-secret.sh NAME
    (hidden prompt, or --stdin) — never paste them into a shell line, a chat or a file by hand.
    See docs/PAYMENTS-STRIPE.md and docs/PAYMENTS-PAWAPAY.md.
    Then set the delivery zones/fees: admin Settings → deliveryZones
 Logs:   sudo -u $APP_USER pm2 logs
 Update: re-run this same command (idempotent; a nightly backup also runs: /var/backups/somba).
══════════════════════════════════════════════════════════════════════════════
EOF
