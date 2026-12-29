// Šta se smije otvoriti u prozoru aplikacije, šta ide u sistemski pregledač, a šta nikud (4.2.0; od 4.8.0-beta.5 i za prozore koje
// stranica sama otvori — štampa, PDF, link „u novom prozoru"). Preload daje stranici fiskalni uređaj i bazu kase, pa u prozoru
// aplikacije ostaje samo server firme. Bez Electrona — test/granice-prozora.test.js.
//
// Nalazi (28.12.2026):
//   1. prozor otvoren sa stranice (window.open, target=_blank) nije imao nijednu od ovih granica — tek glavni prozor;
//   2. svaki link „u novom prozoru" je išao u sistemski pregledač, i kad vodi na ISTI server (npr. „Web narudžbe" s kase, Excel
//      bolovanja): tamo korisnik nije prijavljen, pa je dobio ekran za prijavu umjesto dokumenta;
//   3. adresa za sistemski pregledač se nije provjeravala (file:, ms-… i sl. bi Windows otvorio svojim programom).
'use strict';

const VANI = ['https:', 'http:', 'mailto:', 'tel:'];
const URL_PRAZAN = /^about:(blank|srcdoc)$/;
const izvor = (url) => { try { return new URL(url).origin; } catch { return null; } };

/**
 * Navigacija ili novi prozor → 'ostani' (u aplikaciji), 'vani' (sistemski pregledač/mail/telefon) ili 'odbij'.
 * @param {string} url
 * @param {{ server?: string|null, lokalni?: string, prozor?: 'glavni'|'server'|'dodatni' }} o server firme, folder lokalnih ekrana (file://…/),
 *   `dodatni` = prozor koji je otvorila stranica za štampu ili PDF (smije i about:blank i data:), BEZ preloada;
 *   `server` = stranica servera u novom prozoru — ima preload (fiskalni uređaj) kao glavni, pa ostaje samo na serveru
 */
function odlukaAdrese(url, { server = null, lokalni = '', prozor = 'glavni' } = {}) {
    const s = String(url || '');
    if (prozor === 'dodatni' && (!s || URL_PRAZAN.test(s) || s.startsWith('data:'))) return 'ostani';
    let cilj;
    try { cilj = new URL(s); } catch { return 'odbij'; }
    if (cilj.protocol === 'file:') return prozor === 'glavni' && !!lokalni && s.startsWith(lokalni) ? 'ostani' : 'odbij';
    const nas = server ? izvor(server) : null;
    if (nas && cilj.origin === nas) return 'ostani';          // i blob:https://server/… (origin je isti)
    if (cilj.protocol === 'blob:') return prozor === 'dodatni' && !nas ? 'ostani' : 'odbij';
    return VANI.includes(cilj.protocol) ? 'vani' : 'odbij';
}

/** Vrsta novog prozora: stranica servera dobija isti most (preload) kao glavni prozor — bez njega bi kasa u njemu radila bez uređaja. */
function vrstaProzora(url, { server = null } = {}) {
    const s = String(url || '');
    return /^https?:/i.test(s) && !!server && izvor(s) === izvor(server) ? 'server' : 'dodatni';
}

/** Dozvole pregledača (kamera za barkod, obavijesti, ostava) — samo server firme i lokalni ekrani; ugrađen tuđi sadržaj ne. */
function smijeDozvolu(url, { server = null, lokalni = '' } = {}) {
    const s = String(url || '');
    if (lokalni && s.startsWith(lokalni)) return true;
    const nas = server ? izvor(server) : null;
    return !!nas && izvor(s) === nas;
}

module.exports = { odlukaAdrese, vrstaProzora, smijeDozvolu, VANI };
