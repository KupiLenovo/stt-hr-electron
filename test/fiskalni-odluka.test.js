// 4.8.0-beta.5, drugi pregled (28.12.2026) — jedna prodaja = jedan fiskalni račun, i račun bez odgovora uređaja ne ostaje zaglavljen.
// Svi padaju na stanju prije popravke:
//   ODL.1  račun bez odgovora, javljen serveru kao „nepoznato", kasa je ponovnim klikom štampala drugi put;
//   ODL.2  uređaj javi uspjeh bez broja → drugi klik je štampao ponovo;  ODL.3–6  faktura/povrat bez odgovora nije imala izlaz;
//   ODL.7  dvije sinhronizacije istog reda su sakrile broj;  ODL.8  „Fiskalizuj sve": broj je ostajao samo na ovom računaru;
//   ODL.9/10  poslije vraćanja baze na nulu ili promjene firme nova faktura je dobijala broj stare, bez štampe.
'use strict';
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const posKes = require('../lib/pos-kes');
const { napraviMost } = require('../lib/fiskalni-most');
const O = require('../lib/odluka-racuna');

let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odluka-')); posKes.init(dir); });
afterEach(() => { posKes.zatvori(); fs.rmSync(dir, { recursive: true, force: true }); });

const OK = (n) => ({ uspjeh: true, fiskalni_broj: n == null ? null : String(n), raw: '<VrstaOdgovora>OK</VrstaOdgovora>' });
/** Lažni uređaj: brojač, traka i način na koji odgovori na sljedeći račun ('ok' | 'bez_broja' | 'istek'). */
function uredjaj() {
    const u = { bf: 100, rf: 7, cash: 0, traka: [], odgovor: 'ok', prije: null };
    const stampaj = async (r, povrat) => {
        const iznos = r.placanja.reduce((a, p) => a + p.iznos_fening, 0);
        const broj = povrat ? ++u.rf : ++u.bf;
        u.cash += povrat ? -iznos : iznos;
        u.traka.push({ broj, iznos });
        if (u.prije) await u.prije();
        if (u.odgovor === 'istek') return { uspjeh: false, veza_pukla: true, raw: '', greska: { poruka: 'istek' } };
        return OK(u.odgovor === 'bez_broja' ? null : broj);
    };
    u.drajver = {
        osnovneInformacije: async () => ({ uspjeh: true, raw: '', odgovori: { ibfm: 'AA1', last_BF: String(u.bf), last_RF: String(u.rf), cash: (u.cash / 100).toFixed(2), card: '0.00', check: '0.00', transfer_order: '0.00', z_number: '5' } }),
        fiskalizuj: (r) => stampaj(r, false), reklamiraj: (r) => stampaj(r, true),
    };
    return u;
}
const red = (uid) => posKes.redRacuna(uid);
const prosloVrijeme = (uid) => posKes.baza().prepare('UPDATE queue_racun SET pokusaj_ms=pokusaj_ms-60000 WHERE lokalni_uid=?').run(uid);   // 45 s čekanja je prošlo
const stavke = (iznos) => [{ naziv: 'Roba', jm: 'kom', cijena_fening: iznos, stopa_oznaka: 'E', kolicina_mili: 1000 }];
const racun = (uid, iznos = 500, jos = {}) => ({ lokalni_uid: uid, racun_id: null, skladiste_id: 3, tip: 'fiskalni', stavke: stavke(iznos), placanja: [{ vrsta: 'Gotovina', iznos_fening: iznos }], iznos_fening: iznos, ...jos });
const prodaja = (uid, iznos) => racun(uid, iznos, { kanal: 'mp', smjena_id: 9, payload: { lokalni_uid: uid, skladiste_id: 3, smjena_id: 9, za_sync: true } });
const faktura = (id, iznos) => racun(`vp:${id}`, iznos, { racun_id: id, kanal: 'fiskalizovano' });
const naknadno = (uid, iznos) => racun(uid, iznos, { racun_id: 55, kanal: 'fiskalizovano' });
const sinhronizuj = () => { const r = posKes.nesinhronizovani().racuni; for (const x of r) posKes.oznaciPoslan(x.lokalni_uid, 55); return r; };

test('ODL.1 bez odgovora → serveru „nepoznato" → vraćena korpa s istim ključem se NE štampa ponovo; „Fiskalizuj sve" prvo čita brojač', async () => {
    const u = uredjaj(); u.odgovor = 'istek';
    const most = napraviMost({ drajver: u.drajver, posKes });
    assert.equal((await most.naplati(prodaja('U1'))).ishod, 'nepoznato');
    assert.equal(sinhronizuj()[0].fiskalni_status, 'nepoznato');
    assert.equal(red('U1').stanje, 'poslan');
    u.odgovor = 'ok';
    const opet = await most.naplati(prodaja('U1'));
    assert.equal(opet.ishod, 'blokirano'); assert.equal(opet.vlastiti, true);
    assert.equal(u.traka.length, 1, 'na traci je jedan račun');
    prosloVrijeme('U1');
    const n = await most.naplati(naknadno('U1'));
    assert.equal(n.ishod, 'fiskalizovan'); assert.equal(n.fiskalni_broj, '101'); assert.equal(n.fiskalni_potvrda, 'brojac');
    assert.equal(u.traka.length, 1, 'i kad je na serveru rečeno da nije odštampan: brojač kaže da jeste');
    assert.equal(red('U1').mozda_odstampan, null);
    assert.equal(sinhronizuj()[0].fiskalni_broj, '101', 'broj ide i serveru');
    assert.equal((await most.naplati(prodaja('U1'))).vec, true);
});

test('ODL.2 uspjeh bez broja računa nije „fiskalizovan": broj da brojač, a drugi klik ne štampa', async () => {
    const u = uredjaj(); u.odgovor = 'bez_broja';
    const most = napraviMost({ drajver: u.drajver, posKes });
    assert.equal((await most.naplati(faktura(12))).ishod, 'nepoznato');
    prosloVrijeme('vp:12');
    const r = await most.naplati(faktura(12));
    assert.equal(r.ishod, 'fiskalizovan'); assert.equal(r.fiskalni_broj, '101'); assert.equal(r.fiskalni_potvrda, 'brojac');
    assert.equal(u.traka.length, 1);
    // red iz beta.4: „odštampan" bez broja
    posKes.baza().prepare("UPDATE queue_racun SET stanje='fiskalizovan_lokalno', fiskalni_broj=NULL WHERE lokalni_uid='vp:12'").run();
    assert.equal((await most.naplati(faktura(12))).ishod, 'blokirano');
    posKes.zatecenoPriStartu();
    assert.equal(red('vp:12').stanje, 'nepoznato');
});

test('ODL.3 faktura bez odgovora na uređaju koji štampaju i drugi: broj s trake upiše čovjek, u granicama brojača', async () => {
    const u = uredjaj(); u.odgovor = 'istek';
    let odluka = null; const pitano = [];
    const most = napraviMost({ drajver: u.drajver, posKes, dijeliSeUredjaj: () => true, pitajOdluku: async (p) => { pitano.push(p); return odluka; } });
    await most.naplati(faktura(12));
    u.odgovor = 'ok';
    assert.match((await most.naplati(faktura(12))).poruka, /možda još štampa ovaj račun\. Pokušaj ponovo za \d+ s\./);
    assert.equal(pitano.length, 0, 'prije 45 s se ne pita — uređaj možda još štampa');
    prosloVrijeme('vp:12');
    assert.equal((await most.naplati(faktura(12))).ishod, 'blokirano', 'bez odluke ostaje kako jeste');
    assert.deepEqual(O.rasponBroja(pitano[0]), { od: 100, do: 101 });
    for (const [broj, sta] of [[100, /prije ovog računa/], [102, /Zadnji broj na uređaju je 101/]]) {
        odluka = { broj };
        assert.match((await most.naplati(faktura(12))).poruka, sta);
    }
    odluka = { broj: 101 };
    const r = await most.naplati(faktura(12));
    assert.equal(r.ishod, 'fiskalizovan'); assert.equal(r.fiskalni_broj, '101'); assert.equal(r.fiskalni_potvrda, 'voditelj'); assert.equal(r.pitaj, undefined);
    assert.equal(u.traka.length, 1);
});

test('ODL.4 povrat koji nije odštampan, a iza njega je prošla prodaja: poslije potvrde ide na uređaj, jednom i kad se klikne dvaput', async () => {
    const u = uredjaj();
    let pitano = 0;
    const most = napraviMost({ drajver: u.drajver, posKes, pitajOdluku: async () => { pitano++; await new Promise((r) => setTimeout(r, 20)); return { nije: true }; } });
    const povrat = racun('id:44', 300, { racun_id: 44, kanal: 'fiskalizovano', tip: 'reklamirani', original_broj: '90' });
    const pravi = u.drajver.reklamiraj;
    u.drajver.reklamiraj = async () => ({ uspjeh: false, veza_pukla: true, raw: '' });   // nije ni stigao do trake
    assert.equal((await most.naplati(povrat)).ishod, 'nepoznato');
    u.drajver.reklamiraj = pravi;
    await most.naplati(prodaja('U2'));
    prosloVrijeme('id:44');
    const [a, b] = await Promise.all([most.naplati(povrat), most.naplati(povrat)]);
    assert.equal(a.ishod, 'fiskalizovan'); assert.equal(b.ishod, 'fiskalizovan');
    assert.equal(a.fiskalni_broj, '8'); assert.equal(b.fiskalni_broj, '8');
    assert.equal(pitano, 1, 'jedno pitanje na ekranu');
    assert.equal(u.traka.length, 2, 'prodaja i jedan povrat');
});

test('ODL.5 broj koji već ima kasniji račun s ovog računara se ne prima; nestala veza s uređajem ne otvara pitanje', async () => {
    const u = uredjaj(); u.odgovor = 'istek';
    const most = napraviMost({ drajver: u.drajver, posKes, pitajOdluku: async () => ({ broj: 102 }) });
    await most.naplati(faktura(12));
    u.odgovor = 'ok';
    await most.naplati(prodaja('U3', 700));   // 102
    prosloVrijeme('vp:12');
    assert.match((await most.naplati(faktura(12))).poruka, /Broj 102 već ima drugi račun/);
    const osn = u.drajver.osnovneInformacije;
    u.drajver.osnovneInformacije = async () => ({ uspjeh: false, veza_pukla: true });
    assert.match((await most.naplati(faktura(12))).poruka, /uređaj se sada ne javlja/);
    u.drajver.osnovneInformacije = osn;
    assert.equal(red('vp:12').stanje, 'nepoznato');
});

test('ODL.6 dok se čeka odluka o jednom računu, ostale naplate rade', async () => {
    const u = uredjaj(); u.odgovor = 'istek';
    let odluci;
    const most = napraviMost({ drajver: u.drajver, posKes, dijeliSeUredjaj: () => true, pitajOdluku: () => new Promise((r) => { odluci = r; }) });
    await most.naplati(faktura(12));
    prosloVrijeme('vp:12');
    u.odgovor = 'ok';
    const ceka = most.naplati(faktura(12));
    for (let i = 0; i < 200 && !odluci; i++) await new Promise((r) => setTimeout(r, 5));
    assert.ok(odluci, 'pitanje je na ekranu');
    const druga = await Promise.race([most.naplati(prodaja('U4')), new Promise((r) => setTimeout(() => r('ZAGLAVLJENO'), 1000))]);
    assert.equal(druga.ishod, 'fiskalizovan');
    odluci(null);
    assert.equal((await ceka).ishod, 'blokirano');
});

test('ODL.7 dvije sinhronizacije nose isti račun od prije štampe: nijedna potvrda ne sakrije broj', async () => {
    const u = uredjaj();
    const most = napraviMost({ drajver: u.drajver, posKes });
    posKes.dodajURed({ lokalni_uid: 'U5', skladiste_id: 3 });
    posKes.nesinhronizovani(); posKes.nesinhronizovani();        // dva prozora, isti red
    u.prije = async () => { posKes.oznaciPoslan('U5', 55); };    // prva potvrda stigne usred štampe
    await most.naplati(prodaja('U5'));
    posKes.oznaciPoslan('U5', 55);                               // druga tek poslije
    assert.equal(red('U5').poslan, 0, 'server još nema broj');
    const [s] = sinhronizuj();
    assert.equal(s.fiskalni_broj, '101');
    assert.equal(red('U5').poslan, 1, 'potvrda poslije slanja s brojem zaključi red');
    assert.equal(posKes.nesinhronizovaniBroj(), 0);
});

test('ODL.7b izgubljen odgovor servera traži još jedno slanje, ne ostavlja red zauvijek', async () => {
    const most = napraviMost({ drajver: uredjaj().drajver, posKes });
    posKes.dodajURed({ lokalni_uid: 'U6', skladiste_id: 3 });
    posKes.nesinhronizovani();                                   // odgovor na ovo nikad ne stigne
    await most.naplati(prodaja('U6'));
    sinhronizuj();
    sinhronizuj();
    assert.equal(red('U6').poslan, 1);
});

test('ODL.8 „Fiskalizuj sve" za prodaju s ove kase: ako javljanje serveru padne, broj ide kroz sinhronizaciju', async () => {
    const u = uredjaj();
    const most = napraviMost({ drajver: u.drajver, posKes });
    const pravi = u.drajver.osnovneInformacije;
    u.drajver.osnovneInformacije = async () => ({ uspjeh: false, veza_pukla: true });
    assert.equal((await most.naplati(prodaja('U7'))).ishod, 'nedostupan');
    sinhronizuj();
    u.drajver.osnovneInformacije = pravi;
    assert.equal((await most.naplati(naknadno('U7'))).ishod, 'fiskalizovan');   // odgovor serveru ovdje „padne"
    const [s] = posKes.nesinhronizovani().racuni;
    assert.equal(s.lokalni_uid, 'U7'); assert.equal(s.fiskalni_broj, '101'); assert.equal(s.fiskalni_status, 'fiskalizovan');
    assert.equal(s.za_sync, true, 'serveru ide račun kase, ne zahtjev uređaju');
    // račun druge kase (nema svog reda) i dalje ne ide u sinhronizaciju
    await most.naplati(naknadno('TUDJI', 800));
    assert.deepEqual(posKes.nesinhronizovani().racuni.map((r) => r.lokalni_uid), ['U7']);
});

test('ODL.9 nova faktura s brojem stare (baza na nuli) ne dobija tuđi fiskalni broj', async () => {
    const u = uredjaj();
    const most = napraviMost({ drajver: u.drajver, posKes });
    await most.naplati(faktura(12, 500));
    assert.equal((await most.naplati(faktura(12, 500))).vec, true, 'ista faktura: broj bez nove štampe');
    const r = await most.naplati(faktura(12, 99900));
    assert.equal(r.ishod, 'blokirano'); assert.equal(r.drugi_racun, true); assert.equal(r.fiskalni_broj, undefined);
    assert.match(r.poruka, /drugi račun \(5,00 KM, fiskalni broj 101, \d\d\.\d\d\.\d{4} u \d\d:\d\d\)/);
    const druge = { ...faktura(12, 500), stavke: [{ ...stavke(250)[0], kolicina_mili: 2000 }] };
    assert.equal((await most.naplati(druge)).drugi_racun, true, 'isti iznos, druge stavke');
    assert.equal((await most.naplati({ ...faktura(12, 500), stavke: [{ ...stavke(500)[0], naziv: 'Drugi naziv' }] })).vec, true, 'promijenjen naziv nije drugi račun');
    assert.equal(posKes.skloniStaruBazu(Date.now() - 3600000), 0, 'baza starija od reda: ništa se ne dira');
    assert.equal(posKes.skloniStaruBazu(Date.now() + 1000), 1);
    const n = await most.naplati(faktura(12, 99900));
    assert.equal(n.ishod, 'fiskalizovan'); assert.equal(n.vec, undefined); assert.equal(n.fiskalni_broj, '102');
    assert.deepEqual(u.traka.map((t) => t.iznos), [500, 99900]);
});

test('ODL.10 promjena firme: zapisi faktura čekaju pod svojom firmom i vrate se s njom; račun usred štampe i prodaja se ne diraju', async () => {
    const u = uredjaj();
    const most = napraviMost({ drajver: u.drajver, posKes });
    const A = 'https://abc.aierp.ba'; const B = 'https://abc.aierp.ba.example';
    await most.naplati(faktura(12, 500)); await most.naplati(prodaja('U8'));
    posKes.pripremiNaplatu({ ...faktura(13, 100) });
    assert.equal(posKes.skloniFirmu(A), 1);
    assert.equal(red('vp:12'), null); assert.equal(red('vp:13').stanje, 'priprema'); assert.equal(red('U8').stanje, 'fiskalizovan_lokalno');
    assert.equal((await most.naplati(faktura(12, 700))).fiskalni_broj, '103', 'faktura 12 druge firme je nov račun');
    posKes.baza().prepare("DELETE FROM queue_racun WHERE lokalni_uid='vp:13'").run();
    assert.equal(posKes.skloniFirmu(B), 1);
    assert.equal(posKes.vratiFirmu(A), 1);
    assert.equal((await most.naplati(faktura(12, 500))).fiskalni_broj, '101');
    assert.equal(posKes.vratiFirmu(A), 0);
});

test('ODL.11 broj s trake, iznos, vrijeme i odgovor stranice', () => {
    const p = { ibfm: 'A', last_BF: 100, last_RF: 7 }; const n = { ibfm: 'A', last_BF: 105, last_RF: 9 };
    assert.deepEqual(O.rasponBroja({ prije: p, poslije: n, tip: 'fiskalni' }), { od: 100, do: 105 });
    assert.deepEqual(O.rasponBroja({ prije: p, poslije: n, tip: 'reklamirani' }), { od: 7, do: 9 });
    assert.deepEqual(O.rasponBroja({ prije: { ...p, ibfm: 'B' }, poslije: n, tip: 'fiskalni' }), { od: 100, do: null }, 'drugi uređaj: brojač novog ne govori ništa o traci starog');
    assert.deepEqual(O.rasponBroja({ prije: null, poslije: { last_BF: null }, tip: 'fiskalni' }), { od: null, do: null });
    const r = { od: 100, do: 105 };
    for (const b of [101, '105']) assert.equal(O.greskaBroja(b, r), null);
    for (const b of [100, 106, 0, -1, '', null, 'abc', 101.5]) assert.ok(O.greskaBroja(b, r), String(b));
    assert.equal(O.iznosTekst(123456789), '1.234.567,89 KM'); assert.equal(O.iznosTekst(5), '0,05 KM');
    assert.equal(O.kadTekst('2026-12-28 14:05:33'), '28.12.2026 u 14:05'); assert.equal(O.kadTekst(null), '');
    assert.deepEqual(O.izAdrese('file:///x.html?a=1#broj=101'), { broj: 101 }); assert.deepEqual(O.izAdrese('file:///x.html#nije'), { nije: true });
    for (const h of ['#odustani', '', '#broj=', '#broj=1x']) assert.equal(O.izAdrese('file:///x.html' + h), null);
});

test('ODL.12 prozor s pitanjem: jedan po jedan, bez mosta; gašenje programa odustaje od svih', async () => {
    const prozori = [];
    class Prozor {
        constructor(o) { this.o = o; this.d = {}; this.w = {}; prozori.push(this); this.webContents = { on: (k, f) => { this.w[k] = f; }, setWindowOpenHandler: (f) => { this.novi = f; } }; }
        removeMenu() {} once(k, f) { this.d[k] = f; } on(k, f) { this.d[k] = f; } show() {} isDestroyed() { return !!this.mrtav; }
        loadFile(f, o) { this.f = f; this.q = o.query; return Promise.resolve(); }
        close() { if (this.mrtav) return; this.mrtav = true; this.d.closed(); }
    }
    const roditelj = {};
    const p = O.napraviPitanje({ BrowserWindow: Prozor, roditelj: () => roditelj, stranica: 'x.html' });
    const r = { tip: 'fiskalni', iznos_fening: 500, pokusaj_at: '2026-12-28 14:05:33', prije: { last_BF: 100 }, poslije: { last_BF: 101 } };
    const korak = () => new Promise((g) => setTimeout(g, 5));
    const a = p.pitaj(r); const b = p.pitaj(r);
    await korak();
    assert.equal(prozori.length, 1, 'drugi čeka');
    const w = prozori[0];
    assert.equal(w.o.modal, true); assert.equal(w.o.parent, roditelj); assert.equal(w.o.webPreferences.sandbox, true); assert.equal(w.o.webPreferences.preload, undefined);
    assert.deepEqual(w.q, { iznos: '5,00 KM', kad: '28.12.2026 u 14:05', vrsta: 'racun', od: '100', do: '101' });
    assert.deepEqual(w.novi(), { action: 'deny' });
    w.w['did-navigate-in-page'](null, 'file:///x.html#broj=101');
    assert.deepEqual(await a, { broj: 101 });
    await korak();
    assert.equal(prozori.length, 2);
    const c = p.pitaj(r);
    p.zatvori();
    assert.equal(await b, null); assert.equal(await c, null);
    assert.equal(await p.pitaj(r), null, 'ni pitanje koje stigne poslije zahtjeva za gašenje');
    assert.equal(prozori.length, 2, 'onaj koji je čekao se ne otvara');
    assert.equal(p.otvoreno(), false);
    p.nastavi();   // gašenje je otkazano
    const d = p.pitaj(r);
    await korak();
    assert.equal(prozori.length, 3);
    prozori[2].close(); assert.equal(await d, null);
});

// ---- treći pregled (28.12.2026): ODL.13–20 padaju na stanju prije popravke ----
test('ODL.13 sinhronizacija zaključi račun dok je pitanje na ekranu: upisan broj važi i ništa se ne štampa', async () => {
    const u = uredjaj(); u.odgovor = 'istek';
    const most = napraviMost({ drajver: u.drajver, posKes, dijeliSeUredjaj: () => true, pitajOdluku: async () => { sinhronizuj(); return { broj: 101 }; } });
    await most.naplati(prodaja('U1'));
    prosloVrijeme('U1');
    u.odgovor = 'ok';
    const r = await most.naplati(naknadno('U1'));
    assert.equal(r.ishod, 'fiskalizovan'); assert.equal(r.fiskalni_broj, '101'); assert.equal(r.fiskalni_potvrda, 'voditelj');
    assert.equal(u.traka.length, 1);
    assert.equal(sinhronizuj()[0].fiskalni_broj, '101');
});

test('ODL.14 sinhronizacija prođe dok se čita brojač ili dok račun čeka iza druge naplate: pita se, ne štampa se', async () => {
    const u = uredjaj(); u.odgovor = 'istek';
    let pitano = 0;
    const most = napraviMost({ drajver: u.drajver, posKes, dijeliSeUredjaj: () => true, pitajOdluku: async () => { pitano++; return null; } });
    await most.naplati(prodaja('U1'));
    prosloVrijeme('U1');
    u.odgovor = 'ok';
    const osn = u.drajver.osnovneInformacije;
    u.drajver.osnovneInformacije = async () => { sinhronizuj(); return osn(); };
    assert.equal((await most.naplati(naknadno('U1'))).ishod, 'blokirano');
    u.drajver.osnovneInformacije = osn;
    assert.equal(red('U1').stanje, 'poslan');
    u.prije = async () => { sinhronizuj(); };
    const [druga, prva] = await Promise.all([most.naplati(prodaja('U2', 700)), most.naplati(naknadno('U1'))]);
    assert.equal(druga.ishod, 'fiskalizovan'); assert.equal(prva.ishod, 'blokirano');
    assert.equal(pitano, 2);
    assert.deepEqual(u.traka.map((t) => t.iznos), [500, 700]);
});

test('ODL.15 poslije broja s trake se ne štampa ni kad je red u međuvremenu nestao', async () => {
    const u = uredjaj(); u.odgovor = 'istek';
    const most = napraviMost({ drajver: u.drajver, posKes, dijeliSeUredjaj: () => true, pitajOdluku: async () => { posKes.baza().prepare('DELETE FROM queue_racun').run(); return { broj: 101 }; } });
    await most.naplati(faktura(12));
    prosloVrijeme('vp:12');
    const r = await most.naplati(faktura(12));
    assert.equal(r.ishod, 'blokirano'); assert.match(r.poruka, /Uređaju nije poslano ništa/); assert.equal(r.pitaj, undefined);
    assert.equal(u.traka.length, 1);
});

test('ODL.16 faktura istog iznosa: drugi broj fakture, drugi kupac ili drugi original je drugi račun', async () => {
    const u = uredjaj();
    const most = napraviMost({ drajver: u.drajver, posKes });
    const f = (napomena, idbroj) => ({ ...faktura(12, 10000), napomena, kupac: { idbroj, naziv: 'Kupac' } });
    const prva = f('Broj fakture-računa: 12/2026', '4200000000001');
    await most.naplati(prva);
    assert.equal(most.drugiRacun(prva), false);
    assert.equal((await most.naplati(f('Invoice number: 12/2026, avans 3', '4200000000001'))).vec, true, 'drugi jezik i dopisan avans: ista faktura');
    for (const druga of [f('Broj fakture-računa: 12/2027', '4200000000001'), f('Broj fakture-računa: 12/2026', '4200000000002'), f('Broj fakture-računa: 12/2026', '')]) {
        assert.equal(most.drugiRacun(druga), true);
        const r = await most.naplati(druga);
        assert.equal(r.ishod, 'blokirano'); assert.equal(r.fiskalni_broj, undefined);
    }
    const povrat = (original_broj) => racun('id:5', 300, { racun_id: 5, kanal: 'fiskalizovano', tip: 'reklamirani', original_broj });
    await most.naplati(povrat('90'));
    assert.equal((await most.naplati(povrat('90'))).vec, true);
    assert.equal((await most.naplati(povrat('91'))).drugi_racun, true);
    assert.equal(u.traka.length, 2);
});

test('ODL.17 faktura izmijenjena dok je bila bez odgovora: nije odštampana → ide nova; odštampana → kaže se broj i iznos', async () => {
    const u = uredjaj(); u.odgovor = 'istek';
    let odluka = { nije: true };
    const most = napraviMost({ drajver: u.drajver, posKes, dijeliSeUredjaj: () => true, pitajOdluku: async () => odluka });
    const pravi = u.drajver.fiskalizuj;
    u.drajver.fiskalizuj = async () => ({ uspjeh: false, veza_pukla: true, raw: '' });
    await most.naplati(faktura(12, 5000));
    u.drajver.fiskalizuj = pravi; u.odgovor = 'ok';
    await most.naplati(prodaja('U2', 700));
    prosloVrijeme('vp:12');
    assert.equal((await most.naplati(faktura(12, 5500))).fiskalni_broj, '102');
    u.odgovor = 'istek';
    await most.naplati(faktura(13, 5000));   // 103
    prosloVrijeme('vp:13');
    u.odgovor = 'ok'; odluka = { broj: 103 };
    const r = await most.naplati(faktura(13, 5500));
    assert.equal(r.ishod, 'blokirano'); assert.match(r.poruka, /50,00 KM, fiskalni broj 103[\s\S]*vrati ga na 50,00 KM/);
    assert.equal((await most.naplati(faktura(13, 5000))).fiskalni_broj, '103');
    assert.deepEqual(u.traka.map((t) => t.iznos), [700, 5500, 5000]);
});

test('ODL.18 zamijenjen uređaj: broj sa stare trake se prima iako je brojač novog manji', async () => {
    const u = uredjaj(); u.odgovor = 'istek';
    const most = napraviMost({ drajver: u.drajver, posKes, pitajOdluku: async () => ({ broj: 101 }) });
    await most.naplati(faktura(12));
    prosloVrijeme('vp:12');
    const osn = u.drajver.osnovneInformacije; u.odgovor = 'ok';
    u.drajver.osnovneInformacije = async () => { const i = await osn(); return { ...i, odgovori: { ...i.odgovori, ibfm: 'NOVI', last_BF: '3', last_RF: '0' } }; };
    assert.equal((await most.naplati(faktura(12))).fiskalni_broj, '101');
    assert.equal(u.traka.length, 1);
});

test('ODL.19 sat računara vraćen unazad: račun koji nije odštampan ne dobija broj onog poslije njega', async () => {
    const u = uredjaj();
    const most = napraviMost({ drajver: u.drajver, posKes });
    const sat = Date.now; let pomak = 3600e3; Date.now = () => sat() + pomak;
    try {
        const pravi = u.drajver.fiskalizuj;
        u.drajver.fiskalizuj = async () => ({ uspjeh: false, veza_pukla: true, raw: '' });
        await most.naplati(prodaja('A'));
        u.drajver.fiskalizuj = pravi; pomak = 0;
        assert.equal((await most.naplati(prodaja('B'))).fiskalni_broj, '101');
        pomak = 2 * 3600e3;
        const o = await most.oporaviRedove();
        assert.equal(o.fiskalizovano, 0); assert.equal(o.voditelj, 1);
        assert.equal(red('A').fiskalni_broj, null);
        assert.equal(posKes.kasnijiPokusaj('B', red('B').pokusaj_ms), false);
    } finally { Date.now = sat; }
    // broj koji već ima drugi račun istog uređaja ne ide ni kad se redoslijed ne zna (red iz ranije verzije)
    posKes.baza().prepare("UPDATE queue_racun SET pokusaj_rb=NULL").run();
    assert.equal((await most.oporaviRedove(Date.now() + 3 * 3600e3)).fiskalizovano, 0);
    assert.equal(posKes.brojZauzet('101', 'fiskalni', 'A', 'AA1'), true);
    assert.equal(posKes.brojZauzet('101', 'fiskalni', 'A', 'DRUGI'), false);
});

test('ODL.20 nadogradnja: račun koji je ranija verzija javila bez odgovora ostaje zaštićen; odbijen i neposlan smije ponovo', async () => {
    const u = uredjaj();
    const most = napraviMost({ drajver: u.drajver, posKes });
    for (const id of ['N1', 'N2', 'N3', 'OK1']) await most.naplati(prodaja(id));
    const b = posKes.baza();
    const stari = b.prepare("UPDATE queue_racun SET stanje='poslan', poslan=1, fiskalni_broj=NULL, fiskalni_greska=? WHERE lokalni_uid=?");
    stari.run('Uređaj nije odgovorio na vrijeme — provjeri na uređaju.', 'N1'); stari.run('Aplikacija je prekinuta tokom štampe — nema odgovora uređaja.', 'N2');
    stari.run(null, 'N3'); stari.run('Fiskalni uređaj ne odgovara — račun nije poslan.', 'OK1');
    b.exec('ALTER TABLE queue_racun DROP COLUMN mozda_odstampan');
    posKes.zatvori(); posKes.init(dir);
    for (const id of ['N1', 'N2', 'N3']) { assert.equal(red(id).mozda_odstampan, 1, id); assert.equal((await most.naplati(prodaja(id))).ishod, 'blokirano', id); }
    assert.equal(red('OK1').mozda_odstampan, null);
    assert.equal((await most.naplati(prodaja('OK1'))).ishod, 'fiskalizovan');
    assert.equal(u.traka.length, 5);
});

test('ODL.21 prebrojavanje reda poslije svake naplate ne zadržava račun u redu', async () => {
    const u = uredjaj();
    const most = napraviMost({ drajver: u.drajver, posKes });
    const sat = Date.now; let pomak = 0; Date.now = () => sat() + pomak;
    try {
        posKes.dodajURed({ lokalni_uid: 'U5', skladiste_id: 3 });
        for (let i = 0; i < 9; i++) posKes.nesinhronizovani();   // samo brojanje: potvrda nikad ne stiže
        await most.naplati(prodaja('U5'));
        posKes.nesinhronizovani(); posKes.oznaciPoslan('U5', 55);
        assert.equal(red('U5').poslan, 0, 'potvrda može biti i ona od prije štampe');
        pomak = 11 * 60e3;
        sinhronizuj();
        assert.equal(red('U5').poslan, 1);
    } finally { Date.now = sat; }
});
