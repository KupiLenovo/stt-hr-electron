// Zašto se Tring Fiscal Server (TFS) nije javio — rečenica koju kasir ili veleprodaja može pročitati i nešto uraditi (4.8.0-beta.5).
//
// Od 4.8.0 uređaj može biti na DRUGOM računaru (R62), pa „connect ETIMEDOUT 192.168.0.15:8085" više nije dovoljno: razlika između
// „računar je ugašen", „TFS nije pokrenut" i „nema računara s tim imenom" je ono što se popravlja. Čist Node — test/fiskalni-veza.test.js.
'use strict';

/** Adresa ovog računara (TFS radi ovdje, a ne na drugom računaru u mreži). */
function ovajRacunar(host) {
    const h = String(host == null ? '' : host).trim().toLowerCase().replace(/^\[(.*)\]$/, '$1');
    return h === 'localhost' || h === '::1' || /^127\./.test(h);
}

// Više pokušanih adresa (ime računara s više adresa) → AggregateError bez poruke; kod je na njemu ili na prvoj grešci.
const kodGreske = (e) => (e && (e.code || (Array.isArray(e.errors) && e.errors[0] && e.errors[0].code))) || '';

/** Greška veze PRIJE nego što je TFS išta primio → rečenica bez tačke na kraju (pozivalac je umeće u svoju poruku). */
function opisGreskeVeze(e, adresa = {}) {
    const { host, port } = adresa;
    const ovdje = ovajRacunar(host);
    switch (kodGreske(e)) {
        case 'ECONNREFUSED':
            return ovdje
                ? `Tring Fiscal Server nije pokrenut na ovom računaru (port ${port})`
                : `računar ${host} se javlja, ali Tring Fiscal Server na njemu nije pokrenut (port ${port})`;
        case 'ENOTFOUND': case 'EAI_AGAIN': case 'ENODATA':
            return `računar s imenom ${host} nije nađen u mreži — u postavkama fiskalnog uređaja upiši njegovu IP adresu (npr. 192.168.1.20)`;
        case 'ETIMEDOUT': case 'EHOSTUNREACH': case 'ENETUNREACH': case 'EHOSTDOWN': case 'ENETDOWN': case 'EADDRNOTAVAIL':
            return ovdje
                ? `Tring Fiscal Server na ovom računaru se ne javlja (port ${port})`
                : `računar ${host} se ne javlja — provjeri da je uključen, da je u istoj mreži i da njegov Windows vatrozid dozvoljava port ${port}`;
        default:
            return (e && e.message) || 'nepoznata greška veze';
    }
}

module.exports = { ovajRacunar, opisGreskeVeze };
