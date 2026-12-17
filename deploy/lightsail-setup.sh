#!/usr/bin/env bash
# =====================================================================
#  Sree Maa Digi Press - one-file setup for an AWS Lightsail server
#  (Ubuntu 24.04). Installs and starts EVERYTHING on one machine:
#    PostgreSQL (database) -> backend (port 3006, private)
#    -> frontend (port 3005, private) -> Caddy (port 80/443, public, HTTPS)
#
#  First time (in the Lightsail browser SSH window):
#    curl -fsSL https://raw.githubusercontent.com/vj-mazu/maa_creations_lab/main/deploy/lightsail-setup.sh -o setup.sh
#    sudo DOMAIN=billing.yourshop.com bash setup.sh      # with your own domain (HTTPS)
#    sudo bash setup.sh                                  # no domain yet (plain http://<static-ip>)
#
#  Update after new code is pushed to GitHub:   sudo sreemaa-update
#  Safe to run again: it never deletes data, never changes the passwords
#  it created the first time, and takes a database backup before updating.
# =====================================================================
set -Eeuo pipefail
trap 'echo; echo "!!! FAILED at line $LINENO. Send the lines above to your developer."; exit 1' ERR

if [ "$(id -u)" -ne 0 ]; then echo "Run with sudo:  sudo bash $0"; exit 1; fi

CONF=/etc/sreemaa.conf
# values given on the command line win; otherwise reuse the ones remembered from the last run
ARG_DOMAIN="${DOMAIN-__unset__}"; ARG_REPO="${REPO_URL:-}"; ARG_BRANCH="${BRANCH:-}"
if [ -f "$CONF" ]; then . "$CONF"; fi
[ "$ARG_DOMAIN" != "__unset__" ] && DOMAIN="$ARG_DOMAIN"
[ -n "$ARG_REPO" ] && REPO_URL="$ARG_REPO"
[ -n "$ARG_BRANCH" ] && BRANCH="$ARG_BRANCH"
DOMAIN="${DOMAIN:-}"
REPO_URL="${REPO_URL:-https://github.com/vj-mazu/maa_creations_lab.git}"
BRANCH="${BRANCH:-main}"
GITHUB_TOKEN="${GITHUB_TOKEN:-}"     # only needed if the GitHub repo is private
APP_USER=sreemaa
BASE=/opt/sreemaa
APP=$BASE/app
DB_NAME=sree_maa_creations
DB_USER=sreemaa

LOG=/var/log/sreemaa-setup.log
exec > >(tee -a "$LOG") 2>&1
step() { echo; echo "==> $*"; }
as_app() { sudo -u "$APP_USER" -H bash -c "cd '$1' && ${2}"; }
export DEBIAN_FRONTEND=noninteractive

echo "=== Sree Maa setup started $(date -u '+%Y-%m-%d %H:%M UTC') ==="
printf 'DOMAIN=%q\nREPO_URL=%q\nBRANCH=%q\n' "$DOMAIN" "$REPO_URL" "$BRANCH" > "$CONF"

# ---------------------------------------------------------------- 1. packages
step "1/11 System packages"
apt-get update -y
apt-get install -y curl git ca-certificates gnupg openssl ufw postgresql postgresql-contrib \
  debian-keyring debian-archive-keyring apt-transport-https

step "2/11 Node.js 22"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
node -v

step "3/11 Swap (so building does not run out of memory)"
if ! swapon --show | grep -q .; then
  fallocate -l 2G /swapfile 2>/dev/null || dd if=/dev/zero of=/swapfile bs=1M count=2048
  chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
swapon --show || true

# ---------------------------------------------------------------- 2. code
step "4/11 App user and code"
id "$APP_USER" >/dev/null 2>&1 || useradd --system --create-home --home-dir "$BASE" --shell /bin/bash "$APP_USER"
mkdir -p "$BASE" && chown "$APP_USER:$APP_USER" "$BASE"
sudo -u "$APP_USER" -H git config --global --add safe.directory '*' || true
CLONE_URL="$REPO_URL"
if [ -n "$GITHUB_TOKEN" ]; then CLONE_URL="${REPO_URL/https:\/\//https://x-access-token:${GITHUB_TOKEN}@}"; fi
if [ ! -d "$APP/.git" ]; then
  sudo -u "$APP_USER" -H git clone --branch "$BRANCH" "$CLONE_URL" "$APP"
  sudo -u "$APP_USER" -H git -C "$APP" remote set-url origin "$REPO_URL"   # token is not stored
else
  sudo -u "$APP_USER" -H git -C "$APP" fetch "$CLONE_URL" "$BRANCH"
  sudo -u "$APP_USER" -H git -C "$APP" merge --ff-only FETCH_HEAD
fi
echo "code at commit: $(sudo -u "$APP_USER" -H git -C "$APP" log --oneline -1)"

# ---------------------------------------------------------------- 3. database
step "5/11 PostgreSQL database"
systemctl enable --now postgresql
ENV_FILE=$APP/backend/.env
if [ ! -f "$ENV_FILE" ]; then
  DB_PASS=$(openssl rand -hex 24)
  JWT=$(openssl rand -base64 64 | tr -d '\n/+=' | cut -c1-64)
  sudo -u postgres psql -v ON_ERROR_STOP=1 -q <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '$DB_USER') THEN
    CREATE ROLE $DB_USER LOGIN PASSWORD '$DB_PASS';
  ELSE
    ALTER ROLE $DB_USER WITH LOGIN PASSWORD '$DB_PASS';
  END IF;
END \$\$;
SQL
  if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='$DB_NAME'" | grep -q 1; then
    sudo -u postgres createdb -O "$DB_USER" "$DB_NAME"
  fi
  sudo -u postgres psql -q -c "ALTER DATABASE $DB_NAME OWNER TO $DB_USER"
  umask 077
  cat > "$ENV_FILE" <<ENV
DATABASE_URL="postgresql://$DB_USER:$DB_PASS@127.0.0.1:5432/$DB_NAME?schema=public"
JWT_SECRET="$JWT"
ENV
  umask 022
  chown "$APP_USER:$APP_USER" "$ENV_FILE"; chmod 600 "$ENV_FILE"
  echo "created database '$DB_NAME' and backend/.env (secrets are only in that file)"
else
  echo "backend/.env already exists - keeping the same database password and login secret"
fi

# ---------------------------------------------------------------- 4. build
step "6/11 Installing app packages"
as_app "$APP/backend" "npm ci --no-audit --no-fund"
as_app "$APP/frontend" "npm ci --no-audit --no-fund"

step "7/11 Backup (if there is data) and database tables"
if sudo -u postgres psql -d "$DB_NAME" -tAc "SELECT to_regclass('public.\"User\"') IS NOT NULL" | grep -q t; then
  as_app "$APP/backend" "node scripts/backup.mjs"
fi
as_app "$APP/backend" "npx prisma db push --skip-generate"
as_app "$APP/backend" "npm run db:seed"     # creates the first admin only on an empty database

step "8/11 Building backend and frontend (a few minutes)"
systemctl stop sreemaa-frontend sreemaa-backend 2>/dev/null || true
as_app "$APP/backend" "npm run build"
as_app "$APP/frontend" "BACKEND_URL=http://127.0.0.1:3006 npm run build"

# ---------------------------------------------------------------- 5. services
step "9/11 Auto-start services"
NODE_BIN=$(command -v node)
write_unit() {  # name dir port
  cat > "/etc/systemd/system/sreemaa-$1.service" <<UNIT
[Unit]
Description=Sree Maa $1
After=network.target postgresql.service
Wants=postgresql.service

[Service]
User=$APP_USER
WorkingDirectory=$2
Environment=NODE_ENV=production
ExecStart=$NODE_BIN $2/node_modules/next/dist/bin/next start -H 127.0.0.1 -p $3
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
UNIT
}
write_unit backend "$APP/backend" 3006
write_unit frontend "$APP/frontend" 3005
systemctl daemon-reload
systemctl enable sreemaa-backend sreemaa-frontend
systemctl restart sreemaa-backend
systemctl restart sreemaa-frontend

cat > /usr/local/bin/sreemaa-update <<'UPD'
#!/usr/bin/env bash
exec bash /opt/sreemaa/app/deploy/lightsail-setup.sh "$@"
UPD
chmod 755 /usr/local/bin/sreemaa-update

# daily backup at 9:00 PM India time (15:30 UTC), newest 30 kept in backend/backups
cat > /etc/cron.d/sreemaa-backup <<CRON
30 15 * * * $APP_USER cd $APP/backend && $NODE_BIN scripts/backup.mjs >> backups/backup-log.txt 2>&1
CRON
chmod 644 /etc/cron.d/sreemaa-backup

# ---------------------------------------------------------------- 6. web server
step "10/11 Web server (Caddy) and firewall"
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y && apt-get install -y caddy
fi
SITE="${DOMAIN:-:80}"
cat > /etc/caddy/Caddyfile <<CADDY
$SITE {
	encode zstd gzip
	reverse_proxy 127.0.0.1:3005
}
CADDY
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
systemctl enable caddy
systemctl reload caddy 2>/dev/null || systemctl restart caddy

ufw allow OpenSSH >/dev/null && ufw allow 80/tcp >/dev/null && ufw allow 443/tcp >/dev/null \
  && ufw --force enable >/dev/null && echo "firewall: only SSH, 80 and 443 open" \
  || echo "WARNING: could not set the firewall (ufw). Lightsail's own firewall still protects the server."

# ---------------------------------------------------------------- 7. check
step "11/11 Checking"
ok=0
for i in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:3006/ >/dev/null 2>&1 && curl -fsS -o /dev/null http://127.0.0.1:3005/ 2>&1; then ok=1; break; fi
  sleep 2
done
if [ "$ok" != 1 ]; then
  echo "!!! The app did not start. Last messages:"; journalctl -u sreemaa-backend -u sreemaa-frontend -n 40 --no-pager
  exit 1
fi
code=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3005/api/auth/me)
echo "backend: running | frontend: running | frontend->backend: HTTP $code (401 = OK, nobody logged in)"

IP=$(curl -fsS -m 5 https://checkip.amazonaws.com 2>/dev/null || hostname -I | awk '{print $1}')
echo
echo "================================================================"
if [ -n "$DOMAIN" ]; then
  echo "  DONE.  Open:  https://$DOMAIN"
  echo "  (HTTPS needs: the domain's A record pointing to $IP, and ports 80 + 443"
  echo "   open in Lightsail -> Networking -> IPv4 Firewall.)"
else
  echo "  DONE.  Open:  http://$IP"
  echo "  WARNING: no domain, so no HTTPS (passwords travel unencrypted)."
  echo "  Later:  sudo DOMAIN=billing.yourshop.com sreemaa-update"
fi
echo "  First login:  admin@sreemaa.com / admin123  (you must set a new password)"
echo "  Update after pushing new code:  sudo sreemaa-update"
echo "  Logs:  journalctl -u sreemaa-backend -u sreemaa-frontend -f"
echo "  Backups: $APP/backend/backups (daily 9 PM IST) - also copy them off the server"
echo "================================================================"
