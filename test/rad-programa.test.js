// 4.8.0-beta.5 — rad programa na kasi izvan samog uređaja: zatvaranje tokom štampe, pad ekrana, prozori i linkovi, veličina prozora,
// dnevnik rada, oštećena baza kase, promjena firme s neposlanim računima, server koji se podiže, povremena provjera ažuriranja.
// Čista logika (lib/*) + provjera da je main.js stvarno koristi.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8').split(/\r?\n/).filter((r) => !r.trim().startsWith('//')).join('\n');
const folder = (ime) => fs.mkdtempSync(path.join(os.tmpdir(), `rad-${ime}-`));

test('RAD.1 program radi jednom: drugo pokretanje se gasi i pokaže otvoren prozor', () => {
    assert.match(main, /const PRVI_PROGRAM = DIMNI_TEST \|\| app\.requestSingleInstanceLock\(\);/);
    assert.match(main, /if \(!PRVI_PROGRAM\) app\.exit\(0\);/);
    assert.match(main, /app\.on\('second-instance',[\s\S]{0,250}mainWindow\.focus\(\)/);
    assert.match(main, /app\.whenReady\(\)\.then\(\(\) => \{\s*if \(!PRVI_PROGRAM\) return;/, 'drugi program ne smije ni otvoriti bazu kase');
    const brava = main.indexOf('requestSingleInstanceLock');
    for (const p of ["app.setPath('userData', process.env.AIERP_USER_DATA)", "app.setPath('userData', DIMNI_PROFIL)"]) assert.ok(main.indexOf(p) < brava, 'brava važi po profilu → poslije setPath');
});

test('RAD.2 štampa u toku: kadZavrsi čeka zadnji poziv; greška poziva ne ostavlja brojač', async () => {
    const s = require('../lib/stampa-u-toku').napraviPracenje();
    assert.equal(s.uToku(), false);
    await s.kadZavrsi();
    let pusti; const cekanje = new Promise((r) => { pusti = r; });
    const a = s.prati(async (x) => { await cekanje; return x * 2; })(21);
    const b = s.prati(async () => { throw new Error('uređaj'); })();
    assert.equal(s.uToku(), true);
    await assert.rejects(b, /uređaj/);
    assert.equal(s.uToku(), true, 'prvi još traje');
    let gotovo = false; const k = s.kadZavrsi().then(() => { gotovo = true; });
    await new Promise((r) => setImmediate(r));
    assert.equal(gotovo, false);
    pusti();
    assert.equal(await a, 42);
    await k;
    assert.equal(s.uToku(), false);
});

test('RAD.3 svaka komanda koja štampa ili mijenja stanje uređaja drži program otvorenim; čitanja ne', () => {
    const red = (k) => main.split('\n').find((l) => l.includes(`ipcMain.handle('${k}'`)) || '';
    for (const k of ['fiskalizuj', 'reklamiraj', 'naplati', 'duplikat', 'periodicni', 'presjek', 'dnevni', 'unos-novca', 'povrat-novca']) assert.match(red(`fiskalni:${k}`), /stampaHandler\(/, k);
    for (const k of ['test', 'status', 'osnovne', 'rezim']) assert.match(red(`fiskalni:${k}`), /fiskalniHandler\(/, k);
    assert.match(main, /mainWindow\.on\('close', \(event\) => \{[\s\S]{0,300}sacekajStampu\(event\);/);
    assert.match(main, /prijeInstalacije: async \(\) => \{[\s\S]{0,220}stampa\.zaustavi\(\);\s*pitanjeRacuna\.zatvori\(\);\s*await stampa\.kadZavrsi\(\);/);
    assert.match(main, /function sacekajStampu\(event\) \{\s*stampa\.zaustavi\(\);\s*pitanjeRacuna\.zatvori\(\);/);
});

test('RAD.4 pad ekrana: sam učita do 3 puta u 5 minuta, poslije pita', () => {
    const { odlukaPoslijePada, PROZOR_MS } = require('../lib/pad-ekrana');
    let p = []; const radnje = [];
    for (const t of [0, 1000, 2000, 3000]) { const o = odlukaPoslijePada(p, t); p = o.padovi; radnje.push(o.radnja); }
    assert.deepEqual(radnje, ['ucitaj', 'ucitaj', 'ucitaj', 'pitaj']);
    assert.equal(odlukaPoslijePada(p, 3000 + PROZOR_MS).radnja, 'ucitaj', 'stari padovi se ne broje');
    assert.match(main, /on\('render-process-gone', \(_e, detalji\) => \{ ekranSeSrusio\(detalji\); \}\)/);
});

test('RAD.5 prozori i linkovi: samo server firme u aplikaciji, poznate adrese vani, ostalo nikud', () => {
    const { odlukaAdrese, smijeDozvolu } = require('../lib/granice-prozora');
    const lokalni = 'file:///C:/Program%20Files/aiERP/resources/app.asar/';
    const o = { server: 'https://abc.aierp.ba', lokalni };
    const g = (u) => odlukaAdrese(u, { ...o, prozor: 'glavni' });
    const d = (u) => odlukaAdrese(u, { ...o, prozor: 'dodatni' });
    assert.equal(g('https://abc.aierp.ba/pos'), 'ostani');
    assert.equal(g(lokalni + 'offline.html'), 'ostani');
    assert.equal(g('file:///C:/Windows/win.ini'), 'odbij');
    assert.equal(g('about:blank'), 'odbij');
    // link „u novom prozoru" na isti server ostaje u aplikaciji (korisnik je prijavljen) — do beta.4 je išao u pregledač
    assert.equal(d('https://abc.aierp.ba/woo_narudzbe'), 'ostani');
    assert.equal(d('https://abc.aierp.ba/api/v1/ljudi/bolovanja/dani?mjesec=2026-12&izvoz=xlsx'), 'ostani');
    for (const u of ['', 'about:blank', 'data:text/html,x', 'blob:https://abc.aierp.ba/1-2-3']) assert.equal(d(u), 'ostani', u || 'prazan');
    assert.equal(d('blob:https://drugi.ba/1'), 'odbij');
    assert.equal(d(lokalni + 'povezivanje.html'), 'odbij', 'stranica ne smije otvoriti lokalni ekran s mostom za adresu servera');
    for (const f of [g, d]) {
        for (const u of ['https://dobavljac.ba/a', 'http://dobavljac.ba', 'mailto:a@b.ba', 'tel:+38733123456']) assert.equal(f(u), 'vani', u);
        for (const u of ['ms-settings:network', 'javascript:alert(1)', 'file://server/dijeljeno/x.exe', 'search-ms:query=x', 'https://abc.aierp.ba.zlo.ba:x']) assert.equal(f(u), 'odbij', u);
        assert.equal(f('https://abc.aierp.ba.zlo.ba/'), 'vani', 'slična adresa nije server firme');
    }
    assert.equal(odlukaAdrese('https://abc.aierp.ba', { server: null, prozor: 'glavni' }), 'vani', 'bez firme ništa sa mreže ne ostaje u prozoru');
    assert.equal(smijeDozvolu('https://abc.aierp.ba/scan', o), true);
    assert.equal(smijeDozvolu(lokalni + 'povezivanje.html', o), true);
    assert.equal(smijeDozvolu('https://youtube.com/embed/1', o), false);
    assert.equal(smijeDozvolu('', o), false);
    // main.js: jedan put za sve prozore, i za one koje otvori stranica
    assert.match(main, /did-create-window', \(dijete, \{ url \}\) => \{\s*ogradiProzor\(dijete, vrstaProzora\(url, \{ server: trenutniServer\(\) \}\)\);/);
    const ograda = main.slice(main.indexOf('function ogradiProzor('), main.indexOf('function osvjeziProzor('));
    assert.equal((ograda.match(/shell\.openExternal\(/g) || []).length, 3, 'link, preusmjerenje, novi prozor');
    assert.equal((main.match(/shell\.openExternal\(/g) || []).length, 3, 'otvaranje vani samo iz ogradiProzor');
    assert.match(main, /setPermissionRequestHandler\(/);
});

test('RAD.6 veličina prozora se pamti; manji ekran → preko cijelog; isključen drugi monitor → bez starog mjesta', () => {
    const p = require('../lib/prozor');
    const veliki = [{ x: 0, y: 0, width: 1920, height: 1040 }];
    assert.deepEqual(p.pocetneMjere(null, veliki), { width: 1400, height: 900, uvecan: false });
    assert.equal(p.pocetneMjere(null, [{ x: 0, y: 0, width: 1366, height: 728 }]).uvecan, true, 'kasa 1366×768: ranije prozor veći od ekrana');
    const dir = folder('prozor');
    assert.equal(p.procitaj(dir), null);
    p.sacuvaj(dir, { mjere: { x: 2000, y: 50, width: 1200, height: 800 }, uvecan: true });
    const z = p.procitaj(dir);
    assert.deepEqual(p.pocetneMjere(z, [...veliki, { x: 1920, y: 0, width: 1920, height: 1040 }]), { width: 1200, height: 800, x: 2000, y: 50, uvecan: true });
    assert.deepEqual(p.pocetneMjere(z, veliki), { width: 1200, height: 800, uvecan: true });
    fs.writeFileSync(path.join(dir, p.IME), 'nije json');
    assert.deepEqual(p.pocetneMjere(p.procitaj(dir), veliki), { width: 1400, height: 900, uvecan: false });
    fs.rmSync(dir, { recursive: true, force: true });
});

test('RAD.7 dnevnik: jedan red po događaju, ograničena veličina, nikad ne baca', () => {
    const { napraviDnevnik, IME, IME_STARI } = require('../lib/dnevnik');
    const dir = folder('dnevnik');
    const d = napraviDnevnik({ dir: () => dir, sada: () => new Date(2027, 0, 4, 8, 5, 9).getTime(), maks: 200 });
    assert.equal(d.upisi('Ekran se srušio', 'oom\n(5)'), true);
    assert.equal(fs.readFileSync(path.join(dir, IME), 'utf8'), '2027-01-04 08:05:09  Ekran se srušio — oom (5)\n');
    for (let i = 0; i < 10; i++) d.upisi('x'.repeat(60));
    assert.ok(fs.existsSync(path.join(dir, IME_STARI)));
    assert.ok(fs.statSync(path.join(dir, IME)).size < 400);
    const zauzeto = path.join(dir, 'fajl'); fs.writeFileSync(zauzeto, '');
    assert.equal(napraviDnevnik({ dir: () => zauzeto }).upisi('a'), false, 'folder koji ne postoji/ne može → bez greške');
    fs.rmSync(dir, { recursive: true, force: true });
    for (const m of main.matchAll(/dnevnik\.upisi\(([^\n]*)/g)) assert.doesNotMatch(m[1], /\bpin\b|payload|kupac|stavke/i, m[0]);
});

test('RAD.8 oštećena baza kase: prepozna se, skloni (ne briše) i nova radi; „spremna" samo kad se stvarno otvorila', () => {
    const posKes = require('../lib/pos-kes');
    const dir = folder('baza');
    const f = path.join(dir, 'pos-kes.db');
    fs.writeFileSync(f, 'ovo nije baza '.repeat(500));
    let greska = null;
    try { posKes.init(dir); } catch (e) { greska = e; }
    assert.ok(greska, 'init mora javiti grešku');
    assert.equal(posKes.ostecena(greska), true, greska.message);
    assert.equal(posKes.spreman(), false, 'do beta.4: true, pa je kasa mislila da baza radi');
    const cilj = posKes.skloniOstecenu(dir, new Date('2027-01-04T07:30:00Z'));
    assert.equal(path.basename(cilj), 'pos-kes-ostecena-20270104073000.db');
    assert.match(fs.readFileSync(cilj, 'utf8'), /^ovo nije baza/, 'stari fajl ostaje netaknut');
    assert.equal(posKes.init(dir), true);
    posKes.dodajURed({ lokalni_uid: 'nova-1', skladiste_id: 1 });
    assert.equal(posKes.nesinhronizovaniBroj(), 1);
    posKes.zatvori();
    for (const e of [new Error('database is locked'), Object.assign(new Error('unable to open database file'), { errcode: 14 }), new Error('disk is full'), null]) assert.equal(posKes.ostecena(e), false);
    fs.rmSync(dir, { recursive: true, force: true });
    assert.match(main, /mainWindow\.once\('ready-to-show',[\s\S]{0,400}javiGreskuBaze\(\)/);
});

test('RAD.9 broj računa koji čekaju ne broji fakture, storna i naknadnu fiskalizaciju (server ih dobija drugim putem)', () => {
    const posKes = require('../lib/pos-kes');
    const dir = folder('broj');
    posKes.init(dir);
    posKes.pripremiNaplatu({ lokalni_uid: 'mp-1', kanal: 'mp', payload: {} });
    posKes.pripremiNaplatu({ lokalni_uid: 'vp-1', kanal: 'fiskalizovano', payload: {} });
    posKes.upisiRezultat('vp-1', { stanje: 'fiskalizovan_lokalno', fiskalni_broj: '7' });
    assert.equal(posKes.nesinhronizovaniBroj(), 1);
    posKes.zatvori();
    fs.rmSync(dir, { recursive: true, force: true });
});

test('RAD.10 promjena firme dok računi čekaju: pita, zadano ostaje; bez zaostatka ili na istoj adresi ne pita', () => {
    const { pitanjeZaPromjenu: p } = require('../lib/promjena-firme');
    const a = 'https://abc.aierp.ba'; const b = 'https://xyz.aierp.ba';
    assert.equal(p({ stara: a, nova: b, racuna: 0, smjena: 0 }), null);
    assert.equal(p({ stara: a, nova: a, racuna: 5 }), null);
    assert.equal(p({ stara: null, nova: b, racuna: 5 }), null, 'prvo povezivanje');
    const q = p({ stara: a, nova: b, naziv: 'Primjer', racuna: 21, smjena: 2 });
    assert.match(q.detail, /Čeka slanje: 21 račun i 2 smjene \(Primjer\)\./);
    assert.equal(q.buttons[q.defaultId], 'Odustani');
    assert.equal(q.cancelId, 0);
    assert.match(p({ stara: a, nova: b, racuna: 3 }).detail, /3 računa\./);
    // „Promijeni firmu" briše adresu — povezivanje i dalje mora znati čiji su računi
    assert.match(main, /prethodna_adresa: dosadasnja/);
    assert.match(main, /const pitanje = pitanjeZaPromjenu\(\{ stara: dosadasnja, nova: n\.url/);
    assert.ok(main.indexOf('const pitanje = pitanjeZaPromjenu(') < main.indexOf('snimiAdresu(n.url,'), 'pitanje prije snimanja nove adrese');
    assert.match(main, /dosadasnja !== n\.url\) \{[\s\S]{0,1000}kasaOffline\.obrisiRadnike\(\)/);
});

test('RAD.11 server se podiže (502/503/504) → isti put kao bez interneta; ostale stranice i tuđe adrese ne', () => {
    const { serverSePodize: s } = require('../lib/lokalna-kasa');
    const srv = 'https://abc.aierp.ba';
    for (const k of [500, 502, 503, 504]) assert.equal(s(srv, `${srv}/pos`, k), true);
    for (const k of [200, 304, 401, 404, 423, 0, undefined]) assert.equal(s(srv, `${srv}/`, k), false);
    assert.equal(s(srv, 'https://drugi.ba/', 502), false);
    assert.equal(s(srv, 'file:///offline.html', 502), false);
});

test('RAD.12 obnova prijave dok se server podiže (502) nije „server nije prihvatio prijavu"', async () => {
    const ko = require('../lib/kasa-offline');
    const sesija = { radnik_id: 6, pin: Buffer.from('1234') };
    const r = await ko.obnoviPrijavu({ server: 'https://abc.aierp.ba', sesija, dohvati: async () => ({ ok: false, status: 502, json: null }) });
    assert.equal(r.error, 'bez_veze');
    assert.equal(r.poruka, undefined);
    const o = await ko.obnoviPrijavu({ server: 'https://abc.aierp.ba', sesija, dohvati: async () => ({ ok: false, status: 401, json: { error: 'pogresan_pin' } }) });
    assert.equal(o.error, 'pogresan_pin');
});

function lazniUpdater() {
    const u = new EventEmitter();
    Object.assign(u, { provjera: 0, gasenja: 0, checkForUpdates() { this.provjera++; return Promise.resolve(null); }, downloadUpdate: () => Promise.resolve(), quitAndInstall() { this.gasenja++; } });
    return u;
}
test('RAD.13 provjera ažuriranja i dok program radi: svakih 6 h, samo kad niko ne radi na računaru', async () => {
    const { napraviAzuriranje, POVREMENO_MS } = require('../lib/azuriranje');
    const u = lazniUpdater(); let t = 1e12;
    const a = napraviAzuriranje({ autoUpdater: u, dialog: { showMessageBox: async () => ({ response: 1 }) }, prozor: () => null, verzijaAplikacije: () => '4.8.0', sada: () => t });
    await a.provjeri();
    t += POVREMENO_MS - 1; await a.povremeno(9999);
    assert.equal(u.provjera, 1, 'prije isteka 6 h ne');
    t += 2; await a.povremeno(10);
    assert.equal(u.provjera, 1, 'neko radi na kasi → ne sada');
    await a.povremeno(300);
    assert.equal(u.provjera, 2);
    await a.povremeno(300);
    assert.equal(u.provjera, 2);
    assert.match(main, /setInterval\(\(\) => \{ azuriranje\.povremeno\(powerMonitor\.getSystemIdleTime\(\)\); \}/);
});

test('RAD.14 „Instaliraj sada" čeka da uređaj odgovori prije gašenja programa', async () => {
    const { napraviAzuriranje } = require('../lib/azuriranje');
    const u = lazniUpdater(); let pusti; const zapisano = [];
    napraviAzuriranje({ autoUpdater: u, dialog: { showMessageBox: async () => ({ response: 0 }) }, prozor: () => null, verzijaAplikacije: () => '4.8.0',
        prijeInstalacije: () => new Promise((r) => { pusti = r; }), zabiljezi: (x) => zapisano.push(x) });
    u.emit('update-downloaded', { version: '4.8.1' });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(u.gasenja, 0, 'račun je još kod uređaja');
    pusti();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(u.gasenja, 1);
    u.emit('error', new Error('net::ERR_FAILED'));
    assert.deepEqual(zapisano, ['net::ERR_FAILED'], 'greška ažuriranja ostaje u dnevniku');
});

// ---- Nalazi nezavisnog pregleda 28.12.2026 ----
test('RAD.15 „Pri zatvaranju aplikacije" stvarno instalira: pravi electron-updater se prijavi na gašenje i poslije izbora korisnika', async () => {
    const Module = require('node:module');
    const orig = Module._load;
    Module._load = function (r, ...x) { return r === 'electron' ? { app: {}, autoUpdater: { emit() {} }, session: { fromPartition: () => ({}) } } : orig.call(this, r, ...x); };
    let BaseUpdater; let AppUpdater;
    try {
        ({ BaseUpdater } = require('electron-updater/out/BaseUpdater.js'));
        ({ AppUpdater } = require('electron-updater/out/AppUpdater.js'));
    } finally { Module._load = orig; }
    const naGasenje = []; let instalirano = 0;
    const app = { version: '4.8.0', name: 'x', isPackaged: true, appUpdateConfigPath: '/x', userDataPath: os.tmpdir(), baseCachePath: os.tmpdir(), whenReady: () => Promise.resolve(), quit() {}, onQuit: (h) => naGasenje.push(h) };
    class U extends BaseUpdater { constructor() { super(null, app); } doInstall() { instalirano++; return true; } get installerPath() { return '/x/Setup.exe'; } }
    const { napraviAzuriranje } = require('../lib/azuriranje');
    const preuzmi = AppUpdater.prototype.executeDownload;
    AppUpdater.prototype.executeDownload = async (o) => { await o.done({ version: '4.9.0', downloadedFile: '/x/Setup.exe' }); };
    try {
        const u = new U(); u.on('error', () => {});
        u.downloadedUpdateHelper = { file: '/x/Setup.exe', downloadedFileInfo: { isAdminRightsRequired: false } };
        napraviAzuriranje({ autoUpdater: u, dialog: { showMessageBox: async () => ({ response: 1 }) }, prozor: () => null, verzijaAplikacije: () => '4.8.0' });
        await u.executeDownload({});
        await new Promise((r) => setTimeout(r, 20));
        naGasenje.forEach((h) => h(0));
        assert.equal(instalirano, 1, 'do beta.4: 0 — korisnik je izabrao, a nova verzija se nikad nije instalirala');
    } finally { AppUpdater.prototype.executeDownload = preuzmi; }
});

test('RAD.16 lokalna kasa bez prijave: F5 i povratak servera vode na ekran sa servera', () => {
    assert.match(main, /function osvjeziProzor\(p\) \{[\s\S]{0,200}lokalnaKasaAktivna && !offlineSesija\) \{ ugasiLokalnuKasu\(\); ucitajServer\(\); return; \}/);
    assert.match(main, /label: 'Osvjezi', accelerator: 'F5', click: \(_stavka, p\) => osvjeziProzor\(p \|\| mainWindow\)/);
    assert.match(main, /setInterval\(\(\) => \{ pustiLokalnuKasuKadServerRadi\(\); \}, 15 \* 1000\)/);
    const f = main.slice(main.indexOf('async function pustiLokalnuKasuKadServerRadi'), main.indexOf('function ugasiLokalnuKasu'));
    assert.match(f, /\|\| offlineSesija \|\|/, 'prijavljenog radnika bez interneta ne dira');
    assert.match(f, /bypassCustomProtocolHandlers: true/, 'pita server, ne kopiju s diska');
});

test('RAD.17 nesačuvan unos: X, „Zatvori" i F5 pitaju umjesto da ne urade ništa; pitanje ne zaustavlja odgovor uređaja', () => {
    const f = main.slice(main.indexOf("wc.on('will-prevent-unload'"), main.indexOf('function osvjeziProzor('));
    assert.ok(f.length > 100, 'rukovalac postoji');
    assert.match(f, /Imaš unos koji nije sačuvan\./);
    assert.match(f, /defaultId: 0, cancelId: 0/, 'Esc i Enter čuvaju unos');
    assert.match(f, /pustiStampu\(\);/, 'odustao od zatvaranja → kasa smije dalje štampati');
    assert.doesNotMatch(main, /showMessageBoxSync/);
    assert.match(main, /if \(instalacija === 'gasi' \|\| pustiUnos\.delete\(id\)\) \{ event\.preventDefault\(\); return; \}/);
});

test('RAD.18 dodatni prozor servera ima most kao glavni, a prozor za štampu nema; preusmjerenje ide istim pravilom', () => {
    const { vrstaProzora: v, odlukaAdrese } = require('../lib/granice-prozora');
    const server = 'https://abc.aierp.ba';
    for (const u of [`${server}/pos`, `${server}/api/v1/x?izvoz=xlsx`]) assert.equal(v(u, { server }), 'server', u);
    for (const u of ['', 'about:blank', `blob:${server}/1`, 'data:text/html,x', 'https://drugi.ba/', 'https://abc.aierp.ba.zlo.ba/']) assert.equal(v(u, { server }), 'dodatni', u);
    assert.equal(v(`${server}/pos`, {}), 'dodatni', 'bez firme nema mosta');
    const s = (u) => odlukaAdrese(u, { server, lokalni: 'file:///C:/app/', prozor: 'server' });
    assert.equal(s(`${server}/artikli`), 'ostani');
    for (const u of ['about:blank', 'data:text/html,x', 'file:///C:/app/povezivanje.html']) assert.equal(s(u), 'odbij', u);
    assert.equal(s('https://drugi.ba/'), 'vani');
    assert.match(main, /=== 'server'\s*\? \{ action: 'allow', overrideBrowserWindowOptions: \{ webPreferences: \{ preload: path\.join\(__dirname, 'preload\.js'\) \} \} \}/);
    assert.match(main, /wc\.on\('will-redirect', \(event, url, _uMjestu, glavniOkvir\) => \{\s*if \(glavniOkvir === false\) return;/);
    assert.match(main, /for \(const p of BrowserWindow\.getAllWindows\(\)\) if \(p !== mainWindow\) p\.destroy\(\);/, 'promjena firme zatvori prozore dosadašnje');
});

test('RAD.19 promjena firme kad baza kase nije otvorena: ne zna se šta čeka → pita', () => {
    const { pitanjeZaPromjenu: p } = require('../lib/promjena-firme');
    const q = p({ stara: 'https://a.ba', nova: 'https://b.ba', nepoznato: true });
    assert.match(q.message, /Baza kase na ovom računaru nije otvorena/);
    assert.equal(q.buttons[q.defaultId], 'Odustani');
    assert.equal(p({ stara: null, nova: 'https://b.ba', nepoznato: true }), null, 'prvo povezivanje');
    assert.match(main, /function cekaServer\(\) \{\s*if \(!posKes\.spreman\(\)\) return \{ racuna: 0, smjena: 0, nepoznato: true \};/);
});

test('RAD.20 zapamćen prozor nikad nije veći od ekrana na kojem se otvara', () => {
    const { pocetneMjere: m } = require('../lib/prozor');
    const mali = { x: 0, y: 0, width: 1366, height: 728 }; const veliki = { x: 1366, y: 0, width: 2560, height: 1400 };
    assert.deepEqual(m({ width: 2400, height: 1300, x: 1400, y: 20 }, [mali]), { width: 1366, height: 728, uvecan: false }, 'veliki monitor isključen');
    assert.deepEqual(m({ width: 2400, height: 1300, x: 1400, y: 20 }, [mali, veliki]), { width: 2400, height: 1300, x: 1400, y: 20, uvecan: false });
    assert.deepEqual(m({ width: 1600, height: 700, x: 10, y: 10 }, [mali]), { width: 1366, height: 700, x: 0, y: 10, uvecan: false }, 'smanjena rezolucija');
});

test('RAD.21 „Na ovaj fiskalni uređaj štampaju i drugi računari": izbor je u konfiguraciji računara i čita ga most', () => {
    assert.match(main, /label: 'Na ovaj fiskalni uređaj štampaju i drugi računari', type: 'checkbox', checked: uredjajSeDijeli\(\)/);
    assert.match(main, /const uredjajSeDijeli = \(\) => konfiguracija\(\)\.dijeljen_uredjaj === true;/);
    assert.match(main, /napraviMost\(\{ drajver: fiskalni, posKes, dijeliSeUredjaj: uredjajSeDijeli, pitajOdluku:/);
    assert.match(main, /dijeljen_uredjaj \? \{ dijeljen_uredjaj \} : \{\}/, 'preživi promjenu firme');
});

// Drugi pregled, 28.12.2026. Ponašanje u pravom prozoru: scripts nisu dio paketa, pa ovdje samo čuvamo da veze u main.js postoje.
test('RAD.22 „Vrati me na unos" zaboravi otkazanu radnju; stranica koja se sama osvježi ne gasi program', () => {
    const blok = main.slice(main.indexOf("wc.on('will-prevent-unload'"), main.indexOf('dialog.showMessageBox(p, {'));
    assert.match(blok, /const radi = radnjeProzora\.get\(id\) \|\| \(\(\) => \{ wc\.reload\(\); \}\);[^\n]*\n\s*radnjeProzora\.delete\(id\);/);
});
test('RAD.23 lokalna kasa se skida šemom kojom je postavljena, a kopija ekrana se uvijek uzima sa servera', () => {
    assert.match(main, /semaLokalneKase = sema;\s*lokalnaKasaAktivna = true;/);
    assert.match(main, /protocol\.unhandle\(semaLokalneKase\)/);
    assert.match(main, /AbortSignal\.timeout\(20000\), bypassCustomProtocolHandlers: true \}\);/);
    assert.match(main, /ugasiLokalnuKasu\(\);[^\n]*\n\s*if \(mainWindow\) mainWindow\.loadURL\(n\.url\);/, 'povezivanje: ekran ide sa servera');
});
test('RAD.24 ručna prijava poslije rada bez interneta završava prijavu bez interneta; tiha obnova je ne okida', () => {
    const blok = main.slice(main.indexOf('function pratiPrijavu()'), main.indexOf("ipcMain.handle('kasa:odjava'"));
    assert.match(blok, /cookies\.on\('changed'/);
    assert.match(blok, /uklonjen \|\| !offlineSesija \|\| obnovaPrijave \|\| !kasaOffline\.jePunaPrijava\(kolacic, server\)/);
    assert.match(blok, /offlineSesija = kasaOffline\.ocistiSesiju\(offlineSesija\);[\s\S]*ugasiLokalnuKasu\(\);/);
    assert.match(main, /obnovaPrijave = true;[\s\S]{0,700}finally\(\(\) => \{ obnovaPrijave = false; \}\)/);
    assert.match(main, /setupAutoUpdater\(\);\s*pratiPrijavu\(\);/);
});
test('RAD.25 ponovljen pokušaj instalacije poništi rok prethodnog; nov prozor preusmjeren vani ne ostaje prazan', () => {
    assert.match(main, /clearTimeout\(rokInstalacije\);[\s\S]{0,400}rokInstalacije = setTimeout\(instalacijaPrekinuta, 60000\)/);
    assert.match(main, /if \(!ucitano\) setImmediate\(\(\) => \{ if \(!p\.isDestroyed\(\)\) p\.close\(\); \}\);/);
});
test('RAD.26 baza firme vraćena na nulu: kasa to sazna iz /api/ping i skloni stare zapise; promjena firme takođe', () => {
    assert.match(main, /url === server \+ '\/api\/ping'[\s\S]{0,80}provjeriBazuFirme\(json, Date\.parse\(odg\.headers\.get\('date'\)/);
    const blok = main.slice(main.indexOf('function provjeriBazuFirme('), main.indexOf('let provjeraPauzeUToku'));
    assert.match(blok, /Date\.now\(\) - satServera[\s\S]*posKes\.skloniStaruBazu\(nastala \+ razlika - 10 \* 60000\)[\s\S]*writeFileSync/, 'sat kase koji kasni ne sklanja važeće zapise; datum baze se pamti tek poslije sklanjanja');
    assert.match(blok, /!fiskalniMost\.sveUpisano\(\)\) return 0;/, 'rezultat koji još nije na disku pripada staroj bazi');
    // zapis bi odgovorio umjesto uređaja → prvo pitanje serveru; ispravljen JIB prolazi samo kad je server upravo potvrdio istu bazu
    assert.match(main, /if \(!fiskalniMost\.trebaProvjeruBaze\(p\)\) return fiskalniMost\.naplati\(p, \{ primljeno \}\);\s*const od = performance\.now\(\);\s*await osvjeziPauzu\(\);\s*return fiskalniMost\.naplati\(p, \{ istaBaza: bazaJavljena >= od, primljeno \}\);/);
    assert.match(main, /async function naplatiUzPauzu\(p\) \{\s*const primljeno = performance\.now\(\);/, 'najava slanja stari i dok se čeka provjera baze');
    assert.match(main, /provjeriBazuFirme\(json,[^\n]*json\.baza_od === konfiguracija\(\)\.baza_od\) bazaJavljena = performance\.now\(\);/);
});
test('RAD.31 promjena firme: ne dok uređaj radi, i ne ako se zapisi dosadašnje ne mogu skloniti', () => {
    const blok = main.slice(main.indexOf("ipcMain.handle('server:povezi'"), main.indexOf("ipcMain.handle('server:zaboravi'"));
    const uradi = blok.indexOf('posKes.zamijeniFirmu(dosadasnja, n.url)');
    const zauzet = blok.indexOf('if (stampa.uToku()) return { ok: false');
    assert.ok(zauzet > 0 && zauzet < uradi, 'uređaj radi (ili je pitanje o računu otvoreno) → firma ostaje');
    assert.match(blok, /if \(!istaBaza\) \{ if \(!fiskalniMost\.sveUpisano\(\)\) throw [^;]+; posKes\.zamijeniFirmu\(dosadasnja, n\.url\); \} \} catch \(e\) \{\s*dnevnik\.upisi\([^\n]+\);\s*return \{ ok: false,/);
    assert.ok(uradi < blok.indexOf('snimiAdresu(n.url'), 'adresa se pamti tek poslije toga');
});
test('RAD.32 poslije pokretanja se račun bez odgovora provjeri još jednom, kad uređaj sigurno završi', () => {
    const blok = main.slice(main.indexOf('function provjeriBezOdgovora('), main.indexOf('function otvoriBazuKase('));
    assert.match(blok, /if \(r\.cekaju \|\| r\.nedostupno\) setTimeout\([\s\S]*provjeriBezOdgovora\(\);[\s\S]*46 \* 1000\)/);
    assert.match(blok, /\.catch\(\(e\) => \{[\s\S]*setTimeout\([^\n]*provjeriBezOdgovora\(\);[^\n]*5 \* 60 \* 1000\)/, 'greška (pun disk) ne prekida provjere');
    assert.match(main, /ipcMain\.handle\('fiskalni:broj-odbijen', fiskalniHandler\(\(a\) => fiskalniMost\.brojOdbijen\(a\)\)\);/);
    assert.match(main, /const OFFLINE_POVRAT = \{ uspjeh: false, ishod: 'nedostupan'/, 'ništa nije poslano, i server to smije zapisati');
    assert.match(main, /provjeriBezOdgovora\(\(\) => fiskalniMost\.pokretanje\(\)\);/);
});
test('RAD.27 kolačić prijave: današnje ime sa servera i staro; token samo za novi PIN ili drugi faktor nije prijava', () => {
    const { KOLACICI_PRIJAVE, jePunaPrijava } = require('../lib/kasa-offline');
    assert.deepEqual(KOLACICI_PRIJAVE, ['aierp_token', 'stt_token'], 'stt-hr-server lib/kolacici.js: TOKEN i njegovo STARO_IME');
    const srv = 'https://abc.aierp.ba';
    const jwt = (t) => `x.${Buffer.from(JSON.stringify(t)).toString('base64url')}.y`;
    const k = (jos = {}) => ({ name: 'aierp_token', value: jwt({ id: 1 }), domain: 'abc.aierp.ba', ...jos });
    assert.equal(jePunaPrijava(k(), srv), true);
    assert.equal(jePunaPrijava(k({ name: 'stt_token', domain: '.abc.aierp.ba' }), srv), true);
    for (const jos of [{ name: 'aierp_uredjaj' }, { value: '' }, { domain: 'xyz.aierp.ba' }, { value: jwt({ id: 1, p: 1 }) }, { value: jwt({ id: 1, tf: 1 }) }]) assert.equal(jePunaPrijava(k(jos), srv), false, JSON.stringify(jos));
    assert.equal(jePunaPrijava(k(), null), false);
});
test('RAD.28 PIN koji je server odbio ne šalje se ponovo; kad se server samo ne javlja, pokušava se dalje', async () => {
    const { obnoviPrijavu } = require('../lib/kasa-offline');
    const srv = 'https://abc.aierp.ba'; let poslano = 0; let odg;
    const dohvati = async () => { poslano++; return odg; };
    const sesija = () => ({ radnik_id: 6, pin: Buffer.from('1234') });
    let s = sesija();
    odg = { ok: false, status: 401, json: { error: 'pin_netacan', poruka: 'PIN nije tačan.' } };
    for (let i = 0; i < 4; i++) assert.equal((await obnoviPrijavu({ server: srv, sesija: s, dohvati })).error, 'pin_netacan');
    assert.equal(poslano, 1);
    s = sesija(); poslano = 0; odg = { ok: false, status: 502, json: null };
    for (let i = 0; i < 3; i++) assert.equal((await obnoviPrijavu({ server: srv, sesija: s, dohvati })).error, 'bez_veze');
    odg = { ok: false, status: 429, json: { error: 'previse_pokusaja' } };
    await obnoviPrijavu({ server: srv, sesija: s, dohvati });
    odg = { ok: true, status: 200, json: { ok: true, radnik: { id: 6 } } };
    assert.equal((await obnoviPrijavu({ server: srv, sesija: s, dohvati })).ok, true);
    assert.equal(poslano, 5);
    s = sesija(); odg = { ok: true, status: 200, json: { ok: true, privremeni: false, uvedi_drugi_faktor: true } };
    const r = await obnoviPrijavu({ server: srv, sesija: s, dohvati });
    assert.equal(r.ok, false, 'sesija samo za uključivanje drugog faktora ne otvara kasu'); assert.equal(r.error, 'potrebna_prijava');
});
test('RAD.29 obnova prijave koja stigne kad je prijavljen drugi radnik ne vraća prethodnog', async () => {
    const { obnoviPrijavu } = require('../lib/kasa-offline');
    let vazi = true;
    const sesija = { radnik_id: 6, pin: Buffer.from('1234') };
    const odg = (r) => async () => { vazi = false; return r; };
    const ok = { ok: true, status: 200, json: { ok: true, radnik: { id: 6 } } };
    const r = await obnoviPrijavu({ server: 'https://abc.aierp.ba', sesija, vazi: () => vazi, dohvati: odg(ok) });
    assert.equal(r.ok, false); assert.equal(r.error, 'bez_veze', 'kasa pokušava ponovo'); assert.equal(r.tudji_kolacic, true);
    vazi = true;
    await obnoviPrijavu({ server: 'https://abc.aierp.ba', sesija, vazi: () => vazi, dohvati: odg({ ok: false, status: 401, json: { error: 'pin_netacan' } }) });
    assert.equal(sesija.odbijeno, undefined);
    assert.match(main, /const sesija = offlineSesija;[\s\S]{0,120}vazi: \(\) => offlineSesija === sesija/);
    assert.match(main, /if \(x\.tudji_kolacic\) await obrisiKolacicPrijave\(\); return x; \}\)\.finally\(\(\) => \{ obnovaPrijave = false; \}\)/, 'kolačić se briše prije nego što prijava opet znači „ručna"');
});
test('RAD.30 promjena adrese kad server ne javlja bazu: čovjek kaže je li ista firma; bez zapisa faktura se ne pita', () => {
    const { pitanjeOBazi } = require('../lib/promjena-firme');
    const A = 'https://app.aierp.ba'; const B = 'https://stt.aierp.ba';
    const p = pitanjeOBazi({ stara: A, nova: B, naziv: 'ABC', zapisa: 3 });
    assert.deepEqual(p.buttons, ['Odustani', 'Druga firma', 'Ista firma, nova adresa']); assert.equal(p.defaultId, 0); assert.equal(p.cancelId, 0);
    assert.match(p.detail, /firme ABC/);
    for (const jos of [{ zapisa: 0 }, { nova: A }, { stara: null }]) assert.equal(pitanjeOBazi({ stara: A, nova: B, zapisa: 3, ...jos }), null);
    const blok = main.slice(main.indexOf('const zapamcena = konfiguracija().baza_od;'), main.indexOf('posKes.zamijeniFirmu(dosadasnja, n.url)'));
    assert.match(blok, /zapamcena && ping\.baza_od \? zapamcena === ping\.baza_od : !!pitanje/, 'kad server javlja bazu, ne pita se');
    assert.match(blok, /o\.response === 0\) return \{ ok: false/); assert.match(blok, /istaBaza = o\.response === 2;/);
});
