#!/usr/bin/env bash
# Toon de status van coordinator, Pi's en camera.
set -uo pipefail
source "$(dirname "$0")/lib.sh"
load_token
MAC_IP="$(cat "$STATE/mac-ip" 2>/dev/null || mac_lan_ip)"

say "Coordinator ($MAC_IP:4310)"
if STATUS="$(api_status "$MAC_IP")"; then
  printf '%s' "$STATUS" | bun -e '
    const s = JSON.parse(await Bun.stdin.text());
    const yes = (v) => v ? "\x1b[32monline\x1b[0m" : "\x1b[31moffline\x1b[0m";
    console.log(`  camera: ${yes(s.online.camera)}   vragendisplay: ${yes(s.online.question_display)}   visual: ${yes(s.online.visual)}`);
    console.log(`  sessie: ${s.session.phase}${s.session.questionIndex ? ` (vraag ${s.session.questionIndex})` : ""}, antwoorden ${s.session.answeredCount}/5${s.session.message ? ` — ${s.session.message}` : ""}`);
    console.log(`  camerastatus: ${s.cameraState ? JSON.stringify(s.cameraState) : "—"}   woorden in archief: ${s.archiveCount}`);
  '
else
  fail "niet bereikbaar of token geweigerd"
fi

for role in display camera; do
  say "Pi: $role"
  host="$(cat "$STATE/$role-host" 2>/dev/null || true)"
  if [ -z "$host" ] || ! port_open "$host"; then host="$(resolve_pi "$role" || true)"; fi
  [ -n "$host" ] || { fail "niet gevonden"; continue; }
  pi_ssh "$role" "$host" "MAC_IP=$MAC_IP; "'
    code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 4 "http://$MAC_IP:4310/health")
    if [ "$code" = 200 ]; then echo "  MacBook bereikbaar vanaf deze Pi (health 200)";
    else echo "  !! MacBook NIET bereikbaar vanaf deze Pi (health: $code) — clientisolatie op de wifi of verkeerd netwerk?"; fi
    echo "  adres: $(hostname) $(hostname -I | cut -d" " -f1)  wifi: $(nmcli -t -f active,ssid dev wifi 2>/dev/null | grep "^yes" | cut -d: -f2)"
    for f in server browser xvfb vnc; do
      p=$(cat ~/scherven/run/$f.pid 2>/dev/null); [ -n "$p" ] && kill -0 "$p" 2>/dev/null && echo "  $f: draait" ; done
    tail -n 3 ~/scherven/logs/*-server.log 2>/dev/null | sed "s/^/  /"
  ' || fail "SSH naar $host mislukt"
done
