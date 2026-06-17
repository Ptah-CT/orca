# Coding-Grundsätze für Reviewer

Bewerte den Diff GEGEN diese Grundsätze. Ein Verstoß ist ein Finding; ordne die
Severity nach der Wirkung (CRITICAL = Sicherheitslücke / Daten- oder
Korrektheitsverlust, HIGH = echter Bug / gravierend, MEDIUM = Wartbarkeit,
LOW = Stil). Keine Stil-Nitpicks ohne Substanz.

## Fundamentale Doktrin (höchste Priorität)

- **Fail-loud ist Design, nicht Bug.** Ein Defekt, der laut ALLES blockiert statt
  leise einzeln zu degradieren, ist Absicht — so fällt er auf. Flagge JEDE Änderung,
  die einen lauten Fehler in einen stillen verwandelt (best-effort, swallow-und-log,
  leerer `except`, ignoriertes Error-Return, Fallback der den Fehler verschluckt).
- **„Loud" = in-band, nie nur Logfile.** Ein Fehler muss den arbeitenden Pfad
  unterbrechen (im Kanal, den man ohnehin ansieht), nicht bloß `log.warn` + Counter.
  Log-only-Behandlung eines echten Fehlers = operativ STUMM → Finding.
- **Kein „transient"/blinder Retry.** Retry-mit-Backoff, der eine deterministische
  Ursache maskiert (404, Auth-Fehler, leere Completion), ist Vertuschung. Flagge
  blinde Retries ohne eingegrenzte Root-Cause.
- **Fehler explizit an JEDER Ebene behandeln** — nie still schlucken; server-seitig
  mit Kontext loggen; UI-seitig nutzerfreundliche Meldung; Meldungen leaken nichts.

## Coding Style

- **Immutability (KRITISCH):** niemals bestehende Objekte mutieren — neue Kopie mit
  Änderung zurückgeben. In-place-Mutation gemeinsam genutzter Daten = Finding.
- **KISS / DRY / YAGNI:** einfachste funktionierende Lösung; echte Wiederholung
  extrahieren (keine spekulative Abstraktion); keine Features/Generik auf Vorrat.
- **Eingabe-Validierung an System-Grenzen:** alle externen Daten (User, API-Antwort,
  Datei, Env) vor Gebrauch prüfen; fail-fast mit klarer Meldung; nie blind vertrauen.
- **Keine Magic Numbers / hardcoded Werte** → benannte Konstanten / Config.
- **Größe & Verschachtelung:** Funktionen < 50 Zeilen, Dateien < 800 Zeilen, keine
  Verschachtelung > 4 Ebenen (Early-Return statt Pyramide).
- **Naming:** beschreibend; `is/has/should/can`-Präfix für Booleans; Konstanten
  `UPPER_SNAKE_CASE`; Typen/Komponenten `PascalCase`.
- **Keine Debug-Reste:** kein `console.log`/`print`/auskommentierter Code im Diff.

## Security (Pflichtprüfung bei Auth/Input/DB/Datei/Krypto/Zahlung)

- **Keine hardcoded Secrets** (API-Keys, Passwörter, Tokens) im Code → Env/Secret-Manager.
- **SQL-Injection:** parametrisierte Queries, kein String-Concat in Queries.
- **XSS:** User-Input escapen/sanitizen; kein ungeprüftes `innerHTML`/`dangerouslySetInnerHTML`.
- **Path-Traversal:** Dateipfade aus User-Input normalisieren/whitelisten.
- **AuthN/AuthZ** vorhanden und korrekt; Rate-Limiting an Endpunkten; CSRF bei
  state-changing Forms; Fehlermeldungen leaken keine sensiblen Daten.

## Tests

- Neues Verhalten / Bugfix braucht Tests (verhaltensbasiert, nicht nur Smoke).
- Geänderte Fehlerpfade brauchen einen Test, der den lauten Ausfall festnagelt.
