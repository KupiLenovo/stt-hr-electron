// Ekran kase (renderer) se srušio — bijeli prozor (4.8.0-beta.5). Do sada je program tako i ostajao dok ga neko ne ugasi. Sad se
// stranica sama učita ponovo: računi, smjena i red su na disku (pos-kes.db), pa se ništa ne gubi. Ako se ruši zaredom, ponovno
// učitavanje ne pomaže — tada se pita korisnik. Bez Electrona — test/pad-ekrana.test.js.
'use strict';

const NAJVISE = 3;                    // toliko puta sam, u PROZOR_MS
const PROZOR_MS = 5 * 60 * 1000;

/** @returns {{ radnja: 'ucitaj'|'pitaj', padovi: number[] }} padovi = vremena koja se pamte za sljedeći put */
function odlukaPoslijePada(padovi, sada = Date.now()) {
    const skori = [...(padovi || []).filter((t) => sada - t < PROZOR_MS), sada];
    return { radnja: skori.length > NAJVISE ? 'pitaj' : 'ucitaj', padovi: skori };
}

module.exports = { odlukaPoslijePada, NAJVISE, PROZOR_MS };
