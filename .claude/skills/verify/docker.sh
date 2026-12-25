#!/usr/bin/env bash
# Gets Docker ready for the scripts that start a Supabase stack (web/tests/flows.sh, .github/run-supabase-tests.sh).
# On a Claude cloud machine it starts the daemon, which does not run there by itself, and lets the edge functions fetch
# their packages. Elsewhere it only checks that Docker answers. Run it again after the machine was paused.
set -euo pipefail

if ! docker info >/dev/null 2>&1; then
  [ "${CLAUDE_CODE_REMOTE:-}" = true ] || { echo "Docker does not answer: start it, then run this again" >&2; exit 1; }
  # Not `service docker start`: its script stops at a ulimit that is not allowed here.
  nohup dockerd >/var/log/dockerd.log 2>&1 </dev/null &
  for ((i = 0; i < 60; i++)); do docker info >/dev/null 2>&1 && break; sleep 0.5; done
  docker info >/dev/null 2>&1 || { tail -n 20 /var/log/dockerd.log >&2; echo "dockerd did not start; its log is above" >&2; exit 1; }
fi

# HTTPS leaves a cloud machine through a proxy with a certificate of its own, which containers don't know. The one that
# runs the edge functions then can't get supabase-js, and the stack ends with "the api function did not answer". So its
# image gets that certificate, in a layer of this machine only, under the name the Supabase CLI looks for.
ca="${NODE_EXTRA_CA_CERTS:-}"
[ "${CLAUDE_CODE_REMOTE:-}" = true ] && [ -f "$ca" ] || exit 0
dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT
cli="$(grep -o 'supabase@[0-9.]*' "$(dirname "${BASH_SOURCE[0]}")/../../../web/tests/flows.sh" | head -n 1)"
version="$(cd "$dir" && npx --yes "$cli" services -o json 2>"$dir/said" | jq -r '.[] | select(.name == "supabase/edge-runtime").local')" || version=
[ -n "$version" ] || { cat "$dir/said" >&2; echo "$cli does not say which edge-runtime it uses" >&2; exit 1; }
image="public.ecr.aws/supabase/edge-runtime:$version"
sum="$(sha256sum "$ca" | cut -d ' ' -f 1)"
[ "$(docker image inspect -f '{{index .Config.Labels "botdle.ca"}}' "$image" 2>/dev/null)" != "$sum" ] || exit 0
cp "$ca" "$dir/ca.crt"
printf 'FROM %s\nCOPY ca.crt /etc/botdle-ca.crt\nENV SSL_CERT_FILE=/etc/botdle-ca.crt DENO_TLS_CA_STORE=system\nLABEL botdle.ca=%s\n' "$image" "$sum" >"$dir/Dockerfile"
docker build --quiet --tag "$image" "$dir" >/dev/null
