# Gedeelde functies voor de expo-scripts op de MacBook (bash 3.2-compatibel).
# Credentials komen uit de lokale, niet-gecommitte .ENV in de repository-root.

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXPO="$ROOT/expo"
STATE="$EXPO/.state"
mkdir -p "$STATE"
ENV_FILE="$ROOT/.ENV"
SSH_KEY="$HOME/.ssh/scherven_pi_ed25519"

say()  { printf '\033[1m%s\033[0m\n' "$*"; }
ok()   { printf '  \033[32m✔\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*"; }
fail() { printf '  \033[31m✘\033[0m %s\n' "$*" >&2; }
die()  { fail "$*"; exit 1; }

env_value() {
  [ -f "$ENV_FILE" ] || return 0
  # Ontbrekende sleutel = lege waarde (grep faalt anders onder set -e/pipefail).
  { grep "^$1=" "$ENV_FILE" || true; } | head -1 | cut -d= -f2- | sed 's/^"//; s/"$//'
}

load_token() {
  TOKEN="${SCHERVEN_WS_AUTH:-$(env_value token)}"
  [ ${#TOKEN} -ge 32 ] || die "Geen coordinator-token (min. 32 tekens). Zet token=... in .ENV of exporteer SCHERVEN_WS_AUTH."
}

# role: camera | display
role_prefix() { [ "$1" = camera ] && echo picamera || echo piscreen; }
role_mdns()   { [ "$1" = camera ] && echo "${SCHERVEN_CAMERA_MDNS:-pi.local}" || echo "${SCHERVEN_DISPLAY_MDNS:-pifive.local}"; }
role_mac()    { [ "$1" = camera ] && echo "${SCHERVEN_CAMERA_MAC:-2c:cf:67:bb:88:5a}" || echo "${SCHERVEN_DISPLAY_MAC:-2c:cf:67:cf:79:8b}"; }
role_user()   { local u; u="$(env_value "$(role_prefix "$1").name")"; echo "${u:-louis}"; }

port_open() { nc -z -G 2 "$1" 22 >/dev/null 2>&1; }

mdns_ipv4() {
  dscacheutil -q host -a name "$1" 2>/dev/null | awk '/^ip_address:/{print $2; exit}'
}

# Vind het IP van een Pi: expliciete override → mDNS-naam → .ENV-adres → ARP op MAC-adres.
resolve_pi() {
  local role="$1" override ip mac
  if [ "$role" = camera ]; then override="${SCHERVEN_CAMERA_HOST:-}"; else override="${SCHERVEN_DISPLAY_HOST:-}"; fi
  if [ -n "$override" ]; then echo "$override"; return 0; fi
  ip="$(mdns_ipv4 "$(role_mdns "$role")")"
  if [ -n "$ip" ] && port_open "$ip"; then echo "$ip"; return 0; fi
  ip="$(env_value "$(role_prefix "$role").addr")"
  if [ -n "$ip" ] && port_open "$ip"; then echo "$ip"; return 0; fi
  mac="$(role_mac "$role")"
  ip="$(arp -an 2>/dev/null | grep -i " at $mac " | sed -E 's/.*\(([0-9.]+)\).*/\1/' | head -1)"
  if [ -n "$ip" ] && port_open "$ip"; then echo "$ip"; return 0; fi
  return 1
}

# pi_ssh <role> <host> [ssh-args...] — gebruikt de SSH-sleutel als die bestaat,
# anders het wachtwoord uit .ENV via SSH_ASKPASS (nooit als argument).
pi_ssh() {
  local role="$1" host="$2"; shift 2
  local opts="-o ConnectTimeout=8 -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=$STATE/known_hosts -o ServerAliveInterval=10"
  if [ -f "$SSH_KEY" ]; then
    # shellcheck disable=SC2086
    ssh $opts -o BatchMode=yes -o IdentitiesOnly=yes -i "$SSH_KEY" "$(role_user "$role")@$host" "$@"
  else
    [ -n "$(env_value "$(role_prefix "$role").passwd")" ] || die "Geen SSH-sleutel en geen $(role_prefix "$role").passwd in .ENV."
    # shellcheck disable=SC2086
    SSH_ASKPASS="$EXPO/askpass.sh" SSH_ASKPASS_REQUIRE=force DISPLAY="${DISPLAY:-:0}" \
      SCHERVEN_ASKPASS_KEY="$(role_prefix "$role").passwd" \
      ssh $opts -o PubkeyAuthentication=no -o NumberOfPasswordPrompts=1 "$(role_user "$role")@$host" "$@"
  fi
}

# Rsync over dezelfde authenticatie.
pi_rsync() {
  local role="$1" host="$2"; shift 2
  local sshcmd="ssh -o ConnectTimeout=8 -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=$STATE/known_hosts"
  if [ -f "$SSH_KEY" ]; then
    rsync -e "$sshcmd -o BatchMode=yes -o IdentitiesOnly=yes -i $SSH_KEY" "$@"
  else
    SSH_ASKPASS="$EXPO/askpass.sh" SSH_ASKPASS_REQUIRE=force DISPLAY="${DISPLAY:-:0}" \
      SCHERVEN_ASKPASS_KEY="$(role_prefix "$role").passwd" \
      rsync -e "$sshcmd -o PubkeyAuthentication=no -o NumberOfPasswordPrompts=1" "$@"
  fi
}

mac_lan_ip() {
  (cd "$ROOT" && bun -e 'import { resolveLanHost } from "./macbook/start-lan"; console.log(resolveLanHost(process.env.SCHERVEN_HOST || undefined));')
}

api_status() {
  curl -fsS --max-time 4 -H "Authorization: Bearer $TOKEN" "http://$1:4310/api/status"
}

kill_pidfile() {
  local file="$STATE/$1.pid"
  if [ -f "$file" ]; then
    local pid; pid="$(cat "$file")"
    kill "$pid" 2>/dev/null || true
    rm -f "$file"
  fi
}

# Stop een oud bun-proces dat op deze poort luistert (alleen bun, niets anders).
kill_bun_on_port() {
  local pid
  for pid in $(lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null); do
    if ps -o comm= -p "$pid" | grep -q bun; then kill "$pid" 2>/dev/null || true; fi
  done
}
