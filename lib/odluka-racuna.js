// Račun poslan uređaju bez odgovora, koji ne vodi kasa nego ekran bez potvrde voditelja (4.8.0-beta.5): veleprodajna faktura, povrat,
// „Fiskalizuj sve". Brojač nije dovoljan (iza njega je štampao neko drugi), pa čovjek pogleda traku i kaže: odštampan je, pod ovim brojem —
// ili nije (pa ide na uređaj, ili se samo zabilježi da nije, npr. kad se faktura prvo ispravlja). Do sada je takav račun ostajao zaglavljen: svaki novi klik je vraćao „već poslan uređaju". Broj se provjeri prema brojaču
// uređaja prije i poslije slanja, pa pogrešno prekucan ili tuđi stari broj ne prolazi. Bez Electrona (prozor se daje) — test/fiskalni-odluka.test.js.
'use strict';

const cijeli = (v) => (v != null && String(v).trim() !== '' && Number.isInteger(Number(v)) ? Number(v) : null);

/** Koji brojevi s trake dolaze u obzir: poslije zadnjeg broja prije slanja, najviše zadnji broj na uređaju sada. null = ne zna se: uređaj je u
 *  međuvremenu zamijenjen (druga oznaka, ili je brojač manji nego prije — na istom uređaju samo raste), pa brojač novog ne govori ništa o traci starog. */
function rasponBroja({ prije, poslije, tip }) {
    const k = tip === 'reklamirani' ? 'last_RF' : 'last_BF';
    const od = prije ? cijeli(prije[k]) : null;
    const sada = poslije ? cijeli(poslije[k]) : null;
    const drugi = (prije && poslije && prije.ibfm && poslije.ibfm && prije.ibfm !== poslije.ibfm) || (od != null && sada != null && sada < od);
    return { od, do: drugi ? null : sada };
}
/** null = broj je u redu; inače poruka zašto nije. */
function greskaBroja(broj, raspon) {
    const n = cijeli(broj);
    if (n == null || n < 1) return 'Upiši broj računa s trake uređaja (samo cifre).';
    if (raspon.do != null && n > raspon.do) return `Zadnji broj na uređaju je ${raspon.do}. Provjeri broj na traci.`;
    if (raspon.od != null && n <= raspon.od) return `Broj ${n} je odštampan prije ovog računa (uređaj je tada bio na broju ${raspon.od}). Provjeri broj na traci.`;
    return null;
}
const iznosTekst = (f) => `${(Math.round(Number(f) || 0) / 100).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.')} KM`;
/** 'GGGG-MM-DD HH:MM:SS' → '28.12.2026 u 14:05' */
function kadTekst(v) {
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}:\d{2})/.exec(String(v || ''));
    return m ? `${m[3]}.${m[2]}.${m[1]} u ${m[4]}` : '';
}
/** Odgovor stranice stiže kroz #… (stranica nema most ni pristup programu) → { broj } | { nije: true, stampaj } | null. */
function izAdrese(url) {
    const h = String(url || '').split('#')[1] || '';
    if (h === 'nije' || h === 'ne-stampaj') return { nije: true, stampaj: h === 'nije' };
    const m = /^broj=(\d{1,9})$/.exec(h);
    return m ? { broj: Number(m[1]) } : null;
}

/** Prozor s pitanjem: najviše jedan u isto vrijeme; zatvori() odustaje od svih i ne otvara nova (program se gasi) dok nastavi() ne kaže drugačije. */
function napraviPitanje({ BrowserWindow, roditelj = () => null, stranica }) {
    let red = Promise.resolve();
    let zatvoreno = false;
    let otvoren = null;
    function pokazi(p) {
        return new Promise((gotovo) => {
            const r = rasponBroja(p);
            const rod = roditelj();
            const w = new BrowserWindow({ width: 540, height: p.drugi_racunar ? 560 : 510, resizable: false, minimizable: false, maximizable: false, show: false, title: 'Račun bez odgovora uređaja',
                ...(rod ? { parent: rod, modal: true } : {}), webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } });
            otvoren = w;
            let odluka = null;
            w.removeMenu();
            w.webContents.on('will-navigate', (e) => e.preventDefault());
            w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
            w.webContents.on('did-navigate-in-page', (_e, url) => {
                odluka = izAdrese(url);
                if (!w.isDestroyed()) w.close();
            });
            w.once('ready-to-show', () => { if (!w.isDestroyed()) w.show(); });
            w.on('closed', () => { if (otvoren === w) otvoren = null; gotovo(odluka); });
            w.loadFile(stranica, { query: { iznos: iznosTekst(p.iznos_fening), kad: kadTekst(p.pokusaj_at), vrsta: p.tip === 'reklamirani' ? 'povrat' : 'racun', racunar: p.drugi_racunar ? 'drugi' : '',
                od: r.od == null ? '' : String(r.od), do: r.do == null ? '' : String(r.do) } }).catch(() => { if (!w.isDestroyed()) w.close(); });
        });
    }
    return {
        pitaj(p) {
            const r = red.then(() => (zatvoreno ? null : pokazi(p)));
            red = r.catch(() => {});
            return r;
        },
        nastavi() { zatvoreno = false; },
        zatvori() { zatvoreno = true; if (otvoren && !otvoren.isDestroyed()) otvoren.close(); },
        otvoreno: () => !!otvoren,
    };
}

module.exports = { rasponBroja, greskaBroja, iznosTekst, kadTekst, izAdrese, napraviPitanje };
