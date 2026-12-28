#!/usr/bin/env bash
set -Eeuo pipefail

# Deploy current local workspace (including uncommitted changes) to the VPS dev server.
# Usage: bash ops/deploy-dev.sh [--with-admin]

HOST="${DEV_SSH_HOST:-private-vps}"
REMOTE_DIR="${DEV_REMOTE_DIR:-/var/www/sigmod_v5_dev}"
PM2_NAME="${DEV_PM2_NAME:-sigmod-v5-dev}"
DEV_PORT="${DEV_PORT:-3004}"
WITH_ADMIN=0

for arg in "$@"; do
    case "$arg" in
        --with-admin) WITH_ADMIN=1 ;;
        *)
            echo "Unknown option: $arg" >&2
            exit 1
            ;;
    esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

echo "[1/3] Rebuilding client userscripts..."
node client/build.js

echo "[2/3] Syncing workspace to ${HOST}:${REMOTE_DIR}..."
tar -cf - \
    --exclude='*/node_modules' \
    --exclude='node_modules' \
    --exclude='.git' \
    --exclude='server/dist' \
    --exclude='server/.env' \
    --exclude='server/.env.production' \
    --exclude='server/.env.development' \
    --exclude='server/profiles' \
    --exclude='server/admin-assets' \
    --exclude='server/screenshots' \
    --exclude='logs' \
    client dev-server server ops admin/dist \
    | ssh "$HOST" "mkdir -p '$REMOTE_DIR' && tar -xf - -C '$REMOTE_DIR'"

if [[ "$WITH_ADMIN" -eq 1 ]]; then
    echo "[2b/3] Syncing admin source for rebuild..."
    tar -cf - --exclude='*/node_modules' --exclude='node_modules' --exclude='admin/dist' admin \
        | ssh "$HOST" "tar -xf - -C '$REMOTE_DIR'"
fi

echo "[3/3] Building and reloading ${PM2_NAME} on ${HOST}..."
ssh "$HOST" "REMOTE_DIR='$REMOTE_DIR' PM2_NAME='$PM2_NAME' DEV_PORT='$DEV_PORT' WITH_ADMIN='$WITH_ADMIN' bash -s" <<'REMOTE'
set -Eeuo pipefail
cd "$REMOTE_DIR"
exec 9>/tmp/sigmod-v5-dev-deploy.lock
flock -n 9 || { echo 'Another dev deployment is running.' >&2; exit 1; }

if [[ ! -f server/.env.production ]]; then
    echo "Missing $REMOTE_DIR/server/.env.production" >&2
    exit 1
fi

LOCK_HASH="$(sha256sum server/package-lock.json | awk '{print $1}')"
PREV_HASH="$(cat server/.node_modules.lockhash 2>/dev/null || true)"
if [[ ! -d server/node_modules || "$LOCK_HASH" != "$PREV_HASH" ]]; then
    echo "Installing server dependencies..."
    npm --prefix server ci --silent
    printf '%s' "$LOCK_HASH" > server/.node_modules.lockhash
fi

if [[ "$WITH_ADMIN" -eq 1 ]]; then
    ADMIN_LOCK_HASH="$(sha256sum admin/package-lock.json | awk '{print $1}')"
    PREV_ADMIN_HASH="$(cat admin/.node_modules.lockhash 2>/dev/null || true)"
    if [[ ! -d admin/node_modules || "$ADMIN_LOCK_HASH" != "$PREV_ADMIN_HASH" ]]; then
        echo "Installing admin dependencies..."
        npm --prefix admin ci --silent
        printf '%s' "$ADMIN_LOCK_HASH" > admin/.node_modules.lockhash
    fi
    npm --prefix admin run build
fi

npm --prefix server run build

if pm2 describe "$PM2_NAME" >/dev/null 2>&1; then
    NODE_ENV=production pm2 reload "$PM2_NAME" --update-env
else
    NODE_ENV=production pm2 start "$REMOTE_DIR/server/dist/server.js" --name "$PM2_NAME" --cwd "$REMOTE_DIR/server"
    pm2 save
fi

for attempt in {1..15}; do
    if curl --fail --silent "http://127.0.0.1:${DEV_PORT}/api/v5/content" >/dev/null 2>&1 || \
       curl --fail --silent -H 'Accept: text/html' "http://127.0.0.1:${DEV_PORT}/admin/" >/dev/null 2>&1; then
        echo "Dev server ready: https://mod.czrsd.com/dev/"
        echo "Userscript:       https://mod.czrsd.com/dev/SigMod.dev.user.js"
        echo "CSS:              https://mod.czrsd.com/dev/sigmod.css"
        exit 0
    fi
    sleep 2
done
echo "Dev server readiness check failed." >&2
pm2 logs "$PM2_NAME" --lines 30 --nostream >&2 || true
exit 1
REMOTE
