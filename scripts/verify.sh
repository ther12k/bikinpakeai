#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
if [ -n "${DOCKER_CONTEXT:-}" ] || [ -z "${DOCKER_HOST:-}" ]; then
  endpoint=$(docker context inspect --format '{{.Endpoints.docker.Host}}' "$(docker context show)")
else
  endpoint=$DOCKER_HOST
fi
case "$endpoint" in
  unix://*) ;;
  *) printf '%s\n' 'Verification requires a local Docker socket.' >&2; exit 1 ;;
esac

work=$(mktemp -d "${TMPDIR:-/tmp}/bikinpakeai-verify-XXXXXXXX")
project=$(basename "$work" | tr '[:upper:]' '[:lower:]')
export DEV_PORT=0 WEB_PORT=0
compose() {
  docker compose --env-file /dev/null -p "$project" -f "$root/compose.yaml" --profile checks --profile packaged "$@"
}
cleanup() {
  status=$?
  trap - EXIT HUP INT TERM
  if ! compose down; then
    printf 'Could not clean up Compose project %s.\n' "$project" >&2
    [ "$status" -ne 0 ] || status=1
  fi
  # A build can leave an image even when no service container was created.
  for tag in "$project-check" "$project-web"; do
    if docker image inspect "$tag" >/dev/null 2>&1 && ! docker image rm "$tag"; then
      [ "$status" -ne 0 ] || status=1
    fi
  done
  rm -f -- "$work/index.html" "$work/favicon.svg"
  rmdir -- "$work"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

compose build check web
compose run --rm --no-deps check
compose up --no-build --wait --wait-timeout 60 web
address=$(compose port web 8080)
case "$address" in
  127.0.0.1:*) ;;
  *) printf 'Expected a loopback port, got %s\n' "$address" >&2; exit 1 ;;
esac
fetch() { curl --noproxy '*' --silent --show-error --max-time 10 "$@"; }

fetch --fail "http://$address/" -o "$work/index.html"
grep -Fq '<div id="root"></div>' "$work/index.html"
fetch --fail "http://$address/favicon.svg" -o "$work/favicon.svg"
cmp "$root/public/favicon.svg" "$work/favicon.svg"
[ "$(fetch -o /dev/null -w '%{http_code}' "http://$address/missing-smoke-asset.css")" = 404 ]
[ "$(compose exec -T web id -u)" = 65534 ]
printf '%s\n' 'Verified: typecheck, Bun tests, packaged HTML and favicon, missing asset 404, and non-root serving.'
