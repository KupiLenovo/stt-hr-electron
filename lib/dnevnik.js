// Dnevnik rada programa na ovom računaru (4.8.0-beta.5): userData/dnevnik.txt. Do sada je sve što krene po zlu (baza kase se nije
// otvorila, ekran se srušio, ažuriranje nije uspjelo) ispisivano samo u razvoju — kad radnja zove, nije bilo traga.
// Piše samo šta se desilo programu: bez PIN-a, bez imena kupaca, bez stavki računa. Najviše 2 × MAKS (stari dio je dnevnik-stari.txt).
// Pisanje nikad ne smije srušiti kasu (pun disk, zaključan fajl) — greška se proguta. Bez Electrona — test/dnevnik.test.js.
'use strict';
const fs = require('fs');
const path = require('path');

const IME = 'dnevnik.txt';
const IME_STARI = 'dnevnik-stari.txt';
const MAKS = 512 * 1024;

const dvije = (n) => String(n).padStart(2, '0');
function vrijeme(ms) {
    const d = new Date(ms);
    return `${d.getFullYear()}-${dvije(d.getMonth() + 1)}-${dvije(d.getDate())} ${dvije(d.getHours())}:${dvije(d.getMinutes())}:${dvije(d.getSeconds())}`;
}

function napraviDnevnik({ dir, sada = Date.now, maks = MAKS }) {
    const putanja = () => path.join(dir(), IME);
    return {
        putanja,
        upisi(sta, detalj = '') {
            try {
                const red = `${vrijeme(sada())}  ${sta}${detalj ? ` — ${detalj}` : ''}`.replace(/[\r\n]+/g, ' ').slice(0, 1000);
                const f = putanja();
                fs.mkdirSync(path.dirname(f), { recursive: true });
                let velicina = 0;
                try { velicina = fs.statSync(f).size; } catch { /* prvi upis */ }
                if (velicina > maks) fs.renameSync(f, path.join(path.dirname(f), IME_STARI));
                fs.appendFileSync(f, red + '\n');
                return true;
            } catch { return false; }
        },
    };
}

module.exports = { napraviDnevnik, IME, IME_STARI, MAKS };
