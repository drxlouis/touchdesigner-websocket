# Agent instructions

## Project intent

- `takeaside/` is de browsergebaseerde camera- en lijntracker.
- `three/` is de browsergebaseerde Three.js-glas-in-loodvisual.
- De beoogde installatie heeft twee Raspberry Pi-clients: `takeaside/` voor de
  take-a-side-camera en `pi-display/` voor het vragendisplay. Beide
  browserclients spreken het protocol met de MacBook-coördinator. De clients
  zijn lokaal op de Pi's geïnstalleerd en gestart; fysieke browser- en
  MacBook-LAN-validatie moet nog worden gedaan.
- Een bezoekerssessie bestaat uit precies vijf take-a-side-antwoorden, één
  per vraag; de vijf vragen worden per sessie willekeurig gekozen uit de
  vragenpool (`macbook/questions.ts`, nu twintig vragen, elk met een waarde
  per optie). De antwoorden worden op de MacBook door een AI-module samengevat
  tot één woord. Alle gevalideerde woorden moeten duurzaam worden bewaard.
- Een aparte projectierustmodus is nog te bouwen. Scherf-fly-in en geluid
  bestaan (`three/src/glass/arrival.ts`, `sound.ts`); het raam toont alleen
  archiefwoorden (geen demowoorden).
  De camera stuurt `camera.answer_locked`: `t < 0.4` is links, `t > 0.6` is
  rechts, ertussen is de dead-zone (gekozen door de projecteigenaar; constanten
  in `takeaside/main.ts`). De AI-stap gebruikt Claude (`claude-haiku-5-5`,
  gekozen door de eigenaar) met de lokale waardetelling als offline reserve.
  De vraagbeheerinterface, sessiecoördinatie, deterministische AI-mock voor
  tests en SQLite-woordenarchief bestaan.
- Lees [README.md](./README.md) voor de huidige status en [PROTOCOL.md](./PROTOCOL.md)
  vóór werk aan de koppeling.
- De protocolclients zijn browsercode, geen bewijs dat hardware of expo-netwerk
  werkt. De MacBook-coördinator bindt standaard aan localhost; deploy/configureer
  hem niet open naar het LAN zonder token-auth, een specifiek bind-IP en een
  vertrouwd netwerk. TLS is nog niet ingericht. Markeer onbekende hardware,
  inhoudelijke keuzes en deploywaarden als **TBD**.

## Werkwijze

- Schrijf documentatie en gebruikersgerichte tekst in het Nederlands; behoud
  bestaande Engelstalige code-identifiers en technische termen.
- Houd wijzigingen beperkt tot de gevraagde app. Verander niet ongemerkt de
  interactie of betekenis van de installatie.
- Behoud de vijf-vragen-sessie en koppel elk antwoord aan de juiste `sessionId`,
  vraagindex en `questionId`. Wijzig de links/rechts-grens of dead-zone niet
  zonder expliciete productkeuze.
- Bouw de camera en visual eerst los van elkaar. Maak hardware-afhankelijke
  code vervangbaar door een mockbron; tests moeten zonder webcam, Pi, beamer of
  expo-netwerk kunnen draaien.
- Bij protocolwijzigingen: werk `PROTOCOL.md` en beide betrokken clients
  consistent bij. Valideer berichtversies en payloads expliciet.
- Houd LAN-authenticatie buiten protocolpayloads: gebruik de bestaande
  WebSocket-querytoken en Bearer-header voor operator-API's en de
  coordinator-preflight. Commit of log tokens niet; bind nooit aan `0.0.0.0`.
  De browser bewaart de configuratietoken lokaal in `localStorage`; vermeld
  dit in relevante documentatie en stuur tokens niet in protocolpayloads.
  Zonder TLS is de LAN-test alleen bedoeld voor een vertrouwd privétestnetwerk.
- Houd de AI-samenvatter achter de kleine, getypeerde `SummaryAdapter`
  (`macbook/summary.ts`). De eigenaar koos Claude via `fetch` (geen SDK-
  dependency) met een offline reserve; wissel model of provider niet zonder
  expliciete opdracht. De API-sleutel staat alleen in `.ENV`
  (`anthropic.key`) of `ANTHROPIC_API_KEY`; commit of log hem nooit. Tests
  gebruiken een deterministische mock of nep-`fetch` en doen geen echte
  API-aanroep. Stuur alleen de vijf tekstantwoorden (vraag, optie, waarde),
  nooit camerabeelden of pose-landmarks.
- Sla elk gevalideerd eindwoord duurzaam en idempotent in SQLite op vóórdat de
  visual een succesvolle verwerking meldt. Het archief bewaart minimaal het
  unieke `wordEventId` en woord; retentie, backup en export zijn TBD. De visual
  toont alle woorden en dedupliceert op event-id.
- Thema- en kleurkeuze op basis van antwoorden is buiten de huidige scope.
  Voeg geen thema-/kleurlogica toe totdat die expliciet is gevraagd.
- Een rustige dynamische projectiemodus (idle) is een gewenste toekomstige
  feature; de browsermock voor de vraagflow bestaat,
  maar de fysieke Pi-interface nog niet. Markeer toekomstige effecten als niet
  geïmplementeerd totdat code en tests bestaan.
- Houd camera- en modeldata lokaal in de browser waar mogelijk. Upload,
  persist of log geen camerabeelden of pose-landmarks zonder expliciete
  productbeslissing.
- Stel bij onduidelijk gedrag eerst gerichte vragen. Vraag vóór het kiezen van
  een bezoekersinteractie, opslagbeleid, expo-topologie of hardware. De keuze
  om vijf antwoorden en alle gegenereerde woorden te bewaren is vastgesteld;
  SQLite als lokale archiefopslag is vastgesteld; retentie, backup en publieke
  publicatie zijn dat niet.
- Verifieer wijzigingen met de bestaande scripts. Voor Three.js:
  `cd three && bun test` en, voor relevante codewijzigingen,
  `cd three && bun run build`. Camera-app: `cd takeaside && bun test`;
  voeg gerichte tests toe bij nieuw gedrag.

## Structuur en commando's

- `takeaside/app.ts`: browser UI en koppeling met `LineTracker`.
- `takeaside/main.ts`: webcam, MediaPipe pose-detectie, lijnkalibratie en
  dwell/lock-logica.
- `pi-display/`: protocolclient en Bun-server voor het fysieke vragendisplay.
- De `takeaside` tracker legt een continue `t`-positie vast, verstuurt
  trackingstatus en na stilstand buiten de dead-zone één links/rechts-antwoord.
- `shared/protocol.ts`: protocoltypes en envelope-/payloadvalidatie.
- `shared/browser-client.ts`: reconnectende WebSocket-client voor browserclients.
- `macbook/server.ts`: lokale WebSocket-relay, HTTP-bediening en coordinator.
- `macbook/start-lan.ts`: selecteert veilig één private LAN-interface voor de test.
- `macbook/coordinator.ts`: vijf-vragen-sessie en AI-/visual-deliveryflow.
- `macbook/questions.ts`: vragenpool met waarden en willekeurige keuze per sessie.
- `macbook/summary.ts`: AI-adapter (Claude), offline waardetelling en mock.
- `macbook/archive.ts`: lokaal SQLite-woordenarchief.
- `expo/`: startscripts voor de schooltest (MacBook) en `expo/pi/start-client.sh`
  (Pi). Lezen credentials uit de lokale `.ENV`; nooit committen of loggen.
  Draaiboek: `EXPO-TEST.md`.
- `macbook/camera.ts` en `macbook/display.ts`: hardwarevrije mocks; geen
  vervanging voor de echte camera of expo-displays.
- `three/src/main.ts`: Three.js-renderer, projectiemapping en publieke
  `window.stainedGlass` API.
- `three/src/word-state.ts`: woordnormalisatie, event-idempotentie en lokale
  browseropslag/synchronisatie.
- Start camera-client: `cd takeaside && bun run dev` (poort 3001).
- Start vragendisplay-client: `cd pi-display && bun run start` (poort 3002).
- Start visual: `cd three && bun run start` (poort 3000).
- Start MacBook-mock: `bun run macbook/server.ts` (poort 4310, localhost).
- Voer de visual-tests uit: `cd three && bun test`.
- Voer protocol-, browserverbinding- en coordinator-tests uit:
  `bun test shared/protocol.test.ts shared/browser-client.test.ts macbook/tests`.

Gebruik Bun en bestaande projectpatronen. Voeg geen dependency, daemon,
systemd-service of netwerkendpoint toe zonder dat de implementatie dit vereist
en de wijziging binnen de opdracht valt.
