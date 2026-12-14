# Scherven van Morgen

Interactieve installatie over de toekomst van Gent, IMD en technologie op
Campus Leeuwstraat (een voormalig klooster van de zusters franciscanessen). Een
bezoeker beantwoordt vijf stellingen, willekeurig gekozen uit een pool van
twintig, door telkens aan een kant van een lijn te gaan staan. Een camera-Pi
legt per vraag één keuze vast. De vijf antwoorden gaan naar een AI-module op
de MacBook Air, die er de ene waarde uit haalt die de bezoeker belangrijk
vindt (bv. `VERBONDENHEID`). Dat woord wordt aan het glas-in-loodraam
toegevoegd en duurzaam bewaard.

De beoogde installatie heeft twee Raspberry Pi's en een MacBook Air. Naast de
lokale mocks zijn er nu browserclients voor de camera-Pi en het vragendisplay.
De Pi-clients zijn lokaal op de twee Pi's geïnstalleerd en via Termius gestart;
het openen van de browserclients, cameratoestemming, kalibratie en de
MacBook-LAN-koppeling zijn live getest (zie `EXPO-TEST.md`). De camera zet
de positie om naar links (`t < 0.4`) of rechts (`t > 0.6`); ertussen ligt een
dead-zone. De AI-stap gebruikt Claude met een offline reserve.

## Bezoekerservaring

1. **Aantrekken:** als er geen bezoeker interacteert, toont de projectie in de
   toekomst een warme, langzaam veranderende rustmodus. De precieze vorm,
   kleuren en idle-tijd zijn nog te bepalen.
2. **Vijf keer kiezen:** op het vragendisplay verschijnt telkens één stelling.
   De bezoeker kiest een kant van de vloerlijn. De camera wacht op één
   herkenbare bezoeker die stil genoeg staat, legt de kant vast en gaat dan
   door naar de volgende stelling. Dit gebeurt vijf keer per sessie; de vijf
   vragen worden per sessie willekeurig uit de pool van twintig gekozen.
3. **Samenvatten en toevoegen:** de vijf antwoorden worden op de MacBook aan
   een AI-module gegeven. Die haalt er één waarde uit (één woord). Na validatie wordt
   het woord opgeslagen en aan het geprojecteerde raam toegevoegd. Een nieuwe
   scherf vliegt in de toekomstige animatie naar zijn plek; een subtiel
   geluid kan dat moment begeleiden.
4. **Bewaren:** alle gegenereerde woorden worden bewaard. Een publieke
   souvenirpagina waarop het raam na afloop te bekijken is, is een latere fase
   en wordt nu niet als bestaande functie voorgesteld.

Een thema-/kleurvertaling is **buiten de huidige scope** en blijft TBD. De
schermkleuren en verdere visuele betekenis van antwoorden worden dus niet
vastgelegd in het protocol.

### Vragenpool

De pool van twintig stellingen staat in `macbook/questions.ts` en is afgeleid
uit het concept: de toekomst van Gent, IMD en technologie, het voormalige
klooster, en ideeën als *meer groen*, *zwevende fietsen* en *stiltetuinen*.
De taal is eenvoudig gehouden voor 7 tot 70 jaar. Elke optie wijst op een
waarde (bv. *Meer groen* → `Natuur`, *Iedereen zichzelf mag zijn* →
`Vrijheid`); die waarden helpen de AI en de offline reserve. Voorbeelden:

- **In het Gent van morgen wil ik vooral…** — links: *Meer groen*; rechts:
  *Meer leven op straat*.
- **Dit gebouw was ooit een klooster. Wat doen we ermee?** — links: *Bewaren
  zoals het was*; rechts: *Laten meegroeien met zijn tijd*.
- **Robots en AI in ons dagelijks leven?** — links: *Graag, als ze ons
  helpen*; rechts: *Liever niet te veel*.

De pool is aanpasbaar in het bedieningspaneel (minstens 5 vragen, elk met
twee opties en twee waardewoorden); wijzigingen zitten voorlopig alleen in het
geheugen en resetten na een herstart. Het vragendisplay toont één vraag
tegelijk, de voortgang (`1 van 5` tot `5 van 5`) en de twee keuzeopties.

## Apparaten en verantwoordelijkheden

| Toestel | Beoogde rol | Invoer | Uitvoer | Taal / libraries | Status |
| --- | --- | --- | --- | --- | --- |
| Raspberry Pi A: take-a-side | Webcam lokaal volgen tijdens een actieve vraag | Lokale camera, sessie- en vraagberichten van MacBook | Begrensde `camera.state`-status; geen antwoord zolang de `t`-mapping TBD is | Browser-TypeScript met MediaPipe Tasks Vision | Client is lokaal geïnstalleerd en gestart; camera, kalibratie en MacBook-koppeling moeten nog live worden getest |
| Raspberry Pi B: vragendisplay | Vraag, twee opties, voortgang, camera-dwellbalk en verbindingsstatus tonen | Sessie-, vraag- en camerastatus van MacBook | `question.display_state`-bevestiging | Bun-server en browser-TypeScript | Client is lokaal geïnstalleerd en gestart; fysiek scherm en MacBook-koppeling moeten nog live worden getest |
| MacBook Air | Sessie en vraagvolgorde beheren, woorden bewaren en Three.js-projectie aansturen | Antwoorden en status van clients | Vragen, sessiestatus, visual-events en archiefsync | Bun/TypeScript, WebSocket, SQLite, Three.js | Lokale mockcoördinator werkt; echte AI, Pi-netwerk en expo-deployment zijn TBD |
| Beamer / audio | Raam op de fysieke ondergrond tonen en eventueel het toevoegmoment laten horen | Beeld/audio van MacBook Air | Projectie en geluid | Resolutie, aansluiting, luidspreker en volume TBD | Hardware nog niet vastgelegd |

Er zijn nog geen vastgelegde GPIO-pinnen of fysieke knoppen. De beschreven
camera gebruikt geen sensor-GPIO: de webcam is input voor pose-detectie. Of de
Pi's een display, touchbediening of andere hardware krijgen is TBD.

## Communicatieoverzicht

Voorgestelde lokale opstelling:

```text
Pi A (camera / take-a-side) ──┐
                              ├── lokaal netwerk ── MacBook Air
Pi B (vraagdisplay) ──────────┘                    ├─ WebSocket-relay / sessiecoördinator
                                                   ├─ AI-samenvatter (eigen implementatie)
                                                   ├─ duurzame woordenopslag
                                                   └─ Three.js-projectie → beamer
```

De MacBook is de centrale coördinator; de Pi's hoeven niet rechtstreeks met
elkaar te praten. De lokale mock gebruikt WebSocket op poort `4310`.
De MacBook verstuurt de actieve vraag naar beide clients; Pi B toont en
bevestigt die. Pi A rapporteert trackingstatus en, na vijf seconden stilstaan
buiten de dead-zone, één `left`/`right`-antwoord (`t < 0.4` links, `t > 0.6`
rechts, gezien vanuit de camera achter de bezoekers).

Beoogde volgorde: MacBook stuurt een vraag; Pi B toont en bevestigt die;
MacBook activeert daarna de antwoordronde op Pi A; Pi A stuurt één
antwoordevent; MacBook bevestigt het en pas dan start de volgende vraag. Er is
als voorgestelde default één actieve sessie tegelijk; concurrency is TBD. Omdat
er geen identiteitsherkenning is, kan de software niet verifiëren dat dezelfde
persoon alle vijf vragen beantwoordt.

De vijf-vragenflow en WebSocket-contract zijn lokaal werkend met mockclients.
De MacBook-service bindt standaard alleen aan `127.0.0.1`. Voor de
status-only Pi-test kan hij aan het specifieke private LAN-IP van de MacBook
worden gebonden; daarvoor is `SCHERVEN_WS_AUTH` verplicht (minimaal 32 tekens).
De server weigert een wildcardbinding. `bun run macbook/start-lan.ts` kiest
automatisch het unieke private IPv4-adres, of vraagt om een expliciete keuze
als de MacBook meerdere private netwerkadressen heeft. Browserclients
controleren vóór WebSocket-open of de coordinator bereikbaar is en of de token
geldig is. De gekozen WebSocket-URL en token worden lokaal per browserorigin
bewaard, zodat herstarten geen nieuwe tokeninvoer vereist. De token blijft
lokaal op elk toestel en wordt niet naar de protocolpayload gestuurd. Er is
nog geen TLS: gebruik dit alleen op een vertrouwd privé-IoT-netwerk waar
apparaten onderling mogen communiceren, niet op openbare, gedeelde of
gast-wifi. Definitieve expo-IP's, TLS en deploymentwaarden zijn TBD. De
camera-browser moet bovendien in een browser-veilige context draaien;
`localhost` op de Pi voldoet daarvoor.

Het berichtcontract en de fout-/reconnectregels staan in
[PROTOCOL.md](./PROTOCOL.md).

## Projectstructuur

- `takeaside/`: bestaande browsercamera, kalibratie en lijntracker.
- `pi-display/`: browserclient voor het fysieke vragendisplay.
- `three/`: bestaande woorden-editor, glas-in-loodvisual en projectiemapping.
- `shared/`: versie- en payloadvalidatie, WebSocket-client en woordnormalisatie.
- `macbook/`: lokale Bun-coördinator, SQLite-archief, AI-mock en browsermocks.
- `PROTOCOL.md`: contract voor de twee Pi-rollen, MacBook en visual.
- `AGENTS.md`: status, werkwijze en technische grenzen voor code-agents.

## AI en woordenarchief

De AI zit achter de kleine `SummaryAdapter`-interface in `macbook/summary.ts`:

1. De coordinator geeft de vijf gevalideerde antwoorden door: stelling,
   gekozen optie en de waarde waar die optie op wijst. Alleen tekst; nooit
   camerabeelden of pose-landmarks.
2. **Claude** (`claude-haiku-5-5`, via de Messages API met `fetch`, geen
   extra dependency) krijgt een Nederlandse prompt en geeft via
   gestructureerde uitvoer één waardewoord terug.
3. Het woord wordt gevalideerd (één woord, max. 20 tekens) en in hoofdletters
   gezet.
4. **Offline reserve:** is er geen internet, geen sleutel, een fout of een
   ongeldig antwoord, dan kiest de lokale waardetelling de vaakst gekozen
   waarde (bij gelijkspel de eerst gekozen). Een sessie loopt dus nooit vast
   op de AI.
5. Het woord wordt één keer bewaard en daarna naar de visual gestuurd.

De API-sleutel staat lokaal in `.ENV` als `anthropic.key=...` (of in de
omgevingsvariabele `ANTHROPIC_API_KEY`); `./expo/start.sh` geeft hem door aan
de coordinator en logt hem nooit. Zonder sleutel gebruikt de coordinator
alleen de waardetelling. Tests gebruiken een deterministische mock (`SAMEN`)
of een nep-`fetch`; ze doen geen echte API-aanroep. In `coordinator.log`
staat per woord alleen of het van Claude of van de reserve kwam.

**Alle gegenereerde woorden moeten duurzaam worden bewaard.** De lokale
coördinator gebruikt SQLite in `macbook/data/words.sqlite` (aanpasbaar met
`SCHERVEN_DB_PATH`) en bewaart alleen het woord en de unieke `wordEventId`.
Dubbele woorden zijn toegestaan als afzonderlijke bijdragen. De visual
synchroniseert dit archief idempotent en heeft geen limiet van 24 woorden meer.
Back-up, export en bewaartermijn zijn TBD. Een publieke souvenirsite hoort bij
een latere fase.

## Dynamische rustmodus, animatie en geluid

Gebouwd (`three/src/glass/arrival.ts`, `sound.ts`, `flatShader.glsl`):

- **Opgeschoond raam:** geen demowoorden meer. Het raam toont precies de
  woorden uit het SQLite-archief van de MacBook (bij elke archiefsync); zonder
  woorden toont het alleen glas.
- **Levend raam:** elk stuk glas ademt zacht en een brede lichtbaan schuift
  langzaam over het raam.
- **Scherf-fly-in:** de glasscherven van een nieuw woord vliegen gloeiend
  vanuit de rand binnen en landen letter per letter (links → rechts) in de
  donkere lege plekken; daarna gloeit het woord nog even na (±3–4 s).
- **Geluid:** een zachte aanzwelling en per landende letter een glastikje,
  gesynthetiseerd met WebAudio (geen geluidsbestanden). Browsers laten geluid
  pas toe na een klik: de visual toont dan *🔊 Klik om geluid aan te zetten*.
  `M` zet het geluid uit/aan.
- Bij `prefers-reduced-motion` vliegen er geen scherven en ademt het raam
  niet; de letters verschijnen dan rustig.

Nog niet gebouwd: een aparte rustmodus en overgang bij sessiestart. Geen
thema- of kleurkeuze op basis van antwoorden toevoegen totdat dat apart is
besloten.

## Huidige implementatie

- `takeaside/` is een browsergebaseerde webcam- en lijntracker. Tijdens een
  actieve vraag stuurt de protocolclient alleen algemene trackingstatus naar
  de MacBook. Hij legt na ongeveer vijf seconden stilstaan lokaal een continue
  positie `t` vast en stuurt dan `left` (`t < 0.4`) of `right` (`t > 0.6`);
  in de dead-zone ertussen loopt de stilstandsteller niet op. De MediaPipe-WASM en het posemodel worden lokaal door
  de camera-appserver geserveerd (`/mediapipe/...`); alleen als die bestanden
  ontbreken valt de app terug op de CDN. Zonder opgeslagen kalibratie start
  de tracker met een standaardlijn in plaats van te blokkeren.
- `pi-display/` toont de actieve stelling, opties, voortgang en status en
  bevestigt dat de vraag zichtbaar is. De camera-dwellstatus en voortgangsbalk
  worden ook op dit scherm getoond.
- `three/` toont een configureerbaar glas-in-loodraam en een woorden-editor.
  Een nieuw woord kan tijdelijk oplichten. De visual maakt verbinding met de
  lokale coordinator, ontvangt archiefwoorden en bewaart event-id's in
  browseropslag om reconnects te dedupliceren.
- `macbook/` bevat de coordinator, de vragenpool en de AI-samenvatter. De twee
  browsermocks simuleren de camera-keuze en het vragendisplay. Na vijf keuzes
  bepaalt Claude (of de offline reserve) één waarde, die in SQLite wordt
  bewaard en aan de visual wordt bezorgd. De pool is via het bedieningspaneel
  aanpasbaar, maar die wijzigingen zitten voorlopig alleen in het geheugen en
  resetten na een herstart.
- De Pi-clients worden met `./expo/start.sh` gestart. Nieuwe woorden vliegen
  met een klein geluid het raam in; een aparte rustmodus bestaat nog niet.

## Bestaande browserapps starten

Installeer dependencies per app:

```bash
(cd takeaside && bun install)
(cd three && bun install)
```

Start de apps in afzonderlijke terminals:

```bash
cd takeaside && bun run dev
```

```bash
cd pi-display && bun run start
```

```bash
cd three && bun run start
```

Start de lokale coordinator in een derde terminal, vanuit de repository-root:

```bash
bun run macbook/server.ts
```

Open `http://127.0.0.1:4310/`, open vanuit het bedieningspaneel de
camera-simulatie en het vragendisplay, en start een sessie. Start daarnaast
Three.js op poort 3000 en open `http://localhost:3000/window.html` voor de
projectie. De camera-/displaymocks werken zonder webcam en zonder Pi.

Open de camera-app op `http://127.0.0.1:3001`. Geef toestemming voor de webcam
en klik op de linker- en rechteruiteinden van de lijn om te kalibreren. Het
vragendisplay draait op `http://127.0.0.1:3002`. Beide clients gebruiken
standaard de coordinator op dezelfde host; voor een remote coordinator kan de
WebSocket-URL en token expliciet mee in de pagina-URL; zie de status-only test
hieronder. Open de woorden-editor op `http://localhost:3000` en de
projectievisual op `http://localhost:3000/window.html`.

### Schooltest: alles met één commando

Voor de test op een IoT-wifinetwerk staat een volledig draaiboek in
[EXPO-TEST.md](./EXPO-TEST.md). Kort:

```bash
./expo/add-wifi.sh   # vooraf, thuis: IoT-wifi op beide Pi's zetten
./expo/start.sh      # op school: coordinator, visual en beide Pi-clients
./expo/status.sh     # controle, incl. bereikbaarheid MacBook vanaf elke Pi
./expo/calibrate.sh  # camera-Pi bekijken en kalibreren via VNC over SSH
./expo/stop.sh
```

De scripts lezen token en Pi-wachtwoorden uit de lokale, niet-gecommitte
`.ENV`. De Pi-code komt in `~/scherven` op elke Pi. In het bedieningspaneel
kan een vastgelopen sessie nu met *Sessie stoppen* worden afgebroken.

### Live status-only test met de twee Pi's (handmatig)

De onderstaande handmatige stappen blijven geldig, maar `./expo/start.sh`
doet ze automatisch.

Deze test toont vraag 1 op het vragendisplay, camera-detectie en de
stilstandsvoortgang op zowel de camera-preview als het vragendisplay, plus het
glas-in-loodraam op de MacBook/beamer. Na vijf seconden stilstaan links of
rechts van de dead-zone stuurt de camera het antwoord en volgt de volgende
vraag.

1. Verbind de MacBook en beide Pi's met dezelfde vertrouwde privérouter. Zet
   ze niet op een gastnetwerk of een wifi-netwerk dat clients van elkaar
   isoleert. Deze tijdelijke test gebruikt `ws://` zonder TLS.
2. Maak op de MacBook een token aan met `openssl rand -hex 32` en bewaar die
   lokaal. Deel de token niet in chat of broncode. Gebruik dezelfde token bij
   elke herstart van de coordinator.
3. Start de coordinator vanuit de repository-root. De helper kiest zelf het
   enige private LAN-adres; voer de token in bij de verborgen prompt:

   ```bash
   unset SCHERVEN_HOST
   read -s "SCHERVEN_WS_AUTH?Coordinator-token: "
   export SCHERVEN_WS_AUTH
   bun run macbook/start-lan.ts
   ```

   Laat deze terminal open. De opstartregel toont het MacBook-adres voor deze
   router. Als meerdere private adressen worden gevonden, kiest de helper niet
   op goed geluk: stel bijvoorbeeld `SCHERVEN_HOST=192.168.10.8` in met het
   getoonde adres van de IoT-router en start opnieuw. Een oud IP dat niet meer
   op de MacBook zit, wordt geweigerd.
4. Open het bedieningspaneel op de MacBook met dezelfde token:

   ```text
   http://<MACBOOK-LAN-IP>:4310/?auth=<TOKEN>
   ```

5. Start op elke Pi eerst de eigen lokale server in een aparte terminal.
   Houd die terminals open. Op pifive:

   ```bash
   cd ~/scherven-display-deploy-20261213/pi-display && bun run start
   ```

   Start op Pi A de camera-appserver volgens de geïnstalleerde client.
6. Open de browserclients met het getoonde MacBook-adres en dezelfde token.
   Voor pifive:

   ```bash
   read -s -p 'Coordinator-token: ' TOKEN; printf '\n'
   DISPLAY=:0 chromium --kiosk "http://127.0.0.1:3002/?ws=ws%3A%2F%2F<MACBOOK-LAN-IP>%3A4310%2Fws&auth=$TOKEN"
   ```

   Gebruik op Pi A dezelfde tokenprompt met de lokale camera-URL:

   ```bash
   read -s -p 'Coordinator-token: ' TOKEN; printf '\n'
   DISPLAY=:0 chromium --kiosk "http://127.0.0.1:3001/?ws=ws%3A%2F%2F<MACBOOK-LAN-IP>%3A4310%2Fws&auth=$TOKEN"
   ```

   Vervang `<MACBOOK-LAN-IP>` door het adres uit de coordinator-opstartregel.
   De browser bewaart URL en token lokaal; bij volgende starts kan Chromium
   zonder queryparameters worden geopend. Verandert het MacBook-adres, open de
   Pi-pagina eenmaal met de nieuwe `ws`-waarde; de eerder bewaarde token blijft
   behouden.
7. Controleer het bedieningspaneel. Het vragendisplay en de camera horen
   afzonderlijk online te komen; de visual blijft offline tot die ook gestart
   is. Bij een verbindingsfout toont de Pi nu apart of de MacBook niet
   bereikbaar is of dat de token ontbreekt/niet klopt.

Als de coordinator bereikbaar lijkt maar niet verbindt, controleer vanaf een Pi:

```bash
curl --max-time 5 -i http://<MACBOOK-LAN-IP>:4310/health
```

`HTTP 200` bevestigt alleen netwerk en server; de browser-preflight controleert
daarna ook de token. Gebruik niet `bun run macbook/server.ts` voor deze
LAN-test: dat start standaard alleen op localhost. De live hardwaretest moet
na deze wijziging nog op de IoT-router worden uitgevoerd. De MacBook-server en
beide Pi-clients moeten de bijgewerkte `shared/browser-client.ts` bevatten.

## Ontwikkelen en testen

Lokale ontwikkelservers:

- Camera-app: `cd takeaside && bun run dev` — standaard poort 3001.
- Camera-tests: `cd takeaside && bun test` (assetkeuze, lijnprojectie, assetroutes).
- Pi-vragendisplay: `cd pi-display && bun run start` — standaard poort 3002.
- Visual: `cd three && bun run start` — standaard poort 3000.
- MacBook-mock: `bun run macbook/server.ts` — standaard `127.0.0.1:4310`.
- Protocol-/coördinator-tests: `bun test shared/protocol.test.ts shared/browser-client.test.ts macbook/tests`.
- Camera-status/displaytest: `bun test pi-display/camera-status.test.ts`.
- Visual-test: `cd three && bun test`.
- Visual-build: `cd three && bun run build`.

De camera-tracker vereist nog steeds een webcam en heeft geen eigen mockmodus;
de losse MacBook-camerasimulator is bedoeld om de volledige sessieflow te
testen. De clients starten lokaal zonder fysieke Pi's; tests vereisen geen Pi,
webcam, beamer, expo-netwerk of echte AI.

## Nog te beslissen

- Definitieve inhoud van de vragenpool (nu een eerste voorstel van twintig).
- Fijnafstelling van de links/rechts-grens (nu `t < 0.4` / `t > 0.6`) na
  testen met echte bezoekers.
- Hoe één bezoeker/session wordt gestart, afgebroken of opnieuw gestart.
- Exacte hardware, Pi-modellen, camera, display, OS en installatieruntime.
- Vaste expo-IP/hostnamen, TLS en uiteindelijke deploymentconfiguratie; de
  tijdelijke test gebruikt een private wifi-verbinding met token-auth.
- Prompt-fijnafstelling, privacytekst en eventuele toestemming voor de
  Claude-aanroep (alleen de vijf tekstantwoorden gaan naar de API).
- Back-up, export, bewaartermijn en eventuele publieke toegang voor het
  SQLite-woordenarchief.
- Hoe leesbaar en performant het volledige raam blijft naarmate het archief
  groeit; alle woorden blijven wel in de visualdata.
- Rustmodus en bezoekers-/operatorfeedback; fijnafstelling van animatie en
  geluidsvolume op de echte beamer/speakers.
- Thema's en kleuren op basis van antwoorden (buiten huidige scope).
- Publieke souvenirsite na afloop (latere fase).
