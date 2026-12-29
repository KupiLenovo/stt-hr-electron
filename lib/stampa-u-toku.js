// Je li uređaj upravo dobio nešto za štampu (4.8.0-beta.5). Zatvaranje programa ili „Instaliraj sada" usred štampe prekine vezu s
// uređajem prije odgovora: račun je možda odštampan, a kasa ga vodi kao „možda odštampan" i voditelj ga mora potvrditi brojem s trake.
// main.js zato zaustavi NOVE komande uređaju i sačeka da se započeta završi (rok daje drajver: veza 8 s + uređaj 35 s). Bez zaustavljanja bi
// „Fiskalizuj sve" između dva računa pustilo gašenje, a sljedeći račun bi već bio na uređaju. Bez Electrona — test/rad-programa.test.js.
'use strict';

const ZAUSTAVLJENO = 'Program se zatvara — ništa nije poslano uređaju.';

function napraviPracenje() {
    let zaustavljeno = false;
    let uToku = 0;
    let cekaju = [];
    return {
        /** Umota poziv uređaju; rezultat i greška prolaze nepromijenjeni. */
        prati: (fn) => async (...args) => {
            // isti oblik kao kad se uređaj ne javi: račun ostaje na čekanju i smije ponovo
            if (zaustavljeno) return { uspjeh: false, ishod: 'nedostupan', status: 'nedostupan', poruka: ZAUSTAVLJENO, greska: { poruka: ZAUSTAVLJENO } };
            uToku++;
            try { return await fn(...args); }
            finally {
                uToku--;
                if (uToku === 0) { const c = cekaju; cekaju = []; for (const javi of c) javi(); }
            }
        },
        uToku: () => uToku > 0,
        zaustavi: () => { zaustavljeno = true; },
        nastavi: () => { zaustavljeno = false; },
        /** Razriješi se kad nijedan poziv nije u toku (odmah, ako ga nema). */
        kadZavrsi: () => (uToku === 0 ? Promise.resolve() : new Promise((r) => { cekaju.push(r); })),
    };
}

module.exports = { napraviPracenje, ZAUSTAVLJENO };
