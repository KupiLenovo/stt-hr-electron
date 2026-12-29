const { app, BrowserWindow, Menu, shell, dialog, Notification, ipcMain, net, session, screen, clipboard, powerMonitor } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { normalizujAdresu, STARI_SERVER } = require('./lib/server-adresa');
const ulazFirme = require('./lib/ulaz-firme');
const pauzaFirme = require('./lib/pauza-firme');
const LOKALNI_EKRANI = pathToFileURL(__dirname + path.sep).href;   // file:///…/aiERP/resources/app.asar/ (folder = build.productName)

// R73 (odluka Eldina 06.11.2026): prikazani naziv proizvoda je „Vault aiERP" — naslov prozora, dijalozi, notifikacije.
// build.productName („aiERP"), build.appId i `name` („stt-hr") OSTAJU: od njih zavise instalacioni folder, ime exe-a,
// ključ za ažuriranje i userData (%APPDATA%\stt-hr) — promjena bi „izgubila" profil i zapamćenu firmu.
const NAZIV_PROIZVODA = 'Vault aiERP';
app.setAboutPanelOptions({ applicationName: NAZIV_PROIZVODA, copyright: '(c) 2026 STT d.o.o.' });

let mainWindow;

// Razvoj/test: odvojen profil (npr. „prvo pokretanje" bez diranja pravog). Mora prije svega ostalog.
if (process.env.AIERP_USER_DATA) app.setPath('userData', process.env.AIERP_USER_DATA);
// PLT-22: dimni test spakovane aplikacije (`--smoke`, lib/dimni-test.js) — UVIJEK na novom privremenom profilu i bez servera firme:
// pravi profil kase (zapamćena firma, offline red, pos-kes.db) se ne smije ni otvoriti. scripts/dimni-test.js daje folder i briše ga
// poslije izlaza (Chromium u profil piše i dok se gasi); bez njega ide novi folder u sistemski temp.
const DIMNI_TEST = process.argv.includes('--smoke');
const DIMNI_PROFIL = DIMNI_TEST ? (process.env.AIERP_DIMNI_PROFIL || fs.mkdtempSync(path.join(require('os').tmpdir(), 'vault-aierp-dimni-'))) : null;
if (DIMNI_TEST) { app.setPath('userData', DIMNI_PROFIL); delete process.env.STT_SERVER_URL; }

// 4.8.0-beta.5: program radi JEDNOM po profilu. Dupli klik na ikonu je otvarao drugi program nad istom bazom kase: on bi pri pokretanju
// račun koji prvi upravo štampa proglasio prekinutim (zatecenoPriStartu), a red bi slala oba. Drugo pokretanje samo pokaže otvoren prozor.
const PRVI_PROGRAM = DIMNI_TEST || app.requestSingleInstanceLock();
if (!PRVI_PROGRAM) app.exit(0);
app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
});

// Dnevnik rada na ovom računaru (meni Aplikacija → Otvori dnevnik rada) — bez PIN-a, kupaca i stavki
const { napraviDnevnik } = require('./lib/dnevnik');
const dnevnik = napraviDnevnik({ dir: () => app.getPath('userData') });
const poruka = (e) => (e && e.message) || String(e);

// ==========================================
// SERVER FIRME (v4.2.0)
// ==========================================
// Do 4.1.3 adresa je bila zakucana na http://46.101.96.28:3737 — server jedne firme, NESIFROVANO, pa je
// takav exe mogla koristiti samo ta firma. Sad je adresa postavka ovog racunara (userData/aierp-server.json):
//   - nova instalacija pri prvom pokretanju pita ŠIFRU firme (povezivanje.html): ulaz portala (zadano https://aierp.ba,
//     AIERP_PORTAL_URL ili `portal` u konfiguraciji) daje adresu instance i naziv firme (R68, PLT-45: lib/ulaz-firme.js);
//     firma na vlastitom serveru i dalje može upisati punu adresu;
//   - stara instalacija (4.1.x, bez konfiguracije) od 4.6.0 NE prelazi tiho ni na jedan server: dobija ekran „Šifra firme" kao nova
//     (odluka Eldina 05.11.2026 (10) — proizvod ne pretpostavlja nijednu firmu); zapis pamti samo trag prelaza (prelaz_sa);
//   - STT_SERVER_URL (env) i dalje nadjacava sve — samo za razvoj.
const KONFIG = () => path.join(app.getPath('userData'), 'aierp-server.json');
// Trag stare verzije se hvata PRIJE nego sto Chromium otvori profil: 4.0–4.1.x su uvijek ucitavale web app,
// a web app cita localStorage → folder „Local Storage" postoji samo ako je aplikacija vec radila ovdje.
// Od 4.6.0 trag služi samo da ekran povezivanja kaže zašto opet pita (aplikacija je ažurirana) — localStorage starog origina se ne
// prenosi: prijava i kod starog servera ne smiju završiti na originu firme koju korisnik tek izabere.
const STARA_INSTALACIJA = !fs.existsSync(KONFIG()) && fs.existsSync(path.join(app.getPath('userData'), 'Local Storage'));

function konfiguracija() {
    try { const k = JSON.parse(fs.readFileSync(KONFIG(), 'utf8')); return k && typeof k === 'object' ? k : {}; }
    catch { return {}; }
}
function snimljenaAdresa() {
    return normalizujAdresu(konfiguracija().url).url || null;
}
// R68 (PLT-45): `portal` (ručno upisan u konfiguraciju, npr. probni portal) preživljava svako snimanje i „Promijeni firmu"
function snimiAdresu(url, dodatno = {}) {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    // PLT-22: i kanal ažuriranja (beta) je postavka računara, ne firme — ostaje i kad se firma promijeni
    // 4.8.0-beta.5: i „na uređaj štampaju i drugi računari" je osobina računara
    const { portal, kanal_azuriranja, dijeljen_uredjaj } = konfiguracija();
    fs.writeFileSync(KONFIG(), JSON.stringify({ url, snimljeno: new Date().toISOString(), verzija: app.getVersion(), ...(portal ? { portal } : {}),
        ...(kanal_azuriranja ? { kanal_azuriranja } : {}), ...(dijeljen_uredjaj ? { dijeljen_uredjaj } : {}), ...dodatno }, null, 2));
}
// Naziv firme iz ulaza (samo za prikaz) — važi samo dok je adresa ista (STT_SERVER_URL u razvoju ga ne prikazuje)
function nazivFirme() {
    const k = konfiguracija();
    return !process.env.STT_SERVER_URL && k.naziv && snimljenaAdresa() ? String(k.naziv) : null;
}
function trenutniServer() {
    const env = process.env.STT_SERVER_URL;
    return env ? env.replace(/\/+$/, '') : snimljenaAdresa();
}

// ==========================================
// PAUZIRANA FIRMA (F8, odluka Eldina 05.11.2026 (9)) — logika u lib/pauza-firme.js
// ==========================================
// Server pauziranoj firmi odbija svaki upis (423 firma_pauzirana), a čitanje radi. Desktop stanje pauze pamti u aierp-server.json
// (`pauza`), pa kasa i bez interneta ne prima NOVU prodaju (offline red, naplata bez računa sa servera, nova smjena); pregled radi,
// a već odštampani računi ostaju u redu na disku i idu serveru kad pauza prestane. Provjera: pri učitavanju servera, svakih 5 min i
// odmah poslije svakog 423 sa servera firme. Server je sudac — nepoznato (bez interneta) ne mijenja zapamćeno stanje.
function trenutnaPauza() {
    return pauzaFirme.iz(konfiguracija(), trenutniServer());
}
function zapamtiPauzu(p) {
    const { pauza: _staro, ...ostalo } = konfiguracija();
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(KONFIG(), JSON.stringify({ ...ostalo, ...(p ? { pauza: p } : {}) }, null, 2));
}
let zadnjaObavijestPauze = 0;
// Jasna poruka kasirki (sistemski dijalog — kasa sa servera i lokalna kasa ga vide isto). Prigušeno: najviše jednom u minuti.
function javiPauzu(vrsta = 'prodaja', { uvijek = false } = {}) {
    const p = trenutnaPauza();
    if (!p || !mainWindow || (!uvijek && !pauzaFirme.trebaObavijest(zadnjaObavijestPauze))) return;
    zadnjaObavijestPauze = Date.now();
    dialog.showMessageBox(mainWindow, { type: 'warning', title: pauzaFirme.PORUKE.naslov, message: pauzaFirme.PORUKE.naslov,
        detail: pauzaFirme.poruka(p, vrsta), buttons: ['U redu'] }).catch(() => {});
}
// Baza firme je vraćena na nulu (reset prije puštanja u rad): brojevi faktura i povrata kreću ispočetka, pa stari redovi s ovog računara ne
// smiju odgovarati umjesto novih računa. Server u /api/ping javlja kad je baza nastala (baza_od); provjerava se samo kad se to promijeni.
// Zapisi nose vrijeme sata ovog računara, a baza_od sat servera: razlika se uzme iz zaglavlja odgovora (sat kase zna kasniti i sat vremena).
function provjeriBazuFirme(ping, satServera) {
    const nastala = Date.parse((ping && ping.ok === true && ping.baza_od) || '');
    if (!Number.isFinite(nastala) || !posKes.spreman() || konfiguracija().baza_od === ping.baza_od || !fiskalniMost.sveUpisano()) return 0;
    const razlika = Number.isFinite(satServera) ? Date.now() - satServera : 0;
    const n = posKes.skloniStaruBazu(nastala + razlika - 10 * 60000);   // satovi se ne poklapaju u minutu
    // tek poslije sklanjanja: ako se program ugasi između, sljedeća provjera to ponovi
    fs.writeFileSync(KONFIG(), JSON.stringify({ ...konfiguracija(), baza_od: ping.baza_od }, null, 2));
    if (n) dnevnik.upisi('Baza firme je nova — zapisi računa iz prethodne baze su sklonjeni', String(n));
    return n;
}
let bazaJavljena = -1;   // kad je server zadnji put javio čija je baza (performance.now())
let provjeraPauzeUToku = null;
function osvjeziPauzu() {
    const server = trenutniServer();
    if (!server) return Promise.resolve(null);
    if (provjeraPauzeUToku) return provjeraPauzeUToku;
    const k = konfiguracija();
    const sifra = !process.env.STT_SERVER_URL && k.sifra ? k.sifra : null;
    provjeraPauzeUToku = pauzaFirme.provjeri({ server, sifra, portal: sifra ? ulazFirme.portalAdresa({ env: process.env, konfig: k }) : null,
        dohvati: async (url, init) => {
            const odg = await net.fetch(url, { ...init, signal: AbortSignal.timeout(10000) });
            const json = await odg.json().catch(() => null);
            if (url === server + '/api/ping' && trenutniServer() === server) { try { provjeriBazuFirme(json, Date.parse(odg.headers.get('date') || '')); if (json && json.baza_od && json.baza_od === konfiguracija().baza_od) bazaJavljena = performance.now(); } catch (e) { dnevnik.upisi('Provjera baze firme nije uspjela', poruka(e)); } }
            return { ok: odg.ok, status: odg.status, json };
        } }).then((n) => {
        const staro = trenutnaPauza();
        const novo = pauzaFirme.sljedece(staro, n, { server });
        if (n.pauzirana == null || trenutniServer() !== server) return staro;   // niko ne zna ili je firma u međuvremenu promijenjena
        zapamtiPauzu(novo);
        if (novo && !staro) javiPauzu('prodaja', { uvijek: true });
        if (!novo && staro && Notification.isSupported()) new Notification({ title: NAZIV_PROIZVODA, body: pauzaFirme.PORUKE.nastavak }).show();
        return novo;
    }).catch(() => trenutnaPauza()).finally(() => { provjeraPauzeUToku = null; });
    return provjeraPauzeUToku;
}
let odgodaPauze = null;
function osvjeziPauzuUskoro(ms = 1500) {
    if (odgodaPauze) return;
    odgodaPauze = setTimeout(() => { odgodaPauze = null; osvjeziPauzu(); }, ms);
}

// Radnja koju stranica može zaustaviti jer ima nesačuvan unos (beforeunload) — pamti se da se poslije potvrde može ponoviti (ogradiProzor).
const radnjeProzora = new Map();   // webContents.id → () => …
function uzUnos(p, radi) {
    if (!p || p.isDestroyed()) return;
    radnjeProzora.set(p.webContents.id, radi);
    radi();
}
function otvoriPovezivanje() {
    uzUnos(mainWindow, () => { mainWindow.loadFile(path.join(__dirname, 'povezivanje.html')); });
}
function ucitajServer() {
    const url = trenutniServer();
    if (!mainWindow) return;
    if (url) uzUnos(mainWindow, () => { mainWindow.loadURL(url); }); else otvoriPovezivanje();
}

// IPC za izbor servera prima SAMO lokalne ekrane aplikacije (file://). Web app sa servera ne smije
// mijenjati adresu — stranica koja moze preusmjeriti app na drugi server moze preusmjeriti i prijavu.
const izLokalneStranice = (e) => { try { return new URL(e.senderFrame.url).protocol === 'file:'; } catch { return false; } };
ipcMain.handle('server:trenutni', (e) => {
    if (!izLokalneStranice(e)) return {};
    const k = konfiguracija();
    const url = trenutniServer();
    // 4.6.0: stara (4.1.x) instalacija bez izabrane firme — ekran kaže da je aplikacija ažurirana i da sad pita šifru firme
    return { url, naziv: nazivFirme(), sifra: nazivFirme() ? (k.sifra || null) : null, verzija: app.getVersion(), stara_verzija: !url && !!k.prelaz_sa && !k.zaboravljeno };
});
ipcMain.on('server:otvori-povezivanje', (e) => { if (izLokalneStranice(e)) otvoriPovezivanje(); });
ipcMain.handle('server:povezi', async (e, unos) => {
    if (!izLokalneStranice(e)) return { ok: false, poruka: 'Nije dozvoljeno.' };
    // R68 (PLT-45): jedna riječ = ŠIFRA FIRME → ulaz portala daje adresu instance (samo https://<subdomena>.<domen portala>) i naziv.
    // Zahtjev ide bez kolačića (credentials: 'omit'); s ulaza se pamti samo adresa i naziv — ulaz ne izdaje token.
    let n;
    let ping = null;
    let firma = {};
    let ulazPauzirana = false;
    if (ulazFirme.jeSifra(unos)) {
        const portal = ulazFirme.portalAdresa({ env: process.env, konfig: konfiguracija() });
        const u = await ulazFirme.poveziSifrom({ unos, portal, dohvati: async (url, init) => {
            const odg = await net.fetch(url, { ...init, signal: AbortSignal.timeout(10000) });
            return { ok: odg.ok, status: odg.status, json: await odg.json().catch(() => null) };
        } });
        if (!u.ok) return { ok: false, poruka: u.poruka };
        n = { url: u.url };
        firma = { naziv: u.naziv, sifra: u.sifra };
        ulazPauzirana = u.pauzirana === true;
    } else {
        n = normalizujAdresu(unos);
        if (n.greska) return { ok: false, poruka: n.poruka };
    }
    // /api/ping je javni odziv Vault aiERP servera — potvrda da na toj adresi stvarno radi Vault aiERP
    try {
        const r = await net.fetch(n.url + '/api/ping', { signal: AbortSignal.timeout(10000), cache: 'no-store' });
        const j = await r.json().catch(() => null);
        if (!r.ok || !j || j.ok !== true) return { ok: false, poruka: `Na toj adresi se javlja server, ali nije ${NAZIV_PROIZVODA}.` };
        ping = j;
    } catch {
        return { ok: false, poruka: 'Server na toj adresi se ne javlja. Provjeri adresu i internet.' };
    }
    // Računi i smjene koje dosadašnja firma još nema ne smiju otići drugoj (lib/promjena-firme.js)
    const dosadasnja = trenutniServer() || konfiguracija().prethodna_adresa || null;
    const pitanje = pitanjeZaPromjenu({ stara: dosadasnja, nova: n.url, naziv: nazivFirme(), ...cekaServer() });
    if (pitanje) {
        const o = await dialog.showMessageBox(mainWindow, pitanje).catch(() => ({ response: 0 }));
        if (o.response !== 1) return { ok: false, poruka: posKes.spreman() ? FIRMA_OSTAJE : 'Firma nije promijenjena.' };
    }
    // Fakture i povrati se na računaru vode po broju zapisa u bazi firme — broj 12 druge firme je drugi račun. Ista baza: server to javi
    // (baza_od), ili je potvrdio čovjek („ista firma, nova adresa").
    const zapamcena = konfiguracija().baza_od;
    let istaBaza = zapamcena && ping.baza_od ? zapamcena === ping.baza_od : !!pitanje;
    if (!istaBaza && !(zapamcena && ping.baza_od)) {
        const oBazi = pitanjeOBazi({ stara: dosadasnja, nova: n.url, naziv: nazivFirme(), zapisa: posKes.brojZapisa() });
        const o = oBazi ? await dialog.showMessageBox(mainWindow, oBazi).catch(() => ({ response: 0 })) : { response: 1 };
        if (o.response === 0) return { ok: false, poruka: 'Firma nije promijenjena.' };
        istaBaza = o.response === 2;
    }
    if (dosadasnja && dosadasnja !== n.url) {
        if (stampa.uToku()) return { ok: false, poruka: 'Fiskalni uređaj još radi na računu. Sačekaj da završi (ili odgovori na pitanje o računu), pa pokušaj ponovo.' };
        try { if (!istaBaza) { if (!fiskalniMost.sveUpisano()) throw new Error('rezultat zadnjeg računa još nije na disku'); posKes.zamijeniFirmu(dosadasnja, n.url); } } catch (e) {
            dnevnik.upisi('Promjena firme: zapisi računa nisu sklonjeni', poruka(e));
            return { ok: false, poruka: 'Firma nije promijenjena: zapisi računa dosadašnje firme se nisu mogli skloniti. Ponovo pokreni program pa pokušaj opet.' };
        }
        // prijava bez interneta na novoj firmi ne smije nuditi radnike dosadašnje
        offlineSesija = kasaOffline.ocistiSesiju(offlineSesija);
        try { kasaOffline.obrisiRadnike(); } catch (e) { dnevnik.upisi('Promjena firme: keš radnika nije obrisan', poruka(e)); }
        dnevnik.upisi('Promjena firme', `${dosadasnja} → ${n.url}`);
    }
    // F8: ulaz javlja pauziranu firmu (pauzirana: true) — kasa to zna od prvog trenutka; snimiAdresu briše pauzu prethodne firme
    snimiAdresu(n.url, { ...firma, ...(firma.sifra && ulazPauzirana ? { pauza: pauzaFirme.sljedece(null, { pauzirana: true, izvor: 'ulaz' }, { server: n.url }) } : {}) });
    // dodatni prozori dosadašnje firme imaju isti most (uređaj, baza kase) — ne ostaju otvoreni uz novu firmu
    if (dosadasnja && dosadasnja !== n.url) for (const p of BrowserWindow.getAllWindows()) if (p !== mainWindow) p.destroy();
    ugasiLokalnuKasu();   // server se upravo javio: ekran ide s njega, ne iz kopije na računaru
    if (mainWindow) mainWindow.loadURL(n.url);
    return { ok: true, url: n.url, naziv: firma.naziv || null };
});
// R68 (PLT-45): „Promijeni firmu" briše zapamćenu firmu (adresu i naziv). Zapis ostaje (bez adrese), da se računar poslije ne prepozna
// kao stara 4.1.x instalacija (STARA_INSTALACIJA gleda samo postoji li konfiguracija) — sljedeće pokretanje opet pita šifru.
ipcMain.handle('server:zaboravi', (e) => {
    if (!izLokalneStranice(e)) return { ok: false, poruka: 'Nije dozvoljeno.' };
    const dosadasnja = trenutniServer() || konfiguracija().prethodna_adresa || null;   // da povezivanje zna čiji su računi koji čekaju
    const { baza_od } = konfiguracija();
    snimiAdresu(null, { zaboravljeno: new Date().toISOString(), ...(dosadasnja ? { prethodna_adresa: dosadasnja } : {}), ...(baza_od ? { baza_od } : {}) });
    return { ok: true };
});

// ==========================================
// AUTO-UPDATER — PLT-39: ništa bez pristanka korisnika; PLT-22: beta kanal. Logika u lib/azuriranje.js.
// ==========================================
const azuriranjeLib = require('./lib/azuriranje');
let azuriranje = null;
function kanalAzuriranja() {
    return azuriranjeLib.kanalIz({ env: process.env, konfig: konfiguracija() });
}
function setupAutoUpdater() {
    // v4.0.0: repo je PUBLIC → auto-update ne treba token (rijesen stari hardkodirani
    // PAT iz v3.7.0 audita). Stari token revoke-ovati na github.com/settings/tokens.
    // Nacrt izdanja (build.yml) updater ne vidi — vidi tek izdanje objavljeno uz odobrenje (okruženje `izdanje`).
    autoUpdater.setFeedURL({
        provider: 'github',
        owner: 'KupiLenovo',
        repo: 'stt-hr-electron'
    });
    azuriranje = azuriranjeLib.napraviAzuriranje({
        autoUpdater, dialog,
        prozor: () => mainWindow,
        verzijaAplikacije: () => app.getVersion(),
        nazivProizvoda: NAZIV_PROIZVODA,
        kanal: kanalAzuriranja(),
        posalji: (kanal, podaci) => { if (mainWindow) mainWindow.webContents.send(kanal, podaci); },
        dev: process.argv.includes('--dev'),
        prijeInstalacije: async () => {
            instalacija = 'ceka_stampu';
            clearTimeout(rokInstalacije);            // rok ranijeg pokušaja ne smije pustiti štampu usred ovog
            stampa.zaustavi();
            pitanjeRacuna.zatvori();
            await stampa.kadZavrsi();
            await cekaj(POSLIJE_STAMPE_MS);
            instalacija = 'gasi';                    // instalater gasi program — nesačuvan unos ga više ne zadržava (pitanje je to već reklo)
            rokInstalacije = setTimeout(instalacijaPrekinuta, 60000);   // ako se program ipak nije ugasio, kasa mora raditi dalje
        },
        zabiljezi: (t) => { dnevnik.upisi('Ažuriranje nije uspjelo', t); if (instalacija === 'gasi') instalacijaPrekinuta(); },
    });
    // Auto-provjera 3s nakon pokretanja (tiha — daje app vremena da se ucita); nađena verzija → pitanje korisniku
    setTimeout(() => azuriranje.provjeri(), 3000);
    // Kasa se ne gasi danima: ponovo svakih 6 h, ali samo kad niko ne radi na računaru (lib/azuriranje.js povremeno)
    setInterval(() => { azuriranje.povremeno(powerMonitor.getSystemIdleTime()); }, 10 * 60 * 1000);
}

// PLT-22: beta kanal je postavka OVOG računara (aierp-server.json → kanal_azuriranja), uz potvrdu. Povratak na stabilni kanal ne
// vraća stariju verziju (allowDowngrade = false) — računar ostaje na beta verziji dok ne izađe novije objavljeno izdanje.
async function promijeniKanal(stavka) {
    const uBeta = !!stavka.checked;   // kvačica je već prebačena
    const r = await dialog.showMessageBox(mainWindow, {
        type: 'question',
        title: 'Kanal ažuriranja',
        message: uBeta ? 'Primati probne (beta) verzije na ovom računaru?' : 'Vratiti ovaj računar na stabilne verzije?',
        detail: uBeta
            ? 'Probne verzije stižu prije objavljenih i služe za provjeru prije svih kasa. Za kasu u svakodnevnom radu ostavi stabilne verzije.'
            : 'Računar ostaje na verziji koju sada ima i prelazi na prvo novije objavljeno izdanje.',
        buttons: ['Da', 'Odustani'],
        defaultId: 1,
        cancelId: 1,
    }).catch(() => ({ response: 1 }));
    if (r.response !== 0) { stavka.checked = !uBeta; return; }
    try {
        const { kanal_azuriranja: _staro, ...ostalo } = konfiguracija();
        fs.mkdirSync(app.getPath('userData'), { recursive: true });
        fs.writeFileSync(KONFIG(), JSON.stringify({ ...ostalo, ...(uBeta ? { kanal_azuriranja: azuriranjeLib.KANALI.BETA } : {}) }, null, 2));
    } catch { stavka.checked = !uBeta; return; }
    if (azuriranje) { azuriranje.promijeniKanal(kanalAzuriranja()); azuriranje.rucnaProvjera(); }
}

// Računar uz koji je uređaj spojen, a štampaju i drugi preko mreže (veleprodaja): „možda odštampan" račun tada potvrđuje voditelj brojem s
// trake, jer isti iznos na uređaju može biti račun drugog računara. Bez kvačice se to prepozna tek kad se računi već izmiješaju.
async function promijeniDijeljenje(stavka) {
    const ukljuci = !!stavka.checked;
    const r = await dialog.showMessageBox(mainWindow, {
        type: 'question',
        title: 'Fiskalni uređaj',
        message: ukljuci ? 'Štampaju li na uređaj ovog računara i drugi računari?' : 'Štampa li na uređaj samo ovaj računar?',
        detail: ukljuci
            ? 'Kad uređaj ne odgovori na vrijeme, voditelj upisuje broj računa s trake. Program ga neće sam pogađati, jer isti iznos može biti račun drugog računara.'
            : 'Kad uređaj ne odgovori na vrijeme, program sam provjeri brojač uređaja i prepozna svoj račun.',
        buttons: ['Da', 'Odustani'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
    }).catch(() => ({ response: 1 }));
    if (r.response !== 0) { stavka.checked = !ukljuci; return; }
    try {
        const { dijeljen_uredjaj: _staro, ...ostalo } = konfiguracija();
        fs.mkdirSync(app.getPath('userData'), { recursive: true });
        fs.writeFileSync(KONFIG(), JSON.stringify({ ...ostalo, ...(ukljuci ? { dijeljen_uredjaj: true } : {}) }, null, 2));
    } catch { stavka.checked = !ukljuci; }
}

// Web aplikacija (dugme „Instaliraj") ne instalira direktno — ide kroz ista pitanja u glavnom procesu.
ipcMain.on('install-update', () => { if (azuriranje) azuriranje.zahtjevInstalacije(); });

// Preload je u sandboxu (ne može čitati fajlove) — podatke s diska mu daje main, jednom, sinhrono (lib/preload-podaci.js).
const { podaciZaPreload } = require('./lib/preload-podaci');
const PODACI_PRELOAD = podaciZaPreload();
ipcMain.on('preload:podaci', (e) => { e.returnValue = PODACI_PRELOAD; });

// ==========================================
// C-FISKALNI — drajver (TANAK omotač oko lib/fiskalni/tring.js). Renderer poziva preko invoke.
// Sva logika u lib-u; ovdje samo HTTP na localhost:8085 (TFS). Greška/timeout → vraćamo objekat, ne bacamo.
// ==========================================
const { napraviDrajver } = require('./fiskalni-drajver');
// Zatvaranje programa i instalacija nove verzije čekaju da uređaj odgovori (lib/stampa-u-toku.js)
const stampa = require('./lib/stampa-u-toku').napraviPracenje();
const cekaj = (ms) => new Promise((r) => setTimeout(r, ms));
const POSLIJE_STAMPE_MS = 1500;   // kasa stigne javiti serveru; rezultat je već na disku i bez toga
let rokInstalacije = null;
let instalacija = null;   // 'ceka_stampu' → 'gasi' (od „Instaliraj sada" do gašenja programa)
function pustiStampu() { if (!instalacija && !zatvaranjeCeka) { stampa.nastavi(); pitanjeRacuna.nastavi(); } }
function instalacijaPrekinuta() { instalacija = null; pustiStampu(); }
// Adresa/port TFS-a su postavka OVOG računara (userData/fiskalni-uredjaj.json) — npr. veleprodaja gdje računari kolega
// štampaju preko mreže na jedan računar spojen na fiskalni uređaj (Eldin 17.12.2026). Env TRING_HOST/TRING_PORT ostaje za razvoj.
// Provjera (nikad javna adresa) je ovdje u glavnom procesu — renderer šalje samo { proizvodjac, host, port }.
const fiskalniPostavke = require('./lib/fiskalni-postavke');
let postavkeFiskalnog = null;   // keš; obnavlja se na sacuvajPostavke
const trenutnePostavkeFiskalnog = () => (postavkeFiskalnog || (postavkeFiskalnog = fiskalniPostavke.ucitaj({ dir: app.getPath('userData') })));
const fiskalni = napraviDrajver(process.env.FISKALNI_DRAJVER || 'tring', { adresa: () => trenutnePostavkeFiskalnog() });
ipcMain.handle('fiskalni:postavke', () => ({ ...trenutnePostavkeFiskalnog() }));
ipcMain.handle('fiskalni:sacuvaj-postavke', (_e, ulaz) => {
    try {
        const u = ulaz && typeof ulaz === 'object' ? { proizvodjac: ulaz.proizvodjac, host: ulaz.host, port: ulaz.port } : {};
        const r = fiskalniPostavke.sacuvaj(app.getPath('userData'), u);
        if (r.ok) postavkeFiskalnog = r.postavke;
        return r;
    } catch (e) {
        return { ok: false, greska: 'upis_nije_uspio', poruka: 'Postavke nisu sačuvane: ' + e.message };
    }
});
const fiskalniHandler = (fn) => async (_e, arg) => {
    try { return await fn(arg); }
    catch (e) { dnevnik.upisi('Fiskalni uređaj: greška', poruka(e)); return { uspjeh: false, status: 'greska', greska: { poruka: e.message } }; }
};
// isto, ali komanda štampa ili mijenja stanje uređaja → program se ne gasi dok je u toku
const stampaHandler = (fn) => fiskalniHandler(stampa.prati(fn));
ipcMain.handle('fiskalni:test', fiskalniHandler(() => fiskalni.testVeze()));
ipcMain.handle('fiskalni:status', fiskalniHandler(() => fiskalni.statusUredjaja()));
ipcMain.handle('fiskalni:init', fiskalniHandler((a) => fiskalni.inicijalizacija(a && a.op, a && a.loz)));
// F8: stari put drajvera (bez računa i lokalni_uid-a) — dok je firma pauzirana ništa novo ne ide uređaju
const bezPauzeDrajvera = (fn) => (a) => { const b = pauzaFirme.blokadaDrajvera(trenutnaPauza()); if (b) { javiPauzu('prodaja'); return b; } return fn(a); };
ipcMain.handle('fiskalni:fiskalizuj', stampaHandler(bezPauzeDrajvera((racun) => fiskalni.fiskalizuj(racun))));
ipcMain.handle('fiskalni:reklamiraj', stampaHandler(bezPauzeDrajvera((a) => (!kasaOffline.dozvoljeno(offlineSesija, 'povrat') ? OFFLINE_POVRAT : fiskalni.reklamiraj(a.racun, a.original_broj)))));
ipcMain.handle('fiskalni:unos-novca', stampaHandler((a) => fiskalni.unosNovca(a.vrsta, a.iznos_fening)));
ipcMain.handle('fiskalni:povrat-novca', stampaHandler((a) => fiskalni.povratNovca(a.vrsta, a.iznos_fening)));
ipcMain.handle('fiskalni:presjek', stampaHandler(() => fiskalni.presjekStanja()));
ipcMain.handle('fiskalni:dnevni', stampaHandler(() => fiskalni.dnevniIzvjestaj()));
ipcMain.handle('fiskalni:osnovne', fiskalniHandler(() => fiskalni.osnovneInformacije()));

// ==========================================
// C-POS skelet Faza 2 — LOKALNI KEŠ + OFFLINE QUEUE (ugrađeni node:sqlite, lib/sqlite.js). Init u createWindow (treba userData).
// Renderer vozi sync (ima JWT); ovdje samo lokalna baza. Greška → {ok:false}, ne bacamo.
// ==========================================
const posKes = require('./lib/pos-kes');
const posHandler = (fn) => async (_e, arg) => { try { return { ok: true, ...fn(arg) }; } catch (e) { return { ok: false, greska: e.message }; } };
ipcMain.handle('pos:spreman', () => ({ ok: true, spreman: posKes.spreman() }));
ipcMain.handle('pos:katalog-save', posHandler((a) => posKes.spremiKatalog(a.skladiste_id, a.artikli)));
ipcMain.handle('pos:katalog-get', posHandler((a) => posKes.citajKatalog(a.skladiste_id)));
// F8: pauzirana firma — NOV račun ne ulazi u offline red (ponovljen poziv za račun koji je već u redu prolazi)
ipcMain.handle('pos:queue-add', posHandler((racun) => {
    const b = pauzaFirme.blokadaReda(trenutnaPauza(), !!(racun && posKes.redRacuna(racun.lokalni_uid)));
    if (b) { javiPauzu('prodaja'); return b; }
    return posKes.dodajURed(racun);
}));
ipcMain.handle('pos:queue-pending', posHandler(() => posKes.nesinhronizovani()));
ipcMain.handle('pos:queue-mark', posHandler((a) => posKes.oznaciPoslan(a.lokalni_uid, a.server_id)));

// ==========================================
// MAL-20 / MAL-21 — KASA BEZ INTERNETA: keš radnje po računaru, offline prijava PIN-om (72 h od zadnje veze, samo prodaja i smjena),
// smjena na disku kase i tiha obnova prijave kad se veza vrati. Logika u lib/kasa-offline.js (ista pos-kes.db), ekran kase iz kopije
// client-v2 builda (lib/lokalna-kasa.js) kad se server ne javi.
// ==========================================
const kasaOffline = require('./lib/kasa-offline');
const lokalnaKasa = require('./lib/lokalna-kasa');
const LJUSKA = () => path.join(app.getPath('userData'), 'kasa-ljuska');
let offlineSesija = null;          // { radnik_id, skladiste_id, od, vazi_do, pin (Buffer) } — samo u memoriji, PIN nikad na disk
let semaLokalneKase = null;        // šema za koju je postavljen protocol.handle — firma se u međuvremenu smije promijeniti
let lokalnaKasaAktivna = false;    // prozor radi nad kopijom ekrana kase (protocol.handle na originu servera)
let zadnjeOsvjezavanjeLjuske = 0;
// Šta dosadašnja firma još nema: računi za /racuni/sync i smjene s diska (lib/promjena-firme.js, Info o serveru)
const { pitanjeZaPromjenu, pitanjeOBazi, ODUSTAO: FIRMA_OSTAJE } = require('./lib/promjena-firme');
function cekaServer() {
    if (!posKes.spreman()) return { racuna: 0, smjena: 0, nepoznato: true };
    try { return { racuna: posKes.nesinhronizovaniBroj(), smjena: kasaOffline.nesinhronizovaneSmjene().length }; }
    catch { return { racuna: 0, smjena: 0, nepoznato: true }; }
}
ipcMain.handle('kasa:paket-spremi', posHandler((paket) => kasaOffline.spremiPaket(paket)));
ipcMain.handle('kasa:stanje', posHandler(() => ({ ...kasaOffline.stanje(), lokalna_kasa: lokalnaKasaAktivna, sesija: offlineSesija ? { radnik_id: offlineSesija.radnik_id, od: offlineSesija.od } : null })));
ipcMain.handle('kasa:kase', posHandler(() => ({ kase: kasaOffline.kase() })));
ipcMain.handle('kasa:radnici', posHandler((skladisteId) => ({ radnici: kasaOffline.radnici(skladisteId) })));
async function obrisiKolacicPrijave() {
    const server = trenutniServer();
    if (server) for (const ime of kasaOffline.KOLACICI_PRIJAVE) await session.defaultSession.cookies.remove(server, ime).catch(() => {});
}
ipcMain.handle('kasa:prijava', async (_e, u) => {
    try {
        const r = kasaOffline.prijava(u || {});
        if (!r.ok) return r;
        offlineSesija = kasaOffline.ocistiSesiju(offlineSesija) || kasaOffline.napraviSesiju(r, u.pin);
        // PLT-13: offline sesija ne dijeli token — kolačić prijave prethodnog korisnika se briše, da zahtjevi bez interneta (pa ni prvi poslije
        // veze) ne odu u ime nekog drugog. Novi kolačić dolazi tihom obnovom (kasa:obnovi-sesiju).
        await obrisiKolacicPrijave();
        return { ok: true, radnik: r.radnik, skladiste_id: r.skladiste_id, dozvole: r.dozvole, vazi_do: r.vazi_do };
    } catch (e) { return { ok: false, error: 'greska', poruka: e.message }; }
});
// Radnik se poslije rada bez interneta prijavio ručno (server je odbio tihu obnovu: drugi faktor, promijenjen PIN). Prijava bez interneta je
// tada gotova: dok je ostajala u programu, kasa je odbijala povrat i radila iz stare kopije ekrana do ponovnog pokretanja.
let obnovaPrijave = false;
function pratiPrijavu() {
    session.defaultSession.cookies.on('changed', (_e, kolacic, _razlog, uklonjen) => {
        const server = trenutniServer();
        if (uklonjen || !offlineSesija || obnovaPrijave || !kasaOffline.jePunaPrijava(kolacic, server)) return;
        offlineSesija = kasaOffline.ocistiSesiju(offlineSesija);
        try { kasaOffline.zabiljeziVezu(); } catch (e) { dnevnik.upisi('Prijava poslije rada bez interneta', poruka(e)); }
        ugasiLokalnuKasu();
        dnevnik.upisi('Prijava na serveru — rad bez interneta je završen');
        setTimeout(() => { osvjeziProzor(mainWindow); }, 1000);   // ekran još misli da nema interneta; prijava stigne završiti
    });
}
ipcMain.handle('kasa:odjava', () => { offlineSesija = kasaOffline.ocistiSesiju(offlineSesija); return { ok: true }; });
ipcMain.handle('kasa:obrisi-radnike', posHandler(() => { offlineSesija = kasaOffline.ocistiSesiju(offlineSesija); return kasaOffline.obrisiRadnike(); }));
ipcMain.handle('kasa:obnovi-sesiju', async () => {
    const server = trenutniServer();
    obnovaPrijave = true;   // kolačić koji sad stigne nije ručna prijava
    const sesija = offlineSesija;
    const r = await kasaOffline.obnoviPrijavu({ server, sesija, vazi: () => offlineSesija === sesija, dohvati: async (url, init) => {
        const odg = await net.fetch(url, { ...init, credentials: 'include', signal: AbortSignal.timeout(10000) });
        return { ok: odg.ok, status: odg.status, json: await odg.json().catch(() => null) };
    } }).then(async (x) => { if (x.tudji_kolacic) await obrisiKolacicPrijave(); return x; }).finally(() => { obnovaPrijave = false; });
    if (r.ok) {
        offlineSesija = kasaOffline.ocistiSesiju(offlineSesija);
        kasaOffline.zabiljeziVezu();
        ugasiLokalnuKasu();   // veza je tu: dalje sve ide sa servera (stranica ostaje otvorena, bez ponovnog učitavanja)
    }
    return r;
});
// F8: pauzirana firma — nova smjena (otvaranje, primopredaja) ne; zatvaranje smjene radi
const bezPauzeSmjene = (fn) => (u) => { const b = pauzaFirme.blokadaSmjene(trenutnaPauza()); if (b) { javiPauzu('smjena'); return b; } return fn(u); };
ipcMain.handle('smjena:otvori', posHandler(bezPauzeSmjene((u) => kasaOffline.otvoriSmjenu(u))));
ipcMain.handle('smjena:zatvori', posHandler((u) => kasaOffline.zatvoriSmjenu(u)));
ipcMain.handle('smjena:primopredaja', posHandler(bezPauzeSmjene((u) => kasaOffline.primopredaja(u))));
ipcMain.handle('smjena:aktivna', posHandler((skladisteId) => ({ smjena: kasaOffline.aktivnaSmjena(skladisteId) })));
ipcMain.handle('smjena:nesinhronizovane', posHandler(() => ({ smjene: kasaOffline.nesinhronizovaneSmjene().map((x) => ({ ...x, tijelo: kasaOffline.tijeloSynca(x) })) })));
ipcMain.handle('smjena:oznaci', posHandler((a) => kasaOffline.oznaciSmjenu(a.lokalni_uid, { server_id: a.server_id, sukob: a.sukob })));
ipcMain.handle('smjena:predaj-serveru', posHandler((uid) => kasaOffline.predajServeru(uid)));

// Lokalna kasa: kopija ekrana kase servirana na originu servera — localStorage, kasa i dnevnik štampe ostaju isti; /api/* ide na mrežu.
function otvoriLokalnuKasu() {
    const server = trenutniServer();
    if (!server || !mainWindow) return false;
    const origin = new URL(server).origin;
    const sema = new URL(server).protocol.slice(0, -1);
    const dir = LJUSKA();
    try { session.defaultSession.protocol.unhandle(sema); } catch { /* nije bio postavljen */ }
    session.defaultSession.protocol.handle(sema, (req) => {
        try {
            const u = new URL(req.url);
            if (u.origin === origin) {
                const o = lokalnaKasa.odgovor(dir, u.pathname);
                if (o) return new Response(o.tijelo, { headers: { 'content-type': o.tip, 'cache-control': 'no-store' } });
            }
        } catch { /* ide na mrežu */ }
        return net.fetch(req, { bypassCustomProtocolHandlers: true });
    });
    semaLokalneKase = sema;
    lokalnaKasaAktivna = true;
    mainWindow.loadURL(lokalnaKasa.adresaKase(server));
    return true;
}
// 4.8.0-beta.5: lokalna kasa bez prijavljenog radnika (npr. neko je osvježio ekran dok se server ažurirao) nije imala put nazad: kopija
// ekrana se servirala i poslije F5, i kad server davno radi. Sad se pusti čim se server javi — stranica ostaje, a sljedeće učitavanje ide sa
// servera. S prijavom bez interneta se ne dira: nju obnavlja kasa (kasa:obnovi-sesiju) prije slanja reda.
let provjeraPovratka = false;
async function pustiLokalnuKasuKadServerRadi() {
    const server = trenutniServer();
    if (!lokalnaKasaAktivna || offlineSesija || !server || provjeraPovratka) return;
    provjeraPovratka = true;
    try {
        const r = await net.fetch(server + '/api/ping', { signal: AbortSignal.timeout(8000), cache: 'no-store', bypassCustomProtocolHandlers: true });
        const j = await r.json().catch(() => null);
        if (r.ok && j && j.ok === true && !offlineSesija) ugasiLokalnuKasu();
    } catch { /* još nema veze */ } finally { provjeraPovratka = false; }
}
function ugasiLokalnuKasu() {
    if (!lokalnaKasaAktivna) return;
    try { session.defaultSession.protocol.unhandle(semaLokalneKase); } catch { /* već ugašen */ }
    lokalnaKasaAktivna = false;
}
// Poslije uspješnog učitavanja servera: kopija ekrana kase se osvježi u pozadini (najviše jednom u 30 min; samo kad se build promijeni).
// 4.8.0-beta.5: i dok je kasa otvorena (tajmer u whenReady) — stranica se ne učitava danima, pa je kopija ostajala stara; neuspjelo
// preuzimanje se ponavlja za 5 min, ne tek za 30.
const LJUSKA_MS = 30 * 60 * 1000;
let razlogLjuske = null;   // u dnevnik samo kad se razlog promijeni (bez interneta bi se ponavljao svakih 5 min)
function osvjeziLjuskuUPozadini() {
    const server = trenutniServer();
    if (!server || lokalnaKasaAktivna || Date.now() - zadnjeOsvjezavanjeLjuske < LJUSKA_MS) return;
    zadnjeOsvjezavanjeLjuske = Date.now();
    lokalnaKasa.osvjeziLjusku({ server, dir: LJUSKA(), dohvati: async (url) => {
        const r = await net.fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(20000), bypassCustomProtocolHandlers: true });
        const bajtovi = Buffer.from(await r.arrayBuffer());
        return { ok: r.ok, status: r.status, bajtovi, tekst: bajtovi.toString('utf8') };
    } }).catch((e) => ({ ok: false, razlog: poruka(e) })).then((r) => {
        if (r.ok) return;
        zadnjeOsvjezavanjeLjuske = Date.now() - LJUSKA_MS + 5 * 60 * 1000;
        if (r.razlog !== razlogLjuske) dnevnik.upisi('Kopija ekrana kase (rad bez interneta) nije osvježena', r.razlog);
        razlogLjuske = r.razlog;
    });
}

// ==========================================
// C-FISKALNI MOST (MAL-04) — račun na disk PRIJE štampe, oporavak pri startu, žurnal. Sva logika u lib/fiskalni-most.js.
// fiskalni:naplati je JEDINI put računa do uređaja za protokol ≥ 4.3.0 (renderer tek poslije javi serveru).
// ==========================================
const { napraviMost } = require('./lib/fiskalni-most');
// Uređaj je na ovom računaru, a štampaju i drugi (meni Aplikacija): ovdje se to iz adrese ne vidi, pa kaže administrator
const uredjajSeDijeli = () => konfiguracija().dijeljen_uredjaj === true;
// Faktura, povrat i „Fiskalizuj sve" bez odgovora uređaja: čovjek pogleda traku i upiše broj, ili potvrdi da nije odštampan
const pitanjeRacuna = require('./lib/odluka-racuna').napraviPitanje({ BrowserWindow, roditelj: () => BrowserWindow.getFocusedWindow() || mainWindow, stranica: path.join(__dirname, 'odluka-racuna.html') });
const fiskalniMost = napraviMost({ drajver: fiskalni, posKes, dijeliSeUredjaj: uredjajSeDijeli, pitajOdluku: async (r) => {
    const o = await pitanjeRacuna.pitaj(r);
    dnevnik.upisi('Račun bez odgovora uređaja', `${r.lokalni_uid}: ${!o ? 'bez odluke' : o.nije ? `nije odštampan, ${o.stampaj === false ? 'ne štampa se sada' : 'ide ponovo'}` : `broj s trake ${o.broj}`}`);
    return o;
} });
// MAL-20: offline sesija smije samo prodaju i smjenu — povrat (reklamirani račun) na uređaj ne ide dok radnik nije prijavljen na serveru
const PORUKA_OFFLINE_POVRAT = 'Bez interneta kasa radi samo prodaju i smjenu — povrat i storno idu kad se veza vrati.';
const OFFLINE_POVRAT = { uspjeh: false, ishod: 'nedostupan', status: 'greska', poruka: PORUKA_OFFLINE_POVRAT, greska: { kod: 'offline_samo_prodaja', poruka: PORUKA_OFFLINE_POVRAT } };
// F8: pauzirana firma — naplata bez računa sa servera (offline) ne ide uređaju; račun koji je server upisao (racun_id) znači da firma
// radi (server je sudac) → štampa se, a stanje pauze se odmah provjerava ponovo
async function naplatiUzPauzu(p) {
    const primljeno = performance.now();   // najava slanja važi 15 s od ovog trenutka (lib/fiskalni-most.js)
    const pauza = trenutnaPauza();
    if (pauza) {
        const b = pauzaFirme.blokadaNaplate(pauza, p, p && p.lokalni_uid ? posKes.redRacuna(p.lokalni_uid) : null);
        if (b) { javiPauzu('prodaja'); return b; }
        osvjeziPauzuUskoro(0);
    }
    // Umjesto uređaja bi odgovorio zapis s ovog računara, a vodi se po broju iz baze firme: možda je baza upravo vraćena na nulu (to se inače
    // provjerava tek svakih 5 min). Kad server potvrdi da je ista, isti broj zapisa je ista faktura.
    if (!fiskalniMost.trebaProvjeruBaze(p)) return fiskalniMost.naplati(p, { primljeno });
    const od = performance.now();
    await osvjeziPauzu();
    return fiskalniMost.naplati(p, { istaBaza: bazaJavljena >= od, primljeno });
}
ipcMain.handle('fiskalni:naplati', stampaHandler((p) => ((p && p.tip === 'reklamirani' && !kasaOffline.dozvoljeno(offlineSesija, 'povrat')) ? OFFLINE_POVRAT : naplatiUzPauzu(p))));
ipcMain.handle('fiskalni:broj-odbijen', fiskalniHandler((a) => fiskalniMost.brojOdbijen(a)));
ipcMain.handle('fiskalni:duplikat', stampaHandler((a) => fiskalniMost.duplikat(a)));
ipcMain.handle('fiskalni:periodicni', stampaHandler((a) => fiskalniMost.periodicni(a)));
ipcMain.handle('fiskalni:rezim', fiskalniHandler(() => fiskalniMost.provjeriRezim()));

// v4.0.0: offline ekran "Pokusaj ponovo" dugme — ponovo ucitaj novi UI sa servera
ipcMain.on('retry-connection', () => { ugasiLokalnuKasu(); ucitajServer(); });

// ==========================================
// SYSTEM NOTIFIKACIJE
// ==========================================
function showSystemNotif(naslov, poruka, stranica) {
    if (!Notification.isSupported()) return;
    const notif = new Notification({
        title: naslov,
        body: poruka,
        icon: path.join(__dirname, 'build', 'icon.png'),
        silent: false,
    });
    notif.on('click', () => {
        if (mainWindow) {
            mainWindow.show();
            mainWindow.focus();
            if (stranica && mainWindow.webContents) {
                // e2 (revizija): `stranica` dolazi s renderera preko IPC-a bez provjere — u string se ubacuje kao
                // JSON literal, ne golim umetanjem u kod (apostrof u imenu stranice = ubrizgan JS).
                mainWindow.webContents.executeJavaScript(
                    `window._navigateTo && window._navigateTo(${JSON.stringify(String(stranica))});`
                ).catch(() => {});
            }
        }
    });
    notif.show();
}

// IPC — frontend salje notifikaciju mainProcess-u
ipcMain.on('save-html', async (event, { html, filename }) => {
    const { BrowserWindow } = require('electron');
    const printWin = new BrowserWindow({
        show: false,
        webPreferences: { nodeIntegration: false, contextIsolation: true }
    });
    // e2 (revizija): skriveni prozor se zatvarao SAMO iz callbacka print(); ako `did-finish-load` nikad ne stigne
    // (pokvaren HTML, prekinut load) ostajao je zauvijek. Sad se zatvara i na grešku učitavanja i po roku.
    const zatvori = () => { if (!printWin.isDestroyed()) printWin.close(); };
    const rok = setTimeout(zatvori, 120000);
    printWin.on('closed', () => clearTimeout(rok));
    printWin.webContents.once('did-fail-load', zatvori);
    printWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    printWin.webContents.once('did-finish-load', () => {
        printWin.webContents.print({ silent: false, printBackground: true }, () => zatvori());
    });
});

ipcMain.on('system-notif', (event, { naslov, poruka, stranica }) => {
    showSystemNotif(naslov, poruka, stranica);
});

// ==========================================
// KREIRANJE PROZORA
// ==========================================
// Baza kase se nije otvorila (4.8.0-beta.5): do sada bez ikakve poruke — kasa se otvorila, a svaki račun je pucao na uređaju s „kes nije
// inicijalizovan". Oštećen fajl (nestanak struje) se na pitanje skloni i pravi se nov; ostale greške (zaključan fajl, pun disk) se samo kažu.
let greskaBaze = null;
async function javiGreskuBaze() {
    if (!greskaBaze || !mainWindow) return;
    const e = greskaBaze;
    if (!posKes.ostecena(e)) {
        await dialog.showMessageBox(mainWindow, { type: 'error', title: NAZIV_PROIZVODA, message: 'Baza kase na ovom računaru se nije otvorila.',
            detail: `Kasa ne može štampati račune dok se to ne riješi.\n\nProvjeri ima li mjesta na disku, zatvori program i pokreni ga ponovo. Ako se ponovi, ponovo pokreni računar.\n\nGreška: ${poruka(e)}`, buttons: ['U redu'], noLink: true }).catch(() => {});
        return;
    }
    const r = await dialog.showMessageBox(mainWindow, { type: 'error', title: NAZIV_PROIZVODA, message: 'Baza kase na ovom računaru je oštećena.',
        detail: 'Kasa može nastaviti s novom, praznom bazom. Stara se ne briše — ostaje u folderu programa, jer su u njoj možda računi koje server još nema.\n\n' +
            'Prije nego ponovo pošalješ račune koji čekaju fiskalizaciju, uporedi zadnje račune na serveru s trakom uređaja: ono što je odštampano ne smije ponovo na uređaj.',
        buttons: ['Zatvori program', 'Nastavi s novom bazom'], defaultId: 1, cancelId: 0, noLink: true }).catch(() => ({ response: 0 }));
    if (r.response !== 1) { app.quit(); return; }
    try {
        const gdje = posKes.skloniOstecenu(app.getPath('userData'));
        dnevnik.upisi('Oštećena baza kase je sklonjena', gdje);
        greskaBaze = null;
        otvoriBazuKase();
    } catch (g) { greskaBaze = g; }
    if (greskaBaze) {
        dnevnik.upisi('Nova baza kase se nije otvorila', poruka(greskaBaze));
        await dialog.showMessageBox(mainWindow, { type: 'error', title: NAZIV_PROIZVODA, message: 'Ni nova baza kase se nije otvorila.', detail: `Ponovo pokreni računar pa program.\n\nGreška: ${poruka(greskaBaze)}`, buttons: ['U redu'], noLink: true }).catch(() => {});
    } else ucitajServer();
}
// Uređaj možda još štampa račun iz prethodnog pokretanja, pa se brojač čita tek kad prođe 45 s (lib/fiskalni-most.js doProvjere). Uređaj koji
// se ne javlja provjeri se ponovo za 5 min.
function provjeriBezOdgovora(provjeri = null) {
    (provjeri || (() => fiskalniMost.oporaviRedove()))().then((r) => {
        if (r.provjereno || (r.nedostupno && provjeri)) dnevnik.upisi('Računi bez odgovora uređaja', JSON.stringify(r));
        if (r.cekaju || r.nedostupno) setTimeout(() => { if (posKes.spreman() && !gasiProgram) provjeriBezOdgovora(); }, r.nedostupno ? 5 * 60 * 1000 : 46 * 1000);
    }).catch((e) => {
        dnevnik.upisi('Provjera računa bez odgovora uređaja nije uspjela', poruka(e));
        setTimeout(() => { if (posKes.spreman() && !gasiProgram) provjeriBezOdgovora(); }, 5 * 60 * 1000);   // npr. pun disk: računi i dalje čekaju
    });
}
function otvoriBazuKase() {
    try {
        posKes.init(app.getPath('userData'));
        kasaOffline.init(posKes.baza());   // MAL-20/21: keš radnje, offline prijava i smjena nad istom pos-kes.db
        // MAL-04: PRVO razriješi račune poslane uređaju bez potvrde (pad usred štampe / istek) — čita SAMO brojač, BEZ nove štampe.
        // Best-effort i bez blokiranja prozora; renderer poslije (sinhronizuj) šalje razriješene rezultate serveru.
        // Kaos test (4.3.0): prvo (sinhrono) red ostavljen usred naplate → greska/nepoznato, da ga sync ne pošalje kao nefiskalizovan.
        fiskalniMost.zateceno();
        provjeriBezOdgovora(() => fiskalniMost.pokretanje());
        try { posKes.zurnalProred(90); posKes.redProred(90); } catch { /* prored žurnala/reda nije kritičan */ }
    } catch (e) {
        greskaBaze = e;
        posKes.zatvori();
        dnevnik.upisi('Baza kase se nije otvorila', poruka(e));
        if (process.argv.includes('--dev')) console.error('pos-kes init:', e.message);
    }
}

// 4.2.0: preload daje stranici fiskalni uređaj i bazu kase → u prozoru ostaje samo server firme, ostalo ide u sistemski pregledač
// (lib/granice-prozora.js). 4.8.0-beta.5: isto važi i za prozore koje otvori stranica (štampa, PDF, link „u novom prozoru").
// (loadURL/loadFile iz main procesa ne prolaze ovdje — samo navigacija koju pokrene stranica.)
const { odlukaAdrese, vrstaProzora, smijeDozvolu } = require('./lib/granice-prozora');
const pustiUnos = new Set();   // webContents.id prozora za koji je korisnik potvrdio da odbacuje nesačuvan unos
function ogradiProzor(p, prozor, { preusmjeren = () => false } = {}) {
    const wc = p.webContents;
    const id = wc.id;
    let ucitano = prozor === 'glavni';
    wc.on('did-navigate', () => { ucitano = true; });
    const odluka = (url, koji) => odlukaAdrese(url, { server: trenutniServer(), lokalni: LOKALNI_EKRANI, prozor: koji });
    wc.on('will-navigate', (event, url) => {
        const o = odluka(url, prozor);
        if (o === 'ostani') return;
        event.preventDefault();
        if (o === 'vani') shell.openExternal(url);
    });
    // Preusmjerenje sa servera (302) ne prolazi kroz will-navigate: tuđa stranica bi ostala u prozoru koji ima most za uređaj.
    wc.on('will-redirect', (event, url, _uMjestu, glavniOkvir) => {
        if (glavniOkvir === false) return;
        const o = odluka(url, prozor);
        if (o === 'ostani') return;
        event.preventDefault();
        dnevnik.upisi('Server je preusmjerio na drugu adresu — zaustavljeno', String(url).split(/[?#]/)[0]);
        if (!preusmjeren(url) && o === 'vani') shell.openExternal(url);
        if (!ucitano) setImmediate(() => { if (!p.isDestroyed()) p.close(); });   // nov prozor koji bi ostao prazan
    });
    // Stranica štampa zapisnik i potvrde preko window.open('','_blank') + w.print() (about:blank) i otvara PDF/Excel kao blob:/data: —
    // to ostaje u aplikaciji, kao i link na ISTI server: u sistemskom pregledaču korisnik nije prijavljen. Stranica servera dobija isti
    // preload kao glavni prozor: kasa otvorena u njoj bi bez mosta snimala račune mimo uređaja.
    wc.setWindowOpenHandler(({ url }) => {
        const o = odluka(url, 'dodatni');
        if (o === 'vani') shell.openExternal(url);
        if (o !== 'ostani') return { action: 'deny' };
        return vrstaProzora(url, { server: trenutniServer() }) === 'server'
            ? { action: 'allow', overrideBrowserWindowOptions: { webPreferences: { preload: path.join(__dirname, 'preload.js') } } }
            : { action: 'allow' };
    });
    wc.on('did-create-window', (dijete, { url }) => {
        ogradiProzor(dijete, vrstaProzora(url, { server: trenutniServer() }));
        dijete.webContents.on('render-process-gone', () => { if (!dijete.isDestroyed()) dijete.destroy(); });   // glavni prozor se sam vrati
    });
    // Nesačuvan unos (stranica koristi beforeunload): Electron u tom slučaju samo ne uradi ništa — X, „Zatvori" i F5 su izgledali pokvareno.
    // Pitanje ide poslije (asinhrono): sinhroni dijalog bi zaustavio i odgovor uređaja koji se upravo čeka.
    p.on('close', () => { radnjeProzora.set(id, () => { if (!p.isDestroyed()) p.close(); }); });
    wc.on('will-prevent-unload', (event) => {
        if (instalacija === 'gasi' || pustiUnos.delete(id)) { event.preventDefault(); return; }
        const radi = radnjeProzora.get(id) || (() => { wc.reload(); });   // bez zapisa: stranica se sama osvježava (nova verzija aiERP-a)
        radnjeProzora.delete(id);   // otkazana radnja ne smije se izvršiti umjesto sljedeće
        const gasi = gasiProgram;
        gasiProgram = false;
        pustiStampu();
        dialog.showMessageBox(p, { type: 'question', title: NAZIV_PROIZVODA, message: 'Imaš unos koji nije sačuvan.',
            detail: 'Ako nastaviš, taj unos se gubi.', buttons: ['Vrati me na unos', 'Nastavi bez čuvanja'], defaultId: 0, cancelId: 0, noLink: true })
            .then((r) => {
                if (r.response !== 1) return;
                // tek kad se prethodni pokušaj do kraja otkaže: ponovljeno učitavanje u istom trenutku Chromium zanemari
                setTimeout(() => {
                    if (p.isDestroyed()) return;
                    pustiUnos.add(id);
                    setTimeout(() => pustiUnos.delete(id), 5000);   // potvrda važi za ovu radnju, ne za sljedeći unos
                    if (gasi) app.quit(); else radi();
                }, 100);
            }).catch(() => {});
    });
    wc.on('did-navigate', () => { radnjeProzora.delete(id); pustiUnos.delete(id); });
    p.on('closed', () => { radnjeProzora.delete(id); pustiUnos.delete(id); });
}
// F5 / „Osvježi": prozor u kojem je korisnik; lokalna kasa bez prijave prvo proba server
function osvjeziProzor(p) {
    if (!p || p.isDestroyed()) return;
    if (p === mainWindow && lokalnaKasaAktivna && !offlineSesija) { ugasiLokalnuKasu(); ucitajServer(); return; }
    uzUnos(p, () => p.webContents.reload());
}
// Prozor otvoren samo da bi se preuzeo fajl (npr. Excel sa servera) ostaje prazan — sakrije se odmah i zatvori kad preuzimanje završi.
function zatvoriPrazanPoslijePreuzimanja(stavka, wc) {
    const p = wc && !wc.isDestroyed() ? BrowserWindow.fromWebContents(wc) : null;
    if (!p || p === mainWindow || !/^(about:blank)?$/.test(wc.getURL())) return;
    p.hide();
    stavka.once('done', () => { if (!p.isDestroyed()) p.close(); });
}

const padEkrana = require('./lib/pad-ekrana');
const prozorLib = require('./lib/prozor');
const mojiEkrani = () => { const g = screen.getPrimaryDisplay(); return [g, ...screen.getAllDisplays().filter((e) => e.id !== g.id)].map((e) => e.workArea); };
let razlogNedostupnosti = null;   // u dnevnik samo kad se promijeni (ekran „Nema veze" pokušava svakih 12 s)
let padoviEkrana = [];
async function ekranSeSrusio(detalji) {
    if (!mainWindow || detalji.reason === 'clean-exit') return;
    dnevnik.upisi('Ekran se srušio', `${detalji.reason} (${detalji.exitCode})`);
    const o = padEkrana.odlukaPoslijePada(padoviEkrana);
    padoviEkrana = o.padovi;
    if (o.radnja === 'pitaj') {
        const r = await dialog.showMessageBox(mainWindow, { type: 'error', title: NAZIV_PROIZVODA, message: 'Ekran se više puta zaredom srušio.',
            detail: 'Računi i smjena su sačuvani na ovom računaru. Zatvori ostale programe ili ponovo pokreni računar, pa učitaj ponovo.',
            buttons: ['Učitaj ponovo', 'Zatvori program'], defaultId: 0, cancelId: 0, noLink: true }).catch(() => ({ response: 0 }));
        if (r.response === 1) { app.quit(); return; }
        padoviEkrana = [];
    }
    setTimeout(() => { osvjeziProzor(mainWindow); }, 500);
}

let gasiProgram = false;
app.on('before-quit', () => { gasiProgram = true; });
let zatvaranjeCeka = false;
// Zatvaranje dok uređaj štampa: program sačeka odgovor pa se sam zatvori (račun bi inače ostao „možda odštampan"). Od tog trenutka se
// uređaju ne šalje ništa novo: „Fiskalizuj sve" bi inače između dva računa odmah poslao sljedeći.
function sacekajStampu(event) {
    stampa.zaustavi();
    pitanjeRacuna.zatvori();
    if (!stampa.uToku()) {
        setTimeout(() => { if (mainWindow) pustiStampu(); }, 10000);   // zatvaranje je ipak otkazano → kasa radi dalje
        return;
    }
    event.preventDefault();
    const saGasenjem = gasiProgram;
    gasiProgram = false;
    if (zatvaranjeCeka) return;
    zatvaranjeCeka = true;
    const prekid = new AbortController();
    dialog.showMessageBox(mainWindow, { type: 'info', title: NAZIV_PROIZVODA, message: 'Fiskalni uređaj upravo štampa.',
        detail: 'Program će se sam zatvoriti čim uređaj odgovori.', buttons: ['U redu'], noLink: true, signal: prekid.signal }).catch(() => {});
    stampa.kadZavrsi().then(() => cekaj(POSLIJE_STAMPE_MS)).then(() => {
        zatvaranjeCeka = false;
        prekid.abort();
        if (saGasenjem) app.quit(); else if (mainWindow) mainWindow.close();
    });
}

function createWindow() {
    otvoriBazuKase();
    const mjere = prozorLib.pocetneMjere(prozorLib.procitaj(app.getPath('userData')), mojiEkrani());
    const { uvecan, ...velicina } = mjere;
    mainWindow = new BrowserWindow({
        ...velicina,
        minWidth: 800,
        minHeight: 600,
        title: `${NAZIV_PROIZVODA} — poslovni sistem`,
        backgroundColor: '#DEECF9',
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            // e2 (nezavisna revizija III): `webSecurity: false` je stajao od prvog commita (2.0.0), kad se UI učitavao
            // s file:// i pozivao cloud server cross-origin. Od 4.2.0 UI dolazi SA SERVERA (same-origin), /api/ping
            // ide kroz main (net.fetch), a fiskalni drajver kroz IPC — nijedan renderer ne treba zaobići same-origin.
            // Isključena same-origin politika bi tuđem sadržaju (iframe, blob: prozor s naslijeđenim preloadom) otvorila
            // put do fiskalnog printera i lokalne baze kase. Default je true; piše se izričito da se ne vrati slučajno.
            webSecurity: true,
            preload: path.join(__dirname, 'preload.js'),
        },
        show: false,
        titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    });

    ogradiProzor(mainWindow, 'glavni', { preusmjeren: (url) => {
        const sad = mainWindow.webContents.getURL();
        if (sad && !sad.startsWith('file:')) return false;   // korisnik je kliknuo link — stranica ostaje, adresa ide u pregledač
        serverNedostupan(`preusmjerava na ${String(url).split(/[?#]/)[0]}`);
        return true;
    } });

    // v4.2.0: UI sa servera FIRME (postavka ovog racunara); bez postavke → ekran za povezivanje
    ucitajServer();

    // Ako server nije dostupan — lokalni offline ekran (poruka + retry), ne bijeli ekran.
    // errorCode -3 = ABORTED (npr. redirect/reload u toku) — ignorisi, nije prava greska.
    // MAL-20: računar kase s kešom radnje (radnici, rok 72 h od zadnje veze) i kopijom ekrana kase otvara LOKALNU KASU — radnik se prijavi
    // PIN-om i prodaje bez interneta. Ostali (ili kad ni lokalna kasa ne uspije) dobijaju offline.html kao i do sada.
    const serverNedostupan = (razlog) => {
        const server = trenutniServer();
        if (razlog !== razlogNedostupnosti) dnevnik.upisi('Server se ne učitava', `${server || 'nije postavljen'}: ${razlog}`);
        razlogNedostupnosti = razlog;
        let odluka = 'offline';
        try { odluka = lokalnaKasaAktivna ? 'offline' : lokalnaKasa.odlukaPriGresci({ server, stanjeKesa: kasaOffline.stanje(), ljuska: lokalnaKasa.ljuskaSpremna(LJUSKA(), server) }); } catch { odluka = 'offline'; }
        if (odluka === 'lokalna_kasa' && otvoriLokalnuKasu()) return;
        ugasiLokalnuKasu();
        const pauza = trenutnaPauza();
        mainWindow.loadFile(path.join(__dirname, 'offline.html'), { query: { server: server || '', ...(pauza ? { pauza: pauzaFirme.poruka(pauza, 'prodaja') } : {}) } });
    };
    mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        if (isMainFrame && errorCode !== -3) serverNedostupan(`${errorCode} ${errorDescription}`);
    });
    // 4.8.0-beta.5: server se podiže (ažuriranje aiERP-a, 502/503/504 od nginx-a) — za Chromium je to USPJEŠNO učitana stranica, pa je kasa
    // ostajala na „502 Bad Gateway" bez ponovnog pokušaja dok je neko ne osvježi. Isti put kao bez interneta: lokalna kasa ili „Nema veze".
    mainWindow.webContents.on('did-navigate', (_e, url, kod) => {
        const server = trenutniServer();
        if (server && lokalnaKasa.serverSePodize(server, url, kod)) serverNedostupan(`HTTP ${kod}`);
        else if (server && url.startsWith(server)) razlogNedostupnosti = null;
    });
    mainWindow.webContents.on('render-process-gone', (_e, detalji) => { ekranSeSrusio(detalji); });
    // Server se učitao: kopija ekrana kase za dane bez interneta (u pozadini, ne koči prozor)
    mainWindow.webContents.on('did-finish-load', () => {
        try { const server = trenutniServer(); if (server && mainWindow.webContents.getURL().startsWith(server)) { osvjeziLjuskuUPozadini(); osvjeziPauzu(); } } catch { /* nije kritično */ }
    });
    // F8: svaki 423 sa servera firme (firma_pauzirana, ali i modul/licenca — tijelo se ovdje ne vidi) → provjera pauze odmah
    session.defaultSession.webRequest.onCompleted((d) => {
        try { const server = trenutniServer(); if (d.statusCode === 423 && server && new URL(d.url).origin === new URL(server).origin) osvjeziPauzuUskoro(); } catch { /* nije kritično */ }
    });

    mainWindow.once('ready-to-show', () => {
        if (uvecan && !DIMNI_TEST) mainWindow.maximize();   // tek sad: maximize() na Windowsu pokaže i prozor koji još nije učitan
        mainWindow.show();
        mainWindow.focus();
        if (!DIMNI_TEST) javiGreskuBaze();
        if (process.env.NODE_ENV === 'development' || process.argv.includes('--dev')) {
            mainWindow.webContents.openDevTools();
        }
    });

    mainWindow.on('close', (event) => {
        if (!DIMNI_TEST) prozorLib.sacuvaj(app.getPath('userData'), { mjere: mainWindow.getNormalBounds(), uvecan: mainWindow.isMaximized() });
        sacekajStampu(event);
    });
    mainWindow.on('closed', () => { mainWindow = null; });
}

// Prečice menija (odluka Eldina 28.11.2026, aiERP „Ljuska v1" paket 1A): desktop učitava CIJELI aiERP, a web strana u ovom prozoru ima
// tabove otvorenih dokumenata s prečicama Ctrl+Tab, Ctrl+Shift+Tab, Ctrl+W, Ctrl+Shift+T i Ctrl+1…9 (stranica ih sama hvata — prozor
// nema traku pregledača, pa tipke stižu do nje). Zato meni NE smije zauzeti tipke koje ERP koristi:
//   • F12 (bio DevTools) → Ctrl+Shift+I;   • F11 (uloga „togglefullscreen") → „Puni ekran" bez prečice;   • F5 ostaje „Osvježi";
//   • nema stavke s ulogom „close" ni prečice Ctrl+W — prozor se na Ctrl+W NE zatvara (zatvara se tab u ERP-u);
//   • uvećanje ostaje Ctrl+0 / Ctrl+plus / Ctrl+minus (ne sudara se s Ctrl+1…9).
// test/meni-precice.test.js čuva ovo.
function buildMenu() {
    const isMac = process.platform === 'darwin';
    const template = [
        ...(isMac ? [{ label: app.name, submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'quit' }] }] : []),
        { label: 'Aplikacija', submenu: [
            { label: 'Osvjezi', accelerator: 'F5', click: (_stavka, p) => osvjeziProzor(p || mainWindow) },
            { type: 'separator' },
            { label: 'Provjeri ažuriranja', click: () => {
                // v4.0.1: rucna provjera daje vidljiv rezultat (azurni / dostupno / greska); nova verzija → pitanje (PLT-39)
                if (azuriranje) azuriranje.rucnaProvjera();
            }},
            { label: 'Probne verzije (beta)', type: 'checkbox', checked: kanalAzuriranja() === azuriranjeLib.KANALI.BETA, click: (stavka) => promijeniKanal(stavka) },
            { type: 'separator' },
            { label: 'DevTools', accelerator: 'CmdOrCtrl+Shift+I', click: (_stavka, p) => { const w = p || mainWindow; if (w) w.webContents.toggleDevTools(); } },
            { type: 'separator' },
            { label: 'Info o serveru', click: async () => {
                const url = trenutniServer();
                const uredjaj = trenutnePostavkeFiskalnog();
                const ceka = cekaServer();
                const podaci = `${nazivFirme() ? `Firma: ${nazivFirme()}\n` : ''}Server: ${url || 'nije postavljen'}\nVeza: ${url && url.startsWith('https://') ? 'šifrovana (https)' : 'nešifrovana'}\n${trenutnaPauza() ? 'Stanje firme: pauzirana (samo pregled, bez nove prodaje)\n' : ''}Verzija aplikacije: ${app.getVersion()}${kanalAzuriranja() === azuriranjeLib.KANALI.BETA ? ' (beta kanal)' : ''}
Fiskalni uređaj (Tring Fiscal Server): ${uredjaj.host}:${uredjaj.port}${uredjaj.izvor === 'sacuvano' ? '' : ' (zadano)'}
Baza kase: ${posKes.spreman() ? 'otvorena' : 'NIJE otvorena'}
Čeka slanje serveru: ${ceka.nepoznato ? 'ne zna se (baza kase nije otvorena)' : `računa ${ceka.racuna}, smjena ${ceka.smjena}`}`;
                const r = await dialog.showMessageBox(mainWindow, {
                    type: 'info',
                    title: 'Server firme',
                    message: `${NAZIV_PROIZVODA} — server firme`,
                    detail: podaci,
                    buttons: ['U redu', 'Kopiraj podatke'],
                    defaultId: 0,
                    cancelId: 0,
                    noLink: true
                }).catch(() => ({ response: 0 }));
                if (r.response === 1) clipboard.writeText(podaci);
            }},
            { label: 'Na ovaj fiskalni uređaj štampaju i drugi računari', type: 'checkbox', checked: uredjajSeDijeli(), click: (stavka) => promijeniDijeljenje(stavka) },
            { label: 'Otvori dnevnik rada', click: () => { dnevnik.upisi('Dnevnik otvoren iz menija'); shell.showItemInFolder(dnevnik.putanja()); } },
            { label: 'Promijeni firmu…', click: async () => {
                const r = await dialog.showMessageBox(mainWindow, {
                    type: 'question',
                    title: 'Promijeni firmu',
                    message: 'Povezati ovaj računar s drugom firmom?',
                    detail: `Sada: ${nazivFirme() ? `${nazivFirme()} (${trenutniServer()})` : (trenutniServer() || 'nije postavljen')}\n\nTreba samo kad se aplikacija instalira za drugu firmu ili se firma seli na drugi server.`,
                    buttons: ['Promijeni', 'Odustani'],
                    defaultId: 1,
                    cancelId: 1
                });
                if (r.response === 0) otvoriPovezivanje();
            }},
            ...(!isMac ? [{ type: 'separator' }, { role: 'quit', label: 'Zatvori' }] : [])
        ]},
        { label: 'Prikaz', submenu: [
            { role: 'resetZoom', label: 'Normalna velicina' },
            { role: 'zoomIn', label: 'Povecaj' },
            { role: 'zoomOut', label: 'Smanji' },
            { type: 'separator' },
            // bez uloge „togglefullscreen": uloga nosi F11, a F-tipke pripadaju ERP-u
            { label: 'Puni ekran', click: () => { if (mainWindow) mainWindow.setFullScreen(!mainWindow.isFullScreen()); } }
        ]}
    ];
    return Menu.buildFromTemplate(template);
}

// ==========================================
// APP LIFECYCLE
// ==========================================
app.whenReady().then(() => {
    if (!PRVI_PROGRAM) return;
    Menu.setApplicationMenu(buildMenu());
    dnevnik.upisi('Program pokrenut', `verzija ${app.getVersion()}, ${process.platform} ${require('os').release()}`);
    // Kamera (barkod), obavijesti, ostava… samo serveru firme i lokalnim ekranima — ne tuđem sadržaju ugrađenom u stranicu
    session.defaultSession.setPermissionRequestHandler((wc, _dozvola, odgovor, detalji) =>
        odgovor(smijeDozvolu((detalji && detalji.requestingUrl) || (wc ? wc.getURL() : ''), { server: trenutniServer(), lokalni: LOKALNI_EKRANI })));
    session.defaultSession.on('will-download', (_e, stavka, wc) => zatvoriPrazanPoslijePreuzimanja(stavka, wc));
    // Prvi start (nova instalacija ili 4.6.0 poslije 4.1.x): zapis bez adrese, da odluka „stara/nova" pada samo jednom — ekran za
    // povezivanje dalje sam pita šifru firme. 4.6.0 (odluka 10): stara instalacija više ne ide tiho na server jedne firme; pamti se
    // samo trag prelaza (ekran kaže da je aplikacija ažurirana). Ništa od ovoga ne smije spriječiti otvaranje prozora.
    if (!process.env.STT_SERVER_URL && !fs.existsSync(KONFIG())) {
        try { snimiAdresu(null, STARA_INSTALACIJA ? { prelaz_sa: STARI_SERVER } : {}); }
        catch (e) { if (process.argv.includes('--dev')) console.error('prvi start:', e.message); }
    }
    createWindow();
    if (DIMNI_TEST) return pokreniDimniTest();   // bez ažuriranja i bez provjere pauze — samo prozor, baza kase i mostovi
    setupAutoUpdater();
    pratiPrijavu();
    setInterval(() => { osvjeziPauzu(); }, 5 * 60 * 1000);   // F8: pauza se vidi i dok je ekran otvoren (bez novog učitavanja)
    setInterval(() => { pustiLokalnuKasuKadServerRadi(); }, 15 * 1000);
    setInterval(() => { osvjeziLjuskuUPozadini(); }, 5 * 60 * 1000);   // sama pazi na 30 min; kopija ekrana kase ostaje svježa i kad se kasa ne gasi

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
});

// PLT-22: dimni test — čeka učitavanje i prikaz glavnog prozora, provjeri bazu kase i mostove, ispiše rezultat i ugasi aplikaciju.
function pokreniDimniTest() {
    const dimni = require('./lib/dimni-test');
    const stanje = { verzija: app.getVersion(), electron: process.versions.electron, spakovana: app.isPackaged, nazivProizvoda: NAZIV_PROIZVODA };
    let gotovo = false;
    const kraj = (kod, rez) => {
        if (gotovo) return;
        gotovo = true;
        for (const r of rez.redovi) console.log(r);
        // i u fajl profila: na Windowsu ispis GUI aplikacije zna ne stići do cijevi — scripts/dimni-test.js čita i fajl
        try { fs.writeFileSync(path.join(DIMNI_PROFIL, 'dimni-rezultat.txt'), rez.redovi.join('\n') + '\n'); } catch { /* ispis je dovoljan */ }
        try { const b = posKes.baza(); if (b) b.close(); } catch { /* svejedno se gasi */ }
        app.exit(kod);
    };
    const rok = setTimeout(() => kraj(2, dimni.ocijeni({ ...stanje, greskaUcitavanja: `rok ${dimni.ROK_MS / 1000} s istekao` })), dimni.ROK_MS);
    const prikazan = new Promise((r) => { if (mainWindow.isVisible()) r(); else mainWindow.once('show', r); });
    const ucitan = new Promise((r) => {
        mainWindow.webContents.once('did-finish-load', () => r({ ucitan: true }));
        mainWindow.webContents.once('did-fail-load', (_e, kod, opis) => r({ ucitan: false, greskaUcitavanja: `${kod} ${opis}` }));
    });
    ucitan.then(async (u) => {
        if (u.ucitan) await Promise.race([prikazan, new Promise((r) => setTimeout(r, 10000))]);
        let mostovi = null;
        try { mostovi = await mainWindow.webContents.executeJavaScript(dimni.IZRAZ_MOSTOVA); } catch { mostovi = null; }
        const upis = dimni.provjeriUpis(posKes.baza());
        clearTimeout(rok);
        const rez = dimni.ocijeni({ ...stanje, ...u, vidljiv: mainWindow.isVisible(), url: mainWindow.webContents.getURL(), naslov: mainWindow.getTitle(),
            kesSpreman: posKes.spreman(), greskaKesa: posKes.spreman() ? '' : 'baza kase (node:sqlite) se nije otvorila',
            kesUpis: upis.ok, greskaUpisa: upis.greska, mostovi });
        kraj(rez.ok ? 0 : 1, rez);
    });
}

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
});
