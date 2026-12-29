// 4.8.0-beta.5, drugi pregled (28.12.2026) — jedna prodaja = jedan fiskalni račun, i račun bez odgovora uređaja ne ostaje zaglavljen.
// Svi padaju na stanju prije popravke:
//   ODL.1  račun bez odgovora, javljen serveru kao „nepoznato", kasa je ponovnim klikom štampala drugi put;
//   ODL.2  uređaj javi uspjeh bez broja → drugi klik je štampao ponovo;  ODL.3–6  faktura/povrat bez odgovora nije imala izlaz;
//   ODL.7  dvije sinhronizacije istog reda su sakrile broj;  ODL.8  „Fiskalizuj sve": broj je ostajao samo na ovom računaru;
//   ODL.9/10  poslije vraćanja baze na nulu ili promjene firme nova faktura je dobijala broj stare, bez štampe;
//   ODL.22–33  četvrti pregled: čekanje po satu procesa, snimak dok uređaj još štampa, prored, račun poslan s drugog računara, ispravljen JIB,
//   uređaj bez oznake, pun disk, zapis sklonjen dok je pitanje otvoreno, krivo prekucan broj na zamijenjenom uređaju,
//   isto pitanje otvoreno na dva računara;
//   ODL.34–41  peti pregled: štampa samo računar koji je na serveru preuzeo slanje, broj koji server ne primi, pun disk prije slanja.
'use strict';
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const posKes = require('../lib/pos-kes');
const most_ = require('../lib/fiskalni-most');
// Most čeka po satu procesa; testovi ga pomjere (prosloVrijeme) umjesto da čekaju 45 s
let pomakSata = 0;
const sat = () => performance.now() + pomakSata;
const napraviMost = (o) => most_.napraviMost({ sat, ...o });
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
const prosloVrijeme = () => { pomakSata += 60000; };   // 45 s čekanja je prošlo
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

test('ODL.10 promjena firme: zapisi faktura čekaju pod svojom firmom i vrate se s njom, i oni ostali usred naplate; prodaja se ne dira', async () => {
    const u = uredjaj();
    const most = napraviMost({ drajver: u.drajver, posKes });
    const A = 'https://abc.aierp.ba'; const B = 'https://abc.aierp.ba.example';
    await most.naplati(faktura(12, 500)); await most.naplati(prodaja('U8'));
    // main.js promjenu firme odbija dok uređaj radi, pa je red „priprema"/„šalje uređaju" ovdje uvijek ostatak ranije naplate
    posKes.pripremiNaplatu({ ...faktura(13, 100) }); posKes.pripremiNaplatu({ ...faktura(14, 100) });
    posKes.oznaciSaljeUredjaju('vp:14', { last_BF: 102 }, '2026-12-28 10:00:00', Date.now());
    assert.equal(posKes.skloniFirmu(A), 3);
    for (const id of [12, 13, 14]) assert.equal(red(`vp:${id}`), null);
    assert.equal(red(`firma-${A}|vp:13`).stanje, 'greska'); assert.equal(red(`firma-${A}|vp:14`).stanje, 'nepoznato');
    assert.equal(red('U8').stanje, 'fiskalizovan_lokalno');
    assert.equal((await most.naplati(faktura(12, 700))).fiskalni_broj, '103', 'faktura 12 druge firme je nov račun');
    assert.equal(posKes.skloniFirmu(B), 1);
    assert.equal(posKes.vratiFirmu(A), 3);
    assert.equal((await most.naplati(faktura(12, 500))).fiskalni_broj, '101');
    assert.equal(posKes.vratiFirmu(A), 0);
    // ostatak ranijeg prelaska pod istim imenom ne zaustavi sljedeći: zadnji zapis ima prednost, stari se čuva i ne vraća
    posKes.pripremiNaplatu({ ...faktura(12, 900), lokalni_uid: `firma-${A}|vp:12` });
    assert.equal(posKes.skloniFirmu(A), 3);
    assert.equal(posKes.vratiFirmu(A), 3);
    assert.equal(red('vp:12').fiskalni_broj, '101');
    assert.equal(posKes.baza().prepare("SELECT COUNT(*) c FROM queue_racun WHERE iznos_fening=900").get().c, 1);
});

test('ODL.11 broj s trake, iznos, vrijeme i odgovor stranice', () => {
    const p = { ibfm: 'A', last_BF: 100, last_RF: 7 }; const n = { ibfm: 'A', last_BF: 105, last_RF: 9 };
    assert.deepEqual(O.rasponBroja({ prije: p, poslije: n, tip: 'fiskalni' }), { od: 100, do: 105 });
    assert.deepEqual(O.rasponBroja({ prije: p, poslije: n, tip: 'reklamirani' }), { od: 7, do: 9 });
    assert.deepEqual(O.rasponBroja({ prije: { ...p, ibfm: 'B' }, poslije: n, tip: 'fiskalni' }), { od: 100, do: null }, 'drugi uređaj: brojač novog ne govori ništa o traci starog');
    assert.deepEqual(O.rasponBroja({ prije: null, poslije: { last_BF: null }, tip: 'fiskalni' }), { od: null, do: null });
    assert.deepEqual(O.rasponBroja({ prije: { last_BF: 100 }, poslije: { last_BF: 3 }, tip: 'fiskalni' }), { od: 100, do: null }, 'bez oznake uređaja: brojač je pao, dakle drugi uređaj');
    const r = { od: 100, do: 105 };
    for (const b of [101, '105']) assert.equal(O.greskaBroja(b, r), null);
    for (const b of [100, 106, 0, -1, '', null, 'abc', 101.5]) assert.ok(O.greskaBroja(b, r), String(b));
    assert.equal(O.iznosTekst(123456789), '1.234.567,89 KM'); assert.equal(O.iznosTekst(5), '0,05 KM');
    assert.equal(O.kadTekst('2026-12-28 14:05:33'), '28.12.2026 u 14:05'); assert.equal(O.kadTekst(null), '');
    assert.deepEqual(O.izAdrese('file:///x.html?a=1#broj=101'), { broj: 101 }); assert.deepEqual(O.izAdrese('file:///x.html#nije'), { nije: true, stampaj: true });
    assert.deepEqual(O.izAdrese('file:///x.html#ne-stampaj'), { nije: true, stampaj: false });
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
    assert.deepEqual(w.q, { iznos: '5,00 KM', kad: '28.12.2026 u 14:05', vrsta: 'racun', racunar: '', od: '100', do: '101' });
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
    assert.equal((await most.naplati(f('Invoice number: 12/2026, avans 3', '4200000000001'))).vec, true, 'drugi jezik i dopisan avans: ista faktura');
    for (const druga of [f('Broj fakture-računa: 12/2027', '4200000000001'), f('Broj fakture-računa: 12/2026', '4200000000002'), f('Broj fakture-računa: 12/2026', '')]) {
        assert.equal(most.trebaProvjeruBaze(druga), true);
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
    const praviSat = Date.now; let pomak = 3600e3; Date.now = () => praviSat() + pomak;
    try {
        const pravi = u.drajver.fiskalizuj;
        u.drajver.fiskalizuj = async () => ({ uspjeh: false, veza_pukla: true, raw: '' });
        await most.naplati(prodaja('A'));
        u.drajver.fiskalizuj = pravi; pomak = 0;
        assert.equal((await most.naplati(prodaja('B'))).fiskalni_broj, '101');
        pomak = 2 * 3600e3; prosloVrijeme('A');
        const o = await most.oporaviRedove();
        assert.equal(o.fiskalizovano, 0); assert.equal(o.voditelj, 1);
        assert.equal(red('A').fiskalni_broj, null);
        assert.equal(posKes.kasnijiPokusaj('B', red('B').pokusaj_ms), false);
    } finally { Date.now = praviSat; }
    // broj koji već ima drugi račun istog uređaja ne ide ni kad se redoslijed ne zna (red iz ranije verzije)
    posKes.baza().prepare("UPDATE queue_racun SET pokusaj_rb=NULL").run();
    assert.equal((await most.oporaviRedove(Date.now() + 3 * 3600e3)).fiskalizovano, 0);
    assert.equal(posKes.brojZauzet('101', 'fiskalni', 'A', { ibfm: 'AA1', last_BF: 100 }), true);
    assert.equal(posKes.brojZauzet('101', 'fiskalni', 'A', { ibfm: 'DRUGI', last_BF: 100 }), false);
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

// ---- četvrti pregled (28.12.2026) ----
/** Uređaj koji račun primi, ne odgovori, a traku izbaci tek kad test kaže (stampajSad). */
function kasnaStampa(u) {
    const pravi = u.drajver.fiskalizuj; const cekaju = [];
    u.drajver.fiskalizuj = async (r) => { cekaju.push(r); return { uspjeh: false, veza_pukla: true, raw: '' }; };
    return { cekaju, vrati() { u.drajver.fiskalizuj = pravi; }, async stampajSad() { for (const r of cekaju.splice(0)) await pravi(r); } };
}

test('ODL.22 sat računara skoči naprijed: uređaj još štampa, pa se račun ne provjerava prerano i ne ide drugi put', async () => {
    const u = uredjaj(); const k = kasnaStampa(u);
    const most = napraviMost({ drajver: u.drajver, posKes });
    const praviSat = Date.now; let pomak = 0; Date.now = () => praviSat() + pomak;
    try {
        assert.equal((await most.naplati(faktura(12))).ishod, 'nepoznato');
        pomak = 120e3;
        const r = await most.naplati(faktura(12));
        assert.equal(r.ishod, 'blokirano'); assert.match(r.poruka, /možda još štampa/);
        assert.equal(k.cekaju.length, 1, 'uređaju nije otišao drugi račun');
        await k.stampajSad(); k.vrati(); prosloVrijeme();
        assert.equal((await most.naplati(faktura(12))).fiskalni_broj, '101');
        assert.equal(u.traka.length, 1);
    } finally { Date.now = praviSat; }
});

test('ODL.23 ponovno pokretanje: čeka se od početka rada, i kad je sat vraćen; račun koji je server u međuvremenu dobio bez ishoda dobije broj', async () => {
    const u = uredjaj(); const k = kasnaStampa(u);
    await napraviMost({ drajver: u.drajver, posKes }).naplati(prodaja('U1'));
    const praviSat = Date.now; Date.now = () => praviSat() - 3600e3;
    try {
        const most = napraviMost({ drajver: u.drajver, posKes });
        const p = await most.pokretanje();
        assert.equal(p.provjereno, 0); assert.equal(p.cekaju, 1);
        assert.equal(sinhronizuj()[0].fiskalni_status, 'nepoznato'); assert.equal(red('U1').stanje, 'poslan');
        await k.stampajSad(); prosloVrijeme();
        const o = await most.oporaviRedove();
        assert.equal(o.fiskalizovano, 1); assert.equal(o.cekaju, 0);
        const s = sinhronizuj();
        assert.equal(s[0].fiskalni_broj, '101'); assert.equal(s[0].fiskalni_potvrda, 'brojac');
        assert.equal((await most.oporaviRedove()).provjereno, 0);
    } finally { Date.now = praviSat; }
});

test('ODL.24 snimak brojača dok uređaj možda još štampa prethodni račun: broj prethodnog ne ide sljedećem, a dijeljenje se ne prepozna lažno', async () => {
    const u = uredjaj(); const k = kasnaStampa(u);
    const most = napraviMost({ drajver: u.drajver, posKes });
    await most.naplati(prodaja('Z')); await most.naplati(prodaja('A'));
    k.cekaju.pop();   // A uređaj nije ni odštampao
    await k.stampajSad(); prosloVrijeme();
    const o = await most.oporaviRedove();
    assert.equal(o.fiskalizovano, 0); assert.equal(o.voditelj, 2);
    assert.equal(red('A').fiskalni_broj, null); assert.equal(red('A').snimak_nepouzdan, 1); assert.equal(red('Z').snimak_nepouzdan, null);
    // oba su ipak odštampana: brojač je porastao za dva, koliko je ovaj računar i poslao
    posKes.baza().prepare('DELETE FROM queue_racun').run();
    await most.naplati(prodaja('Z2')); await most.naplati(prodaja('A2')); await k.stampajSad(); k.vrati(); prosloVrijeme();
    assert.equal((await most.naplati(prodaja('B2'))).ishod, 'fiskalizovan');
    assert.equal(posKes.drugiStampaju(), false);
    assert.equal(red('B2').snimak_nepouzdan, null, 'poslije 45 s snimak je opet pouzdan');
});

test('ODL.25 prored: starost od zadnje promjene, bez odluke nikad, zadnja slanja ostaju i kad je sat bio pogrešan', async () => {
    const u = uredjaj();
    const most = napraviMost({ drajver: u.drajver, posKes });
    const b = posKes.baza();
    const starost = (uid, kreiran, azuriran) => b.prepare("UPDATE queue_racun SET kreiran_at=datetime('now','localtime',?), azuriran_at=datetime('now','localtime',?) WHERE lokalni_uid=?").run(`-${kreiran} days`, `-${azuriran} days`, uid);
    for (const id of [1, 2, 3]) await most.naplati(faktura(id));
    u.odgovor = 'istek'; await most.naplati(prodaja('N')); sinhronizuj();
    const daleko = () => b.prepare('UPDATE queue_racun SET pokusaj_rb=pokusaj_rb-1000 WHERE lokalni_uid<>?').run('vp:3');
    starost('vp:1', 200, 0); starost('vp:2', 200, 200); starost('N', 200, 200); starost('vp:3', 200, 200);
    assert.equal(posKes.redProred(90).obrisano, 0, 'među zadnjim slanjima: datum možda nije tačan');
    daleko();
    assert.equal(posKes.redProred(90).obrisano, 1);
    assert.equal(red('vp:2'), null);
    assert.ok(red('vp:1'), 'pokušan prije 200 dana, odštampan danas'); assert.ok(red('N'), 'bez odluke'); assert.ok(red('vp:3'), 'zadnje slanje');
});

/** Server i klijent uz veleprodajnu fakturu, kao moduli/prodaja/servis.js fiskalizovano i client-v2 lib/fiskalni-kasa.ts stampajVp: svako slanje ima
 *  oznaku, a ranije slanje bez ishoda preuzima samo jedan računar. */
function firma() {
    let n = 0; const f = {};
    const srv = {
        f, prije_s: 300,
        najavi(id, preuzmi) { const x = f[id] ??= {}; if (x.broj) throw new Error('vec_fiskalizovan'); if (x.kad && x.kad !== preuzmi) return { slanje: null, ranije: { kad: x.kad, prije_s: srv.prije_s } }; x.kad = `2026-12-28 14:05:${String(++n).padStart(2, '0')}.123`; return { slanje: x.kad, ranije: null }; },
        nije(id, slanje) { if (f[id].kad === slanje) f[id].kad = null; },
        async klik(most, id, jos = {}) {
            let { slanje, ranije } = srv.najavi(id);
            for (let i = 0; i < 5; i++) {
                const r = await most.naplati({ ...faktura(id), ...(slanje ? { slanje } : {}), ...(ranije ? { mozda_odstampan: ranije } : {}), ...jos });
                if (r.ishod !== 'najavi') {
                    if (ranije ? r.nije_odstampan : ['greska', 'nedostupan'].includes(r.ishod)) srv.nije(id, ranije ? ranije.kad : slanje);
                    if (r.uspjeh) f[id] = { broj: r.fiskalni_broj };
                    return r;
                }
                ({ slanje, ranije } = srv.najavi(id, ranije ? ranije.kad : slanje));
            }
            return { ishod: 'zauzet' };
        },
    };
    return srv;
}
/** Drugi računar iste firme: svoja baza kase, isti ili drugi uređaj. radi(fn) = sve u fn se dešava na njemu. */
function drugiRacunar() {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'odluka-b-'));
    const radi = async (fn) => { posKes.zatvori(); posKes.init(d); try { return await fn(); } finally { posKes.zatvori(); posKes.init(dir); } };
    return { radi, kraj: () => fs.rmSync(d, { recursive: true, force: true }) };
}

test('ODL.26 faktura koju je već slao drugi računar: prvo pitanje čovjeku, a štampa tek kad ovaj računar preuzme slanje', async () => {
    const u = uredjaj(); u.bf = 105;   // drugi računar je 102–105 odštampao; ovaj o fakturi 12 nema zapis
    const pitano = []; let odluka = null;
    const most = napraviMost({ drajver: u.drajver, posKes, pitajOdluku: async (p) => { pitano.push(p); return odluka; } });
    const f = (id, prije_s = 300) => ({ ...faktura(id), mozda_odstampan: { kad: '2026-12-28 14:05:33.250', prije_s } });
    const upravo = await most.naplati(f(12, 5));
    assert.equal(upravo.ishod, 'blokirano'); assert.match(upravo.poruka, /upravo ide uređaju s drugog računara.*70 s/); assert.equal(pitano.length, 0);
    assert.equal((await most.naplati(f(12))).ishod, 'blokirano', 'odustao');
    assert.equal(pitano[0].pokusaj_at, '2026-12-28 14:05:33.250'); assert.equal(pitano[0].iznos_fening, 500); assert.equal(pitano[0].drugi_racunar, true);
    odluka = { broj: 106 };
    assert.match((await most.naplati(f(12))).poruka, /Zadnji broj na uređaju je 105/);
    odluka = { broj: 12 };
    assert.match((await most.naplati(f(12))).poruka, /Broj 12 je mnogo manji od zadnjeg broja na uređaju \(105\).*upiši ga još jednom/, 'vjerovatno krivo prekucan');
    odluka = { broj: 103 };
    const r = await most.naplati(f(12));
    assert.equal(r.ishod, 'fiskalizovan'); assert.equal(r.fiskalni_broj, '103'); assert.equal(r.fiskalni_potvrda, 'voditelj');
    assert.equal(r.fiskalni_datum, '2026-12-28'); assert.equal(r.fiskalni_vrijeme, '14:05:33');
    assert.equal(u.traka.length, 0);
    const pitanja = pitano.length;
    assert.equal((await most.naplati(f(12))).fiskalni_broj, '103'); assert.equal(pitano.length, pitanja, 'svoj zapis ne traži pitanje');
    odluka = { nije: true, stampaj: true };
    const nije = await most.naplati(f(13));
    assert.equal(nije.ishod, 'najavi'); assert.equal(u.traka.length, 0, 'odgovor čovjeka još nije dozvola: slanje je možda upravo preuzeo drugi računar'); assert.equal(red('vp:13'), null);
    const ide = { ...faktura(13), slanje: '2026-12-28 14:09:01.007' };
    const [a, b] = await Promise.all([most.naplati(ide), most.naplati(ide)]);
    assert.equal(a.fiskalni_broj, '106'); assert.equal(b.fiskalni_broj, '106');
    assert.equal(u.traka.length, 1, 'odštampan jednom i na dupli klik');
    const zapis = JSON.parse(red('vp:13').payload);
    assert.equal(zapis.slanje, ide.slanje); assert.equal('mozda_odstampan' in zapis || 'ista_baza' in zapis || 'primljeno' in zapis, false);
    const bezPitanja = napraviMost({ drajver: u.drajver, posKes });
    assert.equal((await bezPitanja.naplati(f(14))).ishod, 'blokirano'); assert.equal(u.traka.length, 1);
});

test('ODL.27 ispravljen JIB kupca: kad server potvrdi istu bazu, faktura je ista; bez potvrde se kaže šta se razlikuje', async () => {
    const u = uredjaj();
    const most = napraviMost({ drajver: u.drajver, posKes });
    const f = (idbroj, iznos = 10000) => ({ ...faktura(12, iznos), napomena: 'Broj fakture-računa: 12/2026', kupac: { idbroj, naziv: 'Kupac' } });
    assert.equal(most.trebaProvjeruBaze(f('1')), false, 'nema zapisa');
    await most.naplati(f('4200000000001'));
    assert.equal(most.trebaProvjeruBaze(f('4200000000001')), true, 'i potpuno ista faktura može biti iz nove baze');
    const bez = await most.naplati(f('4200000000002'));
    assert.equal(bez.ishod, 'blokirano'); assert.match(bez.poruka, /samo JIB kupca/); assert.doesNotMatch(bez.poruka, /vrati ga na/);
    const r = await most.naplati(f('4200000000002'), { istaBaza: true });
    assert.equal(r.vec, true); assert.equal(r.fiskalni_broj, '101');
    const iznos = await most.naplati(f('4200000000002', 20000), { istaBaza: true });
    assert.equal(iznos.ishod, 'blokirano'); assert.match(iznos.poruka, /vrati ga na 100,00 KM/);
    const drugeStavke = { ...f('4200000000001'), stavke: [{ ...stavke(5000)[0], kolicina_mili: 2000 }] };
    assert.match((await most.naplati(drugeStavke, { istaBaza: true })).poruka, /stavke nisu/);
    assert.equal((await most.naplati({ ...f('4200000000002'), ista_baza: true })).ishod, 'blokirano', 'stranica to ne može reći sama');
    assert.equal(u.traka.length, 1);
    assert.equal(most.trebaProvjeruBaze(prodaja('U1')), false);
    posKes.pripremiNaplatu(faktura(13)); assert.equal(most.trebaProvjeruBaze(faktura(13)), false, 'još nije otišla na uređaj');
});

test('ODL.28 uređaj koji ne javlja oznaku je zamijenjen: broj koji je dao i stari uređaj se prima; na istom uređaju ne', async () => {
    const u = uredjaj(); u.bf = 0;
    const osn = u.drajver.osnovneInformacije;
    u.drajver.osnovneInformacije = async () => { const o = await osn(); delete o.odgovori.ibfm; return o; };
    let odluka = { broj: 1 };
    const most = napraviMost({ drajver: u.drajver, posKes, dijeliSeUredjaj: () => true, pitajOdluku: async () => odluka });
    for (const id of [1, 2, 3]) await most.naplati(faktura(id));
    u.bf = 0; u.odgovor = 'istek';   // novi uređaj kreće od 1
    await most.naplati(faktura(4)); prosloVrijeme();
    const r = await most.naplati(faktura(4));
    assert.equal(r.fiskalni_broj, '1'); assert.equal(u.traka.length, 4);
    await most.naplati(faktura(5)); prosloVrijeme();
    odluka = { broj: 1 };
    assert.equal((await most.naplati(faktura(5))).ishod, 'blokirano');
    odluka = { broj: 2 };
    assert.equal((await most.naplati(faktura(5))).fiskalni_broj, '2');
});

test('ODL.29 pun disk poslije štampe: kasa dobije broj, a sljedeći klik ne štampa i ne ostaje zaglavljen', async () => {
    const u = uredjaj(); let pun = false;
    const disk = (f) => (...a) => { if (pun) throw new Error('database or disk is full'); return f(...a); };
    const kes = { ...posKes, upisiRezultat: disk(posKes.upisiRezultat), zurnalDodaj: disk(posKes.zurnalDodaj), zaostaliUStampi: disk(posKes.zaostaliUStampi) };
    u.prije = async () => { pun = true; };
    let pitano = 0;
    const most = napraviMost({ drajver: u.drajver, posKes: kes, pitajOdluku: async () => { pitano++; return null; } });
    const r = await most.naplati(faktura(12));
    assert.equal(r.ishod, 'fiskalizovan'); assert.equal(r.fiskalni_broj, '101');
    assert.equal(red('vp:12').stanje, 'salje_uredjaju'); assert.equal(most.sveUpisano(), false);
    pun = false; u.prije = null;
    const d = await most.naplati(faktura(12));
    assert.equal(d.vec, true); assert.equal(d.fiskalni_broj, '101'); assert.equal(most.sveUpisano(), true);
    // red koji je ostao „šalje uređaju" a rezultat se više ne zna: provjeri se po brojaču, ne čeka ponovno pokretanje
    posKes.baza().prepare("UPDATE queue_racun SET stanje='salje_uredjaju', fiskalni_broj=NULL WHERE lokalni_uid='vp:12'").run();
    prosloVrijeme();
    assert.equal((await most.naplati(faktura(12))).fiskalni_broj, '101');
    assert.equal(u.traka.length, 1); assert.equal(pitano, 0);
});

test('ODL.30 zapis sklonjen dok je pitanje otvoreno (nova baza, druga firma): „nije odštampan" ne štampa račun iz stare baze', async () => {
    const u = uredjaj(); u.odgovor = 'istek';
    const most = napraviMost({ drajver: u.drajver, posKes, dijeliSeUredjaj: () => true, pitajOdluku: async () => { posKes.skloniStaruBazu(Date.now() + 1000); return { nije: true }; } });
    await most.naplati(faktura(12)); prosloVrijeme();
    const r = await most.naplati(faktura(12));
    assert.equal(r.ishod, 'blokirano'); assert.match(r.poruka, /Uređaju nije poslano ništa/); assert.equal(r.pitaj, undefined);
    assert.equal(u.traka.length, 1); assert.equal(red('vp:12'), null, 'ni prazan zapis pod istim ključem');
});

test('ODL.31 zamijenjen uređaj: broj veći od mogućeg se prvi put vrati na provjeru, a isti upisan drugi put važi', async () => {
    const u = uredjaj(); let oznaka = 'AA1'; let odluka = { broj: 1011 };
    const osn = u.drajver.osnovneInformacije;
    u.drajver.osnovneInformacije = async () => { const o = await osn(); o.odgovori.ibfm = oznaka; return o; };
    const most = napraviMost({ drajver: u.drajver, posKes, pitajOdluku: async () => odluka });
    u.odgovor = 'istek'; await most.naplati(faktura(12)); u.odgovor = 'ok'; await most.naplati(faktura(13));
    oznaka = 'BB2'; u.bf = 4; prosloVrijeme();
    const a = await most.naplati(faktura(12));
    assert.equal(a.ishod, 'blokirano'); assert.match(a.poruka, /veći nego što se očekuje \(najviše 102\)/);
    odluka = { broj: 101 };
    assert.equal((await most.naplati(faktura(12))).fiskalni_broj, '101', 'ispravljen');
    u.odgovor = 'istek'; await most.naplati(faktura(14)); oznaka = 'CC3'; u.bf = 0; prosloVrijeme();
    odluka = { broj: 900 };
    assert.equal((await most.naplati(faktura(14))).ishod, 'blokirano');
    assert.equal((await most.naplati(faktura(14))).fiskalni_broj, '900', 'isti broj drugi put');
    assert.equal(u.traka.length, 3);
    // snimak dok je uređaj možda još štampao račun 15: granica je za jedan veća, ali postoji
    u.bf = 200; await most.naplati(faktura(15)); u.bf = 200; await most.naplati(faktura(16)); oznaka = 'DD4'; u.bf = 0; prosloVrijeme();
    odluka = { broj: 252 };
    assert.match((await most.naplati(faktura(16))).poruka, /najviše 202\)/);
    odluka = { broj: 202 };
    assert.equal((await most.naplati(faktura(16))).fiskalni_broj, '202');
});

test('ODL.32 račun koji nije odštampan (brojač isti) server prima i kad ga je već vodio bez ishoda', async () => {
    const u = uredjaj(); const k = kasnaStampa(u);
    await napraviMost({ drajver: u.drajver, posKes }).naplati(prodaja('U1')); k.cekaju.pop();
    const most = napraviMost({ drajver: u.drajver, posKes });
    await most.pokretanje(); sinhronizuj(); prosloVrijeme();
    assert.equal((await most.oporaviRedove()).greska, 1);
    const s = sinhronizuj()[0];
    assert.equal(s.fiskalni_status, 'greska'); assert.equal(s.fiskalni_potvrda, 'brojac', 'iz „nepoznato" server traži izvor potvrde');
});

test('ODL.33 isto pitanje otvoreno na dva računara, oba kažu „nije odštampan": štampa samo onaj koji je na serveru preuzeo slanje', async () => {
    const u = uredjaj(); const srv = firma(); const B = drugiRacunar(); let pitano = 0;
    srv.najavi(21);   // treći računar je slao i ugasio se
    const mostB = napraviMost({ drajver: u.drajver, posKes, pitajOdluku: async () => { pitano++; return { nije: true, stampaj: true }; } });
    // dok čovjek na A gleda traku, na B je već odgovoreno i odštampano
    const mostA = napraviMost({ drajver: u.drajver, posKes, pitajOdluku: async (p) => { pitano++; if (pitano === 1) await B.radi(async () => { const r = await srv.klik(mostB, 21); assert.equal(r.fiskalni_broj, '101'); srv.f[21] = { kad: '2026-12-28 14:20:00.000' }; }); return { nije: true, stampaj: true }; } });
    srv.prije_s = 300;
    const prvi = mostA.naplati.bind(mostA);
    mostA.naplati = async (p) => { const r = await prvi(p); srv.prije_s = 2; return r; };   // B je slao maloprije
    const r = await srv.klik(mostA, 21);
    assert.equal(r.ishod, 'blokirano'); assert.match(r.poruka, /upravo ide uređaju s drugog računara/); assert.equal(u.traka.length, 1);
    B.kraj();
});

test('ODL.34 slao A bez odgovora, pa B: A po svom starom zapisu ne štampa, nego pita za zadnje slanje — i kad su im uređaji različiti', async () => {
    for (const dvaUredjaja of [false, true]) {
        const id = dvaUredjaja ? 32 : 31;
        const ua = uredjaj(); const ub = dvaUredjaja ? uredjaj() : ua; const srv = firma(); const B = drugiRacunar();
        const pitano = []; let odluka = null;
        const pitajOdluku = async (p) => { pitano.push(p); return odluka; };
        const mostA = napraviMost({ drajver: ua.drajver, posKes, dijeliSeUredjaj: () => true, pitajOdluku });
        const mostB = napraviMost({ drajver: ub.drajver, posKes, dijeliSeUredjaj: () => true, pitajOdluku });
        // A pošalje, veza pukne prije uređaja: na traci ga nema
        const stari = ua.drajver.fiskalizuj; ua.drajver.fiskalizuj = async () => ({ uspjeh: false, veza_pukla: true, raw: '', greska: { poruka: 'istek' } });
        assert.equal((await srv.klik(mostA, id)).ishod, 'nepoznato'); ua.drajver.fiskalizuj = stari; prosloVrijeme();
        // B: čovjek kaže da ga nema, B odštampa, ali odgovor uređaja ne stigne
        odluka = { nije: true, stampaj: true }; ub.odgovor = 'istek';
        await B.radi(async () => assert.equal((await srv.klik(mostB, id)).ishod, 'nepoznato'));
        assert.equal(ub.traka.length, 1); ub.odgovor = 'ok'; prosloVrijeme();
        // A opet: pitanje je o slanju s B, i samo jedno
        pitano.length = 0; odluka = null;
        assert.equal((await srv.klik(mostA, id)).ishod, 'blokirano');
        assert.equal(pitano.length, 1); assert.equal(pitano[0].drugi_racunar, true); assert.equal(pitano[0].pokusaj_at, srv.f[id].kad);
        assert.equal(ua.traka.length + (dvaUredjaja ? ub.traka.length : 0), 1, 'jedna faktura, jedan fiskalni račun');
        // „nije odštampan" za to slanje važi i za stari zapis: drugo pitanje se ne postavlja
        pitano.length = 0; odluka = { nije: true, stampaj: true };
        assert.equal((await srv.klik(mostA, id)).ishod, 'fiskalizovan'); assert.equal(pitano.length, 1);
        B.kraj();
    }
});

test('ODL.35 svoje slanje: brojač odluči bez pitanja, a zapis „nije odštampan" za koji server ne zna ne traži ni pitanje ni čekanje', async () => {
    const u = uredjaj(); const srv = firma(); let pitano = 0;
    const most = napraviMost({ drajver: u.drajver, posKes, pitajOdluku: async () => { pitano++; return null; } });
    const stari = u.drajver.fiskalizuj; u.drajver.fiskalizuj = async () => ({ uspjeh: false, veza_pukla: true, raw: '', greska: { poruka: 'istek' } });
    await srv.klik(most, 41); u.drajver.fiskalizuj = stari;
    srv.prije_s = 3;
    assert.match((await srv.klik(most, 41)).poruka, /možda još štampa/, 'svoj račun: 45 s po satu ovog računara');
    prosloVrijeme();
    const r = await srv.klik(most, 41);
    assert.equal(r.fiskalni_broj, '101'); assert.equal(pitano, 0); assert.equal(u.traka.length, 1);
    // uređaj odbije, a poruka „greska" ne stigne do servera
    const nije = srv.nije; srv.nije = () => {}; u.drajver.fiskalizuj = async () => ({ uspjeh: false, raw: '<VrstaOdgovora>Greska</VrstaOdgovora>', greska: { poruka: 'nema papira' } });
    assert.equal((await srv.klik(most, 42)).ishod, 'greska'); srv.nije = nije; u.drajver.fiskalizuj = stari;
    assert.equal((await srv.klik(most, 42)).fiskalni_broj, '102'); assert.equal(pitano, 0);
});

test('ODL.36 najava koja je predugo čekala u redu ne štampa nego se obnovi; dok čeka ne ostaje trag da je račun poslan', async () => {
    const u = uredjaj(); const srv = firma();
    const most = napraviMost({ drajver: u.drajver, posKes });
    let ceka = true; u.prije = async () => { if (ceka) { ceka = false; pomakSata += 20000; } };   // račun ispred je na uređaju 20 s
    const slanja = []; const naplati = most.naplati; most.naplati = (p, o) => { if (p.slanje) slanja.push(p.slanje); return naplati(p, o); };
    const [, r] = await Promise.all([naplati(faktura(50)), srv.klik(most, 51)]);
    assert.equal(r.fiskalni_broj, '102'); assert.equal(slanja.length, 2, 'prva najava je istekla'); assert.notEqual(slanja[0], slanja[1]);
    // uređaj sporo odgovori i na čitanje brojača: provjera je neposredno pred slanje
    const info = u.drajver.osnovneInformacije; u.drajver.osnovneInformacije = async () => { pomakSata += 20000; return info(); };
    const spor = await naplati({ ...faktura(52), slanje: 'x' });
    assert.equal(spor.ishod, 'najavi'); assert.equal(u.traka.length, 2); assert.equal(red('vp:52').stanje, 'greska');
    assert.equal((await naplati({ ...faktura(53), slanje: 'y' }, { primljeno: sat() - 16000 })).ishod, 'najavi', 'računa se od kad je poziv stigao programu');
});

test('ODL.37 „nije odštampan, ne štampaj ga sada": ništa ne ide na uređaj, a server sazna da ga nema — za svoj i za tuđi račun', async () => {
    const u = uredjaj(); const srv = firma(); let odluka = { nije: true, stampaj: false };
    const most = napraviMost({ drajver: u.drajver, posKes, dijeliSeUredjaj: () => true, pitajOdluku: async () => odluka });
    srv.najavi(61);
    const tudji = await srv.klik(most, 61);
    assert.equal(tudji.ishod, 'greska'); assert.equal(tudji.nije_odstampan, true); assert.match(tudji.poruka, /nije odštampan/); assert.equal(srv.f[61].kad, null);
    const stari = u.drajver.fiskalizuj; u.drajver.fiskalizuj = async () => ({ uspjeh: false, veza_pukla: true, raw: '', greska: { poruka: 'istek' } });
    await srv.klik(most, 62); u.drajver.fiskalizuj = stari; prosloVrijeme();
    await most.naplati(prodaja('P62'));   // iza njega je štampano, pa brojač ne odlučuje
    const svoj = await srv.klik(most, 62);
    assert.equal(svoj.nije_odstampan, true); assert.equal(srv.f[62].kad, null); assert.equal(red('vp:62').stanje, 'greska');
    assert.equal(u.traka.length, 1);
    odluka = null;
    assert.equal((await srv.klik(most, 62)).fiskalni_broj, '102', 'poslije ispravke ide kao i svaka druga');
});

test('ODL.38 server ne primi broj jer ga ima drugi račun: broj se zaboravi i pita se ponovo; broj s uređaja i broj koji je server primio ostaju', async () => {
    const u = uredjaj(); const srv = firma(); const pitano = []; let odluka = null;
    const pitajOdluku = async (p) => { pitano.push(p); return odluka; };
    // broj koji je dao brojač: isti bi dao opet, pa sljedeći put odlučuje čovjek
    const sam = napraviMost({ drajver: u.drajver, posKes, pitajOdluku });
    u.odgovor = 'istek'; await srv.klik(sam, 72); const kad2 = srv.f[72].kad; u.odgovor = 'ok'; prosloVrijeme();
    assert.equal((await srv.klik(sam, 72)).fiskalni_potvrda, 'brojac'); srv.f[72] = { kad: kad2 };   // server: fiskalni_broj_postoji
    assert.deepEqual(await sam.brojOdbijen({ lokalni_uid: 'vp:72', fiskalni_broj: '101' }), { ok: true });
    assert.equal((await srv.klik(sam, 72)).ishod, 'blokirano'); assert.equal(pitano.length, 1);
    assert.equal((await srv.klik(sam, 73)).fiskalni_broj, '102');
    assert.equal((await sam.brojOdbijen({ lokalni_uid: 'vp:73', fiskalni_broj: '102' })).ok, false, 'taj broj je dao uređaj');
    assert.equal((await sam.brojOdbijen(null)).ok, false);
    // broj koji je čovjek krivo prekucao
    const most = napraviMost({ drajver: u.drajver, posKes, dijeliSeUredjaj: () => true, pitajOdluku });
    u.odgovor = 'istek'; await srv.klik(most, 71); const kad = srv.f[71].kad; u.odgovor = 'ok'; prosloVrijeme(); u.bf = 108;
    odluka = { broj: 106 };
    assert.equal((await srv.klik(most, 71)).fiskalni_broj, '106'); srv.f[71] = { kad };
    assert.equal((await most.brojOdbijen({ lokalni_uid: 'vp:71', fiskalni_broj: '999' })).ok, false);
    assert.equal((await most.brojOdbijen({ lokalni_uid: 'vp:71', fiskalni_broj: '106' })).ok, true);
    pitano.length = 0; odluka = { broj: 103 };
    assert.equal((await srv.klik(most, 71)).fiskalni_broj, '103'); assert.equal(pitano.length, 1); assert.equal(u.traka.length, 3);
});

test('ODL.39 pun disk prije slanja: faktura javi običnu grešku (server smije zapisati da nije poslana), a na uređaj ne ide ništa', async () => {
    const u = uredjaj();
    for (const gdje of ['pripremiNaplatu', 'oznaciSaljeUredjaju']) {
        const pun = { ...posKes, [gdje]: () => { throw new Error('database or disk is full'); } };
        const most = napraviMost({ drajver: u.drajver, posKes: pun });
        const r = await most.naplati({ ...faktura(81), slanje: 'k' });
        assert.equal(r.ishod, 'greska', gdje); assert.match(r.greska.poruka, /ne može pisati na disk/);
        await assert.rejects(most.naplati(prodaja('P81')), /disk is full/, 'prodaju kasa rješava sama (greška poziva, kao i do sada)');
    }
    assert.equal(u.traka.length, 0);
});

test('ODL.40 otvoreno slanje preuzeto uz stari zapis bez odluke: kad čovjek odustane, sljedeći klik je i dalje svoj račun (bez čekanja na „drugi računar")', async () => {
    const u = uredjaj(); const srv = firma(); const pitano = [];
    const most = napraviMost({ drajver: u.drajver, posKes, dijeliSeUredjaj: () => true, pitajOdluku: async (p) => { pitano.push(p); return null; } });
    u.odgovor = 'istek'; await srv.klik(most, 91); u.odgovor = 'ok'; prosloVrijeme();
    srv.f[91].kad = null;   // na drugom računaru je zapisano da nije odštampan
    srv.prije_s = 2;
    assert.equal((await srv.klik(most, 91)).ishod, 'blokirano'); assert.equal((await srv.klik(most, 91)).ishod, 'blokirano');
    assert.equal(pitano.length, 2); assert.ok(pitano.every((p) => !p.drugi_racunar)); assert.equal(u.traka.length, 1);
});

test('ODL.41 promjena firme: zapisi se sklone i vrate zajedno ili nikako', async () => {
    const u = uredjaj(); const most = napraviMost({ drajver: u.drajver, posKes });
    await most.naplati(faktura(5));
    posKes.zamijeniFirmu('https://a', 'https://b'); assert.equal(red('vp:5'), null);
    await most.naplati(faktura(5, 900));
    const db = posKes.baza();
    db.exec("CREATE TRIGGER pad BEFORE UPDATE ON queue_racun WHEN NEW.lokalni_uid='vp:5' BEGIN SELECT RAISE(FAIL, 'pun disk'); END");
    assert.throws(() => posKes.zamijeniFirmu('https://b', 'https://a'), /pun disk/);
    assert.equal(red('vp:5').iznos_fening, 900, 'ni jedan zapis nije pomjeren');
    db.exec('DROP TRIGGER pad');
    assert.deepEqual(posKes.zamijeniFirmu('https://b', 'https://a'), { sklonjeno: 1, vraceno: 1 }); assert.equal(red('vp:5').iznos_fening, 500);
});
