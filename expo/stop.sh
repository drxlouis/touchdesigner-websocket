#!/usr/bin/env bash
# Stop coordinator en visual op de MacBook en de browserclients op de Pi's.
#   ./expo/stop.sh            alles
#   ./expo/stop.sh --mac-only alleen MacBook
set -uo pipefail
source "$(dirname "$0")/lib.sh"

say "MacBook"
kill_pidfile coordinator; kill_bun_on_port 4310
kill_pidfile visual; kill_bun_on_port 3000
ok "coordinator en visual gestopt"

if [ "${1:-}" != "--mac-only" ]; then
  for role in camera display; do
    host="$(cat "$STATE/$role-host" 2>/dev/null || true)"
    if [ -z "$host" ] || ! port_open "$host"; then host="$(resolve_pi "$role" || true)"; fi
    if [ -z "$host" ]; then warn "$role-Pi niet gevonden"; continue; fi
    pi_ssh "$role" "$host" 'bash ~/scherven/expo/pi/start-client.sh stop' >/dev/null 2>&1 \
      && ok "$role-Pi ($host) gestopt" || warn "$role-Pi ($host) stoppen mislukt"
  done
fi
