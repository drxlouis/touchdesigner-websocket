# Camera-visual protocol

Dit document beschrijft het protocol tussen twee beoogde Raspberry Pi-clients
(take-a-side-camera en vragendisplay), de MacBook Air en de Three.js-visual.
De lokale mockcoördinator, protocolvalidatie, browsermocks, SQLite-archief en
visualsynchronisatie zijn geïmplementeerd. De Pi-clients zijn lokaal
geïnstalleerd en worden met `./expo/start.sh` gestart; browser-, camera- en
MacBook-LAN-integratie zijn live getest. De camera-client stuurt
`camera.answer_locked` met `left` bij `t < 0.4` en `right` bij `t > 0.6`;
ertussen ligt een dead-zone (§ 5.3). Een sessie heeft vijf vragen, per sessie
willekeurig gekozen uit een vragenpool. De mockimplementatie is geen bewijs dat hardware of expo-netwerk werkt.

Lees dit document als norm. README en AGENTS uitleggen het concept en de
werkwijze; bij onduidelijkheid heeft dit contract voor berichtgedrag voorrang.

## 1. Doel en afbakening

Het protocol moet:

- cameraevents betrouwbaar naar visuals brengen;
- vijf antwoorden in de juiste sessie en vraagvolgorde verzamelen;
- trackingstatus apart houden van een definitief antwoord;
- de AI-samenvatter achter een kleine adapter houden (nu Claude met een
  offline waardetelling als reserve);
- alle gevalideerde woorden duurzaam archiveren;
- elk component apart kunnen testen;
- reconnect, dubbele berichten en onjuist zichtbare mapping voorkomen;
- genoeg diagnostische informatie geven om een expo uit te monitoren;
- geen camerabeelden, landmarks of direct identificerende persoonsgegevens
  versturen; alleen de vijf gekozen antwoorden (tekst) die nodig zijn voor de
  samenvatting.

De volgende onderdelen zijn **buiten** dit protocol:

- kalibratiebestanden van de camera;
- MediaPipe-modelopmaak en videoframen;
- woordindeling, shaders en geometrie van Three.js;
- hardwaredetails van eventuele Raspberry Pi's;
- de interne werking van de AI-adapter (zie README, *AI en woordenarchief*);
- publieke publicatie van het woordenarchief;
- thema- en kleurkeuze op basis van antwoorden (buiten huidige scope);
- authenticatie via een externe identiteitsprovider.

## 2. Toestellen en rol

| Toestel | Rol | Inbound | Outbound |
| --- | --- | --- | --- |
| Pi A: take-a-side | Webcam lokaal verwerken en positie volgen tijdens actieve vraag | `session.start`, `question.current`, `session.state` | `camera.state`, heartbeat; `camera.answer_locked` blijft uit zolang mapping TBD is |
| Pi B: vragendisplay | Actieve vraag, links/rechts-opties, voortgang en status tonen | `session.start`, `session.state`, `question.current`, `camera.state` | `question.display_state`, heartbeat |
| MacBook Air | Relay en sessiecoördinator; vervangbare AI-adapter; SQLite-woordenarchief | Antwoorden en status van clients | Sessies/vraagupdates, `visual.word_add`, `visual.archive_sync` |
| Browsermock | Componenten zonder fysieke Pi's nabootsen | Configuratie/testscript | Zelfde berichten als echte clients |

De twee Pi's communiceren bij voorkeur niet rechtstreeks. De MacBook coördineert
de vraagvolgorde, telt vijf geldige antwoorden, roept daarna de AI-adapter aan,
archiveert het gevalideerde woord en stuurt het naar de visual. Pi-model, OS,
camera, scherm, GPIO en exacte runtime zijn **TBD**.

## 3. Voorgestelde topologie

```text
Pi A camera ─────────┐
                     ├── lokaal netwerk ── MacBook Air
Pi B vragendisplay ──┘                      ├─ WebSocket relay/coördinator
                                            ├─ AI-adapter en woordenarchief
                                            └─ Three.js-projectie → beamer
```

De lokale mock gebruikt:

- relay/sessiecoördinator op de MacBook Air;
- WebSocket vanuit beide Pi-clients naar de MacBook;
- actieve vraag wordt gericht naar vragendisplay én camera gestuurd;
- antwoorden van Pi A worden aan de actieve sessie/vraag gekoppeld;
- het woord wordt pas na AI-validatie en archiefopslag naar de visual gestuurd;
- geen directe peer-to-peerverbinding tussen de Pi's;
- WebSocket-poort `4310`, standaard alleen gebonden aan `127.0.0.1`;
- SQLite onder `macbook/data/words.sqlite`, te wijzigen via `SCHERVEN_DB_PATH`.

De MacBook-coördinator start vanuit de repository-root met
`bun run macbook/server.ts`. De standaardbinding is loopback-only. Voor een
vertrouwde private LAN-test kan `SCHERVEN_HOST` op het specifieke LAN-IP van de
MacBook worden gezet; daarvoor is `SCHERVEN_WS_AUTH` verplicht en minimaal 32
tekens lang. Wildcardadressen zoals `0.0.0.0` worden geweigerd. De token wordt
gecontroleerd voor WebSocket-upgrades en alle `/api/*`-routes. `/health` is
publiek en geeft alleen protocolstatus terug. TLS is niet ingericht; gebruik
deze testbinding niet op openbare of gedeelde wifi. Definitieve expo-hostnaam,
IP, TLS en runtime zijn **TBD**. Gebruik configuratie in plaats van een
vastgeklonken expo-adres:

```text
SCHERVEN_HOST=<macbook-private-lan-ip>
SCHERVEN_PORT=4310
SCHERVEN_WS_AUTH=<lokaal gegenereerde token van minimaal 32 tekens>
```

Operator-HTTP-API (altijd met `Authorization: Bearer <token>` bij een
LAN-binding): `GET /api/status`, `GET/PUT /api/questions` (de vragenpool: minstens
5 vragen met `id`, `text`, `leftOption`, `rightOption`, `leftValue`,
`rightValue`; de waarden blijven op de MacBook en gaan niet in protocolberichten),
`POST /api/session/start`, `POST /api/session/retry`, `GET /api/archive` en
`POST /api/session/abort`. Die laatste stopt een lopende sessie in fase
`starting`, `collecting` of een `error` zonder alle vijf antwoorden: de coordinator
zet de fase op `paused` met bericht *Sessie gestopt door de operator.* en
publiceert een gewone `session.state` naar camera en vragendisplay; er komt
geen nieuw berichttype bij. Tijdens `summarizing`/`delivering` en bij een
mislukte verwerking met vijf antwoorden antwoordt de route `409`, zodat een
woord nooit half wordt afgebroken. Daarna kan meteen een nieuwe sessie starten.
Zodra een sessie de fase `collecting` verlaat of een nieuwe vraag start, wist
de coordinator de laatst bewaarde `camera.state`, zodat display en
bedieningspaneel geen verouderde stilstand tonen.

Voor de live-test kan `bun run macbook/start-lan.ts` het enige private
IPv4-adres van de actieve MacBook-interface kiezen. Voor de schooltest start
`./expo/start.sh` coordinator, visual en beide Pi-clients in één keer; zie
[EXPO-TEST.md](./EXPO-TEST.md). Als er meer dan één
private interface is, stopt de helper en vraagt hij om een expliciete
`SCHERVEN_HOST`; er wordt nooit naar een wildcardadres gebonden.

MQTT en OSC zijn alternatieven die niet gekozen zijn. Als transport later toch
wijzigt, moet dit document tegelijk worden vernieuwd en `protocol` een nieuwe
versie krijgen.

### Sessie in berichten

```mermaid
sequenceDiagram
    participant A as Pi A camera
    participant B as Pi B vragendisplay
    participant M as MacBook coordinator
    participant AI as AI-adapter (MacBook)
    participant V as Three.js visual

    M->>A: session.start
    M->>B: session.start
    loop Voor elk van de 5 vragen (willekeurig uit de pool)
        M->>A: question.current
        M->>B: question.current
        B-->>M: question.display_state (displaying)
        M->>A: session.state (collecting)
        A-->>M: camera.answer_locked
        M-->>A: session.answer_ack (accepted)
    end
    M->>AI: vijf vraag/antwoord/waarde-drietallen (alleen tekst)
    AI-->>M: één gevalideerd woord
    M->>M: duurzaam archiveren
    M->>V: visual.word_add
    V-->>M: visual.ack
```

De trigger om `session.start` te sturen en herstel als Pi B niet kan tonen zijn
**TBD**. Bij een volgende vraag staat de sessie eerst weer op `starting`;
Pi A neemt pas een volgend antwoord aan nadat Pi B de nieuwe vraag heeft
bevestigd en MacBook `collecting` heeft verzonden.

De camera-browserclient verstuurt tijdens `collecting` `camera.state`,
begrensd tot maximaal 10 updates per seconde. Na vijf seconden stilstaan
buiten de dead-zone stuurt hij één `camera.answer_locked` en wacht op
`session.answer_ack`; bij `rejected` of zonder verbinding start de
stilstandsteller opnieuw. De hardwarevrije camera-mock blijft bruikbaar voor
een volledige flow zonder webcam.

De camera-app is `takeaside/` (poort 3001); het zelfstandige vragendisplay is
`pi-display/` (poort 3002). Beide gebruiken `?ws=<WebSocket-URL>` om de
coordinator aan te wijzen en `?auth=<token>` om zich te authenticeren. De
browserclient zet de token over naar de WebSocket-authenticatie en verwijdert
`auth` daarna uit de pagina-URL. De operatorpagina gebruikt dezelfde token via
een Bearer-header voor `/api/*`. Voor een duidelijkere foutmelding controleert
de browserclient eerst `GET /api/status` met die Bearer-token. De coordinator
staat hiervoor beperkte CORS-toegang toe vanaf de lokale clientorigins
`localhost`/`127.0.0.1` op poort 3000, 3001 en 3002. Een `401` betekent dat de
MacBook wel bereikt wordt, maar de token niet overeenkomt; een mislukte fetch
betekent dat host, netwerkroute of coordinator nog niet bereikbaar is. Daarna
wordt pas de WebSocket geopend.

Na de eerste configuratie bewaart elke browserorigin de WebSocket-URL en token
lokaal in `localStorage`. De token wordt niet in protocolpayloads opgenomen:
de client verstuurt hem als Bearer-header voor de statuscontrole en als
queryparameter bij de WebSocket-upgrade. Een expliciete `?ws=` of `?auth=`
vervangt de lokaal bewaarde waarde. Verander bij een nieuw IP-adres dus alleen
de opgeslagen WebSocket-host; de token kan blijven staan.

### Expo-netwerk

- **TBD:** vaste expo-IP-adressen of hostnamen voor camera, server en visual.
- **TBD:** DHCP-reservering of statische adressering.
- **TBD:** of server en clients een eigen VLAN krijgen.
- **TBD:** DNS/hostnaam en certificaat voor TLS.
- Voor de tijdelijke privétest gebruikt de MacBook een specifieke hostbinding
  en token-auth; het WebSocket-verkeer is zonder TLS niet versleuteld.
- De relay blijft beschikbaar bij clientdisconnect en hoeft niet opnieuw te
  starten om één client te herstellen.
- Camera, vragendisplay en visual controleren de coordinator-status en proberen
  daarna automatisch opnieuw te verbinden met oplopende wachttijd.
- Opstartvolgorde moet niet uitmaken.
- Als een browser op Pi A de webcam opent, moet die pagina in een
  browser-veilige context draaien. Voor de schooltest serveert de Pi de
  camerapagina zelf op `http://127.0.0.1:3001` (veilige context); TLS blijft TBD.
- De camerapagina haalt MediaPipe-WASM en het posemodel lokaal van de Pi
  (`/mediapipe/...`) en valt alleen terug op de CDN als die bestanden
  ontbreken. Het IoT-netwerk hoeft dus geen internet te hebben.

## 4. Transport en frame

Het transport is WebSocket over TCP. Elk textframe bevat exact één UTF-8 JSON-
object. Binary frames, stringlijsten en berichten met twee objecten in één frame
zijn ongeldig.

```json
{
  "protocol": "scherven.v1",
  "type": "camera.answer_locked",
  "device": "takeaside-pi",
  "seq": 42,
  "ts": 1796869530000,
  "payload": {
    "sessionId": "897a0ef2-6af2-4f4e-9df5-8af7b1be5a0e",
    "questionId": "place-keep-01",
    "questionIndex": 1,
    "side": "left",
    "answerId": "8b3df2dc-3be5-49cf-9e47-51bf083c5bc8"
  }
}
```

### Verplicht envelopeveld

| Veld       | Type    | Regel                                            |
| ---------- | ------- | ------------------------------------------------ |
| `protocol` | string  | Exact `scherven.v1`                              |
| `type`     | string  | Bekend berichttype                               |
| `device`   | string  | Bekende device-ID of rol                         |
| `seq`      | integer | Oplopend per WebSocketverbinding, begint bij `1` |
| `ts`       | integer | Unix milliseconden op verzender                  |
| `payload`  | object  | Payloadtype uit dit document                     |

`seq` moet per verbinding strikt oplopen en start bij `1`; een reconnect start
opnieuw bij `1`. De huidige relay wijst herhaalde of lagere nummers af. Een gap
is alleen een observabilitysignaal: trackingupdates
mogen worden samengevoegd of overgeslagen, en een betrouwbaar antwoord of
woordevent wordt met zijn eigen idempotentiesleutel afgehandeld.
`answerId` en `wordEventId` zijn de idempotentiesleutels voor hun respectieve
events.

De sequence begint bij `1` en heeft geen wrapping; negatieve waarden zijn
ongeldig. `ts` is diagnostisch. Voor time-outs en locktimers moet een component
zijn eigen monotone klok gebruiken. Klokken hoeven dus niet gesynchroniseerd te
zijn.

## 5. Berichten

### 5.1 `device.hello`

Aanbevolen als eerste bericht na WebSocket-open.

```json
{
  "protocol": "scherven.v1",
  "type": "device.hello",
  "device": "takeaside-pi",
  "seq": 1,
  "ts": 1796869530000,
  "payload": {
    "role": "camera",
    "name": "takeaside-pi",
    "capabilities": ["camera.line_tracker", "camera.mock"],
    "startedAt": 1796869530000
  }
}
```

Richtingen: alle devices → relay.

- `role`: `camera`, `question_display`, `visual`, `mac_coordinator` of `mock`.
  De lokale coordinator accepteert momenteel alleen `camera`,
  `question_display` en `visual`.
- `name`: stabiele leesbare device-identificatie; geen persoonlijke naam;
  maximaal 80 tekens.
- `capabilities`: unieke strings.
- `startedAt`: niet-negatieve Unix-millisecondeninteger.

De relay moet een device registreren op WebSocket-sessie in plaats van alleen
op een door de browser opgegeven device-ID. Onbekende rollen worden geweigerd
of geregistreerd als niet-invoegbaar volgens relayconfiguratie.

### 5.2 `device.heartbeat`

```json
{
  "status": "ok",
  "uptimeMs": 123456,
  "mode": "live"
}
```

Richtingen: alle devices → relay.

- `status`: `ok`, `degraded` of `starting`.
- `uptimeMs`: niet-negatieve integer.
- `mode`: `live`, `mock` of `replay`.

Frequentie: elke 5 seconden. De relay toont een device offline na 15 seconden
zonder geldig heartbeat, maar kan bij een enkel gemist frame geen foutmelding
maken. Bij `starting` blijft de visualstatus in een neutrale fallback.

### 5.3 `camera.state`

```json
{ "state": "tracking", "dwell": 0.6 }
```

Richting: Pi A → MacBook-coördinator; status kan via MacBook naar Pi B worden
doorgegeven.

Alternatieve payloads:

```json
{"state":"empty"}
{"state":"tooMany","count":2}
{"state":"tracking","dwell":0.6}
```

Validatie:

- `state`: exact `empty`, `tooMany` of `tracking`.
- `tooMany.count`: geheel getal `>= 2`.
- `tracking.dwell`: eindig getal in `[0, 1]`.
- Pi B toont `tracking.dwell` als voortgang van de stilstandsbalk; bij
  `empty` en `tooMany` wordt de balk teruggezet naar nul.
- Verboden: extra onbekende velden mogen door relay worden genegeerd, niet
  gebruikt, maar mogen geen ongeldige payload onbedoeld geldig maken.
- Alleen relevante veranderingen of begrensde updatefrequenties versturen.
  Niet op elk videoframe streamen; aanbevolen maximum: 10× per seconde.

De huidige tracker gebruikt lokaal een positie `t` op de gekalibreerde lijn.
Alleen bij `camera.answer_locked` verlaat de uiteindelijke kant (`left` of
`right`) Pi A; ruwe positie en pose-landmarks worden niet verzonden. De grens
staat in `takeaside/main.ts` (`LEFT_MAX_T = 0.4`, `RIGHT_MIN_T = 0.6`):
`t < 0.4` is links, `t > 0.6` is rechts, ertussen is de dead-zone waarin de
stilstandsteller op nul blijft. `t = 0` is het eerst gekalibreerde (linker)
uiteinde gezien vanuit de camera, die achter de bezoekers staat.

### 5.4 `session.start`

```json
{
  "sessionId": "897a0ef2-6af2-4f4e-9df5-8af7b1be5a0e",
  "questionCount": 5
}
```

Richting: MacBook-coördinator → Pi A en Pi B.

- `sessionId`: UUID, uniek voor deze bezoekerssessie.
- `questionCount`: exact `5` (`SESSION_QUESTION_COUNT`) in deze versie van de
  interactie.
- Een nieuwe sessie mag geen antwoorden van een eerdere sessie overnemen.
- Herhaling met hetzelfde `sessionId` na reconnect is idempotent en start of
  wist geen nieuwe sessie; alleen een nieuw UUID maakt een nieuwe sessie.
- Er is één actieve sessie tegelijk. Trigger om die te starten (operator,
  bezoeker of andere bediening) is voor de expo **TBD**. De lokale mock start
  alleen via de knop in het bedieningspaneel. Gedrag bij gelijktijdige bezoekers
  is eveneens **TBD**.
- Het systeem gebruikt geen gezichtsherkenning of persoonsidentiteit en kan dus
  niet controleren of dezelfde bezoeker alle vijf antwoorden geeft.

### 5.5 `question.current`

```json
{
  "sessionId": "897a0ef2-6af2-4f4e-9df5-8af7b1be5a0e",
  "questionId": "gent-morgen-01",
  "questionIndex": 1,
  "questionCount": 5,
  "text": "In het Gent van morgen wil ik vooral…",
  "leftOption": "Meer groen",
  "rightOption": "Meer leven op straat"
}
```

Richting: MacBook-coördinator → Pi B en Pi A.

- `questionIndex`: integer van `1` tot en met `5` (positie in de sessie, niet
  in de pool).
- `questionId`: stabiele id voor de vraag, niet afgeleid uit de tekst.
- `text`: niet-lege tekststring van maximaal 500 tekens;
  `leftOption`/`rightOption`: niet-lege strings van maximaal 200 tekens.
- Pi A gebruikt de vraag-id/index om het volgende antwoord aan de juiste vraag
  te koppelen; Pi B toont de tekst, opties en voortgang.
- Pi A mag pas een antwoord vastleggen nadat Pi B `displaying` heeft gemeld en
  MacBook `session.state` op `collecting` heeft gezet.
- De vragenpool (`macbook/questions.ts`) is een eerste voorstel, geen
  vastgezette expo-inhoud.

### 5.6 `camera.answer_locked`

```json
{
  "sessionId": "897a0ef2-6af2-4f4e-9df5-8af7b1be5a0e",
  "questionId": "place-keep-01",
  "questionIndex": 1,
  "side": "left",
  "answerId": "8b3df2dc-3be5-49cf-9e47-51bf083c5bc8"
}
```

Richting: Pi A → MacBook-coördinator.

- Dit is één definitief antwoord op één actieve vraag.
- `side`: exact `left` of `right`, bepaald lokaal door de camera-client.
- `answerId`: unieke UUID voor idempotente verwerking/retry.
- `sessionId`, `questionId` en `questionIndex` moeten overeenkomen met de
  actieve sessie/vraag.
- Per `questionId` accepteert de MacBook maximaal één antwoord.
- Een verouderd, onverwacht of dubbel antwoord wordt niet als nieuw antwoord
  geteld.
- Er is exact één geaccepteerd antwoord per vraag en vijf per voltooide sessie.

Het bericht is een commit. Bij reconnect mag Pi A hetzelfde antwoord met
dezelfde `answerId` opnieuw versturen; de MacBook dedupliceert en herhaalt de
ACK zonder de sessieteller tweemaal te verhogen.

### 5.7 `session.answer_ack`

```json
{
  "sessionId": "897a0ef2-6af2-4f4e-9df5-8af7b1be5a0e",
  "questionId": "place-keep-01",
  "answerId": "8b3df2dc-3be5-49cf-9e47-51bf083c5bc8",
  "status": "accepted"
}
```

Richting: MacBook-coördinator → Pi A.

`status` is `accepted` of `rejected`. `accepted` betekent dat het antwoord
eenmalig in de actieve sessie is verwerkt; het betekent niet dat de vijf ruwe
antwoorden duurzaam zijn opgeslagen. Een afwijzing kan een leesbare `reason`
bevatten. Een retransmit met dezelfde `answerId` krijgt dezelfde ACK-status.
Alleen `accepted` telt mee voor de vijf antwoorden. In de huidige mock blijven
de vijf antwoorden alleen tijdens de actieve sessie in het geheugen; na een
procesherstart is een lopende sessie niet herstelbaar.

### 5.8 `session.state`

```json
{
  "sessionId": "897a0ef2-6af2-4f4e-9df5-8af7b1be5a0e",
  "phase": "collecting",
  "questionIndex": 2,
  "answeredCount": 1
}
```

Richting: MacBook-coördinator → Pi A en Pi B.

`phase` is `starting`, `collecting`, `summarizing`, `delivering`, `completed`,
`paused` of `error`. `questionIndex` is `1..4` of `null` buiten
`starting`/`collecting`. `answeredCount` is `0..4`. De MacBook is de bron van
waarheid voor sessie- en vraagvoortgang. Bij iedere nieuwe vraag blijft de fase
`starting` totdat Pi B `displaying` meldt; daarna zendt MacBook `collecting` uit
en mag Pi A tracken. `completed` volgt pas nadat het woord is gearchiveerd en
de visual het event heeft geaccepteerd.

### 5.9 `question.display_state`

```json
{
  "sessionId": "897a0ef2-6af2-4f4e-9df5-8af7b1be5a0e",
  "questionId": "place-keep-01",
  "state": "displaying"
}
```

Richting: Pi B → MacBook-coördinator.

`state` is `ready`, `displaying` of `error`. Dit bericht bevestigt schermstatus,
maar is geen antwoord en mag de sessie niet vooruitzetten.

### 5.10 `visual.word_add`

```json
{
  "sessionId": "897a0ef2-6af2-4f4e-9df5-8af7b1be5a0e",
  "wordEventId": "8ac4caa2-684e-44af-8646-d191cb982ea8",
  "word": "SAMEN"
}
```

Richting: MacBook-coördinator → Three.js-visual.

- Alleen versturen na vijf geaccepteerde antwoorden, succesvolle AI-validatie
  en duurzame opslag van het woord.
- `wordEventId`: UUID en idempotentiesleutel; een retry mag geen tweede woord
  of tweede animatie veroorzaken.
- `word`: één woord; huidige visualgrens is maximaal 20 tekens. Wijzig die
  grens alleen in samenhang met archief-/visualkeuzes.
- Geen thema- of kleurveld toevoegen: dat valt buiten huidige scope.

### 5.11 `visual.ack`

```json
{
  "wordEventId": "8ac4caa2-684e-44af-8646-d191cb982ea8",
  "status": "accepted"
}
```

Richting: visual → MacBook-coördinator.

`status` is `accepted` of `rejected`. Optionele afwijzingscodes zijn
`invalid_word` of `visual_not_ready`. Een duplicate `wordEventId` krijgt
dezelfde eerdere ACK opnieuw, maar genereert geen tweede toevoeging.

### 5.12 `visual.archive_sync`

```json
{
  "syncId": "7f89d489-2fa2-4c48-b219-82fed13229da",
  "events": [
    {
      "wordEventId": "8ac4caa2-684e-44af-8646-d191cb982ea8",
      "word": "SAMEN"
    }
  ]
}
```

Richting: MacBook-coördinator → Three.js-visual, bij iedere visual-verbinding.
De coordinator stuurt alle gearchiveerde woordevents in oorspronkelijke
volgorde. De visual bewaart elk event-id idempotent en toont alle woorden,
zonder de vroegere limiet van 24. Een leeg archief gebruikt `events: []`.

### 5.13 `visual.archive_ack`

```json
{
  "syncId": "7f89d489-2fa2-4c48-b219-82fed13229da",
  "status": "accepted",
  "wordCount": 13
}
```

Richting: Three.js-visual → MacBook-coördinator. `status` is `accepted` of
`rejected`; `wordCount` is het aantal woorden dat de visual toont, niet de
archiefcount. Een geaccepteerde sync die het actieve sessiewoord bevat, rondt
de visualdelivery af.

### 5.14 `visual.state`

```json
{
  "state": "idle",
  "activeSessionId": null,
  "displayedWordCount": 12
}
```

Richting: visual → MacBook-coördinator.

Toegelaten states:

- `booting`
- `idle`
- `rest_mode`
- `ready`
- `processing`
- `degraded`
- `offline`

Validatie:

- `activeSessionId`: UUID of `null`.
- `displayedWordCount`: niet-negatieve integer; dit is geen archiefcount.
- `state="offline"` moet alleen door heartbeat-monitoring worden geactiveerd,
  niet door de visual zelf.

### 5.15 `system.mode`

```json
{
  "mode": "live",
  "reason": "operator"
}
```

Richting: MacBook-coördinator/operator → beide Pi's en visual.

Toegelaten modi:

- `live`
- `idle`
- `calibration`
- `mock`
- `maintenance`

De betekenis van `calibration` en `maintenance` is TBD. Clients mogen een
onbekende mode veilig afwijzen of onveranderd laten.

### 5.16 `relay.error`

```json
{
  "code": "invalid_payload",
  "message": "Antwoord hoort niet bij de actieve vraag.",
  "sourceType": "camera.answer_locked"
}
```

Richting: MacBook-coördinator → betreffende client en/of operatorstatus.

De lokale mock gebruikt onder meer `INVALID_MESSAGE`, `STALE_SEQUENCE`,
`INVALID_ROLE`, `DUPLICATE_HELLO`, `NOT_REGISTERED`, `INVALID_DIRECTION`,
`UNKNOWN_SYNC` en `MESSAGE_PROCESSING_FAILED`.

De relay mag technische details aan de monitor geven, maar mag geen payloads
met beelden, landmarks of private data loggen.

## 6. Toestandsmodel

### Take-a-side-camera (Pi A)

```text
BOOTING
  -> CONNECTING
  -> READY

READY
  -> EMPTY
  -> TRACKING
  -> TOO_MANY
  -> ANSWER_LOCKED

EMPTY -> TRACKING
TRACKING -> EMPTY
TRACKING -> TOO_MANY
TOO_MANY -> EMPTY
ANSWER_LOCKED -> WAIT_ACK
WAIT_ACK -> WAIT_NEXT_QUESTION
WAIT_NEXT_QUESTION -> READY

READY -> DISCONNECTED -> CONNECTING -> READY
READY -> MOCK -> READY
```

Betekenis:

- `empty`: geen geldig persoon op/naast de lijn;
- `tracking`: één persoon; dwell nog niet voltooid;
- `tooMany`: meer dan één persoon op/naast de lijn;
- `answer_locked`: één antwoord voor de actieve vraag is vastgelegd;
- `wait_ack`: wachten op ontvangstbevestiging van de MacBook;
- `wait_next_question`: pas na ACK mag de camera de volgende vraag accepteren;
- `disconnected`: relay tijdelijk onbereikbaar;
- `mock`: alleen nagebootste cameraevents.

De huidige `lockMs` is 5000 ms en mag via configuratie worden aangepast. Een
nieuwe meetbeweging binnen de `stillRadius` reset de anchor niet; buiten die
radius wordt de dwell opnieuw geankerd. `lockMs`, `stillRadius`, `t`-middenpunt
en dead-zone zijn kalibratie-/implementatiekeuzes, geen bezoekersemantiek.
Pi A mag nooit een nieuw antwoord vastleggen totdat MacBook `accepted` heeft
teruggegeven en de volgende `question.current` is ontvangen.

### Vragendisplay (Pi B)

```text
BOOTING -> CONNECTING -> READY
READY -> DISPLAYING -> READY
DISPLAYING -> WAITING -> DISPLAYING
READY/DISPLAYING -> DISCONNECTED -> CONNECTING
```

Pi B toont de actieve stelling, beide kantlabels en `vraag n van 5`. Het scherm
toont een verbindings-/wachtstatus wanneer geen geldige vraag beschikbaar is.
Touch-input of een fysieke startknop is niet verondersteld.

### MacBook, sessiecoördinator en visual

```text
BOOTING -> READY -> IDLE
READY -> DEGRADED
IDLE -> COLLECTING -> SUMMARIZING -> ADDING_WORD -> IDLE
COLLECTING -> PAUSED
SUMMARIZING -> ERROR
ADDING_WORD -> DEGRADED
DEGRADED -> READY
IDLE -> REST_MODE -> IDLE
READY -> DISCONNECTED -> RECONNECTING -> READY
```

De `REST_MODE` is een gewenste toekomstige dynamische, rustige projectiestand;
idle-tijd, gedrag en overgang zijn TBD. De fly-in-shard, geluid en
audio-mute-regeling zijn eveneens gewenste features en nog niet geïmplementeerd.
Thema- of kleurkeuze op basis van antwoorden is buiten scope.

## 7. Verwerkingsregels

1. De MacBook accepteert alleen beschreven types en valideert envelope en
   payload vóór verwerking.
2. De MacBook start een sessie, stuurt de eerste `question.current` naar beide
   Pi's en is bron van waarheid voor de actieve sessie en vraag.
3. `camera.state` wordt alleen gebruikt voor actuele status; de kantclassificatie
   en ruwe positie blijven lokaal op Pi A.
4. De MacBook accepteert één `camera.answer_locked` voor de actieve vraag en
   stuurt `session.answer_ack`.
5. Na een geaccepteerd antwoord telt de MacBook het antwoord één keer en stuurt
   de volgende vraag. Pi B meldt `displaying`; daarna zet de MacBook de fase op
   `collecting`, waarna Pi A de nieuwe vraag mag activeren. Er wordt niet
   automatisch vooruitgegaan op alleen een `question.display_state`.
6. Na precies vijf geaccepteerde antwoorden voert de MacBook de AI-adapter uit.
7. Een gevalideerd woord wordt duurzaam geappend aan het woordenarchief vóór
   verzending naar de visual.
8. MacBook stuurt `visual.word_add`; de visual dedupliceert op `wordEventId`,
   voegt het woord toe en geeft `visual.ack`.
9. Bij een fout wordt geen succes nagebootst. Sessie, foutstatus en herstel
   blijven zichtbaar voor operator/bezoeker zonder beelden of landmarks te
   loggen.

### Deduuplicatie

De MacBook dedupliceert antwoorden; de visual dedupliceert toevoeggebeurtenissen:

- camera: `answerId`;
- visual: `wordEventId`;
- bewaartijd: **TBD**;
- voor archive-events blijven ids bewaard zolang nodig om na restart geen
  archiefrecord of visuele toevoeging dubbel aan te maken.

Tijdens dubbele levering:

- geen dubbele sessieteller;
- geen dubbele archiefregel;
- geen tweede geometrie/transitie of fly-in;
- geen tweede woordmutatie;
- geen tweede audio-afspeling;
- dezelfde ACK opnieuw versturen.

Bewaar niet meer sessiegegevens dan nodig. De vijf antwoorden zijn nodig zolang
de AI ze verwerkt, maar hoeven standaard niet in het blijvende woordenarchief.
Het archief bewaart minimaal het woord en de `wordEventId`; exacte retentie en
back-up zijn TBD.

### Ruimte voor rasterupdates

`camera.state.tracking` wordt behandeld als realtime-UIhint. Een ontvanger mag
deze begrenzen tot maximaal 10 FPS. Het exacte `t` en pose-landmarks worden niet
verstuurd. De visual hoeft tracking niet te verwerken om een woord toe te voegen.

### AI-adapter op de MacBook

De AI-aanroep is een interne MacBook-module en geen verbinding tussen Pi's.
De integratiegrens hoort klein en vervangbaar te blijven, bijvoorbeeld:

```ts
type AnswerForSummary = {
  questionId: string;
  question: string;
  selectedOption: string;
  value: string; // waarde van de gekozen optie uit de vragenpool
};

interface SummaryAdapter {
  summarize(answers: readonly AnswerForSummary[]): Promise<string>;
}
```

Dit contract staat in `macbook/summary.ts` (als `AnswerInput`). De adapter krijgt exact vijf gevalideerde antwoorden in
vraagvolgorde: vraagtekst, gekozen optie en de waarde waar die optie op wijst
(uit de pool); geen camera-, landmark-, identificerende of onnodige
sessiedata. In productie vraagt de adapter Claude (`claude-haiku-5-5`, Messages
API) om één Nederlands waardewoord via gestructureerde uitvoer; bij een fout,
time-out (12 s), weigering of ongeldig woord kiest de offline waardetelling de
vaakst gekozen waarde. Zonder `ANTHROPIC_API_KEY` wordt alleen de
waardetelling gebruikt. Tests gebruiken een mock.

Voor verzending naar het archief valideert/coördineert de MacBook:

- exact één niet-leeg woord;
- één woord zonder witruimte;
- maximaal 20 tekens totdat de renderergrens anders is besloten;
- geen extra zin, markdown of controlekarakters;
- normalisatie via één gedeelde helper waar mogelijk.

Een onbruikbaar AI-resultaat wordt niet stilzwijgend afgekapt tot een ander
antwoord en niet als succes opgeslagen. Toon een herstelbare fout en laat de
herstelstroom voor operator/bezoeker expliciet bepalen. Model/provider, lokaal
versus extern uitvoeren, promptdetails, retrylimiet en foutscherm zijn **TBD**.
De projecteigenaar implementeert de echte AI-integratie zelf; tests gebruiken
een deterministische fake en vereisen geen netwerk of echte credentials.

### Woordenarchief en visualdelivery

Elk gevalideerd eindwoord wordt duurzaam geappend vóór `visual.word_add`.
Minimaal archiefrecord:

```json
{
  "wordEventId": "8ac4caa2-684e-44af-8646-d191cb982ea8",
  "word": "SAMEN"
}
```

Archiefregels zijn append-only en mogen dubbele woorden bevatten: elke
voltooide sessie is een afzonderlijke bijdrage. SQLite in
`macbook/data/words.sqlite` dwingt unieke `wordEventId`'s af; het pad kan met
`SCHERVEN_DB_PATH` worden aangepast. Back-up, bewaartermijn en export zijn TBD. Sla
geen ruwe antwoorden blijvend op zonder aparte toestemming/besluit. Een latere
publieke souvenirsite is niet onderdeel van deze fase.

De Three.js-visual toont de volledige ontvangen lijst; er geldt geen
24-woordenlimiet meer. De browser bewaart daarnaast event-id's in localStorage
en dedupliceert een live event en een latere volledige archiefsync.

Als de visual offline is, blijft het woord al wel in het archief. Bij
reconnect ontvangt de visual een volledige sync; zolang de sessie op delivery
wacht, herhaalt de MacBook elke vijf seconden hetzelfde `wordEventId`. Pas na
`visual.ack` of een geaccepteerde archiefsync is de delivery afgerond;
archiefopslag en projectieweergave zijn aparte statussen.

### Vraag- en visuele ervaring

Pi B toont één `question.current` tegelijk: stelling, linker- en rechteroptie
en voortgang van 5. Fout-/wachtscherm bij offline camera of MacBook is vereist;
de precieze tekst is TBD.

Scherf-fly-in en subtiele audio zijn geïmplementeerd als lokale effecten in de
visual, na een succesvol archiefrecord en visualdelivery. Een retry van
`visual.word_add` met hetzelfde `wordEventId` start geen tweede animatie of
geluid (event-idempotentie). `visual.archive_sync` maakt het raam gelijk aan
het archief (woorden die niet in het archief staan verdwijnen); de eerste sync
na het laden animeert niet. Audio vereist een klik in de visual; `M` dempt.
Een aparte rustmodus en audio-devicekeuze blijven TBD. Antwoordthema's en kleuren zijn expliciet buiten
huidige scope.

## 8. Relay- en orderinggedrag

1. Alle berichten van één WebSocket mogen deliveryvolgorde behouden.
2. De relay moet op verschillende websockets geen globale bestellingsgarantie
   claimen.
3. `camera.answer_locked` moet na de trackingstatus voor die vraag op dezelfde
   transportverbinding worden verstuurd.
4. Een relay mag trackingevents smelten, maar geen antwoord, ACK of
   `visual.word_add` samenvatten of laten verdwijnen.
5. ACK is niet een garantie dat een frame volledig op het scherm zichtbaar is;
   het is een ontvangst- en verwerkingssignal.
6. Een visual dat offline is moet geen gefingeerde `accepted` sturen.

De MacBook-coördinator mag één antwoord per actieve sessie als in-flight
bufferen en moet het bij reconnect met dezelfde `answerId` opnieuw versturen.
De archiefopslag is de duurzame bron voor gegenereerde woorden; levering aan de
visual kan met dezelfde `wordEventId` worden herhaald.

### ACK-time-out

Aanbevolen flow:

- Pi A start na een antwoord een ACK-timer (voorgesteld: 5000 ms);
- MacBook monitort `answerId`;
- na 5000 ms zonder geldige ACK:
  - Pi A toont neutrale `waiting` en legt geen volgend antwoord vast;
  - het bestaande antwoord wordt niet opnieuw vastgelegd;
  - reconnect en retransmit gebruiken dezelfde `answerId`.

Na vijf antwoorden geldt afzonderlijk een AI/archief/visual timeout; waarden en
operatorinteractie zijn **TBD**. Timeout betekent niet dat het woord verwijderd
mag worden of dat een nepresultaat mag worden getoond.

## 9. Reconnect en foutgedrag

### Exponentiële backoff

De huidige browserclient gebruikt een begrensde backoff:

```text
500 ms -> 1 s -> 2 s -> 4 s -> 8 s -> 10 s
```

De huidige mock voegt geen jitter toe. Na succesvolle handshake:

1. opnieuw `device.hello` sturen;
2. MacBook stuurt de huidige `session.start`, `session.state` en zo nodig
   `question.current` naar de opnieuw verbonden client;
3. heartbeat starten;
4. Pi B meldt de zichtbare vraag opnieuw;
5. Pi A hervat alleen de actieve vraag en verstuurt een onvoltooide ACK-wacht
   met dezelfde `answerId`;
6. visual meldt de laatste status en MacBook herstuurt eventueel een niet-ACKte
   `visual.word_add` met dezelfde `wordEventId`.

Opstartvolgorde mag niet uitmaken:

- visual, Pi A of Pi B kan vóór de MacBook-coördinator starten en retryt;
- MacBook kan eerst starten en clients later accepteren;
- clients hoeven geen niet-gedefinieerd requesttype te sturen om hun status te
  synchroniseren.
- clients hervatten hun actuele rolstatus na verbinding.

### Offline detectie

- heartbeat elke 5 seconden;
- offline na 15 seconden;
- missende heartbeat veroorzaakt geen direct visual stop;
- visual en camera tonen duidelijk hun relaystatus;
- bij reconnect geen camerabeeld/upload naar relay.

### Stille configuratiefouten

Dit mag niet gebeuren:

- onbekend protocol wordt als geldig behandeld;
- ongeldige `side` wordt als geldig behandeld;
- onbekende mode verandert een zichtbare visual;
- ontbrekende visual-ACK wordt gezien als geaccepteerd;
- dubbele keuze genereert twee visuele effecten;
- een disconnect wist de lokale lock-UI zonder melding.

Ongeldige berichten worden afgewezen en zichtbaar in ontwikkelmonitoring
opgenomen; bezoekermonitoring krijgt alleen algemene status.

## 10. Mockmodus

De lokale flow kan zonder webcam, Pi, beamer of expo-netwerk worden getest.
Start de coordinator vanuit de repository-root:

```bash
bun run macbook/server.ts
```

Open `http://127.0.0.1:4310/`; open daar de camera- en displaymock. Start
optioneel de Three.js-visual op poort 3000. De lokale coordinator gebruikt
altijd de deterministische AI-mock `SAMEN`. De browserclients voor Pi A en B
kunnen afzonderlijk lokaal gestart worden; de echte camera-app vereist nog
steeds webcamtoegang en heeft geen mockmodus. Het is verplicht dat:

- de camera-browsermock `empty`, `tracking`, `tooMany` en
  `camera.answer_locked` genereert;
- het vraagdisplay vijf vragen uit de pool zonder fysiek scherm kan tonen;
- elk mockantwoord een geldige `sessionId`, vraag-id/index, side en UUID heeft;
- de MacBook-coördinator vijf antwoorden tot één sessie verzamelt;
- AI-mock een vooraf ingestelde, gevalideerde woordwaarde teruggeeft;
- woordarchief en visualdelivery los van de AI-mock te testen zijn;
- `three` het protocol kan ontvangen, archiefsync uitvoeren en ACK'en;
- relay/mocktool alle bekende berichten kan publiceren;
- de server standaard niet vanaf het LAN bereikbaar is;
- geen camera of externe AI-ophaling wordt gestart in mockmodus;
- geen extern netwerk nodig is voor coremocktests.

Thema- en kleurvelden horen niet in mock- of productiepayloads zolang die
feature buiten scope blijft.

## 11. Testgevallen

### Protocolunittests

- geldig `device.hello`;
- ongeldige JSON;
- ontbrekend/extra kritisch envelopeveld;
- onbekende protocolversie;
- geldige en ongeldige `dwell`;
- `tooMany.count=1` wordt afgewezen;
- geldige en ongeldige UUID;
- exact vijf geldige antwoorden in de juiste volgorde;
- vijfde antwoord of antwoord voor de verkeerde vraag wordt afgewezen;
- replay van dezelfde `answerId` telt niet dubbel;
- replay van dezelfde `wordEventId` slaat niet dubbel op of animeert niet opnieuw;
- archiefsync na herstart herstelt alle bewaarde woorden naar een lege visualstore;
- AI-mock geeft één geldig woord; ongeldige AI-uitvoer wordt niet opgeslagen;
- archiefrecord blijft bestaan wanneer de visual offline is;
- tracking = 10 updates/sec begrensbaar;
- onbekende relayerror wordt veilig getoond/logged.

### Cameraunit-/integratietests

- `empty` na geen detectie;
- één voetpunt op lijn;
- twee voetpunten op lijn;
- stilstaan tot `dwell=1`;
- beweging reset dwell;
- beweging buiten lijndistantie maakt de persoon ongeldig;
- exact één `camera.answer_locked` per actieve vraag;
- MacBook accepteert vijf antwoorden en triggert daarna eenmaal de AI-adapter;
- reconnect zonder dubbel tellen of verkeerde vraagindex;
- trackingsample in mockmode.

### Visualunit-/integratietests

- `visual.word_add` verwerkt juiste woord slechts één keer;
- duplicaat behoudt state en retourneert ACK zonder dubbele animatie/audio;
- weigering toont geen successtatus;
- rustmodus keert terug wanneer geen sessie actief is (na configureerbare timeout);
- archiefcount en weergegeven woordcount worden niet verward;
- onbekende mode stopt geen app zonder expliciete handler;
- visual krijgt geen camerabeeld.

### End-to-end laptoptests

Minimaal één laptop kan draaien:

1. MacBook-coördinator/mockrelay;
2. Pi A-camera mock;
3. Pi B-vragendisplay mock;
4. visual met mockmodus;
5. deterministische AI-mock en lokale tijdelijke archiefstore;
6. geen logging van persoon- of cameradata;
7. willekeurige volgorde van starten;
8. verbindingverlies van één Pi zonder de andere client te stoppen;
9. offline AI/visual simulatie;
10. vijf antwoorden, één AI-resultaat, één archiefrecord en één visualdelivery;
11. duplicaat answer-/wordevent;
12. afgebroken relay vóór en na answer en na archiefopslag.

De testfixture moet deterministisch zijn. Voor random bewegingen moeten seed en
tijdsschaal via opties instelbaar zijn.

## 12. Validatie en compatibiliteit

Een implementatie mag backward-compatibele extra velden toevoegen:

- onbekende velden buiten `payload` moeten worden genegeerd;
- onbekende payloadvelden mogen geen bestaande semantiek overschrijven;
- onbekende types worden aan de relay gemeld en niet als state gebruikt;
- onbekende protocolversie wordt niet geïmiteerd als `scherven.v1`.

Protocolwijzigingen vereisen:

- nieuwe `protocol`-versie;
- update van relay validatie;
- update van camera en visual;
- update van mock/fixtures;
- testvectoren;
- deze documentatie.

## 13. Privacy, logging en veiligheid

### Data

Verboden over transport:

- videoframes;
- MediaPipe-landmarks;
- ruwe voetpixels;
- onnodige cameraidentificatie;
- namen van personen;
- niet-geaggregeerde sessiegeschiedenis.

Toegestaan:

- connection-/trackerstatus, dwell en definitieve `left`/`right`-antwoorden;
- sessie-, vraag-, antwoord- en word-event-id's die voor de uitwisseling nodig zijn;
- heartbeat, uptime en device mode;
- relatieve diagnose zoals detecteerbare foutcode;
- gegenereerd woord in het duurzame woordenarchief.

### Persistentie

Vastgestelde eis:

- geen persistente opslag van poses;
- elk gevalideerd gegenereerd woord duurzaam bewaren;
- archief bevat minimaal `wordEventId` en het woord; dubbele woordwaarden
  blijven toegestaan als afzonderlijke bijdragen.

Voorlopig privacyvoorstel:

- bewaar de vijf ruwe antwoorden alleen zolang nodig voor AI-samenvatting en
  foutafhandeling;
- persistente opslag van ruwe antwoorden gebeurt pas na expliciet besluit;
- de coordinator slaat alleen `wordEventId` en het gevalideerde woord op in
  SQLite; de visual bewaart de woorden en event-id's aanvullend lokaal in
  browseropslag.

Back-up, bewaartermijn, restoreprocedure en publieke toegang blijven TBD. Geen
camera-/posegegevens, ruwe antwoorden of individuele
answerId/timestamps in diagnostische logs tenzij expliciet nodig en
goedgekeurd.

### Expo-netwerk

- HTTPS/TLS voor openstaande browseroplossing is aanbevolen.
- Voorlopige lokale authenticatie is TBD.
- Relay moet vanuit onvoldoende vertrouwensniveau de camera niet toestaan te
  starten of te wijzigen.
- Geen publieke poort forwarding zonder expliciete expo-opdracht.
- Geen ongeautoriseerde cloudbroker of third-party telemetry.

## 14. Expochecklist

Voor een echte expo moeten deze punten vastgelegd zijn:

- [ ] hostnaam en intern IP-adres van relay;
- [ ] poort en TLS-configuratie;
- [ ] camera-netwerkadres;
- [ ] visual-netwerkadres;
- [ ] model en OS van alle Pi's, indien aanwezig;
- [ ] GPIO en sensor-/actuatorpinnen, indien aanwezig;
- [ ] beamer-/visualresolutie en mappingcalibratie;
- [x] vragenpool (20, eerste voorstel) met links/rechts-opties en waarden;
- [x] links/rechts-grens en dead-zone (`t < 0.4` / `t > 0.6`, bij te stellen na tests);
- [x] camera-lijnkalibratie via VNC (`./expo/calibrate.sh`);
- [ ] dwellduur en cooldown;
- [ ] offline UI;
- [ ] answer-ACK- en AI-/archief-/visual-time-outs;
- [ ] retry-/herstelgedrag;
- [ ] fallbackvisual zonder camera;
- [x] lokaal SQLite-woordenarchief met idempotente event-id's;
- [ ] backup, retentie en privacybesluit voor het archief;
- [ ] AI-model/runtime, privacy en toestemming;
- [x] volledige woordenlijst zonder vaste 24-woordenlimiet;
- [x] fly-in-animatie, geluid en mute (`M`);
- [ ] rustmodus;
- [ ] publieke souvenirsite (latere fase);
- [ ] autostart strategie (nu: handmatig via `./expo/start.sh` vanaf de MacBook);
- [x] operator kan een lopende sessie stoppen (`POST /api/session/abort`);
- [ ] operatorstopscherm voor bezoekers;
- [ ] testprocedure na stroomonderbreking;
- [ ] testprocedure na Wi-Fi-onderbreking.

Alle niet-afgevinkte punten blijven **TBD**.

## 15. Implementatiefasen

### Fase 1: contract en relaymock — lokaal uitgevoerd

- gedeelde berichtvalidatie en lokale WebSocket-relay;
- heartbeat en reconnect in browsermocks;
- mockcamera, mockvragendisplay en mockvisual;
- deterministische AI-mock en SQLite-archiefadapter.

### Fase 2: echte camera-integratie — nog open

- bestaande LineTracker scheiden van transport;
- mock-/hardwaregrens behouden;
- lokale links/rechts-classificatie met ingestelde drempel/dead-zone;
- één `camera.answer_locked` per actieve vraag.

### Fase 3: fysiek vragendisplay — nog open

- lokale vraagbeheerinterface, voorbeeldvragen en displaymock bestaan;
- vraagwijzigingen zijn voorlopig alleen in het geheugen;
- fysieke Pi-/schermkeuze, deployment en expo-foutschermen blijven open.

### Fase 4: MacBook-coördinator, AI-contract en archief — mock gereed

- vijf-vragen-sessie, antwoordvalidatie en mock-UI;
- getypeerde samenvatterinterface met deterministische nepimplementatie;
- duurzaam SQLite-woordenarchief en idempotente append;
- door eigenaar ingevulde echte AI-integratie;
- privacy-/fout-/retryflow.

### Fase 5: Three.js-projectie — sync gereed, effecten open

- `visual.word_add` en `visual.archive_sync` ontvangen, dedupliceren en ACK'en;
- alle archiefwoorden tonen zonder de oude 24-limiet;
- dynamische rustmodus;
- fly-in-scherf, audio en mute;

### Fase 6: twee Pi's en expo-integratie — nog open

- Pi A-camera en Pi B-vragendisplay op gekozen hardware;
- MacBook WebSocket-server en projectie;
- IP/hostnamen, TLS/auth en autostart;
- offline-/hersteltest en herstel na stroomonderbreking.

Een eventuele publieke souvenirsite is een latere fase.

## 16. Open TBD

- expo-host/bindadres en uiteindelijke relaypoort (mock: `127.0.0.1:4310`);
- TLS en authenticatie;
- vaste adresregeling;
- Pi-modellen, OS, camera, scherm en lokale serveerwijze;
- definitieve inhoud van de vragenpool;
- of vraagconfiguratie duurzaam moet worden opgeslagen;
- sessiestart, concurrency en gedrag bij bezoekerswissel;
- fijnafstelling links/rechts-drempel en dead-zone; multi-person gedrag;
- prompt-fijnafstelling en privacytekst voor de Claude-aanroep;
- backup, retentie, export en restore voor het SQLite-archief;
- performance en leesbaarheid van de volledige woordenvisual bij grote aantallen;
- AI-/archief-/visual-time-outs en antwoordfeedback;
- deduplicatie-retentie en crashherstel;
- rustmodus-idle-timer en transitie;
- animatieduur, geluid, audiobron en mute;
- bezoekersfeedback bij fout;
- operator/monitor dashboard;
- autostartmechanisme op beide Pi's en MacBook;
- publieke souvenirsite en timing daarvan;
- eventuele thema- en kleurkeuze, buiten huidige scope;
