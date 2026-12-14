#!/usr/bin/env bash
# Eén commando voor de schooltest: start coordinator + visual op de MacBook,
# zet de nieuwste code op beide Pi's en start daar de browserclients.
#
#   ./expo/start.sh            alles starten
#   ./expo/start.sh --no-sync  code op de Pi's niet bijwerken
#   ./expo/start.sh --mac-only alleen MacBook (coordinator + visual)
#   ./expo/start.sh --no-open  geen browsertabbladen openen op de MacBook
#
# Overschrijven indien nodig:
#   SCHERVEN_HOST=<mac-ip>  SCHERVEN_CAMERA_HOST=<ip>  SCHERVEN_DISPLAY_HOST=<ip>
set -euo pipefail
source "$(dirname "$0")/lib.sh"

SYNC=1; PIS=1; OPEN=1
for arg in "$@"; do
  case "$arg" in
    --no-sync) SYNC=0 ;;
    --mac-only) PIS=0 ;;
    --no-open) OPEN=0 ;;
    *) die "Onbekende optie: $arg" ;;
  esac
done

command -v bun >/dev/null || die "bun niet gevonden."
[ -f "$ENV_FILE" ] || warn "Geen .ENV gevonden in $ROOT (token/Pi-wachtwoorden)."
if [ ! -d "$ROOT/takeaside/node_modules/@mediapipe/tasks-vision" ]; then
  (cd "$ROOT/takeaside" && bun install) || die "bun install in takeaside/ mislukt (internet nodig)."
fi
load_token

say "1. MacBook-netwerk"
MAC_IP="$(mac_lan_ip 2>&1)" || die "$MAC_IP"
ok "MacBook-adres: $MAC_IP"
echo "$MAC_IP" >"$STATE/mac-ip"

say "2. Coordinator starten"
kill_pidfile coordinator
kill_bun_on_port 4310
sleep 0.5
# Claude-sleutel (optioneel): uit de omgeving of .ENV (anthropic.key=...). Nooit loggen.
AI_KEY="${ANTHROPIC_API_KEY:-$(env_value anthropic.key)}"
(
  cd "$ROOT"
  SCHERVEN_HOST="$MAC_IP" SCHERVEN_WS_AUTH="$TOKEN" ANTHROPIC_API_KEY="$AI_KEY" nohup bun run macbook/start-lan.ts \
    >"$STATE/coordinator.log" 2>&1 &
  echo $! >"$STATE/coordinator.pid"
)
if [ -n "$AI_KEY" ]; then
  ok "AI: Claude ($(cd "$ROOT" && bun -e 'import { CLAUDE_MODEL } from "./macbook/summary"; console.log(CLAUDE_MODEL)')) met offline reserve"
else
  warn "Geen anthropic.key in .ENV: het woord komt van de lokale waardetelling (geen AI)."
fi
for _ in $(seq 1 30); do
  curl -fsS --max-time 2 "http://$MAC_IP:4310/health" >/dev/null 2>&1 && break
  sleep 0.5
done
curl -fsS --max-time 2 "http://$MAC_IP:4310/health" >/dev/null 2>&1 \
  || { tail -20 "$STATE/coordinator.log"; die "Coordinator start niet (log: expo/.state/coordinator.log)."; }
api_status "$MAC_IP" >/dev/null || die "Coordinator draait maar weigert de token uit .ENV."
ok "Coordinator: http://$MAC_IP:4310 (token OK)"
# Houd de MacBook wakker zolang de coordinator draait (slaap verbreekt de wifi).
nohup caffeinate -dimsu -w "$(cat "$STATE/coordinator.pid")" >/dev/null 2>&1 &

say "3. Visual (Three.js) starten"
kill_pidfile visual
kill_bun_on_port 3000
sleep 0.5
(
  cd "$ROOT/three"
  # De mapper-build duurt ruim een minuut; alleen bouwen als die nog ontbreekt.
  if [ -f node_modules/three-projection-mapper/dist/lib.js ]; then
    nohup bun run server.ts >"$STATE/visual.log" 2>&1 &
  else
    nohup bun run start >"$STATE/visual.log" 2>&1 &
  fi
  echo $! >"$STATE/visual.pid"
)
for _ in $(seq 1 180); do
  curl -fsS --max-time 2 -o /dev/null "http://127.0.0.1:3000/window.html" 2>/dev/null && break
  sleep 1
done
if curl -fsS --max-time 2 -o /dev/null "http://127.0.0.1:3000/window.html" 2>/dev/null; then
  ok "Visual: http://localhost:3000/window.html"
else
  warn "Visual reageert nog niet (log: expo/.state/visual.log)."
fi

if [ "$PIS" = 1 ]; then
  for role in display camera; do
    say "4. Pi: $role"
    if ! host="$(resolve_pi "$role")"; then
      fail "$role-Pi niet gevonden ($(role_mdns "$role"), .ENV-adres of ARP)."
      warn "Zoek het IP (router of 'hostname -I' op de Pi) en start opnieuw met"
      warn "SCHERVEN_$( [ "$role" = camera ] && echo CAMERA || echo DISPLAY )_HOST=<ip> ./expo/start.sh"
      continue
    fi
    echo "$host" >"$STATE/$role-host"
    ok "$role-Pi gevonden op $host"
    MODEL="$ROOT/takeaside/models/pose_landmarker_lite.task"
    if [ "$role" = camera ] && [ "$SYNC" = 1 ] && [ ! -s "$MODEL" ]; then
      mkdir -p "$(dirname "$MODEL")"
      curl -fsSL -o "$MODEL" "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task" \
        && ok "posemodel gedownload" || warn "posemodel downloaden mislukt; de camera gebruikt dan de CDN (internet nodig)"
    fi
    if [ "$SYNC" = 1 ]; then
      pi_ssh "$role" "$host" 'mkdir -p ~/scherven/expo/pi'
      if [ "$role" = camera ]; then APP=takeaside; else APP=pi-display; fi
      pi_rsync "$role" "$host" -a --delete \
        --exclude '.DS_Store' --exclude 'bun.lock' --exclude 'package-lock.json' \
        "$ROOT/shared" "$ROOT/$APP" "$(role_user "$role")@$host:scherven/" \
        && pi_rsync "$role" "$host" -a "$EXPO/pi/start-client.sh" "$(role_user "$role")@$host:scherven/expo/pi/" \
        && ok "code bijgewerkt (~/scherven)" \
        || warn "code bijwerken mislukt; de bestaande versie op de Pi wordt gebruikt"
    fi
    if printf '%s\n' "$TOKEN" | pi_ssh "$role" "$host" "bash ~/scherven/expo/pi/start-client.sh $role $MAC_IP"; then
      ok "$role-client gestart"
    else
      fail "$role-client starten mislukt (log op de Pi: ~/scherven/logs/)"
    fi
  done
fi

say "5. Verbindingen controleren"
CAM=false; DISP=false
for _ in $(seq 1 40); do
  STATUS="$(api_status "$MAC_IP" 2>/dev/null || true)"
  CAM="$(printf '%s' "$STATUS" | grep -o '"camera":[a-z]*' | head -1 | cut -d: -f2)"
  DISP="$(printf '%s' "$STATUS" | grep -o '"question_display":[a-z]*' | head -1 | cut -d: -f2)"
  [ "$CAM" = true ] && [ "$DISP" = true ] && break
  sleep 1
done
[ "$DISP" = true ] && ok "Vragendisplay online" || warn "Vragendisplay nog offline"
[ "$CAM" = true ] && ok "Camera online" || warn "Camera nog offline"

if [ "$OPEN" = 1 ]; then
  say "6. Pagina's openen op de MacBook"
  WS_ENC="ws%3A%2F%2F${MAC_IP}%3A4310%2Fws"
  open "http://$MAC_IP:4310/?auth=$TOKEN"
  open "http://localhost:3000/window.html?ws=$WS_ENC&auth=$TOKEN"
  ok "Bedieningspaneel en visual geopend (sleep de visual naar de beamer, ⌃⌘F voor volledig scherm)."
fi

cat <<INFO

Klaar. Handig:
  ./expo/status.sh      status van alles
  ./expo/calibrate.sh   camera-Pi bekijken/kalibreren via VNC
  ./expo/stop.sh        alles stoppen
  Mock-camera (antwoorden simuleren): http://$MAC_IP:4310/mock/camera
Logs: expo/.state/*.log (Mac) en ~/scherven/logs/ (Pi's)
INFO
