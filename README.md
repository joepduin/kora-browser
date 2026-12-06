# Kora — AI Browser-Agent Desktop App (Windows)

Zelf-gehoste Windows desktop-app in ChatGPT / Claude / Grok stijl met een ingebouwde multi-tab Chromium browser, zichtbare live cursor, token-zuinige survey-automatisering, zelf-lerend persona-geheugen (`info.md`) en een versleutelde Password Vault.

## Belangrijkste functies
- **100% Lokaal & Eigen API Key**: Gebruik elke OpenAI-compatible API (OpenAI, OpenRouter, xAI/Grok, DeepSeek, Groq, Ollama, LM Studio of Custom).
- **Meerdere Agents & Chats**: Elke agent heeft een eigen Profiel, een eigen `info.md`-dossier en een geïsoleerde browser-sessie (`persist:agent-<id>`) met eigen cookies en tabbladen. Meerdere agents draaien parallel op de achtergrond. Daarnaast is er een losse **Algemene Chat** (zonder browser).
- **Token-zuinig & Snel voor Surveys**:
  - Compacte DOM-distillatie met automatische groepering van Likert/matrix-tabellen.
  - `batch_actions` vult meerdere vragen (radio, checkbox, select, slider, drag-and-drop, tekst) + Volgende in één API-call.
  - Diff-gebaseerde observatie op dezelfde URL + opschonen van oude DOM-snapshots (rolling context compression).
  - Optionele **Dual-Model modus** (snel/goedkoop worker-model voor standaard stappen + sterk/vision-model alleen bij screenshots of vastlopers).
- **Zelf-lerend `info.md` Geheugen**: Ontbreekt een gegeven tijdens een survey, dan verzint de agent een consistent feit passend bij zijn profiel en slaat blijvende feiten direct op in `info.md` met een kaart in de chat (**Bewerken** / **Ongedaan maken**).
- **Live Cursor & Overnemen**: Zichtbare muisbeweging, klik-rimpel, sleeppad en typen (`Snel` of `Natuurlijk`), plus een directe **Pauze / Overnemen** knop. CAPTCHA's, 2FA en betalingen pauzeren automatisch.
- **Zero-Leak Password Vault**: Versleuteld via Windows DPAPI (met optioneel hoofdwachtwoord). Wachtwoorden worden nooit naar de AI-API gestuurd, maar uitsluitend lokaal via CDP ingevuld.
- **Automatisch Updaten vanuit Private GitHub (met behoud van alle data)**:
  - Elke push/commit op `main` bouwt via GitHub Actions automatisch een nieuwe Windows installer (`Kora-<versie>-win-x64-nsis.exe`) + `update-manifest.json`.
  - Alle chats, agents, `info.md`, browser-cookies, API keys en Password Vault staan in `%APPDATA%\Kora` (gescheiden van de programmamap) en worden voor elke update automatisch geback-upt naar `%APPDATA%\Kora\backups`.
  - Open **Updates (GitHub)** in de zijbalk en vul eenmalig een GitHub Fine-grained PAT (*Contents: Read-only* op deze private repo) in om direct vanuit de app te updaten.

## Ontwikkelen & Windows `.exe` bouwen

Op Windows 10/11 (Node.js 22+):

```bash
npm install --foreground-scripts
npm run build
npm run dist:win
```

Het resultaat verschijnt in `release/`:
- `Kora-<versie>-win-x64-nsis.exe` (Windows installer — aanbevolen voor updates met behoud van data)
- `Kora-<versie>-win-x64-portable.exe` (standalone draagbare `.exe`)

### Scripts
- `npm run dev` — Start Vite + Electron ontwikkelmodus
- `npm run typecheck` — TypeScript controle
- `npm test` — Unit- & integratietests (Vitest)
- `npm run test:e2e` — Headless Electron end-to-end test
