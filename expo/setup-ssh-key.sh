#!/usr/bin/env bash
# Optioneel: installeer een aparte SSH-sleutel op beide Pi's, zodat de scripts
# geen wachtwoord uit .ENV meer nodig hebben. Voer dit zelf uit.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
[ -f "$SSH_KEY" ] || ssh-keygen -q -t ed25519 -N "" -C "scherven-expo-macbook" -f "$SSH_KEY"
PUB="$(cat "$SSH_KEY.pub")"
for role in camera display; do
  host="$(resolve_pi "$role")" || { fail "$role-Pi niet gevonden"; continue; }
  SSH_KEY=/nonexistent
  printf '%s\n' "$PUB" | pi_ssh "$role" "$host" 'mkdir -p ~/.ssh && chmod 700 ~/.ssh && IFS= read -r k && touch ~/.ssh/authorized_keys && (grep -qxF "$k" ~/.ssh/authorized_keys || echo "$k" >> ~/.ssh/authorized_keys) && chmod 600 ~/.ssh/authorized_keys' \
    && ok "sleutel op $role-Pi ($host)" || fail "mislukt op $role-Pi"
  SSH_KEY="$HOME/.ssh/scherven_pi_ed25519"
done
