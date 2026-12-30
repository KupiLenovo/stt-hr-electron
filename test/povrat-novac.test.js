// 4.8.0-beta.6 — povrat i unos novca na pravom uređaju (proba 30.12.2026, uređaj uz Tring Fiscal Server v3.5.172).
// Nalazi: (1) reklamirani račun fakture plaćene virmanom je odbijen (ERROR_FISCAL_INSUFFICIENT_MONEY), a na ekranu je pisalo samo ime
// komande; (2) „Unos novca" je odbijen jer korijen XML-a nije RacunZahtjev; (3) uz povrat je išla i vrsta plaćanja, a uređaj je čita kao
// doplatu kupca (uputstvo za integraciju §7.4 d): povrat 3,58 bi isplatio 7,16. Simulator se ponaša kao uređaj i uputstvo (§7.4, §7.5).
'use strict';
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { napraviSimulator } = require('./helpers/tring-simulator');
const { odbijenoXml } = require('./helpers/tfs');
const { napraviDrajver } = require('../fiskalni-drajver');

const T = { timeout: 20000 };
let sim = null;
afterEach(async () => { if (sim) { await sim.stop(); sim = null; } });
async function uredjaj() {
    sim = napraviSimulator({ ibfm: 'AL901930', last_BF: 100, last_RF: 10 });
    await sim.start();
    return napraviDrajver('tring', { adresa: () => ({ host: '127.0.0.1', port: sim.port }) });
}
const FAKTURA = { stavke: [{ naziv: 'Stavke po fakturi-računu', jm: 'kom', cijena_fening: 358, stopa_oznaka: 'E', kolicina_mili: 1000 }], placanja: [{ vrsta: 'Virman', iznos_fening: 358 }] };

test('POVRAT.1 storno fakture plaćene virmanom: bez gotovine odbijen, poslije unosa istog iznosa odštampan — isplaćeno tačno 3,58', T, async () => {
    const d = await uredjaj();
    const f = await d.fiskalizuj(FAKTURA);
    assert.equal(f.fiskalni_broj, '101');
    const odbijen = await d.reklamiraj(FAKTURA, '101');
    assert.equal(odbijen.uspjeh, false);
    assert.equal(sim.brojaci.last_RF, 10, 'ništa nije odštampano');

    const unos = await d.unosNovca('Gotovina', 358);
    assert.equal(unos.uspjeh, true, JSON.stringify(unos.greska));
    assert.equal(sim.brojaci.cash, 358);
    const r = await d.reklamiraj(FAKTURA, '101');
    assert.equal(r.uspjeh, true, JSON.stringify(r.greska));
    assert.equal(r.fiskalni_broj, '11');
    assert.equal(sim.brojaci.cash, 0, 'gotovina se vrati na stanje prije unosa');
    assert.equal(sim.brojaci.transfer_order, 358, 'povrat ne dira virman');
    const traka = sim.traka.at(-1);
    assert.deepEqual([traka.tip, traka.iznos_fening, traka.original_broj, traka.placanja], ['reklamirani', 358, '101', []]);
});

test('POVRAT.2 povrat gotovinskog računa vrati tačno iznos računa, ne dvostruko', T, async () => {
    const d = await uredjaj();
    const got = { ...FAKTURA, placanja: [{ vrsta: 'Gotovina', iznos_fening: 358 }] };
    await d.fiskalizuj(got); await d.fiskalizuj(got); await d.fiskalizuj(got);
    const r = await d.reklamiraj(got, '101');
    assert.equal(r.uspjeh, true, JSON.stringify(r.greska));
    assert.equal(sim.brojaci.cash, 2 * 358, 'od tri računa ostaju dva');
    assert.deepEqual(sim.traka.at(-1).placanja, [], 'na povratu nema doplate kupca');
});

test('POVRAT.3 unos i povrat novca mijenjaju gotovinu uređaja; više nego što ima uređaj odbije s razlogom', T, async () => {
    const d = await uredjaj();
    assert.equal((await d.unosNovca('Gotovina', 10000)).uspjeh, true);
    assert.equal((await d.povratNovca('Gotovina', 4000)).uspjeh, true);
    assert.equal(sim.brojaci.cash, 6000);
    const previse = await d.povratNovca('Gotovina', 6001);
    assert.equal(previse.uspjeh, false);
    assert.match(previse.greska.poruka, /nedovoljno gotovine/i);
    assert.equal(sim.brojaci.cash, 6000);
});

test('POVRAT.4 razlog odbijanja koji uređaj šalje kao tekst u Vrijednost stiže na ekran (ranije samo ime komande)', T, async () => {
    const d = await uredjaj();
    const r = await d.reklamiraj(FAKTURA, '101');
    assert.equal(r.greska.ime, 'ERROR_FISCAL_INSUFFICIENT_MONEY');
    assert.match(r.greska.poruka, /nedovoljno gotovine u kasi za povrat/i);
    assert.doesNotMatch(r.greska.poruka, /Štampanje reklamiranog računa/);
});

test('POVRAT.5 greška bez našeg prevoda: na ekranu je i opis koji je dao uređaj', T, async () => {
    const d = await uredjaj();
    const pogresan = await d._posalji('/unosnovca', '<?xml version="1.0" encoding="utf-8"?>\n<NoviObjekat><Oznaka>Gotovina</Oznaka><Iznos>3.58</Iznos></NoviObjekat>');
    assert.equal(pogresan.uspjeh, false);
    assert.match(pogresan.greska.poruka, /<NoviObjekat xmlns=''> was not expected/, 'opis je čitljiv, bez &lt;');
    // ime greške koje ne poznajemo se ne guta
    const { greskaUredjaja } = require('../fiskalni-drajver');
    const p = require('../lib/fiskalni/tring').parseKasaOdgovor(odbijenoXml('Štampanje fiskalnog računa', 'ERROR_FISCAL_NESTO_NOVO'));
    const g = greskaUredjaja(p);
    assert.match(g.poruka, /Štampanje fiskalnog računa/);
    assert.match(g.poruka, /ERROR_FISCAL_NESTO_NOVO/);
});

test('POVRAT.6 greška s brojčanim kodom i dalje daje istu poruku kao do sada', () => {
    const { greskaUredjaja } = require('../fiskalni-drajver');
    const { greskaXml } = require('./helpers/tfs');
    const p = require('../lib/fiskalni/tring').parseKasaOdgovor(greskaXml('PRINTER_ERR_NO_PAPER', 503));
    assert.deepEqual(greskaUredjaja(p), p.greska);
    assert.match(p.greska.poruka, /papir/i);
});
