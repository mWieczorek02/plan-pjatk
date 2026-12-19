# Plan PJATK

Prosta aplikacja PWA, która pokazuje Twój plan zajęć z [Gakko](https://gakko.pjwstk.edu.pl/attendance/my-student-schedule) jako kalendarz w stylu iOS, z automatycznym trybem ciemnym.

- Czysty HTML/CSS/JS, bez builda i zależności.
- Działa offline (service worker), da się „dodać do ekranu początkowego” na iPhonie i Androidzie.
- Dane zostają tylko w przeglądarce (`localStorage`).

## Skąd aplikacja bierze plan

Gakko wymaga zalogowania przez uczelniany ADFS i nie pozwala innym stronom pobierać danych (brak CORS), dlatego plan pobiera mały, bezstanowy serwer na Cloudflare Workers (`worker/`).

1. W aplikacji podajesz login i hasło do Gakko (np. `s12345`).
2. Aplikacja wysyła je (HTTPS, `POST`) do Workera.
3. Worker loguje się przez ADFS do Gakko, pobiera plan tydzień po tygodniu z `apiv2/api/student-schedule/week` (z nazwą grupy) i zwraca go jako `.ics`. Niczego nie zapisuje.
4. Telefon trzyma dane logowania w `localStorage` i odświeża plan przy każdym otwarciu (najczęściej co 30 minut).

Alternatywnie można wczytać plik `.ics` wyeksportowany z Gakko (Mój plan zajęć → eksport iCal).

### Bezpieczeństwo

- Hasło przechodzi przez Workera, więc korzystający z aplikacji muszą ufać jego właścicielowi.
- Hasło jest zapisane w przeglądarce na telefonie. „Wyloguj” usuwa je razem z planem.
- Worker przyjmuje zapytania tylko z adresów z `ALLOWED_ORIGINS` (domyślnie GitHub Pages tego repo i `localhost:8000`).

## Wdrożenie Workera

```sh
cd worker
npx wrangler login
npx wrangler deploy
```

Adres Workera wpisz w stałej `API_URL` w `app.js`.

## Uruchomienie lokalne

```sh
python3 -m http.server 8000
# http://localhost:8000
```

## Widżet na ekran początkowy iPhone’a

iOS nie pozwala aplikacjom PWA dodawać widżetów, dlatego widżet działa przez darmową aplikację [Scriptable](https://apps.apple.com/app/scriptable/id1405459188).

1. Zainstaluj Scriptable z App Store.
2. W Scriptable stwórz nowy skrypt (+), nazwij go `Plan PJATK` i wklej zawartość [`widget/plan-pjatk.js`](widget/plan-pjatk.js).
3. Uruchom skrypt raz w aplikacji i podaj login i hasło. Zapisują się w pęku kluczy iPhone’a.
4. Na ekranie początkowym przytrzymaj palec → Edytuj → Dodaj widżet → Scriptable → wybierz rozmiar → stuknij widżet → Script: `Plan PJATK`.

Widżet pokazuje najbliższe zajęcia (mały), dwie następne (średni) lub sześć (duży), a także działa na ekranie blokady. Odświeża się co około 30 minut i tuż po rozpoczęciu zajęć. Stuknięcie otwiera aplikację.
