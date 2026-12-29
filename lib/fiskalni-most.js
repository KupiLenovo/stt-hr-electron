// C-Fiskalni (MAL-04) — FISKALNI MOST u glavnom procesu. Veže drajver (TFS) + pos-kes.db (red na disku) + pravilo oporavka.
// Ključno pravilo protiv duplog računa: PIŠI na disk PRIJE slanja uređaju; istek/prekid → 'nepoznato' (NIKAD automatska
// ponovna štampa); oporavak čita samo brojač. Sva logika je ovdje (bez Electrona) da je node --test može voziti s lažnim TFS-om.
'use strict';
const tring = require('./fiskalni/tring');
const oporavak = require('./fiskalni/oporavak');
const { rasponBroja, greskaBroja, iznosTekst, kadTekst } = require('./odluka-racuna');

function safeParse(s) { try { return typeof s === 'string' ? JSON.parse(s) : (s || null); } catch { return null; } }

// Ključevi vp:<id> i id:<id> su brojevi zapisa u bazi firme i ponavljaju se poslije vraćanja baze na nulu. Isti račun = isti tip, iznos i stavke
// (količina, cijena, stopa — naziv se smije promijeniti), a kad su poznati i isti broj fakture, JIB kupca i broj originala: faktura ide kao
// zbirna stavka po stopi, pa bi dvije fakture istog iznosa inače izgledale kao jedna. lokalni_uid prodaje je slučajan i ne ponavlja se.
const PO_BROJU_ZAPISA = /^(vp|id):/;
const stavkeZaPoredjenje = (s) => (Array.isArray(s) ? JSON.stringify(s.map((x) => [Number(x.kolicina_mili), Number(x.cijena_fening), String(x.stopa_oznaka ?? '')])) : null);
/** Broj fakture iz napomene za ispis („Broj fakture-računa: 12/2027, avans …"): prva riječ s cifrom. */
const brojFakture = (n) => { const m = /(?:^|[\s:])([^\s,;:()]*\d[^\s,;:()]*)/.exec(String(n ?? '')); return m ? m[1].replace(/\.+$/, '') : null; };
const jib = (k) => String((k && k.idbroj) || '').trim();
const razliciti = (a, b) => a != null && b != null && String(a) !== String(b);
/** Po čemu se račun razlikuje od onog na disku: null (isti) | 'vrsta' | 'iznos' | 'broj' | 'stavke' | 'kupac'. p.ista_baza = server je upravo
 *  rekao da je baza firme ista: tada je isti broj zapisa ista faktura, a JIB joj je u međuvremenu ispravljen u šifarniku. */
function razlika(post, p) {
    if (!PO_BROJU_ZAPISA.test(post.lokalni_uid)) return null;
    if ((post.tip || 'fiskalni') !== (p.tip === 'reklamirani' ? 'reklamirani' : 'fiskalni')) return 'vrsta';
    if (post.iznos_fening != null && p.iznos_fening != null && Number(post.iznos_fening) !== Math.round(Number(p.iznos_fening))) return 'iznos';
    const prije = safeParse(post.payload) || {};
    if (razliciti(post.original_broj || null, p.original_broj || null) || razliciti(brojFakture(prije.napomena), brojFakture(p.napomena))) return 'broj';
    const a = stavkeZaPoredjenje(prije.stavke);
    const b = stavkeZaPoredjenje(p.stavke);
    if (a && b && a !== b) return 'stavke';
    return p.ista_baza !== true && prije.kupac && p.kupac && jib(prije.kupac) !== jib(p.kupac) ? 'kupac' : null;
}
const STA_URADITI = {
    iznos: (r) => `Ako je ovaj račun poslije toga mijenjan, vrati ga na ${iznosTekst(r.iznos_fening)} i klikni ponovo; ako nije, javi se podršci.`,
    stavke: () => 'Iznos je isti, a stavke nisu. Ako su poslije toga mijenjane, vrati ih kakve su bile i klikni ponovo; ako nisu, javi se podršci.',
    kupac: () => 'Razlikuje se samo JIB kupca. Provjeri vezu sa serverom i klikni ponovo. Ako se ovo ponovi, vrati JIB kakav je bio, fiskalizuj, pa ga ispravi.',
};

// Red koji je uređaj možda odštampao, a odluka još nije pala. „poslan" + mozda_odstampan = server zna samo da odgovora nema: sinhronizacija
// zaključi red i usred provjere ili dok je pitanje na ekranu, pa to stanje ne smije značiti „smije na uređaj" (treći pregled, 28.12.2026).
const cekaOdluku = (r) => !!r && !r.fiskalni_broj && (r.stanje === 'nepoznato' || (r.stanje === 'poslan' && !!r.mozda_odstampan));

// napraviMost({ drajver, posKes, dijeliSeUredjaj, pitajOdluku }) → { naplati, trebaProvjeruBaze, sveUpisano, oporaviRedove, duplikat, periodicni, provjeriRezim }.
// drajver = fiskalni-drajver.js instanca; posKes = lib/pos-kes.js (inicijalizovan).
// dijeliSeUredjaj() = administrator je rekao da na ovaj uređaj štampaju i drugi računari (main.js, meni).
// pitajOdluku(račun) = pitanje čovjeku koji gleda traku (lib/odluka-racuna.js) → { broj } | { nije: true } | null.
function napraviMost({ drajver, posKes, dijeliSeUredjaj = () => false, pitajOdluku = null, sat = () => performance.now() }) {
    if (!drajver || !posKes) throw new Error('fiskalni-most: trebaju drajver i posKes');

    // Oznaka koja stvarno ide uređaju (šifrarnik: 'Kartično WEB' → 'Kartica'); mora ∈ PLACANJA ili normPlacanje baca.
    function provjeriPlacanja(placanja) {
        for (const p of placanja || []) tring.normPlacanje(p && (p.oznaka_uredjaja || p.vrsta));
    }

    function rezZaServer(prije, ishod, rez, pokusajAt) {
        const ok = ishod === 'fiskalizovan';
        return {
            uspjeh: ok, ishod, status: ishod,
            fiskalni_broj: ok && rez && rez.fiskalni_broj != null ? String(rez.fiskalni_broj) : null,
            fiskalni_datum: ok ? (rez && rez.fiskalni_datum) || null : null,
            fiskalni_vrijeme: ok ? (rez && rez.fiskalni_vrijeme) || null : null,
            qr_kod: (rez && rez.qr_kod) || null,
            raw: (rez && rez.raw) || null,
            greska: (rez && rez.greska) || null,
            fiskalni_potvrda: ishod === 'nepoznato' ? null : 'uredjaj',
            uredjaj_prije: prije, uredjaj_poslije: null,
            pokusaj_at: pokusajAt,
        };
    }

    // 4.8.0-beta.5: naplate idu JEDNA PO JEDNA. Dva brza poziva za isti račun (dupli klik, dva prozora) su oba prošla provjeru ispod dok
    // je prvi tek čitao brojač (red je bio u stanju 'priprema') — i oba poslala račun uređaju: dva fiskalna računa za jednu prodaju. I za
    // dva različita računa: snimak brojača jednog bi zahvatio štampu drugog. Oporavak po brojaču ide u isti red.
    let zadnji = Promise.resolve();
    function redom(fn) {
        const r = zadnji.then(fn);
        zadnji = r.catch(() => {});
        return r;
    }

    const blokirano = (lokalni_uid, poruka, jos = {}) => ({ uspjeh: false, ishod: 'blokirano', status: 'blokirano', vlastiti: true, lokalni_uid, poruka, ...jos });
    const jeNaknadna = (p) => p.kanal === 'fiskalizovano';   // veleprodaja, povrat i „Fiskalizuj sve"
    // Račun koji je već fiskalizovan, ili je poslan uređaju bez odgovora, ne ide ponovo — odgovor za pozivaoca, ili null.
    function vecRijesen(p) {
        const lokalni_uid = p.lokalni_uid;
        const post = posKes.redRacuna(lokalni_uid);
        if (!post) return null;
        const odstampan = (post.stanje === 'fiskalizovan_lokalno' || post.stanje === 'poslan') && !!post.fiskalni_broj;
        const bezOdgovora = post.stanje === 'salje_uredjaju' || (post.stanje === 'fiskalizovan_lokalno' && !odstampan) || cekaOdluku(post);
        // Faktura koja je izmijenjena dok je bila bez odgovora prvo ide na provjeru: ako stara nije odštampana, nova smije na uređaj
        const drugi = (odstampan || bezOdgovora) && !(jeNaknadna(p) && cekaOdluku(post)) ? razlika(post, p) : null;
        if (drugi) {
            return blokirano(lokalni_uid, `Na ovom računaru je pod istim brojem zapisan drugi račun (${iznosTekst(post.iznos_fening)}${post.fiskalni_broj ? `, fiskalni broj ${post.fiskalni_broj}` : ''}${kadTekst(post.pokusaj_at) ? `, ${kadTekst(post.pokusaj_at)}` : ''}). `
                + `Uređaju nije poslano ništa. ${STA_URADITI[drugi] ? STA_URADITI[drugi](post) : 'Provjeri na traci uređaja je li ovaj račun već odštampan i javi se podršci.'}`, { drugi_racun: true });
        }
        if (odstampan) {
            const rz = safeParse(post.rezultat) || {};
            return { uspjeh: true, ishod: 'fiskalizovan', status: 'fiskalizovan', vec: true, lokalni_uid,
                fiskalni_broj: post.fiskalni_broj || null, fiskalni_datum: post.fiskalni_datum || null, fiskalni_vrijeme: post.fiskalni_vrijeme || null,
                qr_kod: post.qr_kod || null, raw: rz.raw || null, greska: null, fiskalni_potvrda: post.fiskalni_potvrda || 'uredjaj',
                uredjaj_prije: safeParse(post.uredjaj_prije), uredjaj_poslije: safeParse(post.uredjaj_poslije), pokusaj_at: post.pokusaj_at || null };
        }
        // Kasa ga ne šalje ponovo (vraćena korpa nosi isti lokalni_uid). „Fiskalizuj sve" i faktura prvo čitaju brojač, pa pitaju — i kad je
        // voditelj na serveru već rekao da nije odštampan: brojač zna bolje, a drugi račun na traci se ne može vratiti.
        if (bezOdgovora) {
            return blokirano(lokalni_uid, 'Ovaj račun je već poslan uređaju bez odgovora — prvo ga razriješi na uređaju, ne šalji ponovo.', cekaOdluku(post) ? { bez_odgovora: true } : {});
        }
        return null;
    }
    /** Hoće li na ovu naplatu odgovoriti zapis s ovog računara umjesto uređaja, a vodi se po broju iz baze firme? main.js tada prvo pita server
     *  je li baza još ista: poslije vraćanja na nulu bi nova faktura 12 dobila broj stare, i kad su im iznos i stavke isti. */
    function trebaProvjeruBaze(p) {
        const post = p && p.lokalni_uid && PO_BROJU_ZAPISA.test(p.lokalni_uid) ? posKes.redRacuna(p.lokalni_uid) : null;
        return !!post && !['priprema', 'greska'].includes(post.stanje) && (!!post.fiskalni_broj || post.stanje !== 'poslan' || !!post.mozda_odstampan);
    }
    const bezOznaka = ({ ista_baza, mozda_odstampan, ...p }) => p;
    const naDisk = (p, lokalni_uid) => posKes.pripremiNaplatu({
        lokalni_uid, skladiste_id: p.skladiste_id, smjena_id: p.smjena_id, kanal: p.kanal || 'mp',
        tip: p.tip === 'reklamirani' ? 'reklamirani' : 'fiskalni', iznos_fening: p.iznos_fening, placanja: p.placanja || [], original_broj: p.original_broj,
        payload: p.payload || bezOznaka(p),
    });

    // Jedini put računa do uređaja (protokol ≥ 4.3.0). Vraća objekat rendereru — koji tek ONDA javi serveru.
    // Račun koji čeka svoj red je ODMAH na disku kao 'priprema' (nalaz pregleda 28.12.2026): bez toga bi ga sinhronizacija, dok čeka iza
    // drugog računa ili oporavka, poslala serveru kao nefiskalizovan.
    const uRedu = new Map();   // lokalni_uid → koliko poziva čeka ili radi
    const pitanja = new Map();   // lokalni_uid → pitanje koje je već na ekranu (dupli klik ne otvara drugo)
    // istaBaza (samo main.js) = server je upravo potvrdio da je baza firme ista (razlika). p.mozda_odstampan = server kaže da je ovu fakturu već
    // slao neki računar, a ishod nije javio: { kad, prije_s } — ovaj računar o tome ne zna ništa, pa prije štampe pita čovjeka koji gleda traku.
    async function naplati(zahtjev, { istaBaza = false } = {}) {
        const p = zahtjev && { ...zahtjev, ista_baza: istaBaza === true };
        let r = await uRed(p, () => naplatiJedan(p));
        while (r && r.pitaj) {
            // Pitanje ide VAN reda: dok čovjek gleda traku, ostale naplate rade.
            const { pitaj, ...bezOdluke } = r;
            const uid = p.lokalni_uid;
            if (!pitanja.has(uid)) pitanja.set(uid, Promise.resolve().then(() => pitajOdluku(pitaj)).catch(() => null).finally(() => pitanja.delete(uid)));
            const odluka = await pitanja.get(uid);
            if (!odluka) return bezOdluke;
            r = await uRed(p, () => poOdluci(p, pitaj, odluka), false);
        }
        return r;
    }
    const PROMIJENJENO = 'Stanje računa se promijenilo dok je pitanje bilo otvoreno. Uređaju nije poslano ništa — klikni ponovo.';
    // Broj koji bi značio više računa nego što ih je ovaj računar tada poslao (vidi kasnijihNaUredjaju): vjerovatno krivo prekucan. Uređaj je
    // zamijenjen pa se ne može provjeriti — isti broj upisan drugi put važi.
    const neobicanBroj = new Map();   // lokalni_uid → upisani broj
    const brojNa = (snimak, tip) => String(tip === 'reklamirani' ? snimak.last_RF : snimak.last_BF);
    function provjeraBroja(uid, pitaj, broj) {
        const g = greskaBroja(broj, rasponBroja(pitaj));
        if (g) return g;
        if (posKes.brojZauzet(broj, pitaj.tip, uid, pitaj.prije || pitaj.poslije)) return `Broj ${broj} već ima drugi račun s ovog računara. Provjeri broj na traci.`;
        if (pitaj.najvise == null || broj <= pitaj.najvise || neobicanBroj.get(uid) === broj) { neobicanBroj.delete(uid); return null; }
        neobicanBroj.set(uid, broj);
        return `Broj ${broj} je veći nego što se očekuje (najviše ${pitaj.najvise}). Provjeri ga na traci. Ako je tačan, klikni ponovo i upiši ga još jednom.`;
    }
    async function poOdluci(p, pitaj, odluka) {
        const uid = p.lokalni_uid;
        let red = posKes.redRacuna(uid);
        if (pitaj.drugi_racunar) {
            // Ovaj računar fakturu nije slao. U međuvremenu je mogla otići s njega (drugi klik) — tada važi njen zapis
            const post = vecRijesen(p);
            if (post) return post.bez_odgovora ? blokirano(uid, PROMIJENJENO) : post;
            if (odluka.broj == null) {
                // Isto pitanje može biti otvoreno i na računaru koji je fakturu slao: ko prvi odgovori „nije", štampa je. Brojač to pokaže.
                const { poslije } = await brojacSada(Date.now());
                if (!poslije) return blokirano(uid, 'Uređaj se sada ne javlja. Uređaju nije poslano ništa — provjeri uređaj pa pokušaj ponovo.');
                if (brojNa(poslije, pitaj.tip) !== brojNa(pitaj.poslije, pitaj.tip)) return blokirano(uid, 'Dok je pitanje bilo otvoreno, uređaj je štampao. Pogledaj traku još jednom pa klikni ponovo.');
                return naplatiJedan({ ...p, mozda_odstampan: null });
            }
            const g = provjeraBroja(uid, pitaj, odluka.broj);
            if (g) return blokirano(uid, g);
            naDisk(p, uid);
            posKes.razrijesiRed(uid, { stanje: 'fiskalizovan_lokalno', fiskalni_broj: String(odluka.broj), fiskalni_potvrda: 'voditelj', uredjaj_poslije: pitaj.poslije,
                fiskalni_datum: (pitaj.pokusaj_at || '').slice(0, 10) || null, fiskalni_vrijeme: (pitaj.pokusaj_at || '').slice(11, 19) || null });
            zurnal({ lokalni_uid: uid, komanda: 'odluka', fiskalni_broj: String(odluka.broj), raw: 'broj s trake (slao drugi računar)' });
            return vecRijesen(p);
        }
        // Zapis je sklonjen (baza firme je nova, promijenjena firma): odgovor govori o računu kojeg više nema
        if (!red) return blokirano(uid, PROMIJENJENO);
        const josCeka = cekaOdluku(red) && Number(red.pokusaj_ms) === Number(pitaj.pokusaj_ms);   // inače je u međuvremenu riješen
        if (odluka.broj != null) {
            // Čovjek je na traci vidio račun: od ovog reda dalje se ne štampa, šta god da se u međuvremenu desilo s redom
            if (josCeka) {
                const g = provjeraBroja(uid, pitaj, odluka.broj);
                if (g) return blokirano(uid, g);
                posKes.razrijesiRed(uid, { stanje: 'fiskalizovan_lokalno', fiskalni_broj: String(odluka.broj), fiskalni_potvrda: 'voditelj', uredjaj_poslije: pitaj.poslije,
                    fiskalni_datum: (red.pokusaj_at || '').slice(0, 10) || null, fiskalni_vrijeme: (red.pokusaj_at || '').slice(11, 19) || null });
                zurnal({ lokalni_uid: uid, komanda: 'odluka', fiskalni_broj: String(odluka.broj), raw: 'broj s trake' });
            }
            return vecRijesen(p) || blokirano(uid, PROMIJENJENO);
        }
        if (josCeka && odluka.nije === true) {
            posKes.razrijesiRed(uid, { stanje: 'greska', uredjaj_poslije: pitaj.poslije, fiskalni_greska: 'Po traci uređaja račun nije odštampan — ide ponovo.' });
            zurnal({ lokalni_uid: uid, komanda: 'odluka', fiskalni_broj: null, raw: 'nije odštampan' });
        }
        return naplatiJedan(p);
    }
    // Račun koji ne vodi kasa (veleprodaja, povrat, „Fiskalizuj sve"), a ostao je bez odgovora: prvo brojač, pa čovjek. null = smije na uređaj.
    async function provjeriPrijeNaplate(p, odgovor) {
        const uid = p.lokalni_uid;
        const red = posKes.redRacuna(uid);
        const sad = Date.now();
        const jos = doProvjere(red);
        if (jos > 0) return blokirano(uid, `Uređaj možda još štampa ovaj račun. Pokušaj ponovo za ${Math.ceil(jos / 1000)} s.`);
        const { info, poslije } = await brojacSada(sad);
        if (!poslije) return blokirano(uid, 'Ovaj račun je već poslan uređaju, a uređaj se sada ne javlja. Provjeri uređaj pa pokušaj ponovo.');
        if (cekaOdluku(posKes.redRacuna(uid))) razrijesiPoBrojacu(red, info, poslije, sad);
        const o = vecRijesen(p);
        if (!o || !o.bez_odgovora) return o;
        if (!pitajOdluku) return odgovor;
        return { ...blokirano(uid, 'Račun još čeka potvrdu je li odštampan. Pogledaj traku uređaja pa klikni ponovo.'),
            pitaj: { lokalni_uid: uid, tip: red.tip || 'fiskalni', iznos_fening: red.iznos_fening, pokusaj_at: red.pokusaj_at, pokusaj_ms: red.pokusaj_ms, prije: safeParse(red.uredjaj_prije), poslije,
                najvise: dijeliSe(sad) ? null : najviseBroj(red, poslije) } };
    }
    // Uređaj je zamijenjen, pa brojač novog ne govori ništa o traci starog. Ako ga ne dijele drugi računari, na njemu poslije ovog računa nije
    // moglo biti više brojeva nego što je ovaj računar poslije njega poslao.
    function najviseBroj(red, poslije) {
        const r = rasponBroja({ prije: safeParse(red.uredjaj_prije), poslije, tip: red.tip });
        const kasnijih = r.do == null && r.od != null ? posKes.kasnijihNaUredjaju(red) : null;
        return kasnijih == null ? null : r.od + 1 + kasnijih;
    }
    // Server kaže da je ovu fakturu već slao neki računar i da ishod nije javio, a na ovom o tome nema zapisa → traku gleda čovjek
    async function slaoDrugiRacunar(p) {
        const uid = p.lokalni_uid;
        const sad = Date.now();
        const jos = p.mozda_odstampan.prije_s == null ? 0 : Math.ceil(oporavak.CEKANJE_OPORAVKA_MS / 1000 - Number(p.mozda_odstampan.prije_s));
        if (jos > 0) return blokirano(uid, `Ovaj račun upravo ide uređaju s drugog računara. Pokušaj ponovo za ${jos} s.`);
        const { poslije } = await brojacSada(sad);
        if (!poslije) return blokirano(uid, 'Ovaj račun je s drugog računara već poslan uređaju, a uređaj se sada ne javlja. Provjeri uređaj pa pokušaj ponovo.');
        const odgovor = blokirano(uid, 'Ovaj račun je s drugog računara već poslan uređaju, a ne zna se je li odštampan. Pogledaj traku uređaja pa klikni ponovo.');
        if (!pitajOdluku) return odgovor;
        return { ...odgovor, pitaj: { lokalni_uid: uid, tip: p.tip === 'reklamirani' ? 'reklamirani' : 'fiskalni', iznos_fening: p.iznos_fening,
            pokusaj_at: String(p.mozda_odstampan.kad || ''), pokusaj_ms: null, prije: null, poslije, drugi_racunar: true } };
    }
    function uRed(p, radi, upisi = true) {
        const uid = p && p.lokalni_uid;
        if (!uid) return radi();
        if (upisi && !uRedu.has(uid)) {
            try { provjeriPlacanja(p.placanja); if (!vecRijesen(p)) naDisk(p, uid); } catch { /* isto ponovi i javi naplatiJedan */ }
        }
        uRedu.set(uid, (uRedu.get(uid) || 0) + 1);
        return redom(radi).finally(() => { const n = uRedu.get(uid) - 1; if (n > 0) uRedu.set(uid, n); else uRedu.delete(uid); });
    }
    async function naplatiJedan(p) {
        const lokalni_uid = p && p.lokalni_uid;
        if (!lokalni_uid) return { uspjeh: false, ishod: 'greska', status: 'greska', greska: { poruka: 'Nedostaje lokalni_uid.' } };
        const tip = p.tip === 'reklamirani' ? 'reklamirani' : 'fiskalni';
        const placanja = p.placanja || [];

        // 0. Oznaka plaćanja mora ∈ PLACANJA iz šifrarnika — GREŠKA PRIJE slanja uređaju (i prije upisa na disk). NIKAD tiho 'Gotovina'.
        try { provjeriPlacanja(placanja); }
        catch (e) { return { uspjeh: false, ishod: 'greska', status: 'greska', lokalni_uid, greska: { kod: e.kod || 'nepoznata_vrsta_placanja', poruka: e.message } }; }

        // Idempotencija / dedup: račun koji je već fiskalizovan (lokalno ili poslan serveru) se NE šalje ponovo; poslan-bez-odgovora prvo ide na oporavak.
        zaostali();
        let vec = vecRijesen(p);
        const biloBezOdgovora = !!(vec && vec.bez_odgovora);
        if (biloBezOdgovora && jeNaknadna(p)) vec = await provjeriPrijeNaplate(p, vec);
        if (vec) return vec;
        // Svoj račun bez odgovora je upravo razriješio brojač („ništa se nije promijenilo" važi za sve računare na tom uređaju)
        if (p.mozda_odstampan && jeNaknadna(p) && !biloBezOdgovora) return slaoDrugiRacunar(p);

        // 1. RAČUN NA DISK (priprema) — prije ijednog poziva uređaju. kanal: 'mp' (prodaja → /racuni/sync) ili 'fiskalizovano' (VP/storno/„Fiskalizuj sve" → /racuni/:id/fiskalizovano).
        naDisk(p, lokalni_uid);

        // 2. Snimak brojača (OsnovneInformacije) PRIJE slanja. Uređaj bez veze → račun se NE šalje (ništa nije odštampano).
        // Ako uređaj možda još štampa prethodni račun (bez odgovora, a 45 s nije prošlo), njegov broj će se pojaviti tek poslije ovog snimka i
        // izgledao bi kao broj ovog računa — takav snimak se pamti kao nepouzdan (četvrti pregled, 28.12.2026).
        const nepouzdan = posKes.bezOdluke(lokalni_uid).filter((r) => doProvjere(r) > 0).length;
        let info = null;
        try { info = await drajver.osnovneInformacije(); } catch { info = null; }
        const prije = (info && !info.veza_pukla && info.uspjeh) ? oporavak.snimakIzOdgovora(info.odgovori, oporavak.lokalnoVrijeme()) : null;
        if (!prije) {
            upisi(lokalni_uid, { stanje: 'greska', fiskalni_greska: 'Fiskalni uređaj ne odgovara — račun nije poslan.' });
            return { uspjeh: false, ishod: 'nedostupan', status: 'nedostupan', lokalni_uid,
                poruka: (info && info.greska && info.greska.poruka) ? `Fiskalni uređaj ne odgovara (${info.greska.poruka}).` : 'Fiskalni uređaj ne odgovara — račun nije poslan.' };
        }
        const sad = Date.now();
        const pokusaj_at = oporavak.lokalnoVrijeme(sad);
        posKes.oznaciSaljeUredjaju(lokalni_uid, prije, pokusaj_at, sad, nepouzdan);
        poslano.set(lokalni_uid, sat());

        // 3. Slanje uređaju. kupac (JIB) i napomena idu samo kad ih pošiljalac ima (VP faktura); POS prodaja ih nema.
        let rez = null;
        try {
            const racun = { stavke: p.stavke, placanja };
            if (p.kupac) racun.kupac = p.kupac;
            if (p.napomena != null) racun.napomena = p.napomena;
            rez = tip === 'reklamirani' ? await drajver.reklamiraj(racun, p.original_broj || '') : await drajver.fiskalizuj(racun);
        } catch (e) { rez = { uspjeh: false, veza_pukla: true, raw: '', greska: { poruka: (e && e.message) || 'Poziv uređaju je pukao.' } }; }

        // 3b. Veza s TFS-om nije ni uspostavljena (računar s uređajem ugašen ili TFS zaustavljen između čitanja brojača i slanja) → uređaj
        // sigurno nije primio račun: isto kao korak 2, ne „možda odštampan" (4.8.0-beta.5).
        if (rez && rez.nije_poslano === true) {
            const razlog = (rez.greska && rez.greska.poruka) || '';
            upisi(lokalni_uid, { stanje: 'greska', fiskalni_greska: 'Fiskalni uređaj ne odgovara — račun nije poslan.' });
            return { uspjeh: false, ishod: 'nedostupan', status: 'nedostupan', lokalni_uid,
                poruka: razlog ? `Fiskalni uređaj ne odgovara (${razlog}).` : 'Fiskalni uređaj ne odgovara — račun nije poslan.' };
        }

        // 4. Rezultat ODMAH na disk. Istek/prekid/nepoznat odgovor → 'nepoznato' (nikad automatska ponovna štampa).
        let ishod = oporavak.ishodSlanja(rez);
        // Kaos test (4.3.0): ovdje je zahtjev SIGURNO stigao do TFS-a. Odgovor bez <VrstaOdgovora> (prazno tijelo, HTTP 500 bez
        // teksta) ne kaže da uređaj nije štampao — ishodSlanja ga čita kao 'greska' („nije ni otišao"), što bi dozvolilo drugu štampu.
        if (ishod === 'greska' && !/<VrstaOdgovora>/i.test(String((rez && rez.raw) || ''))) ishod = 'nepoznato';
        // Uspjeh bez broja računa (4.8.0-beta.5): server takav račun ne prima, a drugi klik bi ga odštampao ponovo → broj daje brojač ili čovjek
        if (ishod === 'fiskalizovan' && !(rez.fiskalni_broj != null && String(rez.fiskalni_broj).trim())) ishod = 'nepoznato';
        const stanje = ishod === 'fiskalizovan' ? 'fiskalizovan_lokalno' : ishod;
        const out = rezZaServer(prije, ishod, rez, pokusaj_at);
        upisi(lokalni_uid, {
            stanje, fiskalni_broj: out.fiskalni_broj, fiskalni_datum: out.fiskalni_datum, fiskalni_vrijeme: out.fiskalni_vrijeme,
            qr_kod: out.qr_kod, fiskalni_potvrda: ishod === 'nepoznato' ? null : 'uredjaj',
            fiskalni_greska: ishod === 'greska' ? (rez && rez.greska && rez.greska.poruka) || 'Uređaj je odbio račun.' : (ishod === 'nepoznato' ? 'Uređaj nije odgovorio na vrijeme — provjeri na uređaju.' : null),
            rezultat: JSON.stringify({ raw: (rez && rez.raw) || '' }),
        });
        zurnal({ lokalni_uid, komanda: tip === 'reklamirani' ? tring.KOMANDE.reklamirani : tring.KOMANDE.fiskalni, fiskalni_broj: out.fiskalni_broj, raw: (rez && rez.raw) || '' });
        out.lokalni_uid = lokalni_uid;
        return out;
    }

    // Upis na disk zna pasti i poslije štampe (pun disk). Račun je tada na traci i odgovor ide kasi (i serveru) kao i inače, a upis se ponovi
    // pri sljedećoj naplati ili oporavku. Red koji je i tada „šalje uređaju" je ostao od ranije — sada se ništa ne štampa, naplate idu jedna po
    // jedna — pa se dalje vodi kao račun bez odgovora. Bez ovoga je svaki klik vraćao „već poslan", sve do ponovnog pokretanja programa.
    const neupisano = new Map();   // lokalni_uid → rezultat koji nije stigao na disk
    function upisi(uid, r) {
        try { posKes.upisiRezultat(uid, r); neupisano.delete(uid); } catch { neupisano.set(uid, r); }
    }
    /** Nema računa kojem rezultat još nije na disku? Pod njegovim ključem bi, poslije promjene firme, dobio broj račun druge firme (main.js). */
    function sveUpisano() {
        for (const [uid, r] of neupisano) upisi(uid, r);
        return neupisano.size === 0;
    }
    const zurnal = (z) => { try { posKes.zurnalDodaj(z); } catch { /* žurnal je trag za podršku; račun je već riješen */ } };
    function zaostali() {
        if (sveUpisano()) { try { posKes.zaostaliUStampi(); } catch { /* disk je još pun: sljedeća naplata pokuša ponovo */ } }
    }

    // Koliko još čekati da uređaj sigurno završi. Mjeri se po satu procesa: sat računara zna skočiti i naprijed (prerano „ništa nije odštampano",
    // pa druga štampa) i nazad. Račun iz prethodnog pokretanja čeka od početka rada programa — kada je tačno poslan, ne zna se pouzdano.
    const poslano = new Map();   // lokalni_uid → sat() slanja
    const pocetak = sat();
    const doProvjere = (r, pomak = 0) => Math.max(0, oporavak.CEKANJE_OPORAVKA_MS - (sat() - (poslano.has(r.lokalni_uid) ? poslano.get(r.lokalni_uid) : pocetak)) - pomak);
    const dijeliSe = (sadMs) => dijeliSeUredjaj() || (typeof drajver.dijeljen === 'function' && drajver.dijeljen()) || (typeof posKes.drugiStampaju === 'function' && posKes.drugiStampaju(sadMs));

    // Pri pokretanju: razriješi redove poslane uređaju bez potvrde — čitaj SAMO brojač (BEZ nove štampe).
    // Red kojem 45 s još nije prošlo ostaje na spisku i kad ga sinhronizacija u međuvremenu preda serveru kao „nepoznato": main.js ponovi
    // provjeru, a razriješen račun ide serveru ponovo, s brojem ili kao neodštampan. sadMs (testovi) = vrijeme na koje se provjera računa.
    const zaProvjeru = new Set();
    const oporaviRedove = (sadMs = null) => { const pomak = sadMs == null ? 0 : sadMs - Date.now(); return redom(() => oporaviSve(pomak)); };
    async function oporaviSve(pomak) {
        const rez = { provjereno: 0, fiskalizovano: 0, greska: 0, voditelj: 0, cekaju: 0, nedostupno: false };
        zaostali();
        const uReduZaOporavak = posKes.redoviZaOporavak();
        const imam = new Set(uReduZaOporavak.map((r) => r.lokalni_uid));
        const svi = [...uReduZaOporavak, ...[...zaProvjeru].filter((uid) => !imam.has(uid)).map((uid) => posKes.redRacuna(uid)).filter(cekaOdluku)];
        zaProvjeru.clear();
        if (!svi.length) return rez;
        const spremni = [];
        for (const r of svi) { if (doProvjere(r, pomak) === 0) spremni.push(r); else zaProvjeru.add(r.lokalni_uid); }
        rez.cekaju = zaProvjeru.size;
        if (!spremni.length) return rez;
        const sadMs = Date.now() + pomak;
        const { info, poslije } = await brojacSada(sadMs);
        if (!poslije) { rez.nedostupno = true; for (const r of spremni) zaProvjeru.add(r.lokalni_uid); return rez; }   // uređaj bez veze → sljedeća provjera
        for (const r of spremni) {
            const sada = posKes.redRacuna(r.lokalni_uid);   // u međuvremenu riješen, ili je pod istim ključem račun druge firme
            if (!cekaOdluku(sada) || Number(sada.pokusaj_ms) !== Number(r.pokusaj_ms)) continue;
            rez.provjereno++; rez[razrijesiPoBrojacu(r, info, poslije, sadMs)]++;
        }
        return rez;
    }
    async function brojacSada(sadMs) {
        let info = null;
        try { info = await drajver.osnovneInformacije(); } catch { info = null; }
        return { info, poslije: (info && !info.veza_pukla && info.uspjeh) ? oporavak.snimakIzOdgovora(info.odgovori, oporavak.lokalnoVrijeme(sadMs)) : null };
    }
    // Jedan red bez odgovora po brojaču uređaja, BEZ nove štampe → 'fiskalizovano' | 'greska' (nije odštampan) | 'voditelj'
    function razrijesiPoBrojacu(r, info, poslije, sadMs) {
        const prije = safeParse(r.uredjaj_prije);
        const placanja = safeParse(r.placanja) || [];
        // poslije ovog pokušaja išao je još neki račun → brojači pomiješani → voditelj (broj s trake, nikad automatska štampa).
        // Kaos test (4.3.0): gleda SVE kasnije pokušaje, i one koji su uspjeli (ranije samo nerazriješene) — inače bi račun koji
        // nije odštampan, a iza njega prošao račun istog iznosa, dobio TUĐI fiskalni broj (MAL-01 na kasi gleda cijeli dnevnik).
        const kasniji = posKes.kasnijiPokusaj(r.lokalni_uid, r.pokusaj_ms);
        const poBrojacu = kasniji ? 'voditelj' : oporavak.odlukaOporavka(prije, poslije, r.iznos_fening, placanja, r.tip);
        // 4.8.0-beta.5: na uređaj štampa više računara (uređaj je na drugom računaru, ili je na ovom a brojač raste i bez njega) — ovdje se
        // ne vidi šta su drugi štampali poslije ovog pokušaja, pa „broj +1 i isti iznos" može biti tuđi račun. Broj s trake potvrđuje
        // voditelj. „Ništa se nije promijenilo" ostaje sigurno: od snimka uređaj nije štampao ni ovaj ni ijedan drugi račun.
        // Broj koji na ovom uređaju već ima drugi račun nikad ne ide i ovom, šta god kazao redoslijed pokušaja.
        const broj = brojNa(poslije, r.tip);
        const tudji = poBrojacu === 'fiskalizovan' && (!!r.snimak_nepouzdan || dijeliSe(sadMs) || posKes.brojZauzet(broj, r.tip, r.lokalni_uid, prije));
        const odluka = tudji ? 'voditelj' : poBrojacu;
        if (odluka === 'fiskalizovan') {
            posKes.razrijesiRed(r.lokalni_uid, {
                stanje: 'fiskalizovan_lokalno', fiskalni_broj: broj, uredjaj_poslije: poslije, fiskalni_potvrda: 'brojac',
                fiskalni_datum: (r.pokusaj_at || '').slice(0, 10) || null, fiskalni_vrijeme: (r.pokusaj_at || '').slice(11, 19) || null,
                rezultat: JSON.stringify({ raw: (info && info.raw) || '', oporavak: true }),
            });
            zurnal({ lokalni_uid: r.lokalni_uid, komanda: 'oporavak', fiskalni_broj: broj, raw: (info && info.raw) || '' });
            return 'fiskalizovano';
        } else if (odluka === 'stampaj') {
            posKes.razrijesiRed(r.lokalni_uid, { stanje: 'greska', uredjaj_poslije: poslije, fiskalni_potvrda: 'brojac', fiskalni_greska: 'Uređaj nije odštampao račun (brojači isti) — čeka ponovnu naplatu.' });
            return 'greska';
        } else {
            posKes.razrijesiRed(r.lokalni_uid, { stanje: 'nepoznato', uredjaj_poslije: poslije, fiskalni_potvrda: null });
            return 'voditelj';
        }
    }

    // Pokretanje aplikacije (main.js, PRIJE prozora): red koji je prethodni proces ostavio usred naplate dobije pošteno stanje
    // ('priprema' → greska, 'salje_uredjaju' → nepoznato), pa tek onda oporavak po brojaču. Jednom po procesu.
    let pokrenuto = false;
    function zateceno() {
        if (pokrenuto) return { greska: 0, nepoznato: 0 };
        pokrenuto = true;
        return posKes.zatecenoPriStartu();
    }
    async function pokretanje(sadMs = null) {
        const zat = zateceno();
        const rez = await oporaviRedove(sadMs);
        return { ...rez, zateceno: zat };
    }

    // Duplikat (kopija) fiskalnog/reklamiranog računa po BrojRacuna — čist reprint, NE mijenja red (ne dira queue_racun).
    async function duplikat(a) {
        const rez = await drajver.duplikatRacuna(a && a.broj, a && a.tip);
        posKes.zurnalDodaj({ komanda: 'duplikat', fiskalni_broj: a && a.broj != null ? String(a.broj) : null, raw: (rez && rez.raw) || '' });
        return rez;
    }
    // Periodični izvještaj od–do (raw u žurnal). Ne dira red.
    async function periodicni(a) {
        const rez = await drajver.periodicniIzvjestaj(a && a.od, a && a.do);
        posKes.zurnalDodaj({ komanda: 'periodicni', fiskalni_broj: null, raw: (rez && rez.raw) || '' });
        return rez;
    }
    // Provjera režima rada uređaja (Maloprodaja) pri otvaranju kase.
    async function provjeriRezim() { return drajver.provjeriRezim(); }

    return { naplati, trebaProvjeruBaze, sveUpisano, oporaviRedove, zateceno, pokretanje, duplikat, periodicni, provjeriRezim };
}

module.exports = { napraviMost };
