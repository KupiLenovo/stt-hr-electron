// 4.8.0-beta.5 — veza s Tring Fiscal Serverom na ovom ili drugom računaru (fiskalni-drajver.js, lib/fiskalni-veza.js, lib/fiskalni-most.js).
// Svi osim VEZA.5 (čuva pravilo koje je važilo i ranije) padaju na 4.8.0-beta.4:
//   VEZA.1 komanda je išla vezom prethodne (Node ≥ 19 čuva vezu) — do 4.7.0 (Node 18) svaka je imala svoju;
//   VEZA.2 server koji na jednoj vezi obradi samo jedan zahtjev → slanje računa pukne kao „možda odštampan", a uređaj ga nije vidio;
//   VEZA.3 veza nije ni uspostavljena → „nije poslano", ne „možda odštampan"; VEZA.4 ugašen računar: 8 s, ne 35 s;
//   VEZA.6/7 dva brza poziva istog računa → jedan fiskalni račun; VEZA.8 uređaj na drugom računaru → broj potvrđuje voditelj.
'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { osnovneXml, racunOkXml } = require('./helpers/tfs');

const FISK = '/stampatifiskalniracun';
const OSN = '/osnovneinformacije';
const RACUN = { stavke: [{ naziv: 'Kafa', jm: 'kom', cijena_fening: 250, stopa_oznaka: 'E', kolicina_mili: 2000 }], placanja: [{ vrsta: 'Gotovina', iznos_fening: 500 }] };
const posiljka = (uid) => ({ lokalni_uid: uid, skladiste_id: 3, smjena_id: 9, tip: 'fiskalni', iznos_fening: 500, ...RACUN });

process.env.TRING_TIMEOUT_MS = '1500';
process.env.TRING_VEZA_MS = '400';
process.env.TRING_TEST_MS = '500';
const { napraviDrajver } = require('../fiskalni-drajver');
const { ovajRacunar, opisGreskeVeze } = require('../lib/fiskalni-veza');
const { napraviMost } = require('../lib/fiskalni-most');
const posKes = require('../lib/pos-kes');
const oporavak = require('../lib/fiskalni/oporavak');

let dir;
before(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veza-')); assert.equal(posKes.init(dir), true); });
after(() => { posKes.zatvori(); fs.rmSync(dir, { recursive: true, force: true }); });

/** Lažni TFS s brojačem; pamti veze i zaglavlja. `jedanPoVezi` = drugi zahtjev na istoj vezi ne obradi nego prekine (a u zaglavlju to ne najavi). */
async function tfs({ odgodaMs = 0, jedanPoVezi = false } = {}) {
    const veze = new Set(); const zahtjevi = [];
    let bf = 41; let cash = 100000;
    const srv = http.createServer((req, res) => {
        if (jedanPoVezi && veze.has(`${req.socket.remotePort}`)) { req.socket.destroy(); return; }
        req.resume();
        req.on('end', () => {
            veze.add(`${req.socket.remotePort}`);
            zahtjevi.push({ path: req.url, veza: req.headers.connection || '', port: req.socket.remotePort });
            const kraj = () => {
                let t = 'TFS';
                if (req.url === OSN) t = osnovneXml({ bf, cash });
                if (req.url === FISK) { bf++; cash += 500; t = racunOkXml(bf); }
                res.writeHead(200, { 'Content-Type': 'text/xml', 'Content-Length': Buffer.byteLength(t) });
                res.end(t);
            };
            if (odgodaMs) setTimeout(kraj, odgodaMs); else kraj();
        });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    srv.unref();   // test koji padne prije stop() ne smije držati proces otvorenim
    const port = srv.address().port;
    return { port, zahtjevi, veze, broj: (p) => zahtjevi.filter((z) => z.path === p).length, drajver: napraviDrajver('tring', { adresa: () => ({ host: '127.0.0.1', port }) }),
        stop: () => new Promise((r) => { srv.closeAllConnections(); srv.close(r); }) };
}
async function zatvorenPort() {
    const s = net.createServer(); await new Promise((r) => s.listen(0, '127.0.0.1', r));
    const { port } = s.address(); await new Promise((r) => s.close(r));
    return port;
}

test('VEZA.1 svaka komanda ide novom vezom i kaže „Connection: close" (kao do 4.7.0)', async () => {
    const t = await tfs();
    try {
        for (let i = 0; i < 4; i++) assert.equal((await t.drajver.osnovneInformacije()).uspjeh, true);
        assert.deepEqual(t.zahtjevi.map((z) => z.veza), ['close', 'close', 'close', 'close']);
        assert.equal(t.veze.size, 4, 'četiri komande, četiri veze');
    } finally { await t.stop(); }
});

test('VEZA.2 server koji obradi jedan zahtjev po vezi → 20 naplata zaredom, nijedna „možda odštampan"', async () => {
    const t = await tfs({ jedanPoVezi: true });
    try {
        const most = napraviMost({ drajver: t.drajver, posKes });
        const ishodi = {};
        for (let i = 0; i < 20; i++) { const r = await most.naplati(posiljka(`veza2-${i}`)); ishodi[r.ishod] = (ishodi[r.ishod] || 0) + 1; }
        assert.deepEqual(ishodi, { fiskalizovan: 20 });
        assert.equal(t.broj(FISK), 20);
    } finally { await t.stop(); }
});

test('VEZA.3 TFS ugašen između čitanja brojača i slanja → „nedostupan" (smije ponovo), ne „nepoznato"', async () => {
    const port = await zatvorenPort();
    const pravi = napraviDrajver('tring', { adresa: () => ({ host: '127.0.0.1', port }) });
    const uid = 'veza3';
    const most = napraviMost({ posKes, drajver: {
        osnovneInformacije: async () => ({ uspjeh: true, odgovori: { last_BF: '41', last_RF: '0', cash: '10', ibfm: 'AL1' } }),
        fiskalizuj: (r) => pravi.fiskalizuj(r), reklamiraj: (...a) => pravi.reklamiraj(...a) } });
    const r = await most.naplati(posiljka(uid));
    assert.equal(r.ishod, 'nedostupan', JSON.stringify(r));
    assert.match(r.poruka, /Tring Fiscal Server nije pokrenut na ovom računaru \(port \d+\)/);
    assert.equal(posKes.redRacuna(uid).stanje, 'greska', 'nije „nepoznato" — uređaj sigurno nije primio račun');
    // isti račun poslije toga prolazi normalno
    const t = await tfs();
    try { assert.equal((await napraviMost({ posKes, drajver: t.drajver }).naplati(posiljka(uid))).ishod, 'fiskalizovan'); } finally { await t.stop(); }
});

test('VEZA.4 računar koji ne odgovara → odluka po roku veze (TRING_VEZA_MS), ne po roku štampe', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'fiskalni-drajver.js'), 'utf8');
    assert.match(src, /TRING_VEZA_MS\)\s*\|\|\s*8000/, 'zadani rok veze je 8 s');
    // veza koja nikad ne uspije: ime se ne razriješi (lookup visi)
    const dns = require('node:dns'); const pravi = dns.lookup;
    dns.lookup = () => {};
    try {
        const d = napraviDrajver('tring', { adresa: () => ({ host: 'kasa-spava', port: 8085 }) });
        const od = Date.now();
        const r = await d.osnovneInformacije();
        const ms = Date.now() - od;
        assert.equal(r.veza_pukla, true);
        assert.equal(r.nije_poslano, true);
        assert.ok(ms < 1200, `${ms} ms — manje od roka štampe (1500 ms u testu)`);
        assert.match(r.greska.poruka, /računar kasa-spava se ne javlja/);
    } finally { dns.lookup = pravi; }
});

test('VEZA.5 uspostavljena veza bez odgovora ostaje „nepoznato" (račun je možda odštampan)', async () => {
    const t = await tfs({ odgodaMs: 2500 });
    try {
        const r = await t.drajver.fiskalizuj(RACUN);
        assert.equal(r.veza_pukla, true);
        assert.equal(r.nije_poslano, undefined);
        assert.equal(oporavak.ishodSlanja(r), 'nepoznato');
    } finally { await t.stop(); }
});

test('VEZA.6 dva brza poziva za isti račun → JEDAN fiskalni račun, drugi dobije isti broj', async () => {
    const t = await tfs({ odgodaMs: 30 });
    try {
        const most = napraviMost({ drajver: t.drajver, posKes });
        const [a, b] = await Promise.all([most.naplati(posiljka('veza6')), most.naplati(posiljka('veza6'))]);
        assert.equal(t.broj(FISK), 1, 'uređaj je račun primio jednom');
        assert.equal(a.ishod, 'fiskalizovan');
        assert.equal(b.ishod, 'fiskalizovan');
        assert.equal(b.vec, true);
        assert.equal(b.fiskalni_broj, a.fiskalni_broj);
    } finally { await t.stop(); }
});

test('VEZA.7 dva različita računa odjednom → jedan po jedan (brojač → račun → brojač → račun); greška jednog ne zaustavlja red', async () => {
    const t = await tfs({ odgodaMs: 20 });
    try {
        const most = napraviMost({ drajver: t.drajver, posKes });
        const r = await Promise.all([most.naplati(posiljka('veza7a')), most.naplati({ tip: 'fiskalni' }), most.naplati(posiljka('veza7b'))]);
        assert.deepEqual(r.map((x) => x.ishod), ['fiskalizovan', 'greska', 'fiskalizovan']);
        assert.deepEqual(t.zahtjevi.map((z) => z.path), [OSN, FISK, OSN, FISK]);
    } finally { await t.stop(); }
});

test('VEZA.8 oporavak: uređaj na drugom računaru → „broj +1 i isti iznos" potvrđuje voditelj; na ovom računaru kao do sada', async () => {
    const snimak = (bf, cash) => ({ uspjeh: true, odgovori: { ibfm: 'AL1', last_BF: String(bf), last_RF: '0', cash: String(cash), z_number: '1' } });
    const slucaj = async (uid, dijeljen, poslije) => {
        let prvi = true;
        const drajver = { dijeljen: () => dijeljen, osnovneInformacije: async () => { const s = prvi ? snimak(41, 1000) : poslije; prvi = false; return s; },
            fiskalizuj: async () => ({ uspjeh: false, veza_pukla: true, raw: '' }) };
        const most = napraviMost({ drajver, posKes });
        assert.equal((await most.naplati(posiljka(uid))).ishod, 'nepoznato');
        await most.oporaviRedove(Date.now() + 60000);
        const red = posKes.redRacuna(uid);
        posKes.oznaciPoslan(uid, 1);   // da ne ulazi u sljedeći slučaj
        return red;
    };
    const ovdje = await slucaj('veza8a', false, snimak(42, 1005));
    assert.equal(ovdje.stanje, 'fiskalizovan_lokalno');
    assert.equal(ovdje.fiskalni_broj, '42');
    const mreza = await slucaj('veza8b', true, snimak(42, 1005));
    assert.equal(mreza.stanje, 'nepoznato', 'broj 42 je možda račun s drugog računara');
    assert.equal(mreza.fiskalni_broj, null);
    const nista = await slucaj('veza8c', true, snimak(41, 1000));
    assert.equal(nista.stanje, 'greska', 'brojač stoji → uređaj nije štampao ništa, smije ponovo');
});

test('VEZA.9 drajver zna je li uređaj na drugom računaru', () => {
    const d = (host) => napraviDrajver('tring', { adresa: () => ({ host, port: 8085 }) }).dijeljen();
    assert.equal(d('127.0.0.1'), false);
    assert.equal(d('localhost'), false);
    assert.equal(d('::1'), false);
    assert.equal(d('192.168.0.15'), true);
    assert.equal(d('desktop-kasa'), true);
    assert.equal(ovajRacunar('127.0.1.1'), true);
});

test('VEZA.10 poruke: ugašen TFS, ugašen računar, nepostojeće ime — svaka kaže šta uraditi', async () => {
    const lan = { host: '192.168.0.15', port: 8085 };
    assert.match(opisGreskeVeze({ code: 'ECONNREFUSED' }, lan), /računar 192\.168\.0\.15 se javlja, ali Tring Fiscal Server na njemu nije pokrenut \(port 8085\)/);
    for (const code of ['ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH']) assert.match(opisGreskeVeze({ code }, lan), /ne javlja — provjeri da je uključen, da je u istoj mreži.*vatrozid.*8085/);
    assert.match(opisGreskeVeze({ code: 'ENOTFOUND' }, { host: 'kasa1', port: 8085 }), /računar s imenom kasa1 nije nađen.*IP adresu/);
    // ime s više adresa → AggregateError bez poruke (ranije prazan razlog)
    assert.match(opisGreskeVeze(Object.assign(new AggregateError([Object.assign(new Error('x'), { code: 'ECONNREFUSED' })], '')), lan), /nije pokrenut/);
    assert.equal(opisGreskeVeze(new Error('nešto treće'), lan), 'nešto treće');
    const port = await zatvorenPort();
    const r = await napraviDrajver('tring', { adresa: () => ({ host: '127.0.0.1', port }) }).testVeze();
    assert.deepEqual(r, { ok: false, poruka: `Tring Fiscal Server nije pokrenut na ovom računaru (port ${port}).` });
});

// ---- Nalazi nezavisnog pregleda 28.12.2026 ----
const { napraviPracenje } = require('../lib/stampa-u-toku');
const cekaj = (ms) => new Promise((r) => setTimeout(r, ms));
const doksene = async (uslov, ms = 3000) => { const kraj = Date.now() + ms; while (!uslov()) { if (Date.now() > kraj) throw new Error('uslov nije ispunjen na vrijeme'); await cekaj(5); } };

test('VEZA.11 račun koji čeka svoj red za štampu ne ide serveru kao nefiskalizovan; odgovor servera usred štampe ne gubi broj → jedan fiskalni račun', async () => {
    const t = await tfs({ odgodaMs: 120 });
    const most = napraviMost({ drajver: t.drajver, posKes });
    const prvi = most.naplati(posiljka('red-1'));
    posKes.dodajURed({ ...posiljka('red-2'), lokalni_uid: 'red-2' });
    const drugi = most.naplati(posiljka('red-2'));
    assert.equal(posKes.redRacuna('red-2').stanje, 'priprema', 'na disku odmah, ne tek kad dođe na red');
    assert.deepEqual(posKes.nesinhronizovani().racuni.map((r) => r.lokalni_uid).filter((u) => u.startsWith('red-')), []);
    await doksene(() => posKes.redRacuna('red-2').stanje === 'salje_uredjaju');
    posKes.oznaciPoslan('red-2', 77);   // zakasnjeli odgovor servera
    const [a, b] = await Promise.all([prvi, drugi]);
    assert.equal(a.ishod, 'fiskalizovan');
    assert.equal(b.ishod, 'fiskalizovan');
    const red = posKes.redRacuna('red-2');
    assert.equal(red.fiskalni_broj, b.fiskalni_broj, 'broj s uređaja je na disku');
    assert.equal(red.server_id, 77);
    assert.equal(red.poslan, 0, 'server mora dobiti i rezultat štampe');
    const opet = await most.naplati({ ...posiljka('red-2'), kanal: 'fiskalizovano' });
    assert.equal(opet.vec, true, '„Fiskalizuj sve" vraća već odštampan račun');
    assert.equal(t.broj(FISK), 2, 'dva računa, dvije štampe');
    await t.stop();
});

test('VEZA.12 sinhronizacija predata PRIJE štampe: potvrda servera ne zaključuje račun; sljedeće slanje s rezultatom da', async () => {
    const t = await tfs();
    const most = napraviMost({ drajver: t.drajver, posKes });
    posKes.dodajURed({ ...posiljka('kasni-1'), lokalni_uid: 'kasni-1' });
    const nadji = () => posKes.nesinhronizovani().racuni.find((r) => r.lokalni_uid === 'kasni-1');
    assert.equal(nadji().fiskalni_status, undefined);
    const r = await most.naplati(posiljka('kasni-1'));
    nadji();   // brojanje reda usput ne smije promijeniti na šta server upravo odgovara
    posKes.oznaciPoslan('kasni-1', 5);
    assert.equal(posKes.redRacuna('kasni-1').poslan, 0);
    assert.equal(nadji().fiskalni_broj, r.fiskalni_broj);
    posKes.oznaciPoslan('kasni-1', 5);
    assert.equal(posKes.redRacuna('kasni-1').poslan, 1);
    // skidanje iz reda (server nije primio): neodštampan smije, odštampan u međuvremenu ne
    posKes.dodajURed({ ...posiljka('skini-1'), lokalni_uid: 'skini-1' }); posKes.nesinhronizovani();
    posKes.oznaciPoslan('skini-1', null);
    assert.equal(posKes.redRacuna('skini-1').poslan, 1);
    posKes.dodajURed({ ...posiljka('skini-2'), lokalni_uid: 'skini-2' }); posKes.nesinhronizovani();
    await most.naplati(posiljka('skini-2'));
    posKes.oznaciPoslan('skini-2', null);
    assert.equal(posKes.redRacuna('skini-2').poslan, 0);
    await t.stop();
});

test('VEZA.13 uređaj na OVOM računaru, a štampaju i drugi: brojač raste i bez nas → „možda odštampan" potvrđuje voditelj', async () => {
    const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'veza-dijeli-'));
    posKes.zatvori(); posKes.init(d2);
    const snimak = (bf, cash) => oporavak.snimakIzOdgovora({ IBFM: 'A1', last_BF: String(bf), last_RF: '0', Cash: String(cash) }, '2027-01-04 08:00:00');
    const sad = Date.now();
    const upisi = (uid, bf, ms, stanje) => {
        posKes.pripremiNaplatu(posiljka(uid));
        posKes.oznaciSaljeUredjaju(uid, { ...snimak(bf, 0), ibfm: 'A1', last_BF: bf, last_RF: 0 }, '2027-01-04 08:00:00', ms);
        if (stanje) posKes.upisiRezultat(uid, { stanje, fiskalni_broj: stanje === 'fiskalizovan_lokalno' ? String(bf + 1) : null });
    };
    upisi('d-1', 10, sad - 5000, 'fiskalizovan_lokalno');
    upisi('d-2', 11, sad - 4000, 'greska');
    upisi('d-3', 11, sad - 3000, 'nepoznato');
    upisi('d-4', 12, sad - 2000, 'fiskalizovan_lokalno');
    assert.equal(posKes.drugiStampaju(sad), false, 'vlastiti računi objašnjavaju svaki broj');
    upisi('d-5', 14, sad - 1000, 'fiskalizovan_lokalno');
    assert.equal(posKes.drugiStampaju(sad), true, 'broj 14 nije naš');
    assert.equal(posKes.drugiStampaju(sad + 15 * 24 * 3600 * 1000), false, 'stara istorija ne važi zauvijek');
    posKes.zatvori(); posKes.init(dir); fs.rmSync(d2, { recursive: true, force: true });
});

test('VEZA.14 oporavak ne pogađa broj kad se uređaj dijeli (po brojaču ili po izboru administratora)', async () => {
    for (const izbor of [false, true]) {
        const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'veza-oporavak-'));
        posKes.zatvori(); posKes.init(d2);
        let bf = 41; let cash = 100000; let nestani = false;
        const srv = http.createServer((req, res) => { req.resume(); req.on('end', () => {
            if (req.url === FISK && nestani) { nestani = false; req.socket.destroy(); return; }   // stigao, nije odštampan
            if (req.url === FISK) { bf++; cash += 500; res.end(racunOkXml(bf)); return; }
            res.end(osnovneXml({ bf, cash }));
        }); });
        await new Promise((r) => srv.listen(0, '127.0.0.1', r));
        srv.unref();
        const drajver = napraviDrajver('tring', { adresa: () => ({ host: '127.0.0.1', port: srv.address().port }) });
        const most = napraviMost({ drajver, posKes, ...(izbor ? { dijeliSeUredjaj: () => true } : {}) });
        if (!izbor) { await most.naplati(posiljka('o-0')); bf++; cash += 500; await most.naplati(posiljka('o-1')); }   // između naša dva: račun drugog računara
        nestani = true;
        assert.equal((await most.naplati(posiljka('o-2'))).ishod, 'nepoznato');
        bf++; cash += 500;   // drugi računar odmah poslije odštampa račun istog iznosa
        const rez = await most.oporaviRedove(Date.now() + 60000);
        const red = posKes.redRacuna('o-2');
        assert.deepEqual([rez.voditelj, red.stanje, red.fiskalni_broj], [1, 'nepoznato', null], izbor ? 'po izboru' : 'po brojaču');
        srv.closeAllConnections(); await new Promise((r) => srv.close(r));
        posKes.zatvori(); posKes.init(dir); fs.rmSync(d2, { recursive: true, force: true });
    }
});

test('VEZA.15 poslije zahtjeva za zatvaranje ništa novo ne ide uređaju; ako se zatvaranje otkaže, kasa radi dalje', async () => {
    const t = await tfs({ odgodaMs: 60 });
    const most = napraviMost({ drajver: t.drajver, posKes }); const s = napraviPracenje();
    const naplati = s.prati((p) => most.naplati(p));
    const prvi = naplati(posiljka('gasi-1'));
    s.zaustavi();
    const r = await naplati(posiljka('gasi-2'));
    assert.deepEqual([r.uspjeh, r.ishod, r.status], [false, 'nedostupan', 'nedostupan']);
    assert.match(r.poruka, /ništa nije poslano uređaju/);
    await s.kadZavrsi();
    assert.equal((await prvi).ishod, 'fiskalizovan', 'započeta štampa se završi');
    assert.equal(posKes.redRacuna('gasi-2'), null);
    s.nastavi();
    assert.equal((await naplati(posiljka('gasi-2'))).ishod, 'fiskalizovan');
    assert.equal(t.broj(FISK), 2);
    await t.stop();
});

// PK-14 (proba kase 30.12.2026): prvi „Test veze" odmah po otvaranju ekrana je javio „Tring Fiscal Server nedostupan: TFS timeout", drugi je prošao.
/** TFS koji komande obrađuje redom: dok čita uređaj, na GET / ne odgovara. `zauzet` = na uređaju stalno radi neko drugi. */
async function zauzetTfs({ zauzet = false, citanjeMs = 250 } = {}) {
    let cita = 0; let probe = 0;
    const srv = http.createServer((req, res) => {
        req.resume();
        if (req.method === 'GET') { probe++; if (zauzet || cita) return; res.writeHead(200); res.end('TFS'); return; }
        cita++;
        setTimeout(() => { cita--; res.writeHead(200, { 'Content-Type': 'text/xml' }); res.end(osnovneXml({ bf: 41, ibfm: 'AL900000' })); }, citanjeMs);
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    return { drajver: napraviDrajver('tring', { adresa: () => ({ host: '127.0.0.1', port: srv.address().port }) }), probe: () => probe, stop: () => { srv.closeAllConnections(); srv.close(); } };
}

test('VEZA.16 „Test veze" dok ekran čita uređaj: sačeka čitanje i javi da veza radi (ranije „nedostupan")', async () => {
    const t = await zauzetTfs();
    try {
        const citanje = t.drajver.osnovneInformacije();
        const r = await t.drajver.testVeze();
        assert.equal(r.ok, true, r.poruka); assert.equal(r.uredjaj.ibfm, 'AL900000'); assert.equal(t.probe(), 1);
        assert.equal((await citanje).uspjeh, true, 'čitanje nije prekinuto');
    } finally { t.stop(); }
});

test('VEZA.17 uređaj zauzet s drugog računara: poruka kaže da je zauzet i šta uraditi, ne da je nedostupan', async () => {
    const t = await zauzetTfs({ zauzet: true });
    try {
        const r = await t.drajver.testVeze();
        assert.equal(r.ok, false); assert.equal(r.zauzet, true);
        assert.match(r.poruka, /pokušaj ponovo/); assert.doesNotMatch(r.poruka, /nedostupan|timeout/i);
    } finally { t.stop(); }
});
