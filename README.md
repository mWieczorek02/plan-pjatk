# Plan PJATK

Prosta aplikacja PWA, która pokazuje Twój plan zajęć z [planzajec.pjwstk.edu.pl/TwojPlan.aspx](https://planzajec.pjwstk.edu.pl/TwojPlan.aspx) jako kalendarz w stylu iOS, z automatycznym trybem ciemnym.

- Czysty HTML/CSS/JS, bez builda i zależności.
- Działa offline (service worker), da się „dodać do ekranu początkowego” na iPhonie i Androidzie.
- Dane zostają tylko w przeglądarce (`localStorage`).

## Skąd aplikacja bierze plan

Strona PJATK wymaga zalogowania i nie pozwala innym stronom pobierać danych (brak CORS), więc są dwa sposoby:

### 1. Import pliku .ics (domyślny, bez podawania hasła nikomu)

1. Otwórz [Twój plan](https://planzajec.pjwstk.edu.pl/TwojPlan.aspx) i zaloguj się.
2. Na dole strony wybierz zakres (np. „Aktualny semestr”) i kliknij **Eksportuj do iCalendar**.
3. W aplikacji kliknij **Wybierz plik .ics** (albo Ustawienia → Wczytaj plik .ics).

Kolejne importy podmieniają zajęcia w zakresie dat nowego pliku.

### 2. Automatyczna synchronizacja przez własny Cloudflare Worker (opcjonalnie)

Worker (`worker/worker.js`) loguje się do planu zajęć Twoimi danymi i zwraca plik `.ics`. Login i hasło są zapisane **tylko jako sekrety w Twoim koncie Cloudflare** – aplikacja na telefonie zna jedynie adres Workera i losowy klucz dostępu.

1. Załóż darmowe konto na [dash.cloudflare.com](https://dash.cloudflare.com).
2. **Workers & Pages → Create → Create Worker** → nazwij go np. `plan-pjatk` → **Deploy**.
3. **Edit code**, wklej zawartość `worker/worker.js`, **Deploy**.
4. **Settings → Variables and Secrets → Add** (typ *Secret*):
   - `PJATK_LOGIN` – login do planu zajęć,
   - `PJATK_PASSWORD` – hasło,
   - `ACCESS_TOKEN` – długi losowy ciąg (np. z menedżera haseł).
   - opcjonalnie zmienna `ALLOWED_ORIGIN` = adres aplikacji (np. `https://mwieczorek02.github.io`).
5. W aplikacji: Ustawienia → Automatyczna synchronizacja → wpisz adres Workera (`https://plan-pjatk.<konto>.workers.dev`) i klucz → **Synchronizuj teraz**.

Aplikacja synchronizuje się sama przy otwarciu, jeśli od ostatniej synchronizacji minęło 6 godzin.

**Uwaga o bezpieczeństwie:** hasło PJATK leży w sekretach Workera i jest wysyłane tylko do `planzajec.pjwstk.edu.pl`. Kto zna adres Workera *i* klucz, może pobrać Twój plan (ale nie hasło). Klucz możesz w każdej chwili zmienić w Cloudflare.

## Uruchomienie lokalne

```sh
python3 -m http.server 8000
# http://localhost:8000
```
