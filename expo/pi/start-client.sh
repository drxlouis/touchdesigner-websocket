#!/usr/bin/env bash
# Start een Scherven-browserclient op een Raspberry Pi.
#
#   start-client.sh camera  <MACBOOK-IP>    (token via stdin)
#   start-client.sh display <MACBOOK-IP>    (token via stdin)
#   start-client.sh stop
#
# Wordt normaal vanaf de MacBook aangeroepen door expo/start.sh. De token wordt
# via stdin doorgegeven (niet als argument) en enkel aan de lokale browser
# gegeven, die hem in localStorage bewaart.
set -euo pipefail

ROLE="${1:-}"
MAC_IP="${2:-}"
BASE="$HOME/scherven"
RUN="$BASE/run"
LOGS="$BASE/logs"
BUN="$HOME/.bun/bin/bun"
mkdir -p "$RUN" "$LOGS"
export XDG_RUNTIME_DIR="/run/user/$(id -u)"

kill_pidfile() {
  local file="$RUN/$1.pid"
  if [[ -f "$file" ]]; then
    local pid
    pid="$(cat "$file")"
    if kill -0 "$pid" 2>/dev/null; then kill "$pid" 2>/dev/null || true; fi
    rm -f "$file"
  fi
}

kill_port() {
  # Stop een oude appserver (bv. handmatig gestart via Termius) op deze poort.
  local pids
  pids="$(ss -ltnpH "sport = :$1" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u || true)"
  for pid in $pids; do kill "$pid" 2>/dev/null || true; done
}

stop_all() {
  kill_pidfile browser
  kill_pidfile server
  kill_pidfile vnc
  kill_pidfile xvfb
  # Oudere handmatige starts uit de eerste deploy.
  pkill -f -- "--user-data-dir=/tmp/scherven-camera-browser" 2>/dev/null || true
  pkill -f -- "--user-data-dir=$HOME/.config/scherven-" 2>/dev/null || true
  pkill -f "chromium.*127.0.0.1:300[12]" 2>/dev/null || true
  pkill -f "x11vnc -display :99" 2>/dev/null || true
  pkill -f "Xvfb :99" 2>/dev/null || true
  kill_port 3001
  kill_port 3002
  sleep 1
}

if [[ "$ROLE" == "stop" ]]; then
  stop_all
  echo "gestopt"
  exit 0
fi

case "$ROLE" in
  camera)  APP_DIR="$BASE/takeaside";  PORT=3001 ;;
  display) APP_DIR="$BASE/pi-display"; PORT=3002 ;;
  *) echo "gebruik: $0 camera|display <MACBOOK-IP>  (token via stdin) | $0 stop" >&2; exit 2 ;;
esac
if [[ ! "$MAC_IP" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Geef het IPv4-adres van de MacBook mee." >&2
  exit 2
fi
IFS= read -r TOKEN || true
if [[ ${#TOKEN} -lt 32 ]]; then
  echo "Coordinator-token ontbreekt op stdin (minimaal 32 tekens)." >&2
  exit 2
fi

stop_all

# 1. Lokale appserver (alleen 127.0.0.1, zodat de camera een veilige context heeft).
cd "$APP_DIR"
HOST=127.0.0.1 PORT="$PORT" NODE_ENV=production \
  nohup "$BUN" "$APP_DIR/server.ts" >"$LOGS/$ROLE-server.log" 2>&1 &
echo $! >"$RUN/server.pid"
for _ in $(seq 1 40); do
  curl -fsS -o /dev/null "http://127.0.0.1:$PORT/" && break
  sleep 0.5
done
curl -fsS -o /dev/null "http://127.0.0.1:$PORT/" || { echo "Appserver op poort $PORT start niet; zie $LOGS/$ROLE-server.log" >&2; exit 1; }

# 2. Scherm kiezen: echt HDMI-scherm als dat aangesloten is, anders een
#    virtueel scherm (Xvfb :99) met VNC alleen op localhost voor kalibratie.
HDMI=0
for status in /sys/class/drm/card*-HDMI-*/status; do
  [[ -f "$status" ]] && [[ "$(cat "$status")" == "connected" ]] && HDMI=1
done

BROWSER_ENV=()
BROWSER_FLAGS=()
if [[ "$HDMI" == "1" ]]; then
  BROWSER_ENV=(WAYLAND_DISPLAY=wayland-0 DISPLAY=:0)
  BROWSER_FLAGS=(--ozone-platform-hint=auto)
  SCREEN="HDMI-scherm"
else
  nohup Xvfb :99 -screen 0 1280x720x24 -nolisten tcp >"$LOGS/xvfb.log" 2>&1 &
  echo $! >"$RUN/xvfb.pid"
  sleep 1
  # VNC luistert alleen op localhost: bereikbaar via een SSH-tunnel (expo/calibrate.sh).
  # Vast VNC-wachtwoord 'scherven': VNC luistert enkel op localhost van de Pi.
  mkdir -p "$HOME/.vnc"
  [[ -f "$HOME/.vnc/scherven.passwd" ]] || x11vnc -storepasswd scherven "$HOME/.vnc/scherven.passwd" >/dev/null 2>&1
  nohup x11vnc -display :99 -localhost -rfbauth "$HOME/.vnc/scherven.passwd" -forever -shared -rfbport 5900 -quiet \
    >"$LOGS/vnc.log" 2>&1 &
  echo $! >"$RUN/vnc.pid"
  BROWSER_ENV=(DISPLAY=:99)
  # Xvfb heeft geen GPU; MediaPipe heeft WebGL nodig. SwiftShader levert
  # software-WebGL zodat posedetectie ook zonder scherm werkt.
  BROWSER_FLAGS=(--ozone-platform=x11 --window-position=0,0 --window-size=1280,720
    --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist)
  SCREEN="virtueel scherm :99 (VNC via SSH-tunnel)"
fi

if [[ "$ROLE" == "camera" ]]; then
  # Kiosk zonder bediener: cameratoestemming automatisch geven.
  BROWSER_FLAGS+=(--use-fake-ui-for-media-stream)
fi

# Blijvend profiel: kalibratie, token en ws-adres overleven een herstart.
PROFILE="$HOME/.config/scherven-$ROLE-browser"
mkdir -p "$PROFILE"
# Verwijder 'Chromium is niet goed afgesloten'-melding na een harde stop.
sed -i 's/"exit_type":"Crashed"/"exit_type":"Normal"/' "$PROFILE/Default/Preferences" 2>/dev/null || true

WS="ws%3A%2F%2F${MAC_IP}%3A4310%2Fws"
URL="http://127.0.0.1:$PORT/?ws=$WS&auth=$TOKEN"

env "${BROWSER_ENV[@]}" nohup chromium \
  --kiosk --no-first-run --noerrdialogs --disable-infobars \
  --disable-session-crashed-bubble --disable-features=Translate,WebRtcPipeWireCamera \
  --password-store=basic --autoplay-policy=no-user-gesture-required \
  --remote-debugging-port=9222 \
  --user-data-dir="$PROFILE" \
  "${BROWSER_FLAGS[@]}" ${SCHERVEN_BROWSER_FLAGS:-} \
  "$URL" >"$LOGS/$ROLE-browser.log" 2>&1 &
echo $! >"$RUN/browser.pid"
echo "$ROLE gestart op $SCREEN; MacBook $MAC_IP"
