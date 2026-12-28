// Promjena firme na računaru koji još ima neposlane račune (4.8.0-beta.5). Red računa i smjena na disku (pos-kes.db) ne nose adresu
// servera: poslije „Promijeni firmu" sinhronizacija bi ih poslala NOVOJ firmi, a stara ih nikad ne bi dobila. Zato povezivanje s drugom
// adresom, dok nešto čeka, traži izričitu potvrdu. Ista firma na novoj adresi (selidba servera) je jedini razlog da se nastavi.
// Bez Electrona — test/promjena-firme.test.js.
'use strict';

const jednina = (n, jedan, dva, pet) => {
    const d = n % 10; const s = n % 100;
    return `${n} ${d === 1 && s !== 11 ? jedan : (d >= 2 && d <= 4 && !(s >= 12 && s <= 14) ? dva : pet)}`;
};

/** null = može odmah; inače tekst pitanja (zadano: odustani). */
function pitanjeZaPromjenu({ stara, nova, naziv = null, racuna = 0, smjena = 0, nepoznato = false }) {
    if (!stara || !nova || stara === nova || (!racuna && !smjena && !nepoznato)) return null;
    const ceka = [racuna ? jednina(racuna, 'račun', 'računa', 'računa') : null, smjena ? jednina(smjena, 'smjena', 'smjene', 'smjena') : null].filter(Boolean).join(' i ');
    return {
        type: 'warning',
        title: 'Promjena firme',
        message: nepoznato ? 'Baza kase na ovom računaru nije otvorena, pa se ne vidi ima li neposlanih računa.' : 'Na ovom računaru ima podataka koji još nisu poslani serveru firme.',
        detail: `${nepoznato ? 'Prvo ponovo pokreni program i provjeri da se kasa otvara.' : `Čeka slanje: ${ceka}${naziv ? ` (${naziv})` : ''}.`}\n\nAko računar sada povežeš s drugom firmom, ti podaci bi otišli njoj. Vrati se na dosadašnju firmu, ` +
            'otvori kasu dok ima interneta i sačekaj da se sve pošalje, pa onda promijeni firmu.\n\nNastavi samo ako je to ista firma na novoj adresi servera.',
        buttons: ['Odustani', 'Ista firma, nova adresa — nastavi'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
    };
}
/**
 * Fakture i povrati se na računaru vode po broju iz baze firme. Kad server ne javlja koja je to baza, samo čovjek zna je li na novoj adresi ista
 * firma: „druga" sklanja te zapise, pa bi faktura odštampana bez potvrde servera na novoj adresi iste firme otišla na uređaj drugi put.
 */
function pitanjeOBazi({ stara, nova, naziv = null, zapisa = 0 }) {
    if (!stara || !nova || stara === nova || !zapisa) return null;
    return {
        type: 'question',
        title: 'Promjena firme',
        message: 'Je li na novoj adresi ista firma?',
        detail: `Na ovom računaru su fiskalizovane fakture ili povrati${naziv ? ` firme ${naziv}` : ' dosadašnje firme'}. Ako je ista firma samo prešla na drugu adresu, program mora i dalje znati šta je već odštampano.`,
        buttons: ['Odustani', 'Druga firma', 'Ista firma, nova adresa'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
    };
}
const ODUSTAO = 'Firma nije promijenjena — računar ima podatke koji čekaju slanje dosadašnjoj firmi.';

module.exports = { pitanjeZaPromjenu, pitanjeOBazi, ODUSTAO };
