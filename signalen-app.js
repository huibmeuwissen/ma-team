// Tabblad "Signalen": wat de buitendienst laat liggen. Zelfde toegang als de rest van de app (teamcode);
// het tabblad staat alleen bij de namen Huib en Renate. De gegevens worden niet in deze browser bewaard.
window.MASignalen = function (h) {
  "use strict";
  var el = h.el, dat = h.dat, eur = h.eur;
  var SOORTEN = [
    ["toezegging", "Toezegging niet nagekomen"], ["offerte", "Offerte niet opgevolgd"], ["contact", "Goede klant zonder contact"],
    ["stil", "Klant valt stil"], ["vraag", "Klantvraag niet opgepakt"], ["groot", "Grote order zonder contact"]
  ];
  var SOORTNAAM = {}; SOORTEN.forEach(function (s) { SOORTNAAM[s[0]] = s[1]; });
  // [sleutel, omschrijving, standaard, laagste waarde]
  var INSTEL = [
    ["toezeggingDagen", "Toezegging: dagen zonder vervolg", 14, 7],
    ["offerteDagen", "Offerte: ouder dan (dagen)", 21, 7],
    ["contactDagen", "Goede klant: dagen zonder contact", 90, 7],
    ["contactOmzet", "Goede klant: omzet 12 maanden boven (€)", 5000, 1000],
    ["stilFactor", "Valt stil: keer het normale ritme", 2, 1.25],
    ["stilDagen", "Valt stil: minimaal aantal dagen", 60, 30],
    ["stilOmzet", "Valt stil: omzet over 2 jaar boven (€)", 1000, 0],
    ["vraagDagen", "Klantvraag: dagen zonder offerte", 14, 7],
    ["grootBedrag", "Grote order: factuur boven (€)", 5000, 2000],
    ["grootDagen", "Grote order: dagen zonder contact", 60, 7]
  ];
  var S = { fase: "start", data: null, info: null, status: {}, instel: {}, soort: "", vt: "", toon: "open", meer: {}, openId: null, concept: {}, fout: "" };
  var db = null, stops = [], testModus = false;
  var VANAF = "2026-01-01";   // oudere signalen niet tonen (instelbaar)
  function vanaf() { return /^\d{4}-\d\d-\d\d$/.test(S.instel.vanaf || "") ? S.instel.vanaf : VANAF; }

  function begin() {
    if (S.fase !== "start") return;
    var m = location.hostname === "localhost" && /[?&]signaaltest=([^&]+)/.exec(location.search);
    if (m) {   // alleen voor testen op deze pc
      testModus = true; S.fase = "laden";
      fetch(decodeURIComponent(m[1])).then(function (r) { return r.json(); }).then(function (d) { S.data = d; S.info = { export: d.vandaag }; S.fase = "ok"; h.render(); });
      return;
    }
    db = h.db();
    if (!db) { S.fase = "nvt"; return; }
    S.fase = "laden"; volg();
  }
  function stopAlles() { stops.forEach(function (f) { f(); }); stops = []; }
  function leesFout() { S.fase = "fout"; S.fout = "De signalen konden niet geladen worden."; h.render(); }
  function volg() {
    var versie = null;
    stops.push(db.doc("signalen/status").onSnapshot(function (s) {
      if (!s.exists) { S.fase = "leeg"; h.render(); return; }
      var info = s.data(); if (info.versie === versie) return;
      var vraag = []; for (var i = 0; i < info.delen; i++) vraag.push(db.doc("signalen/deel-" + i).get());
      Promise.all(vraag).then(function (docs) {
        S.data = JSON.parse(docs.map(function (x) { return (x.data() || {}).d || ""; }).join(""));
        versie = info.versie; S.info = info; S.fase = "ok"; h.render();
      }).catch(leesFout);
    }, leesFout));
    stops.push(db.collection("signaalStatus").onSnapshot(function (s) {
      S.status = {}; s.docs.forEach(function (d) { S.status[d.id] = d.data(); }); h.render();
    }, leesFout));
    stops.push(db.doc("signaalInstellingen/algemeen").onSnapshot(function (s) { S.instel = s.exists ? s.data() : {}; h.render(); }, function () {}));
  }

  function waarde(sleutel) {
    var r = INSTEL.filter(function (x) { return x[0] === sleutel; })[0], v = Number(S.instel[sleutel]);
    return isFinite(v) && S.instel[sleutel] !== undefined ? Math.max(r[3], v) : r[2];
  }
  function dagenSinds(d) { var n = new Date(); return Math.floor((Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()) - Date.parse(d)) / 86400000); }
  function isSignaal(c, k, n) {
    if (c.t === "toezegging") return n >= waarde("toezeggingDagen") && (c.na === null || c.na > waarde("toezeggingDagen"));
    if (c.t === "offerte") return n > waarde("offerteDagen");
    if (c.t === "contact") return k.o12 > waarde("contactOmzet") && n >= waarde("contactDagen");
    if (c.t === "stil") return n > waarde("stilFactor") * c.ritme && n >= waarde("stilDagen") && k.o12 + k.oVorig > waarde("stilOmzet");
    if (c.t === "vraag") return n >= waarde("vraagDagen");
    if (c.t === "groot") return c.bedrag > waarde("grootBedrag") && n >= waarde("grootDagen");
    return false;
  }
  function lijst() {
    var uit = [];
    S.data.kandidaten.forEach(function (c) {
      var k = S.data.klanten[c.k], n = dagenSinds(c.datum);
      if (!k || c.datum < vanaf() || !isSignaal(c, k, n)) return;
      var st = S.status[c.id], stand = st ? st.status : "nieuw", opnieuw = false;
      if (stand === "afgehandeld" && st.stempel !== c.stempel) { stand = "nieuw"; opnieuw = true; }
      var basis = Math.max(k.o12, c.waarde || 0, c.bedrag || 0, c.t === "stil" ? k.oVorig : 0);
      uit.push({ c: c, k: k, n: n, st: st, stand: stand, opnieuw: opnieuw, vt: c.vt || "Geen vertegenwoordiger", belang: basis * n });
    });
    return uit.sort(function (a, b) { return b.belang - a.belang; });
  }

  function bewaar(x, stand) {
    var c = S.concept[x.c.id] || {}, oud = x.st || {};
    var doc = {
      status: stand,
      opmerking: String(c.opmerking !== undefined ? c.opmerking : oud.opmerking || "").slice(0, 2000),
      aangesprokenOp: stand === "nieuw" ? "" : String(c.op !== undefined ? c.op : oud.aangesprokenOp || (stand === "aangesproken" ? vandaag() : "")),
      aangesprokenWie: stand === "nieuw" ? "" : String(c.wie !== undefined ? c.wie : oud.aangesprokenWie || (stand === "aangesproken" ? x.vt : "")).slice(0, 60),
      stempel: x.c.stempel, door: h.ik() || "", bijgewerkt: Date.now()
    };
    if (testModus) { S.status[x.c.id] = doc; delete S.concept[x.c.id]; h.render(); return; }
    db.doc("signaalStatus/" + x.c.id).set(doc).then(function () { delete S.concept[x.c.id]; h.toast("Opgeslagen."); h.render(); })
      .catch(function () { h.toast("Opslaan lukte niet. Probeer het opnieuw."); });
  }
  function vandaag() { return h.iso(Date.now()); }

  // Alle afgehandelde en aangesproken signalen weer op Nieuw; opmerkingen blijven staan.
  function teResetten() { return Object.keys(S.status).filter(function (id) { return S.status[id].status !== "nieuw"; }); }
  function resetAlles() {
    if (!S.resetZeker) { S.resetZeker = true; clearTimeout(S.resetTimer); S.resetTimer = setTimeout(function () { S.resetZeker = false; h.render(); }, 5000); h.render(); return; }
    S.resetZeker = false; clearTimeout(S.resetTimer);
    var ids = teResetten();
    var klaar = ids.map(function (id) {
      var oud = S.status[id];
      var doc = { status: "nieuw", opmerking: oud.opmerking || "", aangesprokenOp: "", aangesprokenWie: "", stempel: oud.stempel || "", door: h.ik() || "", bijgewerkt: Date.now() };
      if (testModus) { S.status[id] = doc; return Promise.resolve(); }
      return db.doc("signaalStatus/" + id).set(doc);
    });
    Promise.all(klaar).then(function () { h.toast(ids.length + (ids.length === 1 ? " signaal staat" : " signalen staan") + " weer op Nieuw."); h.render(); })
      .catch(function () { h.toast("Resetten lukte niet helemaal. Probeer het opnieuw."); });
    h.render();
  }
  function resetKaart() {
    var n = teResetten().length;
    return kaart([el("h2", { text: "Nieuwe ronde" }),
      el("p", { class: "muted small", text: n ? n + " signalen staan op Aangesproken of Afgehandeld. Resetten zet ze voor jullie allebei weer op Nieuw; opmerkingen blijven bewaard." : "Er is niets om te resetten: alle signalen staan op Nieuw." }),
      el("div", { class: "bar" }, [el("button", { type: "button", class: "btn sm danger" + (S.resetZeker ? " sure" : ""), disabled: !n, text: S.resetZeker ? "Zeker? Alles resetten" : "Alles resetten", onclick: resetAlles })])]);
  }

  /* ---------- schermen ---------- */
  function kaart(kinderen, klasse) { return el("div", { class: "card " + (klasse || "") }, kinderen); }
  function melding(main, titel, tekst) { main.appendChild(kaart([el("h1", { text: titel }), el("p", { text: tekst })], "login")); }
  function samenvatting(open) {
    var per = {}, tot = {};
    open.forEach(function (x) { var r = per[x.vt] = per[x.vt] || { totaal: 0 }; r[x.c.t] = (r[x.c.t] || 0) + 1; r.totaal++; tot[x.c.t] = (tot[x.c.t] || 0) + 1; });
    var namen = Object.keys(per).sort(function (a, b) { return per[b].totaal - per[a].totaal; });
    var KORT = { toezegging: "Toezegging", offerte: "Offerte", contact: "Geen contact", stil: "Valt stil", vraag: "Klantvraag", groot: "Grote order" };
    function cel(n, vt, soort) {
      return el("td", { class: "num" }, [n ? el("button", { type: "button", class: "klantlink", text: String(n), onclick: function () { S.vt = vt; S.soort = soort; S.toon = "open"; h.render(); } }) : "–"]);
    }
    var kop = el("tr", {}, [el("th", { text: "Vertegenwoordiger" })].concat(SOORTEN.map(function (s) { return el("th", { class: "num", text: KORT[s[0]] }); }), [el("th", { class: "num", text: "Totaal" })]));
    var rijen = namen.map(function (v) { return el("tr", {}, [el("td", { text: v })].concat(SOORTEN.map(function (s) { return cel(per[v][s[0]], v, s[0]); }), [cel(per[v].totaal, v, "")])); });
    rijen.push(el("tr", {}, [el("td", {}, [el("b", { text: "Alles" })])].concat(SOORTEN.map(function (s) { return cel(tot[s[0]], "", s[0]); }), [cel(open.length, "", "")])));
    return kaart([el("h2", { text: "Open signalen" }), el("div", { class: "tw" }, [el("table", {}, [el("thead", {}, [kop]), el("tbody", {}, rijen)])])]);
  }

  function omschrijving(x) {
    var c = x.c;
    if (c.t === "toezegging" || c.t === "vraag") return [el("p", { class: "tekst", text: "“" + c.tekst + "” — " + c.wie })];
    if (c.t === "offerte") return [el("p", {}, ["Offerte ", el("b", { text: c.offerte }), " van " + eur(c.waarde) + (c.door ? " · gemaakt door " + c.door : "")]),
      el("p", { class: "tekst small", text: c.artikelen.join("\n") + (c.meer ? "\n+ " + c.meer + " artikelen" : "") })];
    if (c.t === "contact") return [el("p", { text: c.nooit ? "Nog nooit een contactregistratie." : "Al " + x.n + " dagen geen contactregistratie." })];
    if (c.t === "stil") return [el("p", { text: "Bestelt normaal om de " + c.ritme + " dagen, laatste factuur " + x.n + " dagen geleden." })];
    return [el("p", {}, ["Factuur ", el("b", { text: c.factuur }), " van " + eur(c.bedrag) + ", daarna geen contactregistratie."])];
  }
  function regel(x) {
    var c = x.c, k = x.k, id = c.id, open = S.openId === id, con = S.concept[id] || {}, st = x.st || {};
    var pil = x.stand === "aangesproken" ? el("span", { class: "pill plan", text: "Aangesproken " + (st.aangesprokenOp ? dat(st.aangesprokenOp) : "") })
      : x.stand === "afgehandeld" ? el("span", { class: "pill klaar", text: "Afgehandeld" })
      : el("span", { class: "pill due", text: x.opnieuw ? "Opnieuw" : "Nieuw" });
    var body = [
      el("div", { class: "bar" }, [pil, el("span", { class: "pill grey", text: SOORTNAAM[c.t] })]),
      el("div", {}, [el("b", { text: k.naam }), el("span", { class: "muted", text: " · " + (k.plaats || "") + " · " + (k.deb ? "debiteur " : "relatie ") + c.k })]),
      el("div", { class: "meta", text: "Sinds " + dat(c.datum) + " · ligt " + x.n + " dagen · omzet 12 mnd " + eur(k.o12) + " · jaar ervoor " + eur(k.oVorig) })
    ].concat(omschrijving(x));
    if (k.lc) body.push(el("p", { class: "meta tekst", text: "Laatste contact " + dat(k.lc[0]) + " (" + [k.lc[1], k.lc[2]].filter(Boolean).join(", ") + "): " + k.lc[3] }));
    else body.push(el("p", { class: "meta", text: "Laatste contact: geen" }));
    if (st.opmerking && !open) body.push(el("p", { class: "why tekst", text: st.opmerking + (st.door ? " — " + st.door : "") }));
    if (st.aangesprokenWie && !open) body.push(el("p", { class: "meta", text: "Aangesproken: " + st.aangesprokenWie }));
    if (open) {
      function concept(veld, w) { (S.concept[id] = S.concept[id] || {})[veld] = w; }
      var op = el("input", { type: "date", id: "sg-op-" + id, value: con.op !== undefined ? con.op : st.aangesprokenOp || vandaag(), onchange: function () { concept("op", this.value); } });
      var wie = el("input", { type: "text", id: "sg-wie-" + id, maxlength: 60, value: con.wie !== undefined ? con.wie : st.aangesprokenWie || x.vt, oninput: function () { concept("wie", this.value); } });
      var opm = el("textarea", { id: "sg-opm-" + id, maxlength: 2000, oninput: function () { concept("opmerking", this.value); } });
      opm.value = con.opmerking !== undefined ? con.opmerking : st.opmerking || "";
      function zet(stand) {
        if (stand === "aangesproken") { concept("op", op.value); concept("wie", wie.value); }
        concept("opmerking", opm.value); S.openId = null; bewaar(x, stand);
      }
      body.push(el("div", { class: "taakbox" }, [
        el("div", { class: "formgrid" }, [
          el("div", { class: "field" }, [el("label", { for: "sg-op-" + id, text: "Aangesproken op" }), op]),
          el("div", { class: "field" }, [el("label", { for: "sg-wie-" + id, text: "Wie aangesproken" }), wie]),
          el("div", { class: "field wide" }, [el("label", { for: "sg-opm-" + id, text: "Opmerking" }), opm])
        ]),
        el("div", { class: "bar" }, [
          el("button", { type: "button", class: "btn pri sm", text: "Aangesproken", onclick: function () { zet("aangesproken"); } }),
          el("button", { type: "button", class: "btn sm", text: "Afgehandeld", onclick: function () { zet("afgehandeld"); } }),
          el("button", { type: "button", class: "btn sm", text: "Terug naar Nieuw", onclick: function () { zet("nieuw"); } }),
          el("button", { type: "button", class: "btn sm", text: "Sluiten", onclick: function () { S.openId = null; delete S.concept[id]; h.render(); } })
        ])
      ]));
    }
    return el("li", {}, [el("div", { class: "body" }, body), open ? null : el("div", { class: "acts" }, [el("button", { type: "button", class: "btn sm", text: "Status / opmerking", onclick: function () { S.openId = id; h.render(); } })])]);
  }

  function keuze(id, label, opties, gekozen, bij) {
    var s = el("select", { id: id, onchange: function () { bij(this.value); h.render(); } }, opties.map(function (o) { return el("option", { value: o[0], text: o[1] }); }));
    s.value = gekozen;
    return el("div", { class: "field" }, [el("label", { for: id, text: label }), s]);
  }
  function instellingen() {
    var velden = INSTEL.map(function (r) {
      var inp = el("input", { type: "text", inputmode: "decimal", id: "sg-i-" + r[0], value: String(waarde(r[0])).replace(".", ",") });
      return el("div", { class: "field" }, [el("label", { for: "sg-i-" + r[0], text: r[1] }), inp]);
    });
    var van = el("input", { type: "date", id: "sg-i-vanaf", value: vanaf() });
    velden.unshift(el("div", { class: "field" }, [el("label", { for: "sg-i-vanaf", text: "Alleen signalen vanaf" }), van]));
    var d = el("details", { id: "sg-instel", ontoggle: function () { S.instelOpen = this.open; } }, [
      el("summary", { text: "Termijnen instellen" }),
      el("div", { class: "formgrid" }, velden),
      el("div", { class: "bar" }, [el("button", { type: "button", class: "btn pri sm", text: "Termijnen opslaan", onclick: function () {
        var doc = { vanaf: van.value || VANAF };
        INSTEL.forEach(function (r) { var v = Number(document.getElementById("sg-i-" + r[0]).value.replace(",", ".")); doc[r[0]] = isFinite(v) ? Math.max(r[3], v) : r[2]; });
        S.instelOpen = false;
        if (testModus) { S.instel = doc; h.render(); return; }
        db.doc("signaalInstellingen/algemeen").set(doc).then(function () { h.toast("Termijnen opgeslagen."); }).catch(function () { h.toast("Opslaan lukte niet."); });
      } })])
    ]);
    d.open = !!S.instelOpen;
    return kaart([d]);
  }

  function view(main) {
    begin();
    if (S.fase === "nvt") return melding(main, "Signalen", "Dit onderdeel werkt alleen in de online app.");
    if (S.fase === "fout") return melding(main, "Signalen", S.fout);
    if (S.fase === "leeg") return melding(main, "Signalen", "Er zijn nog geen signalen berekend. Dat gebeurt na de eerstvolgende KING-export.");
    if (S.fase !== "ok") { main.appendChild(el("p", { class: "muted", text: "Signalen laden…" })); return; }

    var alle = lijst(), open = alle.filter(function (x) { return x.stand !== "afgehandeld"; });
    main.appendChild(el("div", { class: "head" }, [
      el("h1", { text: "Signalen" }),
      el("p", { class: "muted", text: "Signalen vanaf " + dat(vanaf()) + ". KING-export van " + String(S.info.export || "").replace("T", " ").slice(0, 16) + ". Herkenning in notities is op woorden: controleer de tekst voordat je iemand aanspreekt." })
    ]));
    main.appendChild(samenvatting(open));
    var vts = []; alle.forEach(function (x) { if (vts.indexOf(x.vt) < 0) vts.push(x.vt); }); vts.sort();
    main.appendChild(kaart([el("div", { class: "formgrid" }, [
      keuze("sg-soort", "Soort signaal", [["", "Alle soorten"]].concat(SOORTEN), S.soort, function (v) { S.soort = v; }),
      keuze("sg-vt", "Vertegenwoordiger", [["", "Alle vertegenwoordigers"]].concat(vts.map(function (v) { return [v, v]; })), S.vt, function (v) { S.vt = v; }),
      keuze("sg-toon", "Status", [["open", "Open (nieuw en aangesproken)"], ["nieuw", "Nieuw"], ["aangesproken", "Aangesproken"], ["afgehandeld", "Afgehandeld"]], S.toon, function (v) { S.toon = v; })
    ])]));
    var zicht = alle.filter(function (x) {
      return (!S.soort || x.c.t === S.soort) && (!S.vt || x.vt === S.vt) && (S.toon === "open" ? x.stand !== "afgehandeld" : x.stand === S.toon);
    });
    var groepen = {}; zicht.forEach(function (x) { (groepen[x.vt] = groepen[x.vt] || []).push(x); });
    var namen = Object.keys(groepen).sort(function (a, b) {
      if ((a === "Geen vertegenwoordiger") !== (b === "Geen vertegenwoordiger")) return a === "Geen vertegenwoordiger" ? 1 : -1;
      return groepen[b].length - groepen[a].length;
    });
    if (!namen.length) main.appendChild(kaart([el("p", { class: "empty", text: "Geen signalen met deze filters." })]));
    namen.forEach(function (v) {
      var g = groepen[v], max = S.meer[v] || 10;
      var k = [el("div", { class: "cardhead" }, [el("h2", { text: v }), el("span", { class: "pill grey", text: g.length + " signalen" })]),
        el("ul", { class: "list" }, g.slice(0, max).map(regel))];
      if (g.length > max) k.push(el("div", { class: "bar" }, [el("button", { type: "button", class: "btn sm", text: "Meer tonen (" + (g.length - max) + " over)", onclick: function () { S.meer[v] = max + 25; h.render(); } })]));
      main.appendChild(kaart(k));
    });
    main.appendChild(resetKaart());
    main.appendChild(instellingen());
  }

  return { view: view, stop: stopAlles };
};
