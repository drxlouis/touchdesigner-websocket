#!/usr/bin/env bash
# Voeg het IoT-wifinetwerk van school toe aan beide Pi's terwijl ze nog op het
# huidige netwerk zitten. Ze verbinden er morgen automatisch mee.
# Het wachtwoord wordt verborgen gevraagd en niet opgeslagen op de MacBook.
#   ./expo/add-wifi.sh
set -euo pipefail
source "$(dirname "$0")/lib.sh"

read -r -p "SSID van het IoT-netwerk: " SSID
[ -n "$SSID" ] || die "Geen SSID."
read -r -s -p "Wifi-wachtwoord (leeg = open netwerk): " PSK; echo

for role in camera display; do
  say "Pi: $role"
  host="$(resolve_pi "$role")" || { fail "niet gevonden"; continue; }
  sudo_pw="$(env_value "$(role_prefix "$role").passwd")"
  # Gegevens via stdin, niet als SSH-argument. nmcli draait met sudo.
  printf '%s\n%s\n%s\n' "$sudo_pw" "$SSID" "$PSK" | pi_ssh "$role" "$host" '
    IFS= read -r SUDOPW; IFS= read -r SSID; IFS= read -r PSK
    run() { printf "%s\n" "$SUDOPW" | sudo -S -p "" "$@"; }
    run nmcli connection delete scherven-iot >/dev/null 2>&1 || true
    if [ -n "$PSK" ]; then
      run nmcli connection add type wifi con-name scherven-iot ifname wlan0 ssid "$SSID" \
        wifi-sec.key-mgmt wpa-psk wifi-sec.psk "$PSK" \
        802-11-wireless.cloned-mac-address permanent \
        connection.autoconnect yes connection.autoconnect-priority 50 >/dev/null
    else
      run nmcli connection add type wifi con-name scherven-iot ifname wlan0 ssid "$SSID" \
        802-11-wireless.cloned-mac-address permanent \
        connection.autoconnect yes connection.autoconnect-priority 50 >/dev/null
    fi
    echo "  profiel scherven-iot toegevoegd op $(hostname) (MAC $(cat /sys/class/net/wlan0/address))"
  ' && ok "klaar" || fail "toevoegen mislukt"
done
cat <<INFO

De Pi's kiezen 'scherven-iot' automatisch zodra dat netwerk in bereik is
(prioriteit 50, hoger dan het thuisnetwerk). Het huidige netwerk blijft bewaard.
Vraagt het schoolnetwerk MAC-registratie? Registreer bovenstaande MAC-adressen
en het wifi-MAC-adres van de MacBook (zet 'Privé-wifiadres' uit voor dat netwerk).
INFO
