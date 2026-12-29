// C-POS — LOKALNI KEŠ + RED RAČUNA na disku kase (Electron main; baza kroz ugrađeni node:sqlite — lib/sqlite.js, isto i u testu).
// Cilj (MAL-04): prodaja se upiše na disk PRIJE nego uređaj išta odštampa, pa je ne izbriše ni pad aplikacije ni nestanak struje.
// Renderer (pos.tsx) vozi sync (ima JWT + api()); main drži lokalnu bazu preko IPC-a i vodi fiskalni tok kroz fiskalni-most.js.
//
// queue_racun je jedan red po računu (idempotentno po lokalni_uid) i nosi:
//   - offline red (MAL-01/faza 2): payload servera + poslan/server_id (sync kad se vrati net);
//   - fiskalni tok (MAL-04): stanje `priprema → salje_uredjaju → fiskalizovan_lokalno | nepoznato | greska → poslan`,
//     fiskalni broj, snimke brojača uređaja (prije/poslije) i broj pokušaja.
// zurnal_fiskalni: raw odgovori uređaja zadnjih 90 dana (poređenje s uređajem / periodičnim izvještajem).
const path = require('path');
const fs = require('fs');

const IME_BAZE = 'pos-kes.db';
let db = null;

// 4.8.0-beta.2: main.js zove init(userData) → BazaSqlite (node:sqlite, lib/sqlite.js); do beta.1 je to bio better-sqlite3 — isti fajl
// pos-kes.db, isti format i WAL. DatabaseCtor je opcioni (test može ubrizgati omotač istog API-ja; zadano je isto što i u aplikaciji).
function init(userDataPath, DatabaseCtor) {
    if (db) return true;
    // require tek ovdje: main.js zove init u try/catch — baza koja se ne otvori ne smije spriječiti prozor (offline ekran, povezivanje)
    const Ctor = DatabaseCtor || require('./sqlite').BazaSqlite;
    db = new Ctor(path.join(userDataPath, IME_BAZE));
    try { pripremiTabele(); }
    catch (e) { zatvori(); throw e; }   // 4.8.0-beta.5: baza koja se ne može čitati nije „spremna" (ranije je spreman() ostajao true)
    return true;
}
function pripremiTabele() {
    db.pragma('journal_mode = WAL');
    db.exec(`
        CREATE TABLE IF NOT EXISTS kes_artikal (
            skladiste_id  INTEGER NOT NULL,
            artikal_id    INTEGER NOT NULL,
            sifra TEXT, naziv TEXT, jm TEXT,
            stopa INTEGER, cijena_fening INTEGER,
            barkodovi TEXT,                          -- JSON niz
            PRIMARY KEY (skladiste_id, artikal_id)
        );
        CREATE TABLE IF NOT EXISTS kes_meta (
            skladiste_id INTEGER PRIMARY KEY,
            synced_at TEXT
        );
        CREATE TABLE IF NOT EXISTS queue_racun (
            lokalni_uid TEXT PRIMARY KEY,            -- idempotentni ključ (isti kao server lokalni_uid)
            skladiste_id INTEGER, smjena_id INTEGER,
            payload TEXT NOT NULL,                   -- JSON cijelog body-ja za POST /racuni(/sync)
            poslan INTEGER NOT NULL DEFAULT 0,
            server_id INTEGER,
            pokusaja INTEGER NOT NULL DEFAULT 0,
            kreiran_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
            -- MAL-04: fiskalni tok
            stanje TEXT,                             -- priprema|salje_uredjaju|fiskalizovan_lokalno|nepoznato|greska|poslan (null = stari offline red)
            kanal TEXT,                              -- 'mp' = prodaja (rezultat ide kroz POST /racuni/sync); 'fiskalizovano' = rezultat ide kroz /racuni/:id/fiskalizovano (VP, storno, „Fiskalizuj sve") → van POS sync-a
            tip TEXT,                                -- fiskalni|reklamirani
            iznos_fening INTEGER,
            placanja TEXT,                           -- JSON [{vrsta, iznos_fening, oznaka_uredjaja?}]
            original_broj TEXT,                      -- reklamirani: broj originalnog fiskalnog računa
            fiskalni_broj TEXT,
            fiskalni_datum TEXT, fiskalni_vrijeme TEXT, qr_kod TEXT,
            fiskalni_greska TEXT, fiskalni_potvrda TEXT,   -- uredjaj|brojac (potvrda broja)
            uredjaj_prije TEXT, uredjaj_poslije TEXT,       -- JSON snimci brojača (OsnovneInformacije)
            rezultat TEXT,                           -- JSON sirovog odgovora drajvera (raw_odgovor)
            pokusaj_at TEXT, pokusaj_ms INTEGER,     -- vrijeme slanja uređaju (za pravilo oporavka)
            pokusaj_rb INTEGER,                      -- redni broj slanja (4.8.0-beta.5): sat računara se zna vratiti unazad, ovo ne
            snimak_nepouzdan INTEGER,                -- koliko je ranijih računa uređaj pri snimku brojača možda još štampao (NULL = nijedan)
            mozda_odstampan INTEGER,                 -- 1 = serveru javljen kao „nepoznato" (4.8.0-beta.5) — s kase ne ide ponovo na uređaj
            azuriran_at TEXT
        );
        CREATE TABLE IF NOT EXISTS zurnal_fiskalni (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            lokalni_uid TEXT,
            komanda TEXT,                            -- endpoint (npr. /stampatifiskalniracun) ili 'duplikat'/'periodicni'
            fiskalni_broj TEXT,
            raw TEXT,                                -- sirovi odgovor uređaja
            kreiran_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
        );
    `);
    // Stara pos-kes.db (4.3.0 MAL-03) ima queue_racun bez MAL-04 kolona → dodaj ih (bez migracionog motora; lokalni fajl kase).
    uskladiKolone('queue_racun', {
        stanje: 'TEXT', kanal: 'TEXT', tip: 'TEXT', iznos_fening: 'INTEGER', placanja: 'TEXT', original_broj: 'TEXT',
        fiskalni_broj: 'TEXT', fiskalni_datum: 'TEXT', fiskalni_vrijeme: 'TEXT', qr_kod: 'TEXT',
        fiskalni_greska: 'TEXT', fiskalni_potvrda: 'TEXT', uredjaj_prije: 'TEXT', uredjaj_poslije: 'TEXT',
        rezultat: 'TEXT', pokusaj_at: 'TEXT', pokusaj_ms: 'INTEGER', pokusaj_rb: 'INTEGER', azuriran_at: 'TEXT', mozda_odstampan: 'INTEGER', snimak_nepouzdan: 'INTEGER',
    });
    // Red iz ranije verzije: javljen serveru bez broja, a uređaj na njega nije odgovorio. Odbijen ili neposlan račun uvijek ima svoju poruku.
    db.prepare(`UPDATE queue_racun SET mozda_odstampan=1 WHERE poslan=1 AND stanje='poslan' AND fiskalni_broj IS NULL AND mozda_odstampan IS NULL AND pokusaj_ms IS NOT NULL
        AND (fiskalni_greska IS NULL OR fiskalni_greska LIKE 'Uređaj nije odgovorio%' OR fiskalni_greska LIKE 'Aplikacija je prekinuta tokom štampe%')`).run();
}
const spreman = () => !!db;
function zatvori() { const b = db; db = null; try { if (b) b.close(); } catch { /* oštećena baza zna odbiti i zatvaranje */ } }
/** Greška koja znači da je SAM FAJL baze oštećen (nestanak struje, disk) — ne zaključan fajl, pun disk ili nedostatak prava. */
function ostecena(e) {
    const kod = Number(e && e.errcode) & 0xff;   // node:sqlite: 11 = SQLITE_CORRUPT, 26 = SQLITE_NOTADB
    return kod === 11 || kod === 26 || /malformed|not a database/i.test(String((e && e.message) || ''));
}
/** Oštećena baza se SKLONI (preimenuje), nikad ne briše — u njoj su možda računi koje server nema. Vraća putanju sklonjenog fajla. */
function skloniOstecenu(userDataPath, sada = new Date()) {
    zatvori();
    const oznaka = sada.toISOString().slice(0, 19).replace(/[-:T]/g, '');
    const osnova = path.join(userDataPath, IME_BAZE);
    const cilj = path.join(userDataPath, `pos-kes-ostecena-${oznaka}.db`);
    fs.renameSync(osnova, cilj);
    for (const n of ['-wal', '-shm']) if (fs.existsSync(osnova + n)) fs.renameSync(osnova + n, cilj + n);
    return cilj;
}
// MAL-20/21: lib/kasa-offline.js (keš radnje, offline prijava, smjena na disku) radi nad ISTOM bazom kase — jedan fajl, jedna WAL.
const baza = () => db;

// Dodaj kolone koje nedostaju (idempotentno). pragma_table_info radi isto u node:sqlite kao i ranije u better-sqlite3.
function uskladiKolone(tabela, kolone) {
    let postoje;
    try { postoje = new Set(db.prepare(`SELECT name FROM pragma_table_info('${tabela}')`).all().map((r) => r.name)); }
    catch { return; }
    for (const [ime, tip] of Object.entries(kolone)) {
        if (!postoje.has(ime)) { try { db.exec(`ALTER TABLE ${tabela} ADD COLUMN ${ime} ${tip}`); } catch { /* trka pri paralelnom initu */ } }
    }
}

// ---- KEŠ KATALOGA ----
function spremiKatalog(skladisteId, artikli) {
    if (!db) throw new Error('kes nije inicijalizovan');
    const tx = db.transaction(() => {
        db.prepare('DELETE FROM kes_artikal WHERE skladiste_id=?').run(skladisteId);
        const ins = db.prepare('INSERT OR REPLACE INTO kes_artikal (skladiste_id, artikal_id, sifra, naziv, jm, stopa, cijena_fening, barkodovi) VALUES (?,?,?,?,?,?,?,?)');
        for (const a of artikli || []) ins.run(skladisteId, a.id, a.sifra ?? null, a.naziv ?? '', a.jm ?? null, Number(a.stopa) || 0, a.cijena_fening == null ? null : Number(a.cijena_fening), JSON.stringify(a.barkodovi || []));
        db.prepare("INSERT OR REPLACE INTO kes_meta (skladiste_id, synced_at) VALUES (?, datetime('now','localtime'))").run(skladisteId);
    });
    tx();
    return { spremljeno: (artikli || []).length };
}
function citajKatalog(skladisteId) {
    if (!db) return { skladiste_id: skladisteId, artikli: [], synced_at: null };
    const meta = db.prepare('SELECT synced_at FROM kes_meta WHERE skladiste_id=?').get(skladisteId);
    const artikli = db.prepare('SELECT artikal_id AS id, sifra, naziv, jm, stopa, cijena_fening, barkodovi FROM kes_artikal WHERE skladiste_id=? ORDER BY naziv COLLATE NOCASE').all(skladisteId);
    for (const a of artikli) a.barkodovi = JSON.parse(a.barkodovi || '[]');
    return { skladiste_id: skladisteId, artikli, synced_at: meta ? meta.synced_at : null };
}

// ---- OFFLINE QUEUE RAČUNA (stari put + izvor za sync) ----
// Koliko računa čeka slanje kroz /racuni/sync — isto pravilo kanala kao nesinhronizovani(). Do 4.8.0-beta.4 su se brojali i redovi 'fiskalizovano' (VP,
// storno, „Fiskalizuj sve"): server ih dobija drugim putem i nikad se ne označe kao poslani, pa je kasa pokazivala račune koji „čekaju", a nema ih.
function nesinhronizovaniBroj() { return db ? db.prepare("SELECT COUNT(*) c FROM queue_racun WHERE poslan=0 AND (kanal IS NULL OR kanal='mp')").get().c : 0; }
function dodajURed(racun) {
    if (!db) throw new Error('kes nije inicijalizovan');
    db.prepare('INSERT OR IGNORE INTO queue_racun (lokalni_uid, skladiste_id, smjena_id, payload) VALUES (?,?,?,?)')
        .run(racun.lokalni_uid, racun.skladiste_id || null, racun.smjena_id || null, JSON.stringify(racun));
    return { pending: nesinhronizovaniBroj() };
}
// Serveru ide payload računa + (MAL-04) fiskalni rezultat iz reda — odštampan račun iz reda nikad ne ode kao nefiskalizovan.
function fiskalniIzReda(r) {
    if (!r.stanje || !['fiskalizovan_lokalno', 'nepoznato', 'greska'].includes(r.stanje)) return {};
    let raw = null;
    try { const rz = r.rezultat ? JSON.parse(r.rezultat) : null; raw = rz && rz.raw ? rz.raw : null; } catch { raw = null; }
    return {
        fiskalni_status: r.stanje === 'fiskalizovan_lokalno' ? 'fiskalizovan' : r.stanje,
        fiskalni_drajver: 'tring',
        fiskalni_broj: r.fiskalni_broj || null,
        fiskalni_datum: r.fiskalni_datum || null,
        fiskalni_vrijeme: r.fiskalni_vrijeme || null,
        qr_kod: r.qr_kod || null,
        raw_odgovor: raw,
        fiskalni_greska: r.fiskalni_greska || null,
        fiskalni_potvrda: r.fiskalni_potvrda || null,
        uredjaj_prije: r.uredjaj_prije ? safeParse(r.uredjaj_prije) : null,
        fiskalni_pokusaj_at: r.pokusaj_at || null,
    };
}
function safeParse(s) { try { return JSON.parse(s); } catch { return null; } }
function nesinhronizovani() {
    if (!db) return { racuni: [] };
    // Samo redovi čiji rezultat ide kroz POST /racuni/sync: prodaja ('mp') i stari offline red (kanal NULL). Redovi 'fiskalizovano'
    // (VP, storno, „Fiskalizuj sve") server dobija kroz /racuni/:id/fiskalizovano — nikad kroz sync (inače bi napravio lažan pos_racun).
    // Kaos test (4.3.0): red u 'priprema'/'salje_uredjaju' NE ide serveru — štampa je upravo u toku (rezultat stiže za najviše 35 s)
    // ili je aplikacija pala usred nje (pokretanje() ga pretvori u 'greska'/'nepoznato'). Ranije je takav red otišao serveru kao
    // nefiskalizovan („čeka fiskalizaciju"), pa bi „Fiskalizuj sve" već odštampan račun poslalo uređaju DRUGI put.
    const redovi = db.prepare(`SELECT * FROM queue_racun WHERE poslan=0 AND (kanal IS NULL OR kanal='mp')
                                AND (stanje IS NULL OR stanje NOT IN ('priprema','salje_uredjaju')) ORDER BY kreiran_at, rowid`).all();
    const ms = Date.now();
    for (const r of redovi) predato.set(r.lokalni_uid, [...predavanjaReda(r.lokalni_uid, ms), { stanje: r.stanje || null, ms }].slice(-20));
    return { racuni: redovi.map((r) => ({ ...JSON.parse(r.payload), ...fiskalniIzReda(r) })) };
}
// 4.8.0-beta.5: stanje u kojem je red PREDAT sinhronizaciji. Odgovor servera stiže i nekoliko sekundi kasnije; ako je račun u međuvremenu
// otišao na uređaj, server još nema rezultat štampe. Ranije je „poslan" tada pregazio red usred štampe: fiskalni broj se nije upisao,
// a „Fiskalizuj sve" bi isti račun odštampalo drugi put. Takav red ostaje neposlan i ide ponovo, s rezultatom (server ga prepozna po uid-u).
// Pamte se SVA predavanja redom, a svaka potvrda potroši najstarije: dvije sinhronizacije mogu istovremeno nositi isti red (dva prozora), pa
// druga potvrda, poslije štampe, i dalje govori o računu prije štampe. Izgubljen odgovor košta samo još jedno slanje.
// Kasa isti poziv koristi i da prebroji red (poslije svake naplate), pa se predavanje na koje odgovor više ne može stići zaboravi: ranije je
// račun poslije „Fiskalizuj sve" čekao onoliko potvrda koliko je naplata u međuvremenu prošlo. Kasa čeka server 8 s po dijelu reda.
const predato = new Map();   // lokalni_uid → [{ stanje, ms }]
const ROK_PREDAJE_MS = 10 * 60 * 1000;
const predavanjaReda = (uid, sad = Date.now()) => (predato.get(uid) || []).filter((x) => Math.abs(sad - x.ms) < ROK_PREDAJE_MS);
const U_STAMPI = ['priprema', 'salje_uredjaju'];
const MOZDA_ODSTAMPAN = ['fiskalizovan_lokalno', 'nepoznato'];
function oznaciPoslan(lokalniUid, serverId) {
    if (!db) return { pending: 0 };
    const red = db.prepare('SELECT stanje FROM queue_racun WHERE lokalni_uid=?').get(lokalniUid);
    const stanje = (red && red.stanje) || null;
    const predavanja = predavanjaReda(lokalniUid);
    // serverId null (kasir skida red) nije odgovor servera: ne troši predavanje, a računa se svako koje je drugačije od sadašnjeg stanja
    const promijenjen = serverId == null ? predavanja.some((x) => x.stanje !== stanje) : predavanja.length > 0 && predavanja[0].stanje !== stanje;
    if (serverId != null) { if (predavanja.length > 1) predato.set(lokalniUid, predavanja.slice(1)); else predato.delete(lokalniUid); }
    // serverId null = kasir skida račun koji server nije primio: smije dok nije odštampan
    if (red && (U_STAMPI.includes(stanje) || (promijenjen && (serverId != null || MOZDA_ODSTAMPAN.includes(stanje))))) {
        db.prepare('UPDATE queue_racun SET server_id=COALESCE(?, server_id) WHERE lokalni_uid=?').run(serverId == null ? null : serverId, lokalniUid);
        return { pending: nesinhronizovaniBroj() };
    }
    predato.delete(lokalniUid);
    // Server zna da je račun možda odštampan; ovdje to mora ostati zapisano, jer 'poslan' bez broja inače izgleda kao račun koji smije na uređaj
    db.prepare("UPDATE queue_racun SET poslan=1, server_id=?, mozda_odstampan=CASE WHEN stanje='nepoznato' THEN 1 ELSE mozda_odstampan END, stanje=CASE WHEN stanje IS NULL THEN NULL ELSE 'poslan' END, azuriran_at=datetime('now','localtime') WHERE lokalni_uid=?").run(serverId || null, lokalniUid);
    return { pending: nesinhronizovaniBroj() };
}

// ---- FISKALNI TOK (MAL-04): pisanje na disk PRIJE štampe ----
function redRacuna(lokalniUid) {
    if (!db) return null;
    return db.prepare('SELECT * FROM queue_racun WHERE lokalni_uid=?').get(lokalniUid) || null;
}
// 1. priprema — račun na disku PRIJE ijednog poziva uređaju (idempotentno). Red koji je već javljen serveru, a NEMA fiskalni broj
// (server ga vodi kao „greska"/„čeka fiskalizaciju", pa ga „Fiskalizuj sve" šalje ponovo pod istim lokalni_uid), se ponovo naoruža
// (poslan=0) — inače bi se novi pokušaj štampe odvijao BEZ traga na disku i pad usred njega bi značio drugi račun na uređaju.
// Red s fiskalnim brojem se ne dira (fiskalni-most ga vraća kao „vec").
// 4.8.0-beta.5: prodaja koju „Fiskalizuj sve" šalje ponovo OSTAJE u kanalu 'mp', sa svojim payload-om za /racuni/sync. Ranije je prelazila
// u 'fiskalizovano': ako odgovor serveru ne prođe, broj odštampanog računa je ostajao samo na ovom računaru i niko ga više nije slao.
function pripremiNaplatu(r) {
    if (!db) throw new Error('kes nije inicijalizovan');
    const payload = JSON.stringify(r.payload || r);
    db.prepare('INSERT OR IGNORE INTO queue_racun (lokalni_uid, skladiste_id, smjena_id, payload, stanje, kanal) VALUES (?,?,?,?,\'priprema\',?)')
        .run(r.lokalni_uid, r.skladiste_id || null, r.smjena_id || null, payload, r.kanal || 'mp');
    const kanal = r.kanal || 'mp';
    const ostajeProdaja = "?='fiskalizovano' AND COALESCE(kanal,'mp')='mp'";
    db.prepare(`UPDATE queue_racun SET stanje='priprema', poslan=0, mozda_odstampan=NULL, payload=CASE WHEN ${ostajeProdaja} THEN payload ELSE ? END,
                    kanal=CASE WHEN ${ostajeProdaja} THEN 'mp' ELSE ? END, tip=?, iznos_fening=?, placanja=?, original_broj=?,
                    skladiste_id=COALESCE(?, skladiste_id), smjena_id=COALESCE(?, smjena_id), azuriran_at=datetime('now','localtime')
                WHERE lokalni_uid=? AND (poslan=0 OR fiskalni_broj IS NULL)`)
        .run(kanal, payload, kanal, kanal, r.tip || 'fiskalni', r.iznos_fening == null ? null : Math.round(r.iznos_fening), JSON.stringify(r.placanja || []),
             r.original_broj == null ? null : String(r.original_broj), r.skladiste_id || null, r.smjena_id || null, r.lokalni_uid);
    return { stanje: 'priprema' };
}
// 2. salje_uredjaju — snimak brojača prije slanja + vrijeme pokušaja (za pravilo oporavka), broj pokušaja +1.
function oznaciSaljeUredjaju(lokalniUid, uredjajPrije, pokusajAt, pokusajMs, nepouzdan = 0) {
    if (!db) return;
    db.prepare(`UPDATE queue_racun SET stanje='salje_uredjaju', uredjaj_prije=?, pokusaj_at=?, pokusaj_ms=?, pokusaj_rb=(SELECT COALESCE(MAX(pokusaj_rb),0)+1 FROM queue_racun),
                    snimak_nepouzdan=?, pokusaja=pokusaja+1, azuriran_at=datetime('now','localtime') WHERE lokalni_uid=? AND poslan=0`)
        .run(uredjajPrije ? JSON.stringify(uredjajPrije) : null, pokusajAt || null, pokusajMs == null ? null : Math.round(pokusajMs), nepouzdan || null, lokalniUid);
}
/** Račun bez odluke dobija oznaku slanja koje je ovaj računar upravo preuzeo na serveru (lib/fiskalni-most.js, vrh fajla). */
function novoSlanje(lokalniUid, slanje) {
    if (db) db.prepare("UPDATE queue_racun SET payload=json_set(payload,'$.slanje',?) WHERE lokalni_uid=? AND kanal='fiskalizovano' AND json_valid(payload)").run(String(slanje), lokalniUid);
}
/** Broj koji je dao čovjek ili brojač, a server ga nije primio jer ga ima drugi račun: red je opet bez odluke. Brojač bi ponovo dao isti broj, pa
 *  snimak više ne važi i sljedeći put odlučuje čovjek. Broj koji je dao uređaj, i broj koji je server primio, ostaje. Vraća broj redova. */
function zaboraviBroj(lokalniUid, broj) {
    if (!db) return 0;
    return brojPromjena(db.prepare(`UPDATE queue_racun SET stanje='nepoznato', fiskalni_broj=NULL, fiskalni_datum=NULL, fiskalni_vrijeme=NULL, fiskalni_potvrda=NULL,
            snimak_nepouzdan=MAX(1, COALESCE(snimak_nepouzdan,0)), fiskalni_greska='Server nije primio broj — drugi račun već ima isti.', azuriran_at=datetime('now','localtime')
        WHERE lokalni_uid=? AND poslan=0 AND stanje='fiskalizovan_lokalno' AND fiskalni_broj=? AND fiskalni_potvrda IN ('voditelj','brojac')`).run(lokalniUid, String(broj)));
}
/** Drugi računi koje je uređaj možda odštampao, a ishod se još ne zna (i oni koje je server već preuzeo kao „nepoznato"). */
function bezOdluke(osimUid) {
    if (!db) return [];
    return db.prepare(`SELECT lokalni_uid FROM queue_racun WHERE lokalni_uid<>? AND fiskalni_broj IS NULL
        AND (stanje IN ('salje_uredjaju','nepoznato') OR (stanje='poslan' AND mozda_odstampan=1))`).all(String(osimUid));
}
/** Zove se kad se sigurno ništa ne štampa: red koji je ostao „šalje uređaju" (upis rezultata je pao) dalje je račun bez odgovora. */
function zaostaliUStampi() {
    return db ? brojPromjena(db.prepare("UPDATE queue_racun SET stanje='nepoznato', fiskalni_greska='Upis rezultata uređaja nije uspio — provjeri na uređaju.', azuriran_at=datetime('now','localtime') WHERE poslan=0 AND stanje='salje_uredjaju'").run()) : 0;
}
// 3. rezultat — TEK poslije odgovora uređaja (ili istek/prekid → nepoznato). Idempotentno po lokalni_uid.
function upisiRezultat(lokalniUid, r) {
    if (!db) return;
    db.prepare(`UPDATE queue_racun SET stanje=?, fiskalni_broj=?, fiskalni_datum=?, fiskalni_vrijeme=?, qr_kod=?,
                    fiskalni_greska=?, fiskalni_potvrda=?, uredjaj_poslije=?, rezultat=?, azuriran_at=datetime('now','localtime')
                WHERE lokalni_uid=? AND poslan=0`)
        .run(r.stanje, r.fiskalni_broj || null, r.fiskalni_datum || null, r.fiskalni_vrijeme || null, r.qr_kod || null,
             r.fiskalni_greska || null, r.fiskalni_potvrda || null,
             r.uredjaj_poslije ? JSON.stringify(r.uredjaj_poslije) : null,
             r.rezultat != null ? (typeof r.rezultat === 'string' ? r.rezultat : JSON.stringify(r.rezultat)) : null,
             lokalniUid);
}
// Redovi koje treba razriješiti pri pokretanju: poslani uređaju bez potvrde (salje_uredjaju = pad usred štampe; nepoznato = istek/prekid).
function redoviZaOporavak() {
    if (!db) return [];
    return db.prepare("SELECT * FROM queue_racun WHERE poslan=0 AND stanje IN ('salje_uredjaju','nepoznato') ORDER BY pokusaj_ms, rowid").all();
}
// Konačna odluka oporavka ili čovjeka upisana u red (BEZ nove štampe). Red koji je sinhronizacija u međuvremenu zaključila kao „možda odštampan"
// se za konačnu odluku ponovo otvori, pa i server dobije broj; „i dalje se ne zna" ga ne dira.
function razrijesiRed(lokalniUid, r) {
    if (!db) return;
    db.transaction(() => {
        if (r.stanje !== 'nepoznato') db.prepare("UPDATE queue_racun SET poslan=0, mozda_odstampan=NULL WHERE lokalni_uid=? AND stanje='poslan' AND mozda_odstampan=1 AND fiskalni_broj IS NULL").run(lokalniUid);
        upisiRezultat(lokalniUid, r);
    })();
}
// Pri pokretanju (prije prozora): red koji je prethodni proces ostavio usred naplate. 'priprema' nije stigla do uređaja (snimak
// brojača ili pad prije slanja) → 'greska' (smije ponovo). 'salje_uredjaju' = pad usred štampe → 'nepoznato' (možda odštampan;
// oporavak po brojaču ili voditelj, nikad automatska štampa). Isto pravilo kao spojiIzDnevnika na kasi (MAL-01).
function zatecenoPriStartu() {
    if (!db) return { greska: 0, nepoznato: 0 };
    const promjena = (x) => (x && (x.changes ?? x.rowsAffected)) || 0;
    // do 4.8.0-beta.4: uređaj javi uspjeh bez broja računa → red je bio „odštampan" bez broja i drugi klik ga je štampao ponovo
    db.prepare("UPDATE queue_racun SET stanje='nepoznato', fiskalni_potvrda=NULL WHERE poslan=0 AND stanje='fiskalizovan_lokalno' AND fiskalni_broj IS NULL").run();
    const g = db.prepare(`UPDATE queue_racun SET stanje='greska', fiskalni_greska='Aplikacija je prekinuta prije slanja uređaju — račun nije odštampan.',
                              azuriran_at=datetime('now','localtime') WHERE poslan=0 AND stanje='priprema'`).run();
    const n = db.prepare(`UPDATE queue_racun SET stanje='nepoznato', fiskalni_greska='Aplikacija je prekinuta tokom štampe — nema odgovora uređaja.',
                              azuriran_at=datetime('now','localtime') WHERE poslan=0 AND stanje='salje_uredjaju'`).run();
    return { greska: promjena(g), nepoznato: promjena(n) };
}
// Je li POSLIJE ovog pokušaja uređaju išao još neki račun (bilo kog stanja — i fiskalizovan, i već javljen serveru)? Tad su brojači
// pomiješani i oporavak ne smije zaključivati po njima (MAL-01: kasniji unos u dnevniku → voditelj). Redoslijed daje redni broj slanja: po
// vremenu bi račun poslan prije vraćanja sata unazad izgledao kao zadnji i dobio broj računa koji je išao poslije njega. Za red iz
// ranije verzije, bez rednog broja, ostaje vrijeme.
function kasnijiPokusaj(lokalniUid, pokusajMs) {
    if (!db || pokusajMs == null) return false;
    const moj = db.prepare('SELECT pokusaj_rb FROM queue_racun WHERE lokalni_uid=?').get(lokalniUid);
    const rb = moj && moj.pokusaj_rb != null ? moj.pokusaj_rb : null;
    return !!db.prepare(`SELECT 1 x FROM queue_racun WHERE lokalni_uid<>? AND pokusaj_ms IS NOT NULL
        AND CASE WHEN pokusaj_rb IS NULL THEN pokusaj_ms >= ? WHEN ? IS NULL THEN 1 ELSE pokusaj_rb > ? END LIMIT 1`).get(lokalniUid, Number(pokusajMs), rb, rb);
}
const poljeBroja = (tip) => (tip === 'reklamirani' ? 'last_RF' : 'last_BF');
const zadnjiBroj = (snimak, tip) => { const v = snimak && snimak[poljeBroja(tip)]; return v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v); };
/** Ima li na istom uređaju neki drugi račun ovog računara već taj broj s trake (isti tip računa)? snimak = brojači uz račun za koji se pita
 *  (prije slanja). Uređaj se prepozna po oznaci (ibfm). Ako je ne javlja, po brojaču: na istom uređaju on samo raste, pa je manji brojač poslije
 *  većeg broja znak da je uređaj zamijenjen. Kad se ni to ne zna, računa se kao isti. */
function brojZauzet(broj, tip, lokalniUid, snimak = null) {
    if (!db) return false;
    const vrsta = tip === 'reklamirani' ? 'reklamirani' : 'fiskalni';
    const moj = db.prepare('SELECT pokusaj_rb, pokusaj_ms, snimak_nepouzdan FROM queue_racun WHERE lokalni_uid=?').get(lokalniUid) || {};
    const mojBroj = zadnjiBroj(snimak, vrsta);
    const kasniji = (r) => (r.pokusaj_rb != null && moj.pokusaj_rb != null ? r.pokusaj_rb > moj.pokusaj_rb : moj.pokusaj_ms != null && Number(r.pokusaj_ms) > Number(moj.pokusaj_ms));
    return db.prepare("SELECT uredjaj_prije, pokusaj_rb, pokusaj_ms FROM queue_racun WHERE fiskalni_broj=? AND COALESCE(tip,'fiskalni')=? AND lokalni_uid<>?")
        .all(String(broj), vrsta, lokalniUid)
        .some((r) => {
            const prije = safeParse(r.uredjaj_prije) || {};
            if (prije.ibfm && snimak && snimak.ibfm) return prije.ibfm === snimak.ibfm;
            const njegov = zadnjiBroj(prije, vrsta);
            if (mojBroj == null) return true;
            if (kasniji(r)) return njegov == null || njegov >= mojBroj;
            return !!moj.snimak_nepouzdan || mojBroj >= Number(broj);
        });
}
/** Koliko računa iste vrste je na istom uređaju, osim ovog, moglo izaći poslije snimka uz ovaj red: kasniji, i raniji koje je uređaj tada
 *  možda još štampao; null = redoslijed se ne zna (red iz ranije verzije). */
function kasnijihNaUredjaju(red) {
    if (!db || !red || red.pokusaj_rb == null) return null;
    const ibfm = (safeParse(red.uredjaj_prije) || {}).ibfm || null;
    return db.prepare("SELECT uredjaj_prije FROM queue_racun WHERE pokusaj_rb > ? AND COALESCE(tip,'fiskalni')=?").all(red.pokusaj_rb, red.tip === 'reklamirani' ? 'reklamirani' : 'fiskalni')
        .filter((r) => { const i = (safeParse(r.uredjaj_prije) || {}).ibfm || null; return !i || !ibfm || i === ibfm; }).length + (Number(red.snimak_nepouzdan) || 0);
}
// Veleprodajna faktura i povrat se u redu vode po broju zapisa u bazi firme (vp:12, id:12). Poslije vraćanja baze na nulu ili promjene firme
// ti brojevi kreću ispočetka: nova faktura 12 bi dobila broj stare, bez štampe. Zato se redovi prethodne baze sklone pod drugo ime (ne brišu se).
// Račun usred štampe se ne dira. Sve tri funkcije vraćaju broj redova.
const brojPromjena = (r) => Number((r && (r.changes ?? r.rowsAffected)) || 0);
const KLJUC_PO_BROJU = "(lokalni_uid LIKE 'vp:%' OR lokalni_uid LIKE 'id:%')";
const PO_BROJU = `${KLJUC_PO_BROJU} AND COALESCE(stanje,'') NOT IN ('priprema','salje_uredjaju')`;
/** Koliko faktura i povrata je zapisano po broju iz baze dosadašnje firme (promjena adrese: ista firma ili druga?). */
function brojZapisa() { return db ? db.prepare(`SELECT COUNT(*) c FROM queue_racun WHERE ${PO_BROJU}`).get().c : 0; }
/** Baza firme je nova (server javlja kad je nastala): redovi stariji od toga više nemaju svoj račun na serveru. */
function skloniStaruBazu(prijeMs, sadMs = Date.now()) {
    if (!db) return 0;
    return brojPromjena(db.prepare(`UPDATE queue_racun SET lokalni_uid='stara-baza-' || ? || ':' || lokalni_uid, poslan=1
        WHERE ${PO_BROJU} AND COALESCE(pokusaj_ms, CAST(strftime('%s', kreiran_at, 'utc') AS INTEGER) * 1000) < ?`).run(String(sadMs), Number(prijeMs)));
}
/** Računar prelazi na drugu firmu: redovi dosadašnje čekaju pod njenom adresom, a vrate se ako se računar vrati njoj. Zove se kad se ništa ne
 *  štampa (main.js), pa ide i red koji je ostao usred naplate: pod starim ključem bi odgovarao umjesto računa druge firme. */
function skloniFirmu(server) {
    if (!db || !server) return 0;
    return db.transaction(() => {
        db.prepare(`UPDATE queue_racun SET stanje=CASE stanje WHEN 'priprema' THEN 'greska' ELSE 'nepoznato' END WHERE ${KLJUC_PO_BROJU} AND stanje IN ('priprema','salje_uredjaju')`).run();
        const ima = db.prepare('SELECT 1 x FROM queue_racun WHERE lokalni_uid=?');
        const preimenuj = db.prepare('UPDATE queue_racun SET lokalni_uid=? WHERE lokalni_uid=?');
        const redovi = db.prepare(`SELECT lokalni_uid FROM queue_racun WHERE ${KLJUC_PO_BROJU}`).all();
        for (const { lokalni_uid: uid } of redovi) {
            const novi = `firma-${server}|${uid}`;
            if (ima.get(novi)) preimenuj.run(`${novi}|${Date.now()}`, novi);   // ostatak ranijeg prelaska: zadnji zapis ima prednost, stari se čuva
            preimenuj.run(novi, uid);
        }
        return redovi.length;
    })();
}
function vratiFirmu(server) {
    if (!db || !server) return 0;
    const pred = `firma-${server}|`;
    return brojPromjena(db.prepare("UPDATE OR IGNORE queue_racun SET lokalni_uid=substr(lokalni_uid, ?) WHERE substr(lokalni_uid, 1, ?)=? AND instr(substr(lokalni_uid, ?), '|')=0").run(pred.length + 1, pred.length, pred, pred.length + 1));
}
/** Promjena firme: zapisi dosadašnje se sklone, a zapisi nove vrate — oboje ili ništa. */
const zamijeniFirmu = (stara, nova) => (db ? db.transaction(() => ({ sklonjeno: skloniFirmu(stara), vraceno: vratiFirmu(nova) }))() : { sklonjeno: 0, vraceno: 0 });
// Štampa li na ovaj uređaj još neki računar (4.8.0-beta.5)? Na računaru uz koji je uređaj spojen to se ne vidi iz adrese (127.0.0.1), ali se
// vidi iz brojača: između dva uzastopna pokušaja ovog računara brojač je porastao više nego što je ovaj računar mogao odštampati.
// Gledaju se zadnje dvije sedmice — jedan račun iz drugog programa ne mijenja pravilo zauvijek. Prvi put (nema istorije) se ne može znati:
// zato administrator to može i sam uključiti (meni Aplikacija).
const DIJELJENJE_MS = 14 * 24 * 3600 * 1000;
function drugiStampaju(sadMs = Date.now()) {
    if (!db) return false;
    const redovi = db.prepare(`SELECT stanje, tip, fiskalni_broj, uredjaj_prije, snimak_nepouzdan FROM queue_racun
                               WHERE pokusaj_ms > ? AND uredjaj_prije IS NOT NULL ORDER BY COALESCE(pokusaj_rb, 0), pokusaj_ms, rowid`).all(sadMs - DIJELJENJE_MS);
    let zadnji = null;   // { ibfm, bf, rf } — najviše što je ovaj računar mogao ostaviti na brojaču
    for (const r of redovi) {
        const p = safeParse(r.uredjaj_prije) || {};
        const bf = Number(p.last_BF); const rf = Number(p.last_RF) || 0;
        if (!Number.isFinite(bf)) continue;
        const isti = zadnji && zadnji.ibfm === (p.ibfm || null) && bf >= zadnji.bfPrije;   // drugi uređaj ili nova fiskalna memorija → počni ispočetka
        if (isti && (bf > zadnji.bf || rf > zadnji.rf)) return true;
        const moguce = r.stanje === 'greska' ? 0 : 1;   // odbijen račun ne diže brojač; bez odgovora = možda jeste
        // nepouzdan snimak: prethodni račun je možda izašao tek poslije njega, pa se broji i on
        const [odBf, odRf] = isti && r.snimak_nepouzdan ? [zadnji.bf, zadnji.rf] : [bf, rf];
        zadnji = { ibfm: p.ibfm || null, bfPrije: bf, bf: odBf + (r.tip === 'reklamirani' ? 0 : moguce), rf: odRf + (r.tip === 'reklamirani' ? moguce : 0) };
    }
    return false;
}
// Prored završenih redova starijih od N dana — dedup ih više ne treba, a baza ne raste. NIKAD ne dira nerazriješene (priprema /
// salje_uredjaju / nepoznato). 4.6.0 (F8, pauzirana firma): prodaja (kanal 'mp' / stari red) se briše SAMO kad je server ima (poslan=1) —
// ranije je i neposlan odštampan račun (fiskalizovan_lokalno) nestajao poslije 90 dana, a pauza firme (server odbija upis s 423) ili
// duže bez interneta tad bi izgubili račun koji je kupac dobio. Kanal 'fiskalizovano' (VP, storno, „Fiskalizuj sve") server dobija
// mimo reda (red se za njega nikad ne označava kao poslan), pa njegovi završeni redovi idu po starom pravilu.
// Četvrti pregled (28.12.2026): starost se računa od zadnje promjene (račun prvi put pokušan prije 91 dan, a odštampan danas, je brisan), a
// zadnjih CUVAJ_ZADNJIH slanja ostaje bez obzira na datum: sat računara je pri štampi mogao biti pogrešan. Red bez odluke se ne briše nikad.
const CUVAJ_ZADNJIH = 500;
function redProred(dana = 90) {
    if (!db) return { obrisano: 0 };
    const r = db.prepare(`DELETE FROM queue_racun WHERE (poslan=1 OR (kanal='fiskalizovano' AND stanje IN ('fiskalizovan_lokalno','greska')))
                          AND NOT (COALESCE(mozda_odstampan,0)=1 AND fiskalni_broj IS NULL)
                          AND (pokusaj_rb IS NULL OR pokusaj_rb <= (SELECT MAX(pokusaj_rb) FROM queue_racun) - ${CUVAJ_ZADNJIH})
                          AND MAX(kreiran_at, COALESCE(azuriran_at, kreiran_at)) < datetime('now','localtime','-' || ? || ' days')`).run(Math.round(dana));
    return { obrisano: brojPromjena(r) };
}

// ---- LOKALNI ŽURNAL (raw odgovori, 90 dana) ----
function zurnalDodaj(z) {
    if (!db) return;
    db.prepare('INSERT INTO zurnal_fiskalni (lokalni_uid, komanda, fiskalni_broj, raw) VALUES (?,?,?,?)')
        .run(z.lokalni_uid || null, z.komanda || null, z.fiskalni_broj || null, z.raw == null ? null : String(z.raw));
}
function zurnalProred(dana = 90) {
    if (!db) return { obrisano: 0 };
    const r = db.prepare(`DELETE FROM zurnal_fiskalni WHERE kreiran_at < datetime('now','localtime','-' || ? || ' days')`).run(Math.round(dana));
    return { obrisano: (r && (r.changes ?? r.rowsAffected)) || 0 };
}
function zurnalBroj() { return db ? db.prepare('SELECT COUNT(*) c FROM zurnal_fiskalni').get().c : 0; }

module.exports = {
    init, spreman, baza, zatvori, ostecena, skloniOstecenu,
    spremiKatalog, citajKatalog,
    dodajURed, nesinhronizovani, nesinhronizovaniBroj, oznaciPoslan,
    redRacuna, pripremiNaplatu, oznaciSaljeUredjaju, upisiRezultat, redoviZaOporavak, razrijesiRed, redProred,
    zatecenoPriStartu, kasnijiPokusaj, drugiStampaju, brojZauzet, brojZapisa, bezOdluke, zaostaliUStampi, kasnijihNaUredjaju, skloniStaruBazu, skloniFirmu, vratiFirmu, zamijeniFirmu,
    novoSlanje, zaboraviBroj,
    zurnalDodaj, zurnalProred, zurnalBroj,
};
