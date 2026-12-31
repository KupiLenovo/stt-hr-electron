// C-Fiskalni — TringDrajver (Electron main). TANAK omotač: build XML (lib) → HTTP POST na TFS (zadano 127.0.0.1:8085, R62: adresa iz postavki računara) → parse (lib).
// Sva logika je u lib/fiskalni/tring.js (kanonski izvor + CI na serveru). Ovdje samo I/O glue.
// ⚠️ NEVERIFIKOVANO iz CI-a — testira se protiv Tring Emulatora (Eldin). EsetDrajver = budući CPF (stub).
const http = require('http');
const tring = require('./lib/fiskalni/tring');
const { provjeriHost, dnsProvjera } = require('./lib/fiskalni-postavke');
const { ovajRacunar, opisGreskeVeze } = require('./lib/fiskalni-veza');

// Zadana adresa (razvoj/testovi): env TRING_HOST/TRING_PORT ili 127.0.0.1:8085. U aplikaciji main daje adresu iz postavki
// računara (lib/fiskalni-postavke.js: env → sačuvano → zadano) kroz napraviDrajver(tip, { adresa }).
const TFS_HOST = process.env.TRING_HOST || '127.0.0.1'; // IPv4 eksplicitno — 'localhost' razrijesi na IPv6 ::1 (Node 17+), a TFS slusa IPv4 -> ECONNREFUSED ::1:8085
const TFS_PORT = Number(process.env.TRING_PORT) || 8085;
const ZADANA_ADRESA = () => ({ host: TFS_HOST, port: TFS_PORT });
// MAL-04: rok čekanja usklađen s TFS KomandTimeOut = 30 s → 35 s (bilo 12 s). Kraći rok je pukao dok uređaj još štampa i
// slao račun drugi put; sad istek/prekid uvijek znači 'nepoznato' (nikad automatska ponovna štampa). Test podešava kraće preko env.
const TFS_TIMEOUT_MS = Number(process.env.TRING_TIMEOUT_MS) || 35000;
// 4.8.0-beta.5: rok za samu VEZU s računarom na kojem je TFS (uređaj na drugom računaru, R62). Ugašen računar ne odgovara ništa, pa je
// kasa čekala punih 35 s prije nego kaže da uređaj nije dostupan. Rok za štampu (35 s) teče tek kad je veza uspostavljena.
const TFS_VEZA_MS = Number(process.env.TRING_VEZA_MS) || 8000;
// PK-14 (proba kase 30.12.2026): „Test veze" je čekao 5 s, a TFS komande obrađuje redom. Uređaj koji je upravo čitan (ekran ga čita sam čim se
// otvori) ili na koji štampa drugi računar zato je proglašen nedostupnim, a drugi klik je prošao.
const TFS_TEST_MS = Number(process.env.TRING_TEST_MS) || 15000;
const ZAUZET = 'Računar s fiskalnim uređajem je dostupan, ali uređaj ne odgovara: možda upravo štampa ili ga čita drugi računar. Sačekaj nekoliko sekundi i pokušaj ponovo.';

// Odgovor TFS-a: tijelo do kraja ILI greška. Kaos test (4.3.0): TFS koji pukne USRED odgovora (zaglavlje poslano, tijelo prekinuto)
// ranije nije javljao ništa — ni 'end' ni grešku zahtjeva, a tajmer neaktivnosti umre sa soketom — pa je naplata visila zauvijek.
// Sad: prekinut odgovor = veza pukla (→ 'nepoznato'), a ukupni rok (timeoutMs) važi i kad TFS kaplje bajt po bajt.
function zahtjev(opcije, body, timeoutMs, porukaIsteka) {
    return new Promise((resolve, reject) => {
        // R62: nikad javna adresa — provjera u glavnom procesu i pri svakom zahtjevu (i za env i za ručno izmijenjen fajl);
        // ime računara se razriješi samo na adresu u lokalnoj mreži (dnsProvjera).
        if (!provjeriHost(String(opcije.host == null ? '' : opcije.host)).ok) {
            reject(Object.assign(new Error('Adresa fiskalnog servera nije dozvoljena — samo ovaj računar ili lokalna mreža.'), { nije_poslano: true })); return;
        }
        // `agent: false` = NOVA veza za svaku komandu i „Connection: close", kao u izdanjima do 4.7.0 (Electron 28 / Node 18). Od Node-a 19
        // zajednički agent čuva vezu otvorenu, pa bi račun otišao vezom kojom je upravo pročitan brojač: ako je TFS tu vezu već zatvorio,
        // slanje pukne i račun postane „možda odštampan", a uređaj ga nije ni vidio (4.8.0-beta.2 … beta.4).
        const cilj = { host: opcije.host, port: opcije.port };
        opcije = { ...opcije, lookup: dnsProvjera, agent: false };
        let gotovo = false;
        let rok = null;        // rok za odgovor uređaja — teče od trenutka kad je veza uspostavljena
        let povezan = false;   // dok veza nije uspostavljena, TFS nije primio ništa → sigurno nije ni štampao
        const kraj = (fn, v) => { if (gotovo) return; gotovo = true; clearTimeout(rok); clearTimeout(rokVeze); fn(v); };
        const pukla = (e) => {
            if (povezan) return kraj(reject, e);
            const g = new Error(opisGreskeVeze(e, cilj));
            g.nije_poslano = true;
            kraj(reject, g);
        };
        const req = http.request(opcije, (res) => {
            let data = ''; res.setEncoding('utf8');
            res.on('data', (c) => { data += c; });
            res.on('end', () => kraj(resolve, { status: res.statusCode, raw: data }));
            res.on('aborted', () => kraj(reject, new Error('TFS je prekinuo odgovor (veza pukla usred odgovora)')));
            res.on('error', (e) => kraj(reject, e));
            res.on('close', () => { if (!res.complete) kraj(reject, new Error('TFS je prekinuo odgovor (veza pukla usred odgovora)')); });
        });
        const istekVeze = () => req.destroy(Object.assign(new Error('istekao rok veze'), { code: 'ETIMEDOUT' }));
        const rokVeze = setTimeout(istekVeze, Math.min(TFS_VEZA_MS, timeoutMs));
        req.on('socket', (s) => {
            const jeste = () => {
                povezan = true;
                clearTimeout(rokVeze);
                if (!gotovo) rok = setTimeout(() => req.destroy(Object.assign(new Error(porukaIsteka), { code: 'TFS_ISTEK' })), timeoutMs);
            };
            if (s.connecting) s.once('connect', jeste); else jeste();
        });
        req.on('error', pukla);
        req.setTimeout(timeoutMs, () => req.destroy(Object.assign(new Error(porukaIsteka), { code: 'TFS_ISTEK' })));
        if (body) req.write(body);
        req.end();
    });
}
// Jedini "neverifikovani" dio: HTTP POST XML na TFS. Vraća {status, raw} ili baca (veza pukla).
function postXml(adresa, putanja, xml, timeoutMs = TFS_TIMEOUT_MS) {
    const body = Buffer.from(xml, 'utf8');
    return zahtjev({ host: adresa.host, port: adresa.port, path: putanja, method: 'POST', headers: { 'Content-Type': 'text/xml; charset=utf-8', 'Content-Length': body.length } },
        body, timeoutMs, 'TFS timeout (uređaj/server nedostupan)');
}
function getRaw(adresa, putanja, timeoutMs = TFS_TEST_MS) {
    return zahtjev({ host: adresa.host, port: adresa.port, path: putanja, method: 'GET' }, null, timeoutMs, 'TFS timeout');
}

// R62 — podaci uređaja za „Test veze" iz odgovora OsnovneInformacije (§7.9.1). Nazivi polja se razlikuju po firmveru (BS/EN),
// pa se traži po više imena (bez obzira na velika slova i _). Šta TFS ne da — izostavi se (ne izmišlja se).
// ⚠ Potvrđuje se na stvarnom uređaju: emulator sigurno daje ibfm; serijski broj, sat i model zavise od firmvera.
const POLJA_UREDJAJA = {
    serijski_broj: ['serijskibroj', 'serijskibrojuredjaja', 'serialnumber', 'serialno', 'serial', 'sn'],
    ibfm: ['ibfm', 'brojuredjaja'],
    model: ['model', 'modeluredjaja', 'devicemodel', 'tipuredjaja', 'nazivuredjaja'],
};
const SAT_UREDJAJA = ['datumvrijeme', 'datetime', 'saturedjaja', 'vrijemeuredjaja', 'devicetime', 'clock'];
function uredjajIzOdgovora(odgovori) {
    if (!odgovori || typeof odgovori !== 'object') return null;
    const m = new Map();
    for (const [k, v] of Object.entries(odgovori)) {
        const t = String(v == null ? '' : v).trim();
        if (t) m.set(String(k).toLowerCase().replace(/[^a-z0-9]/g, ''), t.slice(0, 64));
    }
    const nadji = (imena) => { for (const i of imena) if (m.has(i)) return m.get(i); return undefined; };
    const out = {};
    for (const [polje, imena] of Object.entries(POLJA_UREDJAJA)) { const v = nadji(imena); if (v) out[polje] = v; }
    const sat = nadji(SAT_UREDJAJA);
    const datum = nadji(['datum', 'date', 'datumuredjaja']);
    const vrijeme = nadji(['vrijeme', 'time']);
    if (sat) out.sat_uredjaja = sat;
    else if (datum || vrijeme) out.sat_uredjaja = [datum, vrijeme].filter(Boolean).join(' ');
    return Object.keys(out).length ? out : null;
}

const velikoSlovo = (s) => { const t = String(s || ''); return t.charAt(0).toUpperCase() + t.slice(1) + (/[.!?]$/.test(t) ? '' : '.'); };

// Razlog odbijanja čitljiv na ekranu (proba 30.12.2026). Uređaj u <Naziv> vrati KOMANDU („Štampanje reklamiranog računa"), a ime greške
// ili opis kao tekst u <Vrijednost>; tring.js ime greške traži u <Naziv>, pa je na ekranu pisalo samo ime komande i povrat je izgledao
// kao da je prošao. Greška s brojčanim kodom ili već prepoznatim imenom ostaje kakva jeste.
function greskaUredjaja(p) {
    const g = p && p.greska;
    if (!g || g.kod != null || tring.ERROR_IMENA[g.ime]) return g;
    const [naziv, sirovo] = Object.entries(p.odgovori || {})[0] || [];
    const opis = String(sirovo || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();
    if (!opis) return g;
    if (tring.ERROR_IMENA[opis]) return { ...g, ime: opis, poruka: tring.ERROR_IMENA[opis], treba_relogin: tring.trebaReLogin(null, opis) };
    return { ...g, poruka: `Uređaj je odbio komandu (${naziv}): ${opis}` };
}

let brojZahtjeva = Math.floor((process.hrtime.bigint ? Number(process.hrtime.bigint() % 100000n) : 1));

// Komanda koje NEMA u kanonskom tring.KOMANDE (tring.js je SHA-ogledalo prema serveru, ne dira se).
const KOMANDA_DUPLIKAT = '/stampatiduplikatpresjekastanja';   // uputstvo §7.8 (VrstaZahtjeva 6) — uređaj ponavlja samo ZADNJI dokument
const HEADER = tring.buildPrazno();   // '<?xml version="1.0" encoding="utf-8"?>' (bez kopije logike iz tring.js)
const sanBroj = (v) => String(v == null ? '' : v).replace(/[^0-9]/g, '').replace(/^0+(?=\d)/, '');
const nijePoslano = (poruka) => ({ uspjeh: false, raw: '', odgovori: {}, greska: { kod: null, ime: null, poruka } });

// Datum za uređaj kako ga traži uputstvo (§7.6.3): „1.1.2011 14:59:58". Ulaz je yyyy-mm-dd (ekran kase) ili dd.mm.yyyy; ostalo je greška.
function datumUredjaja(v, sat) {
    const s = String(v == null ? '' : v).trim();
    const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    const nas = /^(\d{1,2})\.(\d{1,2})\.(\d{4})\.?$/.exec(s);
    const [g, m, d] = iso ? [iso[1], iso[2], iso[3]].map(Number) : nas ? [nas[3], nas[2], nas[1]].map(Number) : [0, 0, 0];
    const dan = new Date(Date.UTC(g, m - 1, d));
    if (!g || dan.getUTCMonth() !== m - 1 || dan.getUTCDate() !== d) return null;
    return `${d}.${m}.${g} ${sat}`;
}

// Periodični izvještaj od–do (uputstvo §7.6.3): datumi idu kao Parametri „odDatuma" i „doDatuma" s vremenom, cijeli prvi i cijeli zadnji dan.
// Do 4.8.0 su išli kao <DatumOd>/<DatumDo>, kojih u uputstvu uređaja nema.
function buildPeriodicniXml(od, doDatum) {
    const par = (naziv, v) => `<Parametar><Naziv>${naziv}</Naziv><Vrijednost>${v}</Vrijednost></Parametar>`;
    return `${HEADER}\n<Zahtjev><BrojZahtjeva>${++brojZahtjeva}</BrojZahtjeva><VrstaZahtjeva>5</VrstaZahtjeva>`
        + `<Parametri>${par('odDatuma', od)}${par('doDatuma', doDatum)}</Parametri></Zahtjev>`;
}

class TringDrajver {
    // opcije.adresa: () => ({ host, port }) — čita se pri SVAKOM zahtjevu (promjena postavki važi odmah, bez restarta)
    constructor(opcije = {}) { this._adresaFn = typeof opcije.adresa === 'function' ? opcije.adresa : ZADANA_ADRESA; this._uToku = new Set(); }
    get tip() { return 'tring'; }
    _adresa() { const a = this._adresaFn() || {}; return { host: a.host, port: Number(a.port) }; }
    /** Uređaj je na drugom računaru: na njega štampaju i drugi, a ovaj računar o njihovim računima ne zna ništa (fiskalni-most oporavak). */
    dijeljen() { return !ovajRacunar(this._adresa().host); }
    // izvrši komandu: pošalji XML, parsiraj odgovor; veza pukla → offline signal
    _posalji(putanja, xml, timeoutMs) {
        const p = this._komanda(putanja, xml, timeoutMs);   // nikad ne odbija (greška je u rezultatu)
        this._uToku.add(p);
        return p.finally(() => this._uToku.delete(p));
    }
    async _komanda(putanja, xml, timeoutMs) {
        try { const { raw } = await postXml(this._adresa(), putanja, xml, timeoutMs); return this._rez(tring.parseKasaOdgovor(raw), false); }
        catch (e) { return { uspjeh: false, status: 'offline_queue', greska: { poruka: e.message }, raw: '', veza_pukla: true, ...(e.nije_poslano ? { nije_poslano: true } : {}) }; }
    }
    _rez(p, vezaPukla) {
        return { uspjeh: !!(p && p.uspjeh), status: tring.statusIzRezultata(p, vezaPukla), fiskalni_broj: p && p.fiskalni_broj, fiskalni_datum: p && p.fiskalni_datum, fiskalni_vrijeme: p && p.fiskalni_vrijeme, qr_kod: (p && p.qr_kod) || null, iznos_fening: p && p.iznos_fening, greska: greskaUredjaja(p), odgovori: p && p.odgovori, raw: (p && p.raw) || '' };
    }
    // Test veze: TFS odgovara na GET / → ok. R62: pa pročitaj OsnovneInformacije (bez štampe) → uredjaj { serijski_broj?, ibfm?,
    // sat_uredjaja?, model? } za registar opreme kase u aiERP-u. Uređaj koji ne odgovori na čitanje → ok bez uredjaj.
    // PK-14: komanda ovog računara koja je u toku se prvo sačeka (ima svoj rok), pa se test ne takmiči s njom.
    async testVeze() {
        let status;
        await Promise.all([...this._uToku]);
        try { ({ status } = await getRaw(this._adresa(), '/')); }
        catch (e) {
            if (e.code === 'TFS_ISTEK' && !e.nije_poslano) return { ok: false, zauzet: true, poruka: ZAUZET };
            return { ok: false, poruka: e.nije_poslano ? velikoSlovo(e.message) : 'Tring Fiscal Server nedostupan: ' + e.message };
        }
        const ok = status >= 200 && status < 500;
        const rez = { ok, poruka: `TFS odgovorio (HTTP ${status})` };
        if (!ok) return rez;
        const info = await this._posalji(tring.KOMANDE.osnovne, tring.buildPrazno(), Math.min(TFS_TIMEOUT_MS, 8000));
        const uredjaj = info && info.uspjeh && !info.veza_pukla ? uredjajIzOdgovora(info.odgovori) : null;
        if (uredjaj) rez.uredjaj = uredjaj;
        return rez;
    }
    async statusUredjaja() { return this._posalji(tring.KOMANDE.status, tring.buildPrazno()); }
    async inicijalizacija(op = 0, loz = 0) { return this._posalji(tring.KOMANDE.inicijalizacija, tring.buildInicijalizacijaXml(op, loz)); }
    async fiskalizuj(racun) { return this._posalji(tring.KOMANDE.fiskalni, tring.buildRacunXml({ ...racun, broj_zahtjeva: ++brojZahtjeva, tip: 'fiskalni' })); }
    async reklamiraj(racun, originalBroj) { return this._posalji(tring.KOMANDE.reklamirani, tring.buildRacunXml({ ...racun, broj_zahtjeva: ++brojZahtjeva, tip: 'reklamirani', original_broj: originalBroj })); }
    async unosNovca(vrsta, iznosFening) { return this._posalji(tring.KOMANDE.unosNovca, tring.buildNovacXml(vrsta, iznosFening, ++brojZahtjeva)); }
    async povratNovca(vrsta, iznosFening) { return this._posalji(tring.KOMANDE.povratNovca, tring.buildNovacXml(vrsta, iznosFening, ++brojZahtjeva)); }
    async presjekStanja() { return this._posalji(tring.KOMANDE.presjek, tring.buildZahtjev(++brojZahtjeva, 3)); }
    async dnevniIzvjestaj() { return this._posalji(tring.KOMANDE.dnevni, tring.buildZahtjev(++brojZahtjeva, 4)); }
    async osnovneInformacije() { return this._posalji(tring.KOMANDE.osnovne, tring.buildPrazno()); }
    // Duplikat: uređaj ponavlja samo zadnji dokument (§7.8), broj računa se u naredbi ne može zadati. Zato se prvo pročita zadnji broj —
    // za stariji račun se ništa ne štampa (izašla bi kopija drugog računa), a kasa nudi PDF kopiju.
    async duplikatRacuna(broj, tip = 'fiskalni') {
        const oi = await this.osnovneInformacije();
        if (!oi || !oi.uspjeh) return oi;
        const zadnji = sanBroj(tip === 'reklamirani' ? oi.odgovori.last_RF : oi.odgovori.last_BF);
        if (!zadnji || zadnji !== sanBroj(broj)) return nijePoslano(`Uređaj može ponoviti samo zadnji račun${zadnji ? ` (broj ${zadnji})` : ''}.`);
        return this._posalji(KOMANDA_DUPLIKAT, tring.buildZahtjev(++brojZahtjeva, 6));
    }
    // Periodični izvještaj od–do i provjera režima rada (MAL-04).
    async periodicniIzvjestaj(od, doDatum) {
        const a = datumUredjaja(od, '00:00:00');
        const b = datumUredjaja(doDatum, '23:59:59');
        // neispravan period ne ide na uređaj — bez datuma bi izvještaj bio za pogrešan period
        if (!a || !b) return nijePoslano('Upiši datum od i do za periodični izvještaj.');
        return this._posalji(tring.KOMANDE.periodicni, buildPeriodicniXml(a, b));
    }
    // Režim rada uređaja mora biti Maloprodaja pri otvaranju kase. Uređaj koji ne vraća polje → maloprodaja=null (ne blokiraj).
    async provjeriRezim() {
        const r = await this._posalji(tring.KOMANDE.osnovne, tring.buildPrazno());
        const o = (r && r.odgovori) || {};
        const sirovi = o.RezimRada ?? o.Rezim ?? o.NacinRada ?? o.mode ?? o.Mode ?? null;
        const s = String(sirovi == null ? '' : sirovi).trim().toLowerCase();
        const maloprodaja = /maloprod|retail/.test(s) ? true : (/veleprod|obuk|trening|servis|training/.test(s) ? false : null);
        return { ...r, rezim: sirovi == null ? null : String(sirovi), maloprodaja };
    }
}

// EsetDrajver — BUDUĆA implementacija (CPF API kad izađe 2027). Isti interface; dokaz da apstrakcija drži.
class EsetDrajver {
    get tip() { return 'eset'; }
    async fiskalizuj() { throw new Error('EsetDrajver još nije implementiran (CPF API, ~2027).'); }
}

function napraviDrajver(tip, opcije = {}) { return tip === 'eset' ? new EsetDrajver() : new TringDrajver(opcije); }

module.exports = { TringDrajver, EsetDrajver, napraviDrajver, uredjajIzOdgovora, greskaUredjaja };
