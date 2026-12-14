#!/usr/bin/env bash
# Kalibreer de camera-Pi vanaf de MacBook.
#   ./expo/calibrate.sh        kalibratiepagina in de browser (snel, aanbevolen)
#   ./expo/calibrate.sh --vnc  volledig scherm via macOS Schermdeling (traag)
# Alles loopt via een versleutelde SSH-tunnel; camerabeelden worden niet bewaard.
set -euo pipefail
source "$(dirname "$0")/lib.sh"

MODE="${1:-page}"
host="$(cat "$STATE/camera-host" 2>/dev/null || true)"
if [ -z "$host" ] || ! port_open "$host"; then host="$(resolve_pi camera)" || die "Camera-Pi niet gevonden."; fi

if [ "$MODE" != "--vnc" ]; then
  CDP_PORT=9333
  UI_PORT=4321
  # Oude tunnels/servers van een vorige run opruimen.
  pkill -f "$CDP_PORT:127.0.0.1:9222" 2>/dev/null || true
  kill_bun_on_port "$UI_PORT" 2>/dev/null || true
  say "SSH-tunnel naar de camera-Pi ($host)"
  pi_ssh camera "$host" -N -L "$CDP_PORT:127.0.0.1:9222" &
  TUNNEL=$!
  trap 'kill $TUNNEL 2>/dev/null || true; kill ${TOOL:-0} 2>/dev/null || true' EXIT
  for _ in $(seq 1 20); do
    curl -fsS --max-time 1 "http://127.0.0.1:$CDP_PORT/json/version" >/dev/null 2>&1 && break
    sleep 0.5
  done
  curl -fsS --max-time 2 "http://127.0.0.1:$CDP_PORT/json/version" >/dev/null 2>&1 \
    || die "Geen verbinding met Chromium op de camera-Pi. Start eerst ./expo/start.sh."
  (cd "$ROOT" && bun expo/calibrate-tool.ts "$CDP_PORT" "$UI_PORT") &
  TOOL=$!
  sleep 1
  open "http://127.0.0.1:$UI_PORT/"
  ok "Kalibratiepagina geopend: http://127.0.0.1:$UI_PORT/"
  cat <<INFO
  1. Klik het LINKER- en daarna het RECHTER-uiteinde van de vloerlijn.
  2. Controleer de gele lijn (rood = midden/dead-zone) en klik 'Opslaan op de Pi'.
  'Nieuw camerabeeld' haalt een vers beeld op.
Druk op Enter om te stoppen.
INFO
  read -r _
  exit 0
fi

if pi_ssh camera "$host" 'grep -qx connected /sys/class/drm/card*-HDMI-*/status'; then
  warn "De camera-Pi heeft een HDMI-scherm: kalibreer rechtstreeks op dat scherm (muis nodig)."
fi
pi_ssh camera "$host" 'pgrep -f "x11vnc -display :99" >/dev/null' \
  || die "Geen VNC op de camera-Pi. Start eerst ./expo/start.sh (zonder HDMI-scherm)."

LOCAL_PORT=5917
say "SSH-tunnel naar $host (VNC → localhost:$LOCAL_PORT)"
pi_ssh camera "$host" -N -L "$LOCAL_PORT:127.0.0.1:5900" &
TUNNEL=$!
trap 'kill $TUNNEL 2>/dev/null || true' EXIT
sleep 2
open "vnc://127.0.0.1:$LOCAL_PORT"
cat <<INFO
Schermdeling wordt geopend. VNC-wachtwoord: scherven (alleen bereikbaar via deze SSH-tunnel).
In de camerapagina: 'Opnieuw kalibreren', dan LINKER- en RECHTER-uiteinde aanklikken.
Druk op Enter om de tunnel te sluiten.
INFO
read -r _
