/**
 * Cloudflare Worker: loguje się do planzajec.pjwstk.edu.pl Twoimi danymi
 * (trzymanymi jako sekrety Workera) i zwraca Twój plan jako plik iCalendar.
 *
 * Sekrety (Settings → Variables and Secrets → typ "Secret"):
 *   PJATK_LOGIN     – login do planu zajęć (np. s12345)
 *   PJATK_PASSWORD  – hasło
 *   ACCESS_TOKEN    – dowolny długi losowy ciąg; ten sam wpisujesz w aplikacji jako "Klucz"
 * Opcjonalna zmienna:
 *   ALLOWED_ORIGIN  – adres aplikacji, np. https://twojlogin.github.io (domyślnie *)
 *
 * Opcjonalne parametry zapytania: ?from=2026-10-01&to=2027-02-28
 */
const BASE = 'https://planzajec.pjwstk.edu.pl';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const P = 'ctl00$ContentPlaceHolder1$';

export default {
  async fetch(request, env) {
    const cors = {
      'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*',
      'Access-Control-Allow-Headers': 'Authorization',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Vary': 'Origin',
    };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'GET') return new Response('Method not allowed', { status: 405, headers: cors });

    const auth = request.headers.get('Authorization') || '';
    const given = auth.replace(/^Bearer\s+/i, '');
    if (!env.ACCESS_TOKEN || !safeEqual(given, env.ACCESS_TOKEN)) {
      return new Response('Unauthorized', { status: 401, headers: cors });
    }
    if (!env.PJATK_LOGIN || !env.PJATK_PASSWORD) {
      return new Response('Brak sekretów PJATK_LOGIN / PJATK_PASSWORD', { status: 500, headers: cors });
    }

    const url = new URL(request.url);
    const today = new Date();
    const from = parseDay(url.searchParams.get('from')) || addDays(today, -14);
    const to = parseDay(url.searchParams.get('to')) || addDays(today, 180);

    try {
      const ics = await fetchSchedule(env.PJATK_LOGIN, env.PJATK_PASSWORD, from, to);
      return new Response(ics, {
        headers: { ...cors, 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    } catch (err) {
      return new Response(`Błąd pobierania planu: ${err.message}`, { status: 502, headers: cors });
    }
  },
};

async function fetchSchedule(login, password, from, to) {
  const jar = new Map();
  const req = async (path, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('User-Agent', UA);
    if (jar.size) headers.set('Cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
    const res = await fetch(path.startsWith('http') ? path : BASE + path, { ...init, headers, redirect: 'manual' });
    for (const c of res.headers.getSetCookie?.() || []) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    }
    return res;
  };
  const form = body => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  });

  // 1. Logowanie
  const loginPage = await (await req('/Logowanie.aspx')).text();
  const loginRes = await req('/Logowanie.aspx', form({
    ...aspTokens(loginPage),
    [`${P}Login1$UserName`]: login,
    [`${P}Login1$Password`]: password,
    [`${P}Login1$LoginButton`]: 'Zaloguj',
  }));
  if (loginRes.status !== 302) throw new Error('logowanie nieudane (sprawdź login i hasło)');
  await loginRes.arrayBuffer();

  // 2. Strona planu → świeże tokeny ViewState
  const planRes = await req('/TwojPlan.aspx');
  const planPage = await planRes.text();
  if (/Logowanie\.aspx/i.test(planRes.headers.get('location') || '')) throw new Error('sesja wygasła');

  // 3. Eksport do iCalendar dla zakresu dat
  const pick = 'DedykowanyPlanStudenta$';
  const idp = 'ctl00_ContentPlaceHolder1_DedykowanyPlanStudenta_';
  let res = await req('/TwojPlan.aspx', form({
    ...aspTokens(planPage),
    [`${P}${pick}DateRangeFromRadDatePicker$dateInput`]: plDate(from),
    [`${idp}DateRangeFromRadDatePicker_dateInput_ClientState`]: clientState(from),
    [`${P}${pick}DateRangeToRadDatePicker$dateInput`]: plDate(to),
    [`${idp}DateRangeToRadDatePicker_dateInput_ClientState`]: clientState(to),
    [`${P}${pick}CalendarICalExportButton`]: 'Eksportuj do iCalendar',
  }));
  // Serwer może odpowiedzieć plikiem albo przekierowaniem (np. na TwojICal.aspx)
  for (let i = 0; i < 3 && res.status >= 300 && res.status < 400; i++) {
    const loc = res.headers.get('location');
    await res.arrayBuffer();
    res = await req(new URL(loc, BASE + '/').toString());
  }
  const text = await res.text();
  if (!text.includes('BEGIN:VCALENDAR')) throw new Error(`nie otrzymano pliku iCalendar (HTTP ${res.status})`);
  return text;
}

function aspTokens(html) {
  const get = name => {
    const m = new RegExp(`id="${name}"[^>]*value="([^"]*)"`).exec(html) || new RegExp(`name="${name}"[^>]*value="([^"]*)"`).exec(html);
    return m ? decodeEntities(m[1]) : undefined;
  };
  const t = { __VIEWSTATE: get('__VIEWSTATE'), __EVENTVALIDATION: get('__EVENTVALIDATION'), __VIEWSTATEGENERATOR: get('__VIEWSTATEGENERATOR') };
  if (!t.__VIEWSTATE) throw new Error('brak __VIEWSTATE na stronie');
  return Object.fromEntries(Object.entries(t).filter(([, v]) => v !== undefined));
}
const decodeEntities = s => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const pad = n => String(n).padStart(2, '0');
const plDate = d => `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`;
const clientState = d => {
  const v = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}-00-00-00`;
  return JSON.stringify({ enabled: true, emptyMessage: '', validationText: v, valueAsString: v, minDateStr: '1980-01-01-00-00-00', maxDateStr: '2099-12-31-00-00-00', lastSetTextBoxValue: plDate(d) });
};
const addDays = (d, n) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + n));
const parseDay = s => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00Z`) : null);
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
