// Signalenlijst buitendienst: berekent uit de KING-export wat er is blijven liggen.
// De uitkomst bevat omzet, offertewaarden en notities en is alleen leesbaar voor accounts in signaalToegang
// (zie firestore.rules). Kostprijzen en marges worden niet gelezen.
//
// Hier worden alleen KANDIDATEN gemaakt (ruim). De instelbare termijnen past de app zelf toe.

// Leest CSV (puntkomma, aanhalingstekens) regel voor regel en geeft per rij alleen de gevraagde kolommen.
// Zo past ook factuurregels.csv (tientallen MB) in het geheugen.
function leesCsv(tekst, kolommen, opRij) {
  if (!tekst) return;
  let i = tekst.charCodeAt(0) === 0xfeff ? 1 : 0;
  const n = tekst.length;
  let kop = null, index = null, rij = [], veld;
  while (i < n) {
    if (tekst[i] === '"') {
      let eind = i + 1, stukken = "";
      for (;;) {
        const q = tekst.indexOf('"', eind);
        if (q < 0) { stukken += tekst.slice(eind); eind = n; break; }
        stukken += tekst.slice(eind, q);
        if (tekst[q + 1] === '"') { stukken += '"'; eind = q + 2; continue; }
        eind = q + 1; break;
      }
      veld = stukken; i = eind;
    } else {
      let j = i;
      while (j < n && tekst[j] !== ";" && tekst[j] !== "\n") j++;
      veld = tekst.slice(i, j).replace(/\r$/, ""); i = j;
    }
    rij.push(veld);
    while (tekst[i] === "\r") i++;
    if (tekst[i] === ";") { i++; if (i >= n) rij.push(""); else continue; }
    if (tekst[i] === "\n" || i >= n) {
      i++;
      if (!kop) { kop = rij; index = kolommen.map(k => kop.indexOf(k)); const mist = kolommen.filter((k, x) => index[x] < 0); if (mist.length) throw new Error("Kolom ontbreekt in export: " + mist.join(", ")); }
      else if (rij.length > 1) opRij(index.map(x => (rij[x] || "").trim()));
      rij = [];
    }
  }
}

const dag = s => { let d = String(s || "").slice(0, 10); if (d.length < 10) return ""; if (d > "2100") d = "2" + d.slice(1); return d; };   // typefout in KING (9026 -> 2026)
const getal = s => { const v = Number(String(s || "").replace(",", ".")); return isNaN(v) ? 0 : v; };
const rond = v => Math.round(v * 100) / 100;
const MS = 86400000;
const plusDagen = (d, n) => new Date(Date.parse(d) + n * MS).toISOString().slice(0, 10);
const verschil = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / MS);
const kort = (s, n) => { const t = String(s || "").replace(/ \/ /g, "\n").trim(); return t.length > n ? t.slice(0, n) + "…" : t; };
const hoofdletter = s => (s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : "");
const naamWie = s => { const x = hoofdletter(s); return x === "Dirkjan" ? "Dirk-Jan" : x; };

const UITGESLOTEN = new Set(["12002716", "12000000"]);
const UITNAAM = /tuinartikelen\.nu|diverse debiteuren|^zz\b/i;

const TOEZEGGING = /offerte\s+(?:\S+\s+){0,2}?(?:maken|sturen|toesturen|opsturen|mailen)|(?:maak|stuur|mail)\w*\s+(?:\S+\s+){0,3}?offerte|offerte\s+(?:volgt|maken)|\bmonsters?\b|\bna\s?bellen\b|\bterug\s?komen\b|\bkom(?:t|en)?\s+(?:\S+\s+){0,3}?terug\s+op\b|\btoe\s?(?:te\s)?sturen\b|\binfo(?:rmatie)?\s+(?:\S+\s+){0,2}?(?:op|toe)?sturen\b|\bstuur\w*\s+(?:\S+\s+){0,2}?info/i;
const KLANTVRAAG = /\bop\s?zoek[\s.]+naar\b|\bwil(?:len|t)?\s+graag\b|\bvra(?:gen|agt)\s+naar\b|\banders\s+(?:\S+\s+){0,4}?elders\b|\belders\s+(?:\S+\s+){0,2}?(?:ingekocht|inkopen|besteld|bestellen)\b/i;

const OPTIES = {
  terugkijkMaanden: 18,     // oudere notities en offertes tellen niet meer mee
  terugkijkVraagMaanden: 24, // klantvragen blijven langer staan
  minDagen: 7,              // jonger dan dit is nooit een signaal
  minOmzetContact: 1000,    // ondergrens voor kandidaten "geen contact" en "valt stil"
  minGroteFactuur: 2000
};

// b: teksten van de CSV-bestanden; vandaag: "jjjj-mm-dd"
function bouwSignalen(b, vandaag, opties = {}) {
  const o = Object.assign({}, OPTIES, opties);
  const vanaf = plusDagen(vandaag, -Math.round(o.terugkijkMaanden * 30.44));
  const vanafVraag = plusDagen(vandaag, -Math.round(o.terugkijkVraagMaanden * 30.44));
  const jaarTerug = plusDagen(vandaag, -365), tweeJaarTerug = plusDagen(vandaag, -730), drieJaarTerug = plusDagen(vandaag, -1095);

  const vtg = {};
  leesCsv(b.vertegenwoordigers, ["VtgCode", "RelVoornaam", "RelVolledigeNaam"], ([code, voor, vol]) => {
    const naam = voor || vol.replace(/\s+/g, " ");
    vtg[code] = naam === "Dirkjan" ? "Dirk-Jan" : naam;
  });

  // klanten; relatie- en debiteurkaart met dezelfde naam en postcode delen hun contacthistorie
  const opNr = new Map(), opGid = new Map(), opSleutel = new Map();
  leesCsv(b.klanten, ["NawFilGid", "NawFilNummer", "NawSoort", "NawVertegenwCode", "AdrNaam1", "AdrPlaats", "AdrPostcode"], ([gid, nr, soort, vc, naam, plaats, pc]) => {
    if (soort !== "0" && soort !== "3") return;
    const k = { nr, deb: soort === "0", naam, plaats, vt: vtg[vc] || "", contacten: [], offertes: [], orderdagen: [], facturen: [], uit: UITGESLOTEN.has(nr) || UITNAAM.test(naam) };
    opNr.set(nr, k); opGid.set(gid, k);
    const sleutel = (naam + "|" + pc).toLowerCase().replace(/\b(b\.?v\.?|v\.?o\.?f\.?)\b/g, "").replace(/[^a-z0-9|]/g, "");
    if (pc) (opSleutel.get(sleutel) || opSleutel.set(sleutel, []).get(sleutel)).push(k);
  });

  leesCsv(b.contacten, ["GnotGid", "GnotNawFilGid", "GnotInvoerDatum", "GnotGebruiker", "CosOms", "GnotNotitie"], ([id, gid, datum, wie, soort, tekst]) => {
    const k = opGid.get(gid), d = dag(datum);
    if (k && d && d <= vandaag) k.contacten.push({ id: Number(id), d, wie: naamWie(wie), soort, tekst });
  });
  for (const groep of opSleutel.values()) {
    if (groep.length < 2) continue;
    const samen = groep.flatMap(k => k.contacten);
    groep.forEach(k => { k.contacten = samen.slice(); });
  }
  for (const k of opNr.values()) k.contacten.sort((a, c) => (a.d < c.d ? -1 : a.d > c.d ? 1 : a.id - c.id));

  // facturen (zonder pakbonnen)
  const echt = nr => Number(nr) > 0 && Number(nr) < 170000;
  leesCsv(b.facturen, ["fkFactuurNummer", "fkFactuurDatum", "fkDebNummer", "fkFactTotaalExBtw"], ([nr, datum, deb, totaal]) => {
    const k = opNr.get(deb), d = dag(datum);
    if (k && d && echt(nr) && d >= drieJaarTerug && d <= vandaag) k.facturen.push({ nr, d, bedrag: getal(totaal) });
  });
  for (const k of opNr.values()) {
    k.facturen.sort((a, c) => (a.d < c.d ? -1 : a.d > c.d ? 1 : 0));
    k.o12 = rond(k.facturen.filter(f => f.d > jaarTerug).reduce((s, f) => s + f.bedrag, 0));
    k.oVorig = rond(k.facturen.filter(f => f.d > tweeJaarTerug && f.d <= jaarTerug).reduce((s, f) => s + f.bedrag, 0));
  }

  // open orders en backorders
  const orderKlant = new Map(), geleverd = new Map();   // geleverd: klant -> artikel -> laatste datum in order of factuur
  const noteerArtikel = (nr, art, d) => { if (!art || !d) return; let m = geleverd.get(nr); if (!m) geleverd.set(nr, m = new Map()); if (!(m.get(art) >= d)) m.set(art, d); };
  leesCsv(b.orders, ["OrkNummer", "OrkDatum", "DebiteurNummer"], ([nr, datum, deb]) => {
    const k = opNr.get(deb), d = dag(datum);
    if (k && d) { orderKlant.set(nr, { deb, d }); k.orderdagen.push(d); }
  });
  leesCsv(b.orderregels, ["OrkNummer", "ArtCode"], ([nr, art]) => { const x = orderKlant.get(nr); if (x) noteerArtikel(x.deb, art, "9999-12-31"); });

  // offertes: per nummer alleen de hoogste versie
  const omgezet = new Set();
  leesCsv(b.offerte_orders, ["OokOfferteNummer"], ([nr]) => omgezet.add(nr.split(".")[0]));
  const offertes = new Map();
  leesCsv(b.offertes, ["OfkOffertenummer", "OfkVersienummer", "OfkAanmaakdatum", "DebiteurNummer", "RelatieNummer", "OffVtgCode", "OffAangemaaktDoor"], ([nr, versie, datum, deb, rel, vc, door]) => {
    const basis = nr.split(".")[0], d = dag(datum), vorige = offertes.get(basis);
    if (!d || (vorige && vorige.versie >= Number(versie))) return;
    offertes.set(basis, { nr, basis, versie: Number(versie), d, klant: deb || rel, vt: vtg[vc] || "", door: naamWie(door), artikelen: new Map(), los: 0 });
  });
  const perOffertenr = new Map([...offertes.values()].map(x => [x.nr, x]));
  leesCsv(b.offerteregels, ["OfkOffertenummer", "ArtCode", "ArtOms", "OfrAfdruk_Regeltotaal"], ([nr, art, oms, totaal]) => {
    const x = perOffertenr.get(nr); if (!x) return;
    const w = getal(totaal);
    if (!art) { x.los += w; return; }
    const v = x.artikelen.get(art);
    if (!v || w > v.w) x.artikelen.set(art, { w, oms });   // staffels: alleen de hoogste regel per artikel
  });

  // gefactureerde artikelen: alleen voor klanten met een offerte
  const metOfferte = new Set([...offertes.values()].map(x => x.klant));
  const gefactureerdeOfferte = new Set();
  leesCsv(b.factuurregels, ["fkFactuurNummer", "fkFactuurDatum", "fkDebNummer", "frArtCode", "frefOrderDatum", "FrefOffertenummer"], ([nr, datum, deb, art, orderdatum, offnr]) => {
    if (!echt(nr)) return;
    const d = dag(datum); if (d < vanaf) return;
    const k = opNr.get(deb); if (!k) return;
    const od = dag(orderdatum); if (od) k.orderdagen.push(od);
    if (offnr && offnr !== "0") gefactureerdeOfferte.add(offnr.split(".")[0]);
    if (metOfferte.has(deb)) noteerArtikel(deb, art, od || d);
  });
  for (const x of offertes.values()) { const k = opNr.get(x.klant); if (k) k.offertes.push(x); }

  const kandidaten = [], gebruikt = new Map();
  const laatsteContact = k => k.contacten[k.contacten.length - 1];
  const stempel = (k, metFactuur) => {
    const c = k.contacten.reduce((m, x) => Math.max(m, x.id), 0);
    const f = k.offertes.reduce((m, x) => (x.nr > m ? x.nr : m), "");
    return c + "|" + f + (metFactuur && k.facturen.length ? "|" + k.facturen[k.facturen.length - 1].nr : "");
  };
  const voeg = (type, k, sleutel, datum, extra) => {
    const dagen = verschil(datum, vandaag);
    if (dagen < o.minDagen) return;
    kandidaten.push(Object.assign({ id: type + "_" + k.nr + (sleutel ? "_" + sleutel : ""), t: type, k: k.nr, datum, vt: k.vt, stempel: stempel(k, type === "contact" || type === "stil") }, extra));
    gebruikt.set(k.nr, k);
  };
  // Na hoeveel dagen volgde er een offerte of order? null = nooit.
  const eersteActie = (k, vanDatum) => {
    const dagen = k.offertes.map(x => x.d).concat(k.orderdagen).filter(d => d >= vanDatum);
    return dagen.length ? verschil(vanDatum, dagen.reduce((a, c) => (c < a ? c : a))) : null;
  };
  for (const k of opNr.values()) {
    if (k.uit) continue;
    // 1 en 5: laatste notitie met toezegging / klantvraag waar niets meer op volgde
    [["toezegging", TOEZEGGING], ["vraag", KLANTVRAAG]].forEach(([type, patroon]) => {
      for (let i = k.contacten.length - 1; i >= 0; i--) {
        const c = k.contacten[i];
        if (c.d < (type === "vraag" ? vanafVraag : vanaf)) break;
        if (!patroon.test(c.tekst)) continue;
        // Toezegging: een latere contactregistratie telt als opgevolgd; een offerte of order alleen als die
        // snel kwam (de app vergelijkt "na" met de ingestelde termijn). Een bestelling maanden later bewijst niets.
        // Klantvraag: pas opgepakt als er daarna een offerte is gemaakt; alleen langskomen telt niet.
        if (type === "vraag") {
          if (!k.offertes.some(x => x.d >= c.d)) voeg(type, k, c.id, c.d, { tekst: kort(c.tekst, 600), wie: c.wie });
        } else if (!k.contacten.some(x => x.d > c.d)) {
          const na = eersteActie(k, c.d);
          if (na === null || na > o.minDagen) voeg(type, k, c.id, c.d, { tekst: kort(c.tekst, 600), wie: c.wie, na });
        }
        break;
      }
    });
    const lc = laatsteContact(k);
    // 3: goede klant zonder contact
    if (k.deb && k.o12 > o.minOmzetContact) {
      const datum = lc ? lc.d : (k.facturen.find(f => f.d > jaarTerug) || {}).d;
      if (datum) voeg("contact", k, "", datum, { nooit: !lc });
    }
    // 4: klant valt stil
    if (k.deb) {
      const dagen = [...new Set(k.facturen.filter(f => f.bedrag > 0).map(f => f.d))];
      const totaal = k.facturen.reduce((s, f) => s + f.bedrag, 0);
      if (dagen.length >= 4 && totaal > o.minOmzetContact) {
        const gaten = dagen.slice(1).map((d, i) => verschil(dagen[i], d)).sort((a, c) => a - c);
        const m = gaten.length % 2 ? gaten[(gaten.length - 1) / 2] : (gaten[gaten.length / 2 - 1] + gaten[gaten.length / 2]) / 2;
        const laatste = dagen[dagen.length - 1], stil = verschil(laatste, vandaag);
        if (stil > m * 1.25 && stil >= 30 && laatste >= vanaf) voeg("stil", k, "", laatste, { ritme: Math.round(m), keer: dagen.length });
      }
    }
    // 6: grote factuur zonder contact erna
    if (k.deb) {
      for (let i = k.facturen.length - 1; i >= 0; i--) {
        const f = k.facturen[i];
        if (f.d < jaarTerug) break;
        if (f.bedrag < o.minGroteFactuur) continue;
        if (!k.contacten.some(x => x.d > f.d)) voeg("groot", k, f.nr, f.d, { factuur: f.nr, bedrag: rond(f.bedrag) });
        break;
      }
    }
  }
  // 2: offerte niet opgevolgd
  for (const x of offertes.values()) {
    const k = opNr.get(x.klant);
    if (!k || k.uit || x.d < vanaf || omgezet.has(x.basis) || gefactureerdeOfferte.has(x.basis)) continue;
    if (k.contacten.some(c => c.d > x.d)) continue;
    const m = geleverd.get(k.nr);
    if (m && [...x.artikelen.keys()].some(a => m.get(a) >= x.d)) continue;
    const regels = [...x.artikelen.values()].sort((a, c) => c.w - a.w);
    const waarde = rond(x.los + regels.reduce((s, r) => s + r.w, 0));
    voeg("offerte", k, x.basis, x.d, { offerte: x.nr, waarde, artikelen: regels.slice(0, 4).map(r => r.oms), meer: Math.max(0, regels.length - 4), door: x.door, vt: x.vt || k.vt });
  }

  const klanten = {};
  for (const [nr, k] of gebruikt) {
    const lc = laatsteContact(k);
    klanten[nr] = { naam: k.naam, plaats: k.plaats, vt: k.vt, deb: k.deb, o12: k.o12 || 0, oVorig: k.oVorig || 0, lc: lc ? [lc.d, lc.soort, lc.wie, kort(lc.tekst, 400)] : null };
  }
  return { vandaag, klanten, kandidaten };
}

module.exports = { bouwSignalen, leesCsv, OPTIES, TOEZEGGING, KLANTVRAAG };
