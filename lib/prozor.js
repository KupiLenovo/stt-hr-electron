// Veličina i mjesto prozora na ovom računaru (4.8.0-beta.5): userData/prozor.json. Do sada je prozor uvijek kretao kao 1400×900 —
// na kasi s manjim ekranom veći od ekrana, a na velikom ga je trebalo povećati svako jutro. Bez Electrona — test/prozor.test.js.
'use strict';
const fs = require('fs');
const path = require('path');

const IME = 'prozor.json';
const ZADANO = Object.freeze({ width: 1400, height: 900 });
const cijeli = (n) => Number.isInteger(n);

function procitaj(dir) {
    try { const p = JSON.parse(fs.readFileSync(path.join(dir, IME), 'utf8')); return p && typeof p === 'object' ? p : null; } catch { return null; }
}
function sacuvaj(dir, { mjere, uvecan }) {
    try { fs.writeFileSync(path.join(dir, IME), JSON.stringify({ ...mjere, uvecan: !!uvecan })); return true; } catch { return false; }
}

/**
 * Mjere za novi prozor. ekrani = radne površine svih monitora [{ x, y, width, height }], prvi je glavni.
 * Zapamćeno mjesto važi samo ako je dovoljno prozora na nekom monitoru (drugi monitor je možda isključen).
 */
function pocetneMjere(zapamceno, ekrani = []) {
    const glavni = ekrani[0] || { x: 0, y: 0, ...ZADANO };
    const z = zapamceno || {};
    if (cijeli(z.width) && cijeli(z.height) && z.width >= 800 && z.height >= 600) {
        const ekran = cijeli(z.x) && cijeli(z.y) && ekrani.find((e) => {
            const sirina = Math.min(z.x + z.width, e.x + e.width) - Math.max(z.x, e.x);
            const visina = Math.min(z.y + z.height, e.y + e.height) - Math.max(z.y, e.y);
            return sirina >= 200 && visina >= 200 && z.y >= e.y - 10;   // i naslovna traka mora biti dohvatljiva
        });
        // prozor nikad veći od ekrana na kojem se otvara (manji monitor, druga rezolucija) — inače su dugmad prozora van ekrana
        const e = ekran || glavni;
        const width = Math.min(z.width, e.width); const height = Math.min(z.height, e.height);
        return { width, height, ...(ekran ? { x: width < z.width ? e.x : z.x, y: height < z.height ? e.y : z.y } : {}), uvecan: !!z.uvecan };
    }
    return { ...ZADANO, uvecan: glavni.width <= ZADANO.width || glavni.height <= ZADANO.height };
}

module.exports = { procitaj, sacuvaj, pocetneMjere, IME, ZADANO };
