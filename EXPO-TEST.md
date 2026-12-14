# Draaiboek schooltest — Scherven van Morgen

Dit draaiboek start de MacBook-coordinator, de Three.js-visual, het
vragendisplay (Pi B, `pifive`) en de take-a-side-camera (Pi A, `pi`) met één
commando, op een IoT-wifinetwerk.

> **Zo werkt een sessie:** vijf vragen, per sessie willekeurig gekozen uit een
> pool van twintig. De bezoeker gaat links of rechts op de vloerlijn staan en
> blijft 5 seconden stil. Links = eerste 40% van de lijn, rechts = laatste 40%;
> het midden (rood op de camerapagina) telt niet. Na vijf antwoorden haalt
> Claude er één waarde uit (bv. `VERBONDENHEID`), die op het glasraam komt.
> Geen internet of geen API-sleutel? Dan kiest de lokale waardetelling het
> woord, zodat de test nooit vastloopt.

## Wat staat er klaar

| Script (op de MacBook) | Doet |
| --- | --- |
| `./expo/start.sh` | MacBook-IP bepalen, coordinator + visual starten, code naar beide Pi's kopiëren, Pi-clients starten, verbindingen controleren, bedieningspaneel en visual openen |
| `./expo/status.sh` | Status van coordinator, sessie, camera, en per Pi: bereikbaarheid van de MacBook (clientisolatie!), wifi en processen |
| `./expo/calibrate.sh` | SSH-tunnel naar de camera-Pi + macOS Schermdeling om de camerapagina te zien en te kalibreren |
| `./expo/stop.sh` | Alles stoppen (MacBook en Pi's) |
| `./expo/add-wifi.sh` | Het IoT-wifinetwerk vooraf op beide Pi's zetten |
| `./expo/setup-ssh-key.sh` | Optioneel: SSH-sleutel op de Pi's, zodat geen wachtwoord uit `.ENV` nodig is |

De scripts lezen de token en Pi-wachtwoorden uit de lokale `.ENV` in de
repository-root. Die staat in `.gitignore` en mag nooit gecommit worden.
Gebruikte sleutels: `token`, `picamera.addr/name/passwd`,
`piscreen.addr/name/passwd` en optioneel `anthropic.key` (Claude-API-sleutel
van console.anthropic.com). `start.sh` meldt welke AI actief is.

## Vandaag, thuis (Pi's nog op het thuisnetwerk)

1. **IoT-wifi vooraf op de Pi's zetten.** Je hebt de SSID en het wachtwoord
   van het school-IoT-netwerk nodig:

   ```bash
   ./expo/add-wifi.sh
   ```

   De Pi's onthouden het netwerk (`scherven-iot`, hogere prioriteit dan
   thuis) en verbinden morgen automatisch. Dit is getest met een testprofiel.
   Zonder deze stap moet je morgen op elke Pi zelf wifi instellen (scherm +
   toetsenbord, of via ethernet).
2. **MAC-registratie?** Veel school-IoT-netwerken vragen dat toestellen
   vooraf geregistreerd worden. Wifi-MAC-adressen:
   - camera-Pi `pi`: `2c:cf:67:bb:88:5a`
   - display-Pi `pifive`: `2c:cf:67:cf:79:8b`
   - MacBook: zet *Privé-wifiadres* uit voor het IoT-netwerk (Systeeminstellingen
     → Wi-Fi → (i) bij het netwerk) en registreer het getoonde adres.
3. **Claude-sleutel** (optioneel): zet een regel `anthropic.key=sk-ant-...`
   in `.ENV`. Controleer of het school-IoT-netwerk internet heeft; zonder
   internet gebruikt het systeem automatisch de lokale waardetelling.
4. Draai één keer `./expo/start.sh` thuis als generale repetitie. Alles moet
   groen zijn.

## Morgen, op school

1. Zet beide Pi's aan (camera-Pi met de USB-webcam Logitech C170, display-Pi
   met het scherm). Wacht ±1 minuut.
2. Verbind de MacBook met **hetzelfde** IoT-netwerk. Zet andere netwerken
   (ethernet, hotspot, VPN) uit, anders vindt het script meerdere adressen.
3. Start alles:

   ```bash
   cd ~/Documents/schervenvanmorgen
   ./expo/start.sh
   ```

   - De Pi's worden gevonden via `pi.local` / `pifive.local`, daarna via het
     adres in `.ENV`, daarna via het MAC-adres in de ARP-tabel.
   - Niet gevonden? Zoek het IP (router, of `hostname -I` op de Pi) en geef
     het mee:
     `SCHERVEN_CAMERA_HOST=10.0.0.12 SCHERVEN_DISPLAY_HOST=10.0.0.13 ./expo/start.sh`
   - Meerdere MacBook-adressen? `SCHERVEN_HOST=<ip-op-iot-netwerk> ./expo/start.sh`
4. Het bedieningspaneel en de visual openen. Sleep de visual naar de beamer
   en zet hem op volledig scherm (⌃⌘F). **Klik één keer in de visual** om het
   geluid aan te zetten (knop *🔊 Klik om geluid aan te zetten*); `M` dempt. Controleer in het paneel: camera,
   vragendisplay en visual **online**.
5. **Camera kalibreren.** De camera-Pi heeft geen scherm; de camerapagina
   draait op een virtueel scherm.

   ```bash
   ./expo/calibrate.sh
   ```

   Er opent een kalibratiepagina in je browser met een stilstaand camerabeeld
   (via de versleutelde SSH-tunnel, niet bewaard). Klik het **linker-** en
   daarna het **rechteruiteinde** van de vloerlijn, gezien vanuit de camera
   (die achter de bezoekers staat). Controleer de gele lijn (rood = midden,
   telt niet) en klik **Opslaan op de Pi**. *Nieuw camerabeeld* haalt een vers
   beeld op. Druk daarna op Enter in de terminal. De
   kalibratie blijft bewaard op de Pi, ook na herstart. Zonder kalibratie
   gebruikt de camera een standaardlijn onderaan het beeld (rode melding op
   de camerapagina).
   Volledig scherm via VNC (traag): `./expo/calibrate.sh --vnc`
   (wachtwoord `scherven`). Alternatief: sluit een HDMI-scherm + muis aan op de camera-Pi vóór
   `./expo/start.sh`; dan opent de camerapagina op dat scherm.
6. **Sessie testen.**
   - *Start nieuwe sessie* in het bedieningspaneel → vraag 1 van 5 verschijnt
     op het vragendisplay. Ga links of rechts op de lijn staan en blijf 5
     seconden stil: het display toont de stilstandsbalk (*Stilstand: …%*). In
     het midden blijft de balk op 0%. Na 100% volgt de volgende vraag.
   - Na vijf antwoorden toont het display *Jouw antwoorden worden samengevat*
     en verschijnt de waarde op het glasraam. In `expo/.state/coordinator.log`
     staat of Claude of de lokale reserve het woord koos.
   - Zonder webcam: open `http://<MACBOOK-IP>:4310/mock/camera` (link staat
     in het paneel) en kies per vraag links/rechts.
     Let op: elk woord komt echt in het archief (`macbook/data/words.sqlite`).
   - Vastgelopen sessie? Klik *Sessie stoppen* en start een nieuwe.
7. Klaar: `./expo/stop.sh`.

## Problemen oplossen

| Symptoom | Oorzaak / oplossing |
| --- | --- |
| `status.sh`: *MacBook NIET bereikbaar vanaf deze Pi* | Het IoT-netwerk isoleert clients van elkaar, of Pi/Mac zitten op een ander netwerk. Vraag de school om client-to-client-verkeer op poort 4310 toe te laten, of gebruik een eigen router/hotspot (géén gastnetwerk). |
| Pi niet gevonden | `ping pi.local`; anders IP opzoeken en `SCHERVEN_CAMERA_HOST=…` gebruiken. Zit de Pi wel op het IoT-netwerk? (`add-wifi.sh` vergeten?) |
| Pi-pagina: *token ontbreekt of klopt niet* | Start opnieuw met `./expo/start.sh`; dat geeft de token uit `.ENV` door. |
| Camerapagina: *Posedetectie faalt herhaaldelijk* | `./expo/start.sh` opnieuw; controleer `~/scherven/logs/camera-browser.log` op de Pi. |
| Camera *Niemand op de lijn* terwijl er iemand staat | Kalibratie controleren (`calibrate.sh`); voeten/enkels moeten in beeld zijn. |
| Links en rechts omgewisseld | Opnieuw kalibreren en eerst het uiteinde aanklikken dat links is voor de bezoeker die naar het vragendisplay kijkt. |
| Balk blijft op 0% | Bezoeker staat in de dead-zone (midden): een stap opzij. |
| Woord komt niet van Claude | `coordinator.log` toont de reden (geen internet, sleutel, time-out); de lokale waardetelling neemt over. |
| Visual offline | Tabblad `localhost:3000/window.html` opnieuw openen via `start.sh` (zonder `--no-open`). Log: `expo/.state/visual.log`. |
| Logs | MacBook: `expo/.state/*.log`. Pi's: `~/scherven/logs/`. |

## Technische notities

- De Pi-code staat in `~/scherven` (`shared/`, `takeaside/` of `pi-display/`,
  `expo/pi/start-client.sh`). `start.sh` synchroniseert die bij elke start;
  `--no-sync` slaat dat over.
- Chromium op de Pi's draait in kiosk met een blijvend profiel in
  `~/.config/scherven-<rol>-browser` (token, ws-adres en kalibratie in
  `localStorage`). De token staat ook in de opstart-URL van Chromium en is
  daardoor zichtbaar in de proceslijst op de Pi zelf.
- Op de camera-Pi zonder scherm: Xvfb `:99` + x11vnc (alleen localhost) +
  Chromium met SwiftShader-WebGL. MediaPipe gebruikt dan de CPU-delegate
  (XNNPACK, ±13 beelden/s gemeten). Zonder WebGL faalde posedetectie volledig.
- Chromium gebruikt de webcam via V4L2 (`WebRtcPipeWireCamera` uit); via de
  PipeWire-portal bleef de camera-aanvraag zonder scherm eeuwig hangen.
- MediaPipe-WASM en het posemodel komen lokaal van de Pi; internet is niet
  nodig.
- Chromium-DevTools draait op de Pi's op `127.0.0.1:9222` (alleen lokaal,
  bruikbaar via SSH-tunnel voor diagnose).
- Er is geen autostart bij het opstarten van de Pi's; start altijd vanaf de
  MacBook met `./expo/start.sh`.
- Geen TLS: alleen op een vertrouwd privénetwerk gebruiken.
