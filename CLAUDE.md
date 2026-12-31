# Vault aiERP — Electron (desktop) klijent

## Šta je ovo

Desktop aplikacija **Vault aiERP** — proizvod koji se prodaje i iznajmljuje firmama; **STT d.o.o. Sarajevo je firma 0** (Eldin 10.09.2026: „exe mi je potreban jer ćemo prodavati i iznajmljivati software"). Tanak omotač: UI se učitava sa servera firme, a desktop dodaje fiskalni printer (Tring, IPC), offline kasu (`lib/pos-kes.js`, ugrađeni `node:sqlite`) i auto-update.

**Verzija:** 4.8.0 — stabilno izdanje poslije probe na pravom uređaju (30. i 31.12.2026: račun, storno, unos novca, smjena i presjek X, i s računara preko mreže); uz to „Test veze" ne javlja zauzet uređaj kao nedostupan, a periodični izvještaj šalje datume kako traži uputstvo uređaja (§7.6.3: Parametri `odDatuma`/`doDatuma`), a duplikat se šalje samo za zadnji račun (§7.8: uređaj drugi ne može ponoviti); ta dva na pravom uređaju još nisu isprobana. Prije: 4.8.0-beta.6 — povrat i unos novca na pravom uređaju (proba 30.12.2026), vidi „Povrat i novac u uređaju". Prije: 4.8.0-beta.5 — probno izdanje: poboljšanja prije stabilne 4.8.0 (odluka Eldina 28.12.2026: „4.8.0 definitivno. Ako se može još unaprijediti, unaprijedi"), vidi „Rad programa na kasi". Prije: 4.8.0-beta.4 — adresa i port Tring Fiscal Servera kao postavka računara (ekran Test fiskalnog uređaja u aiERP-u; računari kolega štampaju preko mreže na jedan računar spojen na fiskalni uređaj — veleprodaja, Eldin 17.12.2026), ime računara u mreži ide na lokalnu IPv4 adresu. Prije: 4.8.0-beta.3 — popravljen postupak izdanja (JEDAN nacrt po tagu sa svim fajlovima obje platforme, provjera spiska prije objave, beta*.yml za beta kanal; 25.11.2026). Prije: 4.8.0-beta.2 — Electron 45 (umjesto 28, van podrške), baza kase na ugrađenom `node:sqlite` umjesto better-sqlite3 (izdanje nepotpuno: Mac fajlovi ostali u drugom nacrtu); 4.8.0-beta.1 — probno izdanje PLT-22/PLT-39 (bez admin prava, ažuriranje uz potvrdu, izdanje kroz nacrt i odobrenje; Eldin 24.11.2026); 4.7.0 (brend Vault aiERP — znak „Dvije trake", natpis VAULT; R73, odluka Eldina 06.11.2026). 4.6.0 nije izdata kao tag — njene izmjene idu u 4.7.0

## Server firme (v4.2.0) — adresa NIJE zakucana

- Do 4.1.3 je bila zakucana na `http://46.101.96.28:3737` — STT-ov server, **nešifrovano** (PIN i token internetom kao čist tekst), pa je exe mogao koristiti samo STT.
- Od 4.2.0 adresa je postavka računara: `userData/aierp-server.json` (`{ "url": "https://…" }`). `userData` = `%APPDATA%\stt-hr` (ime iz polja `name` u package.json — `productName` je u `build` sekciji, pa ne utiče na folder; **ne mijenjati `name`**, profil bi „nestao").
- **Nova instalacija** → `povezivanje.html` pita **šifru firme** (R68, PLT-45): `lib/ulaz-firme.js` pita ulaz portala `POST <portal>/api/ulaz {sifra}` (portal zadano `https://aierp.ba`; `AIERP_PORTAL_URL` ili `portal` u `aierp-server.json`), bez kolačića; adresa iz ulaza se prihvata SAMO kao `https://<subdomena>.<domen portala>`; nepoznata/zatvorena → neutralna poruka ulaza. Pamti se `url`, `naziv`, `sifra`. Puna adresa (vlastiti server) i dalje radi. Zatim `GET /api/ping` → `{ok:true}` pa snimi. Samo https (http samo za localhost).
- **Stara instalacija (4.1.x)** → od 4.6.0 (odluka 05.11.2026 (10)) ekran „Šifra firme" kao nova, uz napomenu da je aplikacija ažurirana; u zapisu ostaje samo `prelaz_sa`. Nema rezervne adrese nijedne firme u kodu (ranije tiho STT server + prenos localStorage — uklonjeno: prijava starog servera ne smije završiti na originu druge firme; `test/bez-http.test.js` drži da se adresa ne vrati). Trag stare verzije se hvata PRIJE nego Chromium otvori profil (on sam pravi „Local Storage" folder na startu).
- **Pauzirana firma (4.6.0, odluka (9))** → `lib/pauza-firme.js`: server pauziranoj firmi upis vraća 423 `firma_pauzirana`, meni nosi `pauza`, ulaz `pauzirana: true`. Desktop provjerava (ping ako ga javi → meni → ulaz) pri učitavanju, svakih 5 min i poslije svakog 423, pamti `pauza` u `aierp-server.json` (važi i bez interneta) i tada NE prima novu prodaju: račun u offline red, naplata bez `racun_id` sa servera, stari put drajvera, nova smjena/primopredaja → poruka + sistemski dijalog. Pregled, zatvaranje smjene i red za sync rade; neposlan odštampan račun se ne briše (`redProred`).
- Meni: **Aplikacija → Promijeni firmu…** i **Info o serveru** (s nazivom firme); offline ekran ima „Promijeni firmu". Na ekranu povezivanja „Nastavi na <naziv>" vraća na zapamćenu firmu, „Promijeni firmu" je briše (`server:zaboravi` — zapis ostaje bez adrese, da se računar ne prepozna kao 4.1.x).
- IPC za izbor servera prima samo lokalne ekrane (`file://`) — web app sa servera ne smije mijenjati adresu. Svi prozori (i oni koje otvori stranica) su zaključani na origin servera — `lib/granice-prozora.js`; vanjski linkovi (https, http, mailto, tel) idu u sistemski browser, ostale sheme nikud.
- Razvoj: `STT_SERVER_URL` nadjačava sve; `AIERP_USER_DATA` daje odvojen profil (test prvog pokretanja).

## Rad programa na kasi (4.8.0-beta.5, 28.12.2026)

- **Naplate idu jedna po jedna** (`lib/fiskalni-most.js`, `redom`): dva brza poziva za isti `lokalni_uid` su do beta.4 oba stizala do uređaja. Oporavak ide istim redom. Račun koji čeka red je ODMAH na disku kao `priprema` (VEZA.11) — inače ga sinhronizacija pošalje serveru kao nefiskalizovan.
- **Potvrda servera važi samo za stanje koje je serveru predato** (`lib/pos-kes.js`, `oznaciPoslan` + `predato`): ako je račun u međuvremenu otišao na uređaj, red ostaje neposlan i ide ponovo s brojem (server ga prepozna po `lokalni_uid`). Ne označavati `poslan` red u `priprema`/`salje_uredjaju` — to je put do druge štampe istog računa.
- **Nova veza za svaku komandu uređaju** (`agent: false`): Node ≥ 19 čuva vezu; server koji obradi jedan zahtjev po vezi je u beta.2–beta.4 davao „možda odštampan" za svaki račun (VEZA.2). Ne vraćati zajednički agent.
- **Veza nije uspostavljena → `nije_poslano`** → red `greska` (smije ponovo), ne `nepoznato`. Rok veze 8 s (`TRING_VEZA_MS`), rok štampe 35 s teče od uspostavljene veze.
- **Uređaj koji dijeli više računara**: oporavak nikad sam ne pripisuje broj računu — potvrđuje voditelj. Zna se na tri načina: uređaj je na drugom računaru (`drajver.dijeljen()`), brojač raste i bez nas (`posKes.drugiStampaju()`, zadnjih 14 dana) ili je administrator to uključio (meni Aplikacija → „Na ovaj fiskalni uređaj štampaju i drugi računari", `dijeljen_uredjaj` u `aierp-server.json`). Granica: na računaru UZ uređaj se prije prvog miješanja to ne može prepoznati — u veleprodaji uključiti kvačicu.
- **Jedna instanca po profilu** (`requestSingleInstanceLock`, poslije `setPath('userData')`); druga ne smije ni otvoriti pos-kes.db.
- **Zatvaranje i „Instaliraj sada" čekaju štampu** (`lib/stampa-u-toku.js`). Nova komanda koja štampa ide kroz `stampaHandler`, ne `fiskalniHandler` (RAD.3). Od zahtjeva za zatvaranje nova štampa se odbija (`zaustavi`) kao „nedostupan"; ako korisnik ostane, `pustiStampu()`.
- **„Pri zatvaranju aplikacije"**: electron-updater se prijavi na gašenje samo ako je `autoInstallOnAppQuit` uključen PRIJE kraja preuzimanja — zato `addQuitHandler()` poslije izbora (RAD.15). U beta.1–beta.4 taj izbor ne instalira ništa.
- **Nesačuvan unos** (`beforeunload` stranice): X, „Zatvori" i F5 pitaju (`will-prevent-unload` u `ogradiProzor`). Pitanje je asinhrono — sinhroni dijalog zaustavlja i odgovor uređaja.
- **Prozori**: stranica servera u novom prozoru dobija preload kao glavni (`vrstaProzora` → `server`) i ostaje samo na serveru; prazan/blob prozor za štampu nema preload. `will-redirect` ide istim pravilom kao `will-navigate`. F5 osvježava prozor u kojem je korisnik.
- **Lokalna kasa bez prijavljenog radnika** se pušta čim se server javi (15 s) ili na F5; s prijavom bez interneta je obnavlja kasa.
- **5xx sa servera firme** ide istim putem kao „nema veze" (`serverNedostupan` u main.js). **Pad ekrana**: sam se učita, poslije 3 pada u 5 min pita.
- **Oštećena baza kase** se na pitanje preimenuje (`pos-kes-ostecena-*.db`), nikad ne briše. **Dnevnik**: `userData/dnevnik.txt` — nikad PIN, kupac ni stavke.
- **Promjena firme** s neposlanim računima traži potvrdu (`lib/promjena-firme.js`): red na disku ne nosi adresu servera.
- **„Možda odštampan" ostaje zapamćen i kad server preuzme račun** (`mozda_odstampan`): kasa ga pod istim ključem ne štampa ponovo; „Fiskalizuj sve" i faktura ga prvo provjere na brojaču, pa pitaju — i kad je voditelj na serveru već rekao da nije odštampan. Sinhronizacija zaključi red u svakom trenutku, pa `poslan` + `mozda_odstampan` nikad ne znači „smije na uređaj" (`cekaOdluku` u mostu). Uspjeh bez broja računa je isto „možda odštampan".
- **Faktura, povrat i „Fiskalizuj sve" bez odgovora uređaja**: kad brojač ne može odlučiti, poslije 45 s čovjek gleda traku i upiše broj ili potvrdi da nije odštampan — pa ide na uređaj, ili se samo zabilježi (`stampaj: false` → `nije_odstampan`, npr. faktura se prvo ispravlja) (`lib/odluka-racuna.js` + `odluka-racuna.html`, u build.files; stranica nema most, odgovor ide kroz `#…`). Pita se VAN reda naplata — ostale naplate rade. Poslije upisanog broja se u tom pozivu nikad ne štampa.
- **Redoslijed slanja uređaju** vodi `pokusaj_rb`, ne vrijeme (sat računara se vraća unazad). Broj koji već ima drugi račun istog uređaja (`brojZauzet`, po `ibfm`, bez oznake po brojaču) ne ide nijednom drugom.
- **45 s čekanja na uređaj** se mjeri satom procesa (`sat` u mostu, `performance.now()`), nikad satom računara; račun iz prethodnog pokretanja čeka od početka rada programa. Testovi ubacuju svoj `sat`. Snimak brojača uzet dok uređaj možda još štampa prethodni račun je nepouzdan (`snimak_nepouzdan` = koliko je računa tada bilo bez odgovora): po njemu program ne odlučuje sam.
- **Upis na disk koji padne poslije štampe** (pun disk) ne mijenja odgovor kasi; čeka u `neupisano` i ponovi se. Dok nije upisan (`sveUpisano`), baza i firma se ne mijenjaju; firma ni dok uređaj radi (`stampa.uToku`).
- **Faktura i povrat s više računara** (vrh `lib/fiskalni-most.js`): čije je slanje na redu vodi server, a oznaka slanja je njegovo vrijeme. Dva koraka: (1) `mozda_odstampan: { kad, prije_s }` = zadnje slanje je bez ishoda; ništa se ne štampa, samo se utvrdi je li odštampano (svoj zapis i brojač samo kad je `payload.slanje` = `kad`, inače čovjek) i vrati ishod `najavi`; (2) stranica to slanje preuzme na serveru — uspije samo prvom računaru — i pošalje `slanje`, koje ide na uređaj ako je preuzeto u zadnjih 15 s (`NAJAVA_VAZI_MS`). O tuđem slanju se pita tek poslije 75 s (`TUDJE_SLANJE_MS`), kad je sigurno završilo. Svoj zapis „nije odštampan" sam nikad nije dozvola za štampu. Stranica ovo koristi samo kad postoji `fiskalniDrajver.pitaPrijeStampe`.
- **Broj koji server ne primi** (ima ga drugi račun): `fiskalniDrajver.brojOdbijen` → `zaboraviBroj`, pa se pita ponovo. Važi samo za broj koji je dao čovjek ili brojač; broj s uređaja i broj koji je server primio se ne diraju.
- **Prored** (`redProred`) gleda zadnju promjenu, ne postanak; red bez odluke i zadnjih 500 slanja ne briše nikad.
- **`vp:<id>` i `id:<id>` su brojevi iz baze firme**: poslije vraćanja baze na nulu ili promjene firme isti broj je DRUGI račun. Most poredi vrstu, iznos, stavke, broj fakture, JIB kupca i broj originala (`razlika`), ne vraća tuđi broj i kaže šta se razlikuje; JIB se smije razlikovati samo kad je server upravo potvrdio istu bazu (`trebaProvjeruBaze` → `istaBaza` iz main.js, nikad sa stranice); stare zapise sklanja `provjeriBazuFirme` (`baza_od` iz `/api/ping`) i `zamijeniFirmu` (skloni i vrati u jednoj transakciji). Server koji ne javlja `baza_od`: ostaje sigurno odbijanje, a pri promjeni adrese čovjek kaže je li ista firma (`pitanjeOBazi`).
- **Kolačić prijave** se na serveru zove `aierp_token` (staro ime `stt_token` se još čita): `KOLACICI_PRIJAVE` u `lib/kasa-offline.js`. Prijava bez interneta briše oba; do beta.4 se brisalo samo staro ime, pa je prijava prethodnog radnika ostajala. Ručna prijava na serveru završava rad bez interneta (`pratiPrijavu`). PIN koji je server odbio ne šalje se ponovo.

## Povrat i novac u uređaju (4.8.0-beta.6, 30.12.2026)

- Izvor: Tring „Uputstvo za integraciju" (https://kase.ba/Download/7-uputstvo-za-integraciju.pdf), §7.4 i §7.5, i odgovori pravog uređaja s probe (`test/povrat-novac.test.js`, snimljeni u `test/helpers/tfs.js` → `odbijenoXml`).
- **Reklamirani račun ide bez vrsta plaćanja** (`<VrstePlacanja />`): uređaj ih čita kao doplatu kupca, pa bi povrat 3,58 uz „Virman 3,58" isplatio 7,16. Ne vraćati.
- **Uređaj svaki povrat isplaćuje iz gotovine**, i kad je račun plaćen karticom ili virmanom. Bez dovoljno gotovine odbija (`ERROR_FISCAL_INSUFFICIENT_MONEY`); prije takvog povrata ide `unosNovca('Gotovina', isti iznos)`.
- **Unos i povrat novca** su `RacunZahtjev` s `VrstaZahtjeva` 7; razlikuje ih samo putanja.
- **Razlog odbijanja** pravi uređaj šalje kao tekst u `<Vrijednost>`, a `<Naziv>` je ime komande: čita ga `greskaUredjaja` u `fiskalni-drajver.js`.
- Desktop do beta.5 (protokol 4.3.0), i stabilna 4.7.0, povrat šalje pogrešno; za povrat treba protokol 4.3.1 ili noviji.

## Struktura foldera

```
stt-hr-electron/
├── main.js               # main process: prozor, meni, auto-update, IPC, server firme + prelaz 4.1.x
├── preload.js            # most prema rendereru: electronAPI, fiskalniDrajver, posOffline, aierpPostavke (samo file://)
│                         #   SANDBOX: require samo 'electron' — podatke s diska daje main (lib/preload-podaci.js, sendSync)
├── povezivanje.html      # ekran „Poveži aplikaciju sa svojom firmom" (v4.2.0) — MORA biti u build.files
├── offline.html          # „Nema veze sa serverom" + promjena adrese
├── odluka-racuna.html    # pitanje „je li račun odštampan?" (lib/odluka-racuna.js) — MORA biti u build.files
├── fiskalni-drajver.js   # Tring TFS (lib/fiskalni/tring.js); adresa iz lib/fiskalni-postavke.js (zadano 127.0.0.1:8085)
├── lib/fiskalni-postavke.js  # adresa/port TFS-a po računaru (userData/fiskalni-uredjaj.json), nikad javna adresa (test/fiskalni-postavke.test.js)
├── lib/fiskalni-veza.js  # zašto se TFS nije javio (poruke po uzroku) i je li uređaj na ovom računaru
├── lib/{stampa-u-toku,pad-ekrana,granice-prozora,prozor,dnevnik,promjena-firme}.js  # rad programa na kasi (čist Node — test/rad-programa.test.js)
├── lib/pos-kes.js        # offline kasa (userData/pos-kes.db)
├── lib/sqlite.js         # baza kase: tanak omotač nad ugrađenim node:sqlite s API-jem better-sqlite3 (aplikacija i testovi)
├── lib/kasa-offline.js   # kasa bez interneta (4.4.0): keš radnje, offline prijava PIN-om, smjena na disku, tijeloSynca
├── lib/kasa-offline-ugovor.json  # ugovor mosta posOffline — BAJT-PO-BAJT kopija serverskog (+ .sha256); mijenja se u OBA repoa
├── lib/server-adresa.js  # normalizacija adrese servera (čist Node — test/server-adresa.test.js)
├── lib/pauza-firme.js    # pauzirana firma: izvori stanja i blokade nove prodaje (čist Node — test/pauza-firme.test.js)
├── lib/azuriranje.js     # ažuriranje SAMO uz potvrdu korisnika + beta kanal (PLT-39, PLT-22; čist Node — test/azuriranje.test.js)
├── lib/dimni-test.js     # `--smoke`: ocjena dimnog testa spakovane aplikacije (test/dimni.test.js)
├── installer.nsh         # NSIS (ASCII!) — od 4.2.0 samo briše stara firewall pravila
├── LICENCE-TRECIH-STRANA.txt  # licence produkcijskih npm paketa → pored exe-a (build.extraFiles); pravi `npm run licence`
├── scripts/izgradi.js    # jedini ulaz za build:win/build:mac (package.json build + opcije potpisa + -c.ključ=vrijednost)
├── scripts/potpis-koda.js     # potpis koda i provjera potpisa ažuriranja — PRIPREMLJENO, ISKLJUČENO (POTPIS_UKLJUCEN)
├── scripts/dimni-test.js # pokreće aplikaciju s --smoke (iz koda ili spakovanu) i provjerava izlaz 0
├── scripts/izdanje.js    # build.yml: tag = v<verzija> (beta samo X.Y.Z-beta.N), spisak obaveznih fajlova, beta*.yml, jedan nacrt, objava
├── scripts/licence-trecih-strana.js  # pravi/provjerava LICENCE-TRECIH-STRANA.txt iz package-lock.json + node_modules
├── scripts/ikone.js      # build/icon.svg → icon_*.png, icon.png, icon.ico (Playwright, ručno; PNG/ICO se commitaju)
└── build/                # ikone za electron-builder (ne ide u app.asar)
```

## Naziv i znak (R73, odluka Eldina 06.11.2026)

- Prikazani naziv proizvoda je **„Vault aiERP"** (naslov prozora i ekrana, dijalozi, notifikacije, prečica, unos u
  „Programs", ime instalacionog fajla, DMG). U `main.js` konstanta `NAZIV_PROIZVODA`. „aiERP" ostaje samo u domeni i e-mailu.
- Znak je **„Dvije trake"** (V od plave `#2563EB` i ljubičaste `#7C3AED` trake, preklop `#3730A3`); stari znak (kocka od
  pločica + orbita) ne smije se vratiti — `test/brend.test.js`.
- **OSTAJU (namjerno):** `name` „stt-hr" (userData), `build.appId` „ba.stt.business" (ključ instalacije/ažuriranja) i
  `build.productName` „aiERP" (instalacioni folder, ime exe-a, mac `.app` i userData na macOS-u) — promjena bi „izgubila"
  profil, zapamćenu firmu i offline kasu na postojećim računarima.

## Tehnologije

- **Electron 45** (45.4.1; Node 24.22, SQLite 3.54) · **electron-builder 26** (NSIS + DMG) · **electron-updater 6.8**
  (GitHub Releases, javni repo). Minimalni OS: Windows 10 (64-bit), macOS 13. Razvoj i testovi: Node 22+.
- Electron od 42 ne skida binarni fajl u `postinstall`: skine ga pri prvom `npm start` / `npm run dimni-test` (ili `npx install-electron --no`).
- **UI nije ovdje** — to je `client-v2` (React + Vite) u server repou; desktop ga učitava sa servera firme.

## Server (drugi repo)

- **Instance firmi:** `https://<sifra>.aierp.ba` (portal i ulaz `https://aierp.ba`; nginx ispred Node-a na DigitalOcean dropletu) — adresa se nikad ne piše u kod desktopa
- **Repo:** https://github.com/KupiLenovo/stt-hr-server (private), lokalno `C:\Users\rober\stt-hr-server`
- Nova ruta ide u taj repo, ne ovdje.

## Build, test i izdanje

```cmd
npm ci
npm start          :: iz koda
npm test           :: svi testovi, uklj. test/kaos.test.js (simulator Tring uređaja sa stanjem, padovi aplikacije/TFS-a, offline sync)
npm run dimni-test [putanja do exe-a]   :: --smoke: prozor, baza kase (node:sqlite) i mostovi; izlaz 0 = u redu
npm run licence    :: poslije promjene zavisnosti — LICENCE-TRECIH-STRANA.txt (commitovati)
node scripts/kaos-sa-serverom.js   :: jednokratno, NE CI: 10 offline računa prema PRAVOM stt-hr-serveru (privremena baza)

:: izdanje = tag → NACRT izdanja; objava tek uz Eldinovo odobrenje (okruženje `izdanje`)
git tag vX.Y.Z && git push origin vX.Y.Z          :: stabilno izdanje
git tag vX.Y.Z-beta.N && git push origin vX.Y.Z-beta.N   :: probno (beta kanal); verzija u package.json mora biti ista
```

Lokalna provjera pakovanja: `node scripts/izgradi.js --win --dir -c.npmRebuild=false -c.directories.output=dist-test`
(od PLT-39 aplikacija ne traži administratora — `requestedExecutionLevel: asInvoker`). Na Linuxu (bez Windowsa):
`node scripts/izgradi.js --linux --dir -c.directories.output=dist-test` pa `npm run dimni-test dist-test/linux-unpacked/stt-hr`
(nema nativnih modula — ništa se ne prepravlja za Electron).

## Izdanje i ažuriranje (PLT-22, PLT-39 — 24.11.2026)

- **build.yml**: tag `v*` → `provjera` (tag = `v<verzija iz package.json>`, `npm test`) → `build-windows` / `build-mac` grade s
  `--publish never` (NE pišu na GitHub), provjere fajl licenci, puste **dimni test** spakovane aplikacije i predaju fajlove kroz Actions
  (`izdanje-windows`, `izdanje-mac`) → `nacrt` (`scripts/izdanje.js --pripremi` + `napraviNacrt`): doda beta.yml / beta-mac.yml, provjeri
  spisak i napravi **JEDAN nacrt** za tag (jedini postojeći nacrt tog taga preuzme; dva nacrta ili objavljeno izdanje → pada) i otpremi sve →
  `objavi` u GitHub okruženju **`izdanje`** (ručno odobrenje): `objaviNacrt` prvo provjeri da je za tag tačno taj nacrt i da ima SVE
  obavezne fajlove, pa ga objavi; beta tag kao pre-release. Nacrt ne vidi nijedna instalirana aplikacija. `test/izdanje.test.js` drži
  da nijedan drugi posao ne objavljuje ni ne piše izdanje.
- **Obavezni fajlovi izdanja** (`obavezniFajlovi`): `Vault-aiERP-Setup-<v>.exe` + `.blockmap`, `Vault-aiERP-<v>-x64.dmg` i `-arm64.dmg`
  + `.blockmap`, `latest.yml`, `latest-mac.yml`, `beta.yml`, `beta-mac.yml` — 10 fajlova, ni više ni manje.
- **Zašto (v4.8.0-beta.2, 25.11.2026):** gradnje su same otpremale (`--publish always` + `EP_DRAFT`); electron-builder je za isti tag
  napravio dva nacrta istovremeno (458504890: exe + latest.yml; 458504892: Mac fajlovi + exe.blockmap), a `objavi` je objavio prvi nacrt s
  tim tagom bez provjere. `created_at` nacrta je datum commita, ne trenutak pravljenja (zato izgleda „prije taga"). Nacrt 458504892 se
  briše ručno (Releases).
- **Okruženje `izdanje` mora postojati PRIJE prvog taga** (Settings → Environments → `izdanje`: Required reviewers = Eldin,
  „Prevent self-review" isključen ako Eldin i taguje, Deployment branches and tags → samo tagovi `v*`). Bez pravila odobrenja
  posao `objavi` bi išao sam.
- **Ažuriranje** (`lib/azuriranje.js`): `autoDownload = false`, `autoInstallOnAppQuit = false`. Nova verzija → „Nova verzija je
  dostupna — preuzmi i instaliraj?" (zadano „Ne sada"); preuzeto → „Instaliraj sada" / „Pri zatvaranju aplikacije" (zadano).
  `install-update` iz web aplikacije ide kroz ista pitanja. Provjera: 3 s poslije pokretanja i svakih 6 h kad je računar miran ≥ 3 min. U main.js nema `quitAndInstall` (test AZU.7).
- **Beta kanal — fajlovi**: electron-updater na beta kanalu (`channel = 'beta'`, `allowPrerelease`) uzme najnovije objavljeno izdanje
  (i pre-release) i za njega PRVO traži `beta.yml` (Windows) / `beta-mac.yml` (Mac), a tek na grešku `latest*.yml`. electron-builder za
  GitHub pravi SAMO `latest*.yml` (`generateUpdatesFilesForAllChannels` za GitHub ne važi — izbačena), pa beta*.yml pravi posao `nacrt`
  kao kopije, u SVAKOM izdanju (i stabilnom). Stabilni kanal čita samo GitHub „latest" (nikad pre-release) i `latest*.yml`
  (`test/azuriranje.test.js` AZU.10–12 kroz pravi GitHubProvider).
- **Mac ažuriranje (otvoreno, nije dio 4.8.0-beta.3):** MacUpdater traži `.zip` (mac target je samo `dmg`) i potpisanu aplikaciju —
  Mac kasa nađe novu verziju, ali je ne može sama instalirati; dmg se instalira ručno.
- **Beta kanal**: postavka računara `kanal_azuriranja: "beta"` u `aierp-server.json` (meni Aplikacija → Probne verzije (beta),
  uz potvrdu; za probu `AIERP_KANAL_AZURIRANJA`). Beta računar vidi i stabilna izdanja; na starije se ne vraća (allowDowngrade false).
- **Bez administratora** (`asInvoker`, ranije `requireAdministrator`). Instalacija za sve korisnike (Program Files) i dalje traži
  UAC — to radi instalater, ne aplikacija. Pažnja: ako je neko do 4.7.0 pokretao aplikaciju podizanjem prava na DRUGI (admin)
  nalog, njen profil (`%APPDATA%\stt-hr` tog naloga, offline red) ostaje kod tog naloga — prije ažuriranja takvog računara
  poslati offline red serveru.
- **Potpis koda — ISKLJUČEN do certifikata**: `scripts/potpis-koda.js` (`POTPIS_UKLJUCEN = false`, `PUBLISHER_NAME = []`); u
  package.json `win.verifyUpdateCodeSignature: false`, bez `publisherName`. Uključenje (koraci u fajlu): ime iz certifikata,
  tajne za potpis, zastavica true → `win.signtoolOptions.publisherName` (electron-builder 26; stari `win.publisherName` odbije)
  + `verifyUpdateCodeSignature` + `forceCodeSigning`. Provjera potpisa važi
  od PRVE verzije izgrađene s uključenim potpisom; prvo izdanje s potpisom pustiti na beta kanal.
- **Licence**: `LICENCE-TRECIH-STRANA.txt` pored exe-a; Electron/Chromium: `LICENSE.electron.txt` i `LICENSES.chromium.html`
  (electron-builder ih sam stavlja).

### Nadogradnja Electrona 28 → 45 — URAĐENO (4.8.0-beta.2, 24.11.2026)

- **Verzije:** Electron 45.4.1, electron-builder 26.18.1, electron-updater 6.8.12; Node 22 u `build.yml` i `test.yml`
  (`electron` ≥ 43 traži Node ≥ 22.12). Podržane su 43, 44 i 45 (24.11.2026).
- **Baza kase — opcija 2(b):** better-sqlite3 je izbačen (za Electron ≥ 43 nema prebuilda) zajedno s `asarUnpack` za njega.
  `lib/pos-kes.js` otvara bazu kroz `lib/sqlite.js` — tanak omotač nad ugrađenim `node:sqlite` (`DatabaseSync`) s API-jem
  better-sqlite3 (`pragma`, `exec`, `prepare().run/get/all`, `transaction` sa SAVEPOINT za ugniježđene, `close`; `timeout` 5 s;
  redovi kao obični objekti; brojevi se vežu kao REAL isto kao ranije). Isti omotač koriste testovi (ranije `test/helpers/sqlite.js`).
  `test/sqlite.test.js` drži isto ponašanje kao better-sqlite3 (očekivanja provjerena i nad pravim better-sqlite3 11.10).
- **Stari `pos-kes.db` ostaje:** isti SQLite fajl i WAL. `test/pos-kes-stara-baza.test.js` otvara baze koje je napravio STARI kod
  (tagovi v4.2.0 i v4.8.0-beta.1) starim better-sqlite3 — `test/podaci/` (+ `napravi-stare-baze.js`), uključujući bazu poslije pada
  s dijelom reda samo u `-wal` fajlu — i drži da je offline red, fiskalni rezultat, oporavak i smjena na mjestu.
- **Breaking changes 29–45 provjereni na našem kodu:** contextBridge izlaže samo funkcije (29) ✓; `protocol.handle` +
  `net.fetch(req, { bypassCustomProtocolHandlers: true })` ✓; preload u sandboxu traži samo `electron` i ne koristi
  `Buffer`/`setImmediate` (45 je uklonio shimove `events`/`timers`/`url` — `test/helpers/preload.js` ih više ne daje, PRE.2b) ✓;
  `window.open` za štampu: glavni prozor je u sandboxu pa dijete dijeli proces (45) ✓; `webRequest.onCompleted` bez filtera (35) ✓.
  electron-builder 26: `publisherName` u `win.signtoolOptions` (`scripts/potpis-koda.js`). Mac: Electron 44 traži macOS 13+;
  od 42 obavijesti na macOS-u traže potpisanu aplikaciju (nepotpisana ih tiho ne prikaže).
- **Provjereno ovdje (Linux):** `npm test` na Node 22 i u Node-u Electrona 45; dimni test iz koda i spakovane Linux aplikacije.
- **NIJE provjereno ovdje — prije stabilnog izdanja:** Windows build i dimni test spakovanog exe-a (build.yml), Tring uređaj, na kasi
  s beta.2: ažuriranje sa beta.1 (offline red iz beta.1 poslan poslije ažuriranja), lokalna kasa bez interneta, pa beta na jednu kasu.

## Stilske konvencije

1. **`installer.nsh` samo ASCII** (NSIS): ć→c, č→c, š→s, ž→z, đ→dj. JS i HTML su UTF-8 — tu ide pravi bosanski.
2. **Bosnian language UI** — sve UI string-ove pisati na bosanskom (ne hrvatskom, ne srpskom).
3. **Adresa servera se NIKAD ne zakucava** u kod — isti exe radi za svaku firmu (vidi „Server firme").
4. **Lokalni ekrani (povezivanje, offline) ne koriste localStorage** — po postojanju „Local Storage" foldera main.js prepoznaje staru 4.1.x instalaciju.
5. **U inline skriptama ne koristiti globalno ime `status`** (i sl. `name`, `top`) — `var status` je `window.status` (string) i element se izgubi. Obje stranice su to imale.
6. **NE dodavati nove npm dependencies** osim ako je apsolutno neophodno. Klijent treba ostati lagan.
7. **Most `window.posOffline` samo iz ugovora** (`lib/kasa-offline-ugovor.json`, kopija serverskog — CI `offline-ogledalo` u server repou poredi desktop main bajt po bajt). Nova metoda/polje: prvo ugovor u OBA repoa (desktop PR se spaja prvi), pa preload; `test/kasa-offline-ugovor.test.js` veže ugovor za preload, `tijeloSynca` i red računa. Uputa: server repo `docs/desktop/offline-ugovor.md`.
8. **Preload je u sandboxu** — u `preload.js` nikad `require` osim `'electron'` (`test/preload.test.js`); fajlove čita main.

## Historija — v2.0.0 (stari UI u app/index.html, prije v4.0.0 cutovera)

- ❌ Uklonjen lokalni server (`fork('server/server.js')` iz main.js)
- ❌ Uklonjeni server-only deps (`better-sqlite3`, `express`, `cors`, `exceljs`, `pdfkit`)
- ❌ Obrisan `server/` folder
- ✅ Dodan auto-migration localhost → cloud IP
- ✅ Renamed UI: "Glavni racunar (STUP)" → "Spoji se na cloud server"
- ✅ DevTools sad samo u dev modu (Ctrl+Shift+I ili `--dev` flag), ne auto-otvara — F12 i F11 su od 28.11.2026 slobodni za ERP (meni ih ne zauzima; test/meni-precice.test.js)
- ✅ Menu "Info o serveru" pokazuje cloud info

## Trenutni TO-DO / pending

- [x] Bug: datum se prikazuje kao "2026 M05 6, Wed" — FIXED: bs-BA locale zamijenjen manualnim formatiranjem (DANI_BS, KRATKI_MJES_BS konstante)
- [x] Session timeout (45 min inactivity → auto-odjava, warning modal na 42 min)
- [x] Mute dugme za notifikacijske zvukove (localStorage perzistencija)
- [x] Auto-close smjene starije od 12h (provjerava se pri svakom loadu)
- [x] Toast notifikacijski sistem (info/success/warning/error, 4s trajanje)
- [x] Offline queue — POST akcije se čuvaju kad je server offline, sync kad se vrati
- [x] Audit log — localStorage-based, stranica za admina sa search + CSV export
- [x] CSV export — Evidencija rada, Polozi pazara, Radnici
- [x] exportCSV() utility — globalna funkcija za sve tablice
- [x] SIGURNOST: Auto-login bypass uklonjen — LoginPage sada uvijek prikazuje PinPad
- [x] SIGURNOST: Ctrl+Shift+D debug panel zaštićen (?debug=1 query param)
- [x] ConfirmModal sistem — zamjena za sve window.confirm() (14 mjesta)
- [x] window.alert() → showAlert() toast (sve greške, validacije, success poruke)
- [x] prompt() u sidebar PIN promjeni → pravi modal sa password inputima
- [x] Error toasti u loadAllData za kritične API pozive
- [x] useMemo za radniciMap + lokacijeMap — O(1) lookup umjesto O(n) radnici.find()
- [ ] electron-updater + GitHub Releases za auto-update
- [ ] GitHub Actions workflow za auto-build .exe na push
- [ ] (Opcionalno) Re-enable PIN auth sistema
- [ ] (Niski prioritet) Cleanup — ukloniti `app/index.html.backup`, `main.js.backup` itd. nakon što potvrdimo da nova verzija radi savršeno

## Workflow za nove izmjene

1. Edituj `app/index.html` (ili `main.js` za Electron-level)
2. `npm start` → testiraj u live app-u (F5 reload)
3. Kad si zadovoljan: `npm run build:win`
4. Test instalera u `dist/`
5. Distribuiraj na lokacije (kasnije, nakon više testiranja)

## Test cloud konekcije

```cmd
curl http://46.101.96.28:3737/health
```

Treba vratiti: `{"status":"ok",...}`

## Ko radi na ovome

- **Eldin Hota** (vlasnik), STT d.o.o. Sarajevo
- Email: maloprodaja@stt.ba
- Komunikacija: bosanski/hrvatski jezik
- Stil: voli copy-paste-ready rješenja, brže od excessive objašnjenja
