#!/usr/bin/env bash
# Local deployment with a health check and automatic rollback.
#
#   ./scripts/deploy-local.sh [tag]
#
# Builds the app image as paylink-app:<tag> (default: current commit), starts it next to
# the database and mock billers, and waits for the health check. If the new version does
# not become healthy, the previously running image is started again and the script fails.
set -euo pipefail

TAG="${1:-$(git rev-parse --short HEAD)}"
HEALTH_URL="${HEALTH_URL:-http://localhost:3000/api/v1/health}"
HEALTH_TIMEOUT_SECONDS="${HEALTH_TIMEOUT_SECONDS:-90}"
LOG_FILE="${DEPLOY_LOG:-deployments.log}"

log() { echo "[deploy $(date -u +%H:%M:%S)] $*"; }
record() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $*" >> "$LOG_FILE"; }

wait_healthy() {
  local deadline=$((SECONDS + HEALTH_TIMEOUT_SECONDS))
  until curl --fail --silent --max-time 3 "$HEALTH_URL" > /dev/null; do
    if (( SECONDS >= deadline )); then return 1; fi
    sleep 2
  done
}

PREVIOUS_IMAGE="$(docker inspect --format '{{.Config.Image}}' phase1-app 2>/dev/null || true)"
log "previous image: ${PREVIOUS_IMAGE:-none}"

log "starting dependencies"
docker compose up --detach --wait db electroco aquaco topupnet

log "building paylink-app:${TAG}"
APP_TAG="$TAG" docker compose build app

log "deploying paylink-app:${TAG}"
APP_TAG="$TAG" docker compose up --detach --no-deps app

if wait_healthy; then
  log "paylink-app:${TAG} is healthy at ${HEALTH_URL}"
  record "DEPLOYED paylink-app:${TAG}"
  exit 0
fi

log "health check failed for paylink-app:${TAG}"
docker compose logs --tail 50 app || true
if [[ -n "$PREVIOUS_IMAGE" && "$PREVIOUS_IMAGE" != "paylink-app:${TAG}" ]]; then
  log "rolling back to ${PREVIOUS_IMAGE}"
  APP_TAG="${PREVIOUS_IMAGE#paylink-app:}" docker compose up --detach --no-deps app
  HEALTH_URL="${ROLLBACK_HEALTH_URL:-http://localhost:3000/api/v1/health}"
  if wait_healthy; then
    log "rollback to ${PREVIOUS_IMAGE} is healthy"
    record "ROLLED_BACK paylink-app:${TAG} -> ${PREVIOUS_IMAGE}"
  else
    record "ROLLBACK_FAILED paylink-app:${TAG} -> ${PREVIOUS_IMAGE}"
  fi
else
  record "FAILED paylink-app:${TAG} (no previous image to roll back to)"
fi
exit 1
