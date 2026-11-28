// Prečice menija aplikacije (odluka Eldina 28.11.2026, aiERP „Ljuska v1" paket 1A). Čist Node, čita izvor — kao test/sigurnost.test.js.
//
// Desktop učitava cijeli aiERP. Web strana ima tabove otvorenih dokumenata (Ctrl+Tab, Ctrl+Shift+Tab, Ctrl+W, Ctrl+Shift+T, Ctrl+1…9)
// i prečice dokumenata na F-tipkama (F9 knjiži, F2 uredi). Meni aplikacije zato ne smije uzeti te tipke prije stranice:
//  1. DevTools je na Ctrl+Shift+I (bio F12); „Puni ekran" nema prečicu (uloga togglefullscreen nosi F11); „Osvježi" ostaje F5.
//  2. Nijedna stavka menija ne zatvara prozor na Ctrl+W (nema uloge close/closeWindow ni te prečice) — Ctrl+W zatvara tab u ERP-u.
//  3. Nijedna prečica menija ne pada na tipke tabova (Ctrl+Tab, Ctrl+Shift+T, Ctrl+1…9) ni na F-tipke osim F5.
//  4. Web strana prepoznaje desktop po mostu `electronAPI` iz preloada (postoji u svim izdanjima).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
const bezKomentara = (s) => s.split(/\r?\n/).filter((r) => { const t = r.trim(); return t && !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*'); }).join('\n');
const pocetak = main.indexOf('function buildMenu()');
const meni = bezKomentara(main.slice(pocetak, main.indexOf('return Menu.buildFromTemplate(template);', pocetak)));
const precice = [...meni.matchAll(/accelerator:\s*'([^']+)'/g)].map((m) => m[1]);
const uloge = [...meni.matchAll(/role:\s*'([^']+)'/g)].map((m) => m[1]);

test('meni: DevTools na Ctrl+Shift+I, Puni ekran bez prečice, Osvježi na F5', () => {
    assert.ok(pocetak > 0 && meni.length > 200, 'buildMenu postoji');
    assert.match(meni, /label: 'DevTools', accelerator: 'CmdOrCtrl\+Shift\+I'/);
    assert.match(meni, /label: 'Osvjezi', accelerator: 'F5'/);
    assert.match(meni, /\{ label: 'Puni ekran', click: \(\) => \{ if \(mainWindow\) mainWindow\.setFullScreen\(!mainWindow\.isFullScreen\(\)\); \} \}/, 'Puni ekran je obična stavka bez prečice');
    assert.ok(!uloge.includes('togglefullscreen'), 'uloga togglefullscreen nosi F11');
    assert.deepEqual(precice.sort(), ['CmdOrCtrl+Shift+I', 'F5'], 'jedine prečice menija');
});

test('meni: prozor se ne zatvara na Ctrl+W', () => {
    for (const u of ['close', 'closeWindow', 'fileMenu', 'windowMenu', 'appMenu']) assert.ok(!uloge.includes(u), `uloga ${u} donosi Ctrl+W / Cmd+W`);
    for (const p of precice) assert.doesNotMatch(p, /\+W$/i, p);
    // bez vlastitog menija Electron stavlja zadani (File ▸ Close = Ctrl+W) — vlastiti meni se mora postaviti
    assert.match(bezKomentara(main), /Menu\.setApplicationMenu\(buildMenu\(\)\)/);
    assert.doesNotMatch(bezKomentara(main), /globalShortcut/, 'nema globalnih prečica koje bi uzele tipke svim aplikacijama');
});

test('meni: nijedna prečica ne pada na tipke tabova ni na F-tipke ERP-a', () => {
    const zauzete = [/^(CmdOrCtrl|Ctrl|Control|Cmd|Command)\+Tab$/i, /^(CmdOrCtrl|Ctrl|Control|Cmd|Command)\+Shift\+Tab$/i, /^(CmdOrCtrl|Ctrl|Control|Cmd|Command)\+Shift\+T$/i,
        /^(CmdOrCtrl|Ctrl|Control|Cmd|Command)\+[1-9]$/i, /^F(2|9|11|12)$/i, /^Insert$/i, /^(CmdOrCtrl|Ctrl|Control|Cmd|Command)\+S$/i, /^(CmdOrCtrl|Ctrl|Control|Cmd|Command)\+K$/i];
    for (const p of precice) for (const z of zauzete) assert.doesNotMatch(p, z, `prečica menija ${p} pripada ERP-u`);
    // uloge uvećanja ostaju (Ctrl+0, Ctrl+plus, Ctrl+minus) — ne sudaraju se s Ctrl+1…9
    assert.deepEqual(uloge.filter((u) => /zoom/i.test(u)).sort(), ['resetZoom', 'zoomIn', 'zoomOut']);
});

test('preload: most electronAPI po kojem web strana prepoznaje desktop aplikaciju', () => {
    const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
    assert.match(preload, /contextBridge\.exposeInMainWorld\('electronAPI', \{/);
    // most se daje svakoj stranici (ne samo lokalnim ekranima) — nije unutar uslova `location.protocol === 'file:'`
    assert.ok(preload.indexOf("exposeInMainWorld('electronAPI'") < preload.indexOf("location.protocol === 'file:'"));
});
