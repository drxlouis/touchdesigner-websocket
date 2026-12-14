#!/bin/sh
# SSH_ASKPASS-helper: geeft het Pi-wachtwoord uit de lokale .ENV terug.
# Bevat zelf geen geheimen. SCHERVEN_ASKPASS_KEY kiest de sleutel.
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
KEY="${SCHERVEN_ASKPASS_KEY:-picamera.passwd}"
grep "^${KEY}=" "$ROOT/.ENV" | head -1 | cut -d= -f2- | sed 's/^"//; s/"$//'
