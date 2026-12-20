"use strict";
/* Astwerk – Werkverzeichnis. Alle Daten liegen auf dem Gerät (IndexedDB "astwerk").
   werke: {id,nr,titel,ort,hoehe,preis,notiz,fotos:[id],verkauf:{an,preis,datum}|null,ausstellungen:[{id,wo,von,bis}],createdAt,updatedAt,deleted}
   orte:  {id,name,createdAt,updatedAt,deleted}
   fotos: {id,voll:Blob,klein:Blob}
   Gelöschtes bleibt als leere Markierung erhalten, damit der Abgleich es auf anderen Geräten auch entfernt. */

/* ============ Helfer ============ */
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("");
const jetzt = () => new Date().toISOString();
const heute = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const datum = (s) => { if (!/^\d{4}-\d\d-\d\d$/.test(s || "")) return ""; const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d).toLocaleDateString("de-DE", { day: "numeric", month: "long", year: "numeric" }); };
const geld = (n) => n == null ? "" : n.toLocaleString("de-DE", { style: "currency", currency: "EUR", minimumFractionDigits: Number.isInteger(n) ? 0 : 2 });
const zahlText = (n) => n == null ? "" : String(n).replace(".", ",");
/** "1.200,50 €" → 1200.5 · leer → null · Unsinn → NaN */
function zahl(s) {
  s = String(s ?? "").replace(/€|eur|cm|\s/gi, "");
  if (!s) return null;
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
  return /^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
}
const I = {
  zurueck: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
  stift: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l1-5L16 4l4 4L9 19z"/></svg>',
  regler: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/></svg>',
  x: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19"/></svg>',
  kamera: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8h4l2-3h6l2 3h4v11H3z"/><circle cx="12" cy="13" r="3.6"/></svg>'
};
let toastT;
function toast(t) { const e = $("#toast"); e.textContent = t; e.classList.add("an"); clearTimeout(toastT); toastT = setTimeout(() => e.classList.remove("an"), Math.max(3200, t.length * 60)); }

/** Kleiner Dialog. Mit eingabe: liefert den Text oder null, sonst true/false. */
function frage({ titel, text = "", ja = "OK", nein = "Abbrechen", eingabe = null }) {
  const d = $("#frage");
  d.innerHTML = `<form method="dialog"><h2 id="frageT">${esc(titel)}</h2>${text ? `<p>${esc(text)}</p>` : ""}
    ${eingabe !== null ? `<input class="ein" name="e" aria-labelledby="frageT" value="${esc(eingabe)}" autocomplete="off" maxlength="80">` : ""}
    <div class="knoepfe"><button class="knopf" type="button" data-nein>${esc(nein)}</button><button class="knopf haupt" value="ja">${esc(ja)}</button></div></form>`;
  d.setAttribute("aria-labelledby", "frageT");
  d.returnValue = "";
  return new Promise((ok) => {
    $("[data-nein]", d).onclick = () => d.close("");
    d.onclose = () => ok(eingabe !== null ? (d.returnValue === "ja" ? $("[name=e]", d).value.trim() || null : null) : d.returnValue === "ja");
    d.showModal();
  });
}

/* ============ Speicher ============ */
let DB;
const dbOeffnen = () => new Promise((ok, no) => {
  const r = indexedDB.open("astwerk", 1);
  r.onupgradeneeded = () => { const d = r.result; for (const s of ["werke", "orte", "fotos"]) d.createObjectStore(s, { keyPath: "id" }); d.createObjectStore("meta"); };
  r.onsuccess = () => { r.result.onversionchange = () => r.result.close(); ok(r.result); };
  r.onerror = () => no(r.error);
});
const dbLesen = (st, f) => new Promise((ok, no) => { const r = f(DB.transaction(st).objectStore(st)); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
/** Schreibt erst fertig, wenn die Transaktion wirklich abgeschlossen ist. */
const dbSchreiben = (stores, f) => new Promise((ok, no) => { const t = DB.transaction(stores, "readwrite"); f(t); t.oncomplete = () => ok(); t.onerror = t.onabort = () => no(t.error || new Error("Speichern fehlgeschlagen")); });
const dbGet = (st, k) => dbLesen(st, (o) => o.get(k));
const metaSetzen = (k, v) => dbSchreiben(["meta"], (t) => v === null ? t.objectStore("meta").delete(k) : t.objectStore("meta").put(v, k));

const S = { werke: new Map(), orte: new Map(), filter: "alle", ort: null, suche: "", entwurf: null, tiefe: 0, backup: null };
const lebende = (m) => [...m.values()].filter((x) => !x.deleted);
const werke = () => lebende(S.werke).sort((a, b) => b.nr.localeCompare(a.nr, "de", { numeric: true }) || b.createdAt.localeCompare(a.createdAt));
const orte = () => lebende(S.orte).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
const ortName = (id) => { const o = S.orte.get(id); return o && !o.deleted ? o.name : ""; };

/** Immer später als der bisherige Stand, auch wenn die Uhren der Geräte auseinandergehen. */
const stempel = (alt) => new Date(Math.max(Date.now(), (Date.parse(alt?.updatedAt) || 0) + 1)).toISOString();
async function sichern(st, rec) {
  const neu = { ...rec, updatedAt: stempel(rec) };
  await dbSchreiben([st], (t) => t.objectStore(st).put(neu));
  S[st].set(neu.id, neu);
  SYNC.geaendert();
  return neu;
}
async function werkLoeschen(w) {
  await dbSchreiben(["werke", "fotos"], (t) => {
    for (const f of w.fotos) t.objectStore("fotos").delete(f);
    const weg = { id: w.id, nr: w.nr, createdAt: w.createdAt, updatedAt: stempel(w), deleted: true };
    t.objectStore("werke").put(weg); S.werke.set(w.id, weg);
  });
  SYNC.geaendert();
}
function naechsteNr(jahr = new Date().getFullYear()) {
  let n = 0;
  for (const w of S.werke.values()) { const m = /^(\d{4})\/(\d+)$/.exec(w.nr || ""); if (m && +m[1] === +jahr) n = Math.max(n, +m[2]); }
  return `${jahr}/${String(n + 1).padStart(3, "0")}`;
}

/* ============ Zustand eines Werks ============ */
const laufende = (w) => (w.ausstellungen || []).find((a) => (!a.von || a.von <= heute()) && (!a.bis || a.bis >= heute()));
const zustand = (w) => w.verkauf ? "verkauft" : laufende(w) ? "ausgestellt" : "beimir";
const ZN = { beimir: "Bei mir", ausgestellt: "Ausgestellt", verkauft: "Verkauft" };
function zeitraum(a) {
  if (a.von && a.bis) return a.von === a.bis ? datum(a.von) : `${datum(a.von)} bis ${datum(a.bis)}`;
  return a.von ? `ab ${datum(a.von)}` : a.bis ? `bis ${datum(a.bis)}` : "Zeitraum offen";
}

/* ============ Fotos ============ */
const bildUrl = new Map();
async function urlVon(id, art) {
  const k = art + id;
  if (bildUrl.has(k)) return bildUrl.get(k);
  const f = await dbGet("fotos", id);
  if (!f) return null;
  const u = URL.createObjectURL(f[art] || f.voll);
  bildUrl.set(k, u);
  return u;
}
function bilderLaden(r = document) {
  for (const img of r.querySelectorAll("img[data-foto]")) {
    const { foto, art } = img.dataset;
    img.removeAttribute("data-foto");
    urlVon(foto, art || "klein").then((u) => { if (u) { img.src = u; img.hidden = false; } else img.dataset.foto = foto; }).catch(() => {});
  }
}
const fotoImg = (id, art, alt) => `<img hidden data-foto="${esc(id)}" data-art="${art}" alt="${esc(alt)}">`;

async function verkleinern(img, kante, guete) {
  const f = Math.min(1, kante / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(img.naturalWidth * f)); c.height = Math.max(1, Math.round(img.naturalHeight * f));
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  const b = await new Promise((ok) => c.toBlob(ok, "image/jpeg", guete));
  c.width = c.height = 0;
  if (!b) throw new Error("Bild konnte nicht umgewandelt werden");
  return b;
}
async function bildOeffnen(blob, f) {
  const u = URL.createObjectURL(blob), img = new Image();
  try { img.src = u; await img.decode(); return await f(img); } finally { URL.revokeObjectURL(u); }
}
async function fotoSpeichern(datei) {
  const rec = await bildOeffnen(datei, async (img) => ({ id: uid(), voll: await verkleinern(img, 2000, .86), klein: await verkleinern(img, 640, .8) }));
  await dbSchreiben(["fotos"], (t) => t.objectStore("fotos").put(rec));
  return rec.id;
}
async function fremdesFoto(id, blob) {
  const klein = await bildOeffnen(blob, (img) => verkleinern(img, 640, .8));
  await dbSchreiben(["fotos"], (t) => t.objectStore("fotos").put({ id, voll: blob, klein }));
}
/** Entfernt Fotos, die zu keinem Werk mehr gehören (z. B. abgebrochene Erfassung). Nur beim Start. */
async function fotosAufraeumen() {
  const gebraucht = new Set(lebende(S.werke).flatMap((w) => w.fotos));
  const weg = (await dbLesen("fotos", (o) => o.getAllKeys())).filter((k) => !gebraucht.has(k));
  if (weg.length) await dbSchreiben(["fotos"], (t) => weg.forEach((k) => t.objectStore("fotos").delete(k)));
}

/* ============ Seiten ============ */
const app = $("#app");
const kopf = (titel, zurueck) => `<header class="kopf"><a class="rund" href="${zurueck}" data-zurueck aria-label="Zurück">${I.zurueck}</a><h1>${esc(titel)}</h1></header>`;
const feld = (name, label, wert, { frei = false, ph = "", typ = "text", mode = "", max = 200 } = {}) => `<div class="feld"><label for="f_${name}">${label}${frei ? " <i>freiwillig</i>" : ""}</label>
  <input class="ein" id="f_${name}" name="${name}" type="${typ}" value="${esc(wert)}" placeholder="${esc(ph)}" maxlength="${max}" autocomplete="off"${mode ? ` inputmode="${mode}"` : ""}></div>`;

function seiteWerke() {
  const alle = werke();
  const q = S.suche.trim().toLowerCase();
  if (S.ort && S.ort !== "ohne" && !ortName(S.ort)) S.ort = null;
  const liste = alle.filter((w) => (S.filter === "alle" || zustand(w) === S.filter)
    && (!S.ort || (!w.verkauf && (S.ort === "ohne" ? !ortName(w.ort) : w.ort === S.ort)))
    && (!q || [w.titel, w.nr, w.notiz, ortName(w.ort), w.verkauf?.an, ...(w.ausstellungen || []).map((a) => a.wo)].join(" ").toLowerCase().includes(q)));
  const kopfW = `<header class="kopf"><img class="logo" src="icon.svg" alt=""><h1>Astwerk</h1><a class="rund leer" href="#/einstellungen" aria-label="Einstellungen und Datensicherung">${I.regler}</a></header>`;
  if (!alle.length) return kopfW + `<div class="leer"><img src="motiv.svg" alt=""><h2>Noch keine Werke</h2><p>Ein Foto und ein Titel genügen für den Anfang.</p><a class="knopf haupt" href="#/neu">Erstes Werk aufnehmen</a></div>`;
  return kopfW
    + `<div class="stein-reihe filter" role="group" aria-label="Werke filtern">${[["alle", "Alle"], ...Object.entries(ZN)].map(([k, n]) => `<button class="chip" data-filter="${k}" aria-pressed="${S.filter === k}">${n}</button>`).join("")}
       ${S.ort ? `<button class="chip" data-ortweg aria-pressed="true">Ort: ${esc(S.ort === "ohne" ? "ohne" : ortName(S.ort))} ✕</button>` : ""}</div>`
    + (alle.length >= 10 || q ? `<input class="ein" style="margin-top:14px" type="search" id="suche" aria-label="Werke suchen" placeholder="Suchen" value="${esc(S.suche)}">` : "")
    + (!SYNC.token && alle.length >= 3 && (!S.backup || Date.now() - Date.parse(S.backup) > 30 * 864e5) ? `<p class="hinweis">Die Werke liegen nur auf diesem Gerät. <a href="#/einstellungen">Jetzt sichern</a></p>` : "")
    + (liste.length ? `<div class="raster">${liste.map((w) => `<a class="kachel" href="#/werk/${esc(w.id)}"><span class="bild">${w.fotos[0] ? fotoImg(w.fotos[0], "klein", "") : ""}</span><b>${esc(w.titel)}</b><span class="zustand"><span class="punkt ${zustand(w)}"></span>${ZN[zustand(w)]}</span></a>`).join("")}</div>`
      : `<p class="hinweis">Hier ist gerade kein Werk dabei.</p>`);
}

function seiteWerk(w) {
  const z = zustand(w), lauf = laufende(w), n = w.fotos.length;
  const aus = [...(w.ausstellungen || [])].sort((a, b) => (b.von || "").localeCompare(a.von || ""));
  const ausKarte = (a) => `<div class="karte"><div><b>${esc(a.wo)}</b><small>${esc(zeitraum(a))}</small></div><a class="textknopf" href="#/werk/${esc(w.id)}/ausstellung/${esc(a.id)}" aria-label="Ausstellung ${esc(a.wo)} ändern">Ändern</a></div>`;
  return `<article class="werk"><div class="buehne"><div class="fotos">${w.fotos.map((f, i) => `<button data-gross="${esc(f)}" aria-label="Foto ${i + 1} von ${n} groß ansehen">${fotoImg(f, "voll", `${w.titel}, Foto ${i + 1}`)}</button>`).join("")}</div>
    <div class="oben"><a class="rund" href="#/" data-zurueck aria-label="Zurück">${I.zurueck}</a><a class="rund" href="#/werk/${esc(w.id)}/bearbeiten" aria-label="Werk bearbeiten">${I.stift}</a></div>
    ${n > 1 ? `<span class="zaehler" aria-hidden="true">1 / ${n}</span>` : ""}</div>
  <div class="info"><div class="zeile"><span class="mono">Nr. ${esc(w.nr)}</span><span class="marke ${z}">${ZN[z]}</span></div>
    <h1>${esc(w.titel)}</h1>${w.notiz ? `<p class="notiz">${esc(w.notiz)}</p>` : ""}
    ${w.verkauf ? `<div class="karte"><div><b>${esc(w.verkauf.an || "Käufer nicht notiert")}</b><small>${esc([geld(w.verkauf.preis), datum(w.verkauf.datum)].filter(Boolean).join(" · ") || "ohne Preis und Datum")}</small></div><a class="textknopf" href="#/werk/${esc(w.id)}/verkauf" aria-label="Verkauf ändern">Ändern</a></div>` : ""}
    ${lauf && !w.verkauf ? ausKarte(lauf) : ""}
    <dl class="angaben">${w.verkauf ? "" : `<div><dt>${lauf ? "Sonst in" : "Ort"}</dt><dd>${esc(ortName(w.ort) || "noch keiner")}</dd><button class="textknopf" data-umziehen="${esc(w.id)}" aria-label="Ort ändern">Ändern</button></div>`}
      ${w.hoehe != null ? `<div><dt>Höhe</dt><dd>${zahlText(w.hoehe)} cm</dd></div>` : ""}${w.preis != null && !w.verkauf ? `<div><dt>Preis</dt><dd>${geld(w.preis)}</dd></div>` : ""}</dl>
    ${w.verkauf ? "" : `<div class="knoepfe"><a class="knopf haupt" href="#/werk/${esc(w.id)}/verkauf">Verkauft</a><a class="knopf" href="#/werk/${esc(w.id)}/ausstellung">Ausstellung</a></div>`}
    ${(() => { const r = aus.filter((a) => w.verkauf || a !== lauf); return r.length ? `<h2 style="margin-top:10px">${r.every((a) => a.von > heute()) ? "Geplante Ausstellung" : "Ausstellungen"}</h2><div class="liste">${r.map(ausKarte).join("")}</div>` : ""; })()}
  </div></article>`;
}

const ortChips = (gewaehlt) => orte().map((o) => `<label class="chip"><input type="checkbox" name="ort" value="${esc(o.id)}"${o.id === gewaehlt ? " checked" : ""}>${esc(o.name)}</label>`).join("") + `<button type="button" class="chip neu" data-neuerort>+ Neuer Ort</button>`;
function fotoWahl(ids) {
  const ein = (kurz) => `<label class="fotoknopf">${I.kamera}<b>${kurz ? "Noch eins" : "Foto machen"}</b>${kurz ? "" : "<span>oder aus der Galerie wählen</span>"}<input type="file" accept="image/*" multiple data-fotos></label>`;
  if (!ids.length) return ein(false);
  return `<div class="fotowahl">${ids.map((f, i) => `<div class="bild">${fotoImg(f, "klein", `Foto ${i + 1}`)}${i ? `<button type="button" class="vorn" data-vorn="${esc(f)}" aria-label="Foto ${i + 1} als Titelbild"></button>` : `<span class="titelbild">Titelbild</span>`}<button type="button" class="x" data-fotoweg="${esc(f)}" aria-label="Foto ${i + 1} entfernen"><span>${I.x}</span></button></div>`).join("")}${ein(true)}</div>
    ${ids.length > 1 ? '<p class="klein">Tippe auf ein Foto, um es zum Titelbild zu machen.</p>' : ""}`;
}
function seiteFormular(w) {
  const e = S.entwurf;
  return `<div class="schmal">${kopf(w ? "Bearbeiten" : "Neues Werk", w ? `#/werk/${esc(w.id)}` : "#/")}
  <form id="werkForm" novalidate><div id="fotoBereich">${fotoWahl(e.fotos)}</div>
    ${feld("titel", "Titel", e.titel, { ph: "Wie heißt es?", max: 120 })}
    <fieldset class="feld"><legend>Ort <i>freiwillig</i></legend><div class="stein-reihe" id="ortBereich">${ortChips(e.ort)}</div></fieldset>
    <div class="zwei">${feld("hoehe", "Höhe", e.hoehe, { frei: true, ph: "cm", mode: "decimal", max: 12 })}${feld("preis", "Preis", e.preis, { frei: true, ph: "€", mode: "decimal", max: 16 })}</div>
    <div class="feld"><label for="f_notiz">Notiz <i>freiwillig</i></label><textarea class="ein" id="f_notiz" name="notiz" maxlength="4000" placeholder="z. B. Fundort des Asts">${esc(e.notiz)}</textarea></div>
    ${w ? feld("nr", "Nummer", e.nr, { max: 8 }) : ""}
    <p class="fehler" role="alert" hidden></p><button class="knopf haupt">Speichern</button>
    ${w ? `<button type="button" class="knopf weg" data-werkweg="${esc(w.id)}">Werk löschen</button>` : ""}</form></div>`;
}
const miniWerk = (w) => `<div class="karte"><span class="bild" style="width:84px;aspect-ratio:1;border-radius:14px;flex:none">${w.fotos[0] ? fotoImg(w.fotos[0], "klein", "") : ""}</span><div><b>${esc(w.titel)}</b><small class="mono">Nr. ${esc(w.nr)}</small></div></div>`;
function seiteVerkauf(w) {
  const v = w.verkauf || { an: "", preis: w.preis, datum: heute() };
  return `<div class="schmal">${kopf(w.verkauf ? "Verkauf" : "Verkauft!", `#/werk/${esc(w.id)}`)}${miniWerk(w)}<form id="verkaufForm" data-id="${esc(w.id)}" novalidate>
    ${feld("an", "An wen?", v.an, { ph: "Name, gern mit Telefon" })}<div class="zwei">${feld("preis", "Preis", zahlText(v.preis), { ph: "€", mode: "decimal", max: 16 })}${feld("datum", "Datum", v.datum, { typ: "date" })}</div>
    <p class="fehler" role="alert" hidden></p><button class="knopf haupt">Speichern</button>${w.verkauf ? '<button type="button" class="knopf weg" data-verkaufweg>Doch nicht verkauft</button>' : ""}</form></div>`;
}
function seiteAusstellung(w, a) {
  const v = a || { wo: "", von: heute(), bis: "" };
  return `<div class="schmal">${kopf("Ausstellung", `#/werk/${esc(w.id)}`)}${miniWerk(w)}<form id="ausForm" data-id="${esc(w.id)}" data-aus="${esc(a?.id || "")}" novalidate>
    ${feld("wo", "Wo?", v.wo, { ph: "Galerie, Markt, Rathaus …" })}<div class="zwei">${feld("von", "Von", v.von, { typ: "date" })}${feld("bis", "Bis", v.bis, { typ: "date" })}</div>
    <p class="klein">Nach dem letzten Tag steht das Werk von allein wieder auf „Bei mir“.</p>
    <p class="fehler" role="alert" hidden></p><button class="knopf haupt">Speichern</button>${a ? '<button type="button" class="knopf weg" data-ausweg>Ausstellung löschen</button>' : ""}</form></div>`;
}
const anzahlIn = (id) => lebende(S.werke).filter((w) => !w.verkauf && w.ort === id).length;
function seiteOrte() {
  const l = orte(), ohne = lebende(S.werke).filter((w) => !w.verkauf && !ortName(w.ort)).length;
  return `<div class="schmal"><header class="kopf" style="margin:0"><h1>Orte</h1></header>
    <p>${l.length ? "Zum Umbenennen in den Namen tippen. Die Zahl zeigt die Werke an diesem Ort." : "Wo stehen die Werke? Lege Orte an, wie du sie brauchst, zum Beispiel Werkstatt oder Garten."}</p>
    <div class="liste">${l.map((o) => { const n = anzahlIn(o.id); return `<div class="ort"><a class="zahl" href="#/" data-ort="${esc(o.id)}" aria-label="${n} ${n === 1 ? "Werk" : "Werke"} in ${esc(o.name)} ansehen">${n}</a><input data-ortname="${esc(o.id)}" value="${esc(o.name)}" aria-label="Name des Orts" maxlength="80" autocomplete="off" enterkeyhint="done">${n ? "" : `<button class="rund leer" data-ortloeschen="${esc(o.id)}" aria-label="${esc(o.name)} löschen">${I.x}</button>`}</div>`; }).join("")}
    ${ohne ? `<div class="ort"><a class="zahl" href="#/" data-ort="ohne" aria-label="Werke ohne Ort ansehen">${ohne}</a><span>noch ohne Ort</span></div>` : ""}</div>
    <button class="gestrichelt" data-ortneu>+ Ort hinzufügen</button>${l.some((o) => anzahlIn(o.id)) ? '<p class="klein">Löschen geht, sobald an einem Ort kein Werk mehr steht.</p>' : ""}</div>`;
}
function seiteEinstellungen() {
  const n = lebende(S.werke).length;
  return `<div class="schmal">${kopf("Sichern", "#/")}
  <section><h2>Sicherung</h2><p>Speichert alle Werke mit Fotos in einer Datei.${S.backup ? ` Zuletzt am ${new Date(S.backup).toLocaleDateString("de-DE")}.` : ""}</p>
    <button class="knopf haupt" data-backup${n || S.orte.size ? "" : " disabled"}>Sicherung speichern</button>
    <label class="knopf" style="position:relative;cursor:pointer">Sicherung einspielen<input type="file" accept=".json,application/json" data-restore style="position:absolute;inset:0;opacity:0;width:100%;cursor:pointer"></label>
    <button class="knopf" data-csv${n ? "" : " disabled"}>Liste für Excel</button></section>
  <section><h2>Mehrere Geräte</h2>${SYNC.token ? `<p>Verbunden mit dem privaten Speicher von <b>${esc(SYNC.login)}</b>.<br><span id="syncText">${esc(SYNC.text())}</span></p>
    <button class="knopf" data-syncjetzt>Jetzt abgleichen</button><button class="knopf weg" data-syncaus>Auf diesem Gerät trennen</button>`
    : `<p>Gleicht Werke und Fotos zwischen Handy und Computer ab, über einen privaten Speicher bei GitHub. Das ist freiwillig.</p>
    <ol><li><a href="https://github.com/new?name=astwerk-daten&visibility=private" target="_blank" rel="noopener">Speicher anlegen</a>: Name <b>astwerk-daten</b>, <b>Private</b> auswählen. Nur beim ersten Gerät.</li>
    <li><a href="https://github.com/settings/personal-access-tokens/new?name=Astwerk&description=Abgleich%20der%20Astwerk-App&expires_in=366&contents=write" target="_blank" rel="noopener">Schlüssel erstellen</a>: bei „Repository access“ nur <b>astwerk-daten</b> auswählen („Only select repositories“). Unter „Permissions“ muss <b>Contents: Read and write</b> stehen.</li>
    <li>Schlüssel hier einfügen.</li></ol>
    <form id="syncForm" novalidate><div class="feld"><label for="f_token">Schlüssel</label><input class="ein" id="f_token" name="token" type="password" autocomplete="off" placeholder="github_pat_…"></div><p class="fehler" role="alert" hidden></p><button class="knopf haupt">Verbinden</button></form>`}</section></div>`;
}

/* ============ Wegweiser ============ */
let aufListe = false, werkeY = 0;
history.scrollRestoration = "manual";
const teile = () => location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
const aufFormular = () => { const t = teile(); return t[0] === "neu" || t.length > 2 || t[0] === "einstellungen"; };
const gehe = (h) => { if (location.hash === h) zeigen(); else location.hash = h; };
const ersetze = (h) => { history.replaceState(history.state, "", h); zeigen(); };
/** Wie die Zurück-Taste; ohne Vorgeschichte (App direkt hier geöffnet) zum übergeordneten Bildschirm. */
const zurueck = (h) => { if (S.tiefe > 0) history.back(); else ersetze(h); };
const leererEntwurf = () => ({ fuer: null, fotos: [], titel: "", ort: "", hoehe: "", preis: "", notiz: "", nr: "" });

function zeigen(behalten = false) {
  const [a, id, was, sub] = teile();
  const w = a === "werk" ? S.werke.get(id) : null;
  if (S.entwurf?.fuer && !(a === "werk" && was === "bearbeiten" && S.entwurf.fuer === id)) S.entwurf = null;
  let html, nav = null;
  if (a === "werk") {
    if (!w || w.deleted) { ersetze("#/"); return; }
    if (was === "bearbeiten") {
      S.entwurf ??= { fuer: id, fotos: [...w.fotos], titel: w.titel, ort: ortName(w.ort) ? w.ort : "", hoehe: zahlText(w.hoehe), preis: zahlText(w.preis), notiz: w.notiz || "", nr: w.nr };
      html = seiteFormular(w);
    } else if (was === "verkauf") html = seiteVerkauf(w);
    else if (was === "ausstellung") html = seiteAusstellung(w, (w.ausstellungen || []).find((x) => x.id === sub));
    else html = seiteWerk(w);
  } else if (a === "neu") { S.entwurf ??= leererEntwurf(); html = seiteFormular(null); }
  else if (a === "orte") { html = seiteOrte(); nav = "orte"; }
  else if (a === "einstellungen") html = seiteEinstellungen();
  else { html = seiteWerke(); nav = "werke"; }
  if (aufListe && !behalten && !a) aufListe = false; else if (aufListe && !behalten) { werkeY = scrollY; aufListe = false; }
  const oben = scrollY;
  app.innerHTML = html;
  $("#nav").hidden = !nav; document.body.classList.toggle("mitnav", !!nav);
  for (const l of document.querySelectorAll("[data-nav]")) l.dataset.nav === nav ? l.setAttribute("aria-current", "page") : l.removeAttribute("aria-current");
  document.title = w ? `${w.titel} · Astwerk` : "Astwerk";
  bilderLaden();
  const fs = $(".fotos"), zl = $(".zaehler");
  if (fs && zl) fs.onscroll = () => { zl.textContent = `${Math.round(fs.scrollLeft / fs.clientWidth) + 1} / ${fs.children.length}`; };
  if (behalten) scrollTo(0, oben);
  else { scrollTo(0, nav === "werke" ? werkeY : 0); app.focus({ preventScroll: true }); }
  aufListe = nav === "werke";
}
/* Tiefe in history.state merken, damit "Zurück" nie aus der App führt */
addEventListener("hashchange", () => {
  if (history.state?.t == null) { S.tiefe++; history.replaceState({ t: S.tiefe }, ""); } else S.tiefe = history.state.t;
  for (const d of document.querySelectorAll("dialog[open]")) d.close("");
  zeigen();
});

/* ============ Bedienung ============ */
function fehler(form, text, name) { const p = $(".fehler", form); p.textContent = text; p.hidden = !text; if (text) (name && form.elements[name] || p).scrollIntoView({ block: "center" }); if (text && name) form.elements[name]?.focus({ preventScroll: true }); return false; }
async function ortAnlegen() {
  const name = await frage({ titel: "Wie heißt der Ort?", ja: "Anlegen", eingabe: "" });
  if (!name) return null;
  const da = orte().find((o) => o.name.toLowerCase() === name.toLowerCase());
  if (da) { toast(`„${da.name}“ gibt es schon.`); return da; }
  return sichern("orte", { id: uid(), name, createdAt: jetzt() });
}
/** Ort direkt am Werk wechseln */
async function umziehen(id) {
  const d = $("#frage"), w = S.werke.get(id);
  d.innerHTML = `<form method="dialog"><h2 id="frageT">Wo steht „${esc(w.titel)}“?</h2><div class="stein-reihe">${orte().map((o) => `<button class="chip" value="${esc(o.id)}" aria-pressed="${o.id === w.ort}">${esc(o.name)}</button>`).join("")}<button class="chip neu" value="+">+ Neuer Ort</button></div><button class="knopf" value="">Abbrechen</button></form>`;
  d.setAttribute("aria-labelledby", "frageT"); d.returnValue = "";
  const wahl = await new Promise((ok) => { d.onclose = () => ok(d.returnValue); d.showModal(); });
  const ort = wahl === "+" ? (await ortAnlegen())?.id : wahl;
  const akt = S.werke.get(id);
  if (!ort || !akt || akt.deleted || ort === akt.ort) return;
  await sichern("werke", { ...akt, ort }); zeigen(true); toast(`Steht jetzt in: ${ortName(ort)}`);
}

document.addEventListener("click", (ev) => { klick(ev).catch(melden); });
function melden(e) {
  console.error(e);
  toast(e?.name === "QuotaExceededError" ? "Der Speicher auf diesem Gerät ist voll. Es wurde nichts gespeichert." : `Das hat nicht geklappt: ${e?.message || e}`);
}
async function klick(ev) {
  const t = ev.target.closest("[data-zurueck],[data-filter],[data-ortweg],[data-ort],[data-gross],[data-umziehen],[data-neuerort],[data-vorn],[data-fotoweg],[data-werkweg],[data-verkaufweg],[data-ausweg],[data-ortloeschen],[data-ortneu],[data-backup],[data-csv],[data-syncjetzt],[data-syncaus]");
  if (!t) return;
  const d = t.dataset;
  if ("zurueck" in d) { ev.preventDefault(); zurueck(t.getAttribute("href")); }
  else if (d.filter) { S.filter = d.filter; zeigen(true); $(`[data-filter="${d.filter}"]`)?.focus(); }
  else if ("ortweg" in d) { S.ort = null; zeigen(true); }
  else if (d.ort) { S.ort = d.ort; S.filter = "alle"; S.suche = ""; werkeY = 0; }
  else if (d.gross) {
    const g = $("#gross"), u = await urlVon(d.gross, "voll"); if (!u) return;
    g.innerHTML = `<img alt=""><button class="rund" aria-label="Schließen">${I.x}</button>`; $("img", g).src = u;
    g.onclick = () => g.close(); g.showModal();
  }
  else if (d.umziehen) await umziehen(d.umziehen);
  else if ("neuerort" in d) { const o = await ortAnlegen(); if (o && S.entwurf && $("#ortBereich")) { S.entwurf.ort = o.id; $("#ortBereich").innerHTML = ortChips(o.id); } }
  else if (d.vorn) { const e = S.entwurf; e.fotos = [d.vorn, ...e.fotos.filter((f) => f !== d.vorn)]; fotosNeu(); }
  else if (d.fotoweg) { S.entwurf.fotos = S.entwurf.fotos.filter((f) => f !== d.fotoweg); fotosNeu(); }
  else if (d.werkweg) {
    const w = S.werke.get(d.werkweg);
    if (await frage({ titel: `„${w.titel}“ löschen?`, text: "Das Werk und seine Fotos werden entfernt.", ja: "Löschen", nein: "Behalten" })) { await werkLoeschen(w); S.entwurf = null; ersetze("#/"); toast("Werk gelöscht."); }
  }
  else if ("verkaufweg" in d) { const id = t.closest("form").dataset.id; if (await frage({ titel: "Doch nicht verkauft?", text: "Käufer, Preis und Datum werden entfernt.", ja: "Entfernen" })) { await sichern("werke", { ...S.werke.get(id), verkauf: null }); zurueck(`#/werk/${id}`); } }
  else if ("ausweg" in d) { const { id, aus } = t.closest("form").dataset; if (await frage({ titel: "Ausstellung löschen?", ja: "Löschen" })) { const w = S.werke.get(id); await sichern("werke", { ...w, ausstellungen: w.ausstellungen.filter((a) => a.id !== aus) }); zurueck(`#/werk/${id}`); } }
  else if (d.ortloeschen) { const o = S.orte.get(d.ortloeschen); if (!anzahlIn(o.id) && await frage({ titel: `„${o.name}“ löschen?`, ja: "Löschen" })) { await sichern("orte", { ...o, deleted: true }); zeigen(true); } }
  else if ("ortneu" in d) { if (await ortAnlegen()) zeigen(true); }
  else if ("backup" in d) { t.disabled = true; try { await backup(); } finally { zeigen(true); } }
  else if ("csv" in d) csv();
  else if ("syncjetzt" in d) { t.disabled = true; await SYNC.los(true); if (teile()[0] === "einstellungen") zeigen(true); }
  else if ("syncaus" in d) { if (await frage({ titel: "Auf diesem Gerät trennen?", text: "Die Werke bleiben hier gespeichert, werden aber nicht mehr abgeglichen.", ja: "Trennen" })) { await SYNC.trennen(); zeigen(); } }
}
function fotosNeu() { const b = $("#fotoBereich"); if (b && S.entwurf) { b.innerHTML = fotoWahl(S.entwurf.fotos); bilderLaden(b); } }

document.addEventListener("input", (ev) => {
  const t = ev.target;
  if (t.id === "suche") { S.suche = t.value; const p = t.selectionStart; zeigen(true); const n = $("#suche"); n.focus(); n.setSelectionRange(p, p); return; }
  if (!S.entwurf || !t.closest("#werkForm")) return;
  if (t.name === "ort") { if (t.checked) for (const o of document.querySelectorAll("[name=ort]")) if (o !== t) o.checked = false; S.entwurf.ort = t.checked ? t.value : ""; }
  else if (t.name) S.entwurf[t.name] = t.value;
});
document.addEventListener("change", (ev) => { wechsel(ev.target).catch(melden); });
async function wechsel(t) {
  if ("fotos" in t.dataset) {
    const dateien = [...t.files], e = S.entwurf; t.value = "";
    const knopf = $("#werkForm .knopf.haupt"); if (knopf) knopf.disabled = true;
    toast(dateien.length > 1 ? "Fotos werden gespeichert …" : "Foto wird gespeichert …");
    let kaputt = 0;
    try { for (const f of dateien) { try { e.fotos.push(await fotoSpeichern(f)); } catch (x) { if (x?.name === "QuotaExceededError") throw x; kaputt++; } } }
    finally { if (S.entwurf === e) fotosNeu(); if (knopf) knopf.disabled = false; }
    toast(kaputt ? `${kaputt} ${kaputt === 1 ? "Bild konnte" : "Bilder konnten"} nicht gelesen werden.` : "Foto ist da.");
  } else if (t.dataset.ortname) {
    const o = S.orte.get(t.dataset.ortname), name = t.value.trim();
    if (!name) { t.value = o.name; return; }
    if (name !== o.name) { await sichern("orte", { ...o, name }); toast("Umbenannt."); }
  } else if ("restore" in t.dataset && t.files[0]) { const f = t.files[0]; t.value = ""; await einspielen(f); }
}
document.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && ev.target.dataset?.ortname) ev.target.blur(); });

let speichert = false;
document.addEventListener("submit", async (ev) => {
  if (ev.target.method === "dialog") return;
  ev.preventDefault();
  if (speichert) return;
  speichert = true;
  try { await absenden(ev.target); } catch (e) { melden(e); } finally { speichert = false; }
});
async function absenden(f) {
  const v = (n) => f.elements[n].value.trim();
  if (f.id === "werkForm") {
    const e = S.entwurf, hoehe = zahl(e.hoehe), preis = zahl(e.preis), titel = e.titel.trim();
    if (!e.fotos.length) { fehler(f, "Es fehlt noch ein Foto."); $("#fotoBereich").scrollIntoView({ block: "center" }); toast("Es fehlt noch ein Foto."); return; }
    if (!titel) return fehler(f, "Wie heißt das Werk? Der Titel fehlt noch.", "titel");
    if (Number.isNaN(hoehe)) return fehler(f, "Die Höhe bitte als Zahl in cm, zum Beispiel 48.", "hoehe");
    if (Number.isNaN(preis)) return fehler(f, "Den Preis bitte als Zahl, zum Beispiel 250.", "preis");
    const alt = e.fuer ? S.werke.get(e.fuer) : null;
    if (alt) {
      const nr = e.nr.trim();
      if (!/^\d{4}\/\d{3}$/.test(nr)) return fehler(f, "Die Nummer bitte so schreiben: 2026/005.", "nr");
      if (lebende(S.werke).some((w) => w.id !== alt.id && w.nr === nr)) return fehler(f, "Diese Nummer hat schon ein anderes Werk.", "nr");
      await sichern("werke", { ...alt, nr, titel, ort: e.ort, hoehe, preis, notiz: e.notiz.trim(), fotos: e.fotos });
      S.entwurf = null; toast("Gespeichert."); zurueck(`#/werk/${alt.id}`);
    } else {
      const w = await sichern("werke", { id: uid(), nr: naechsteNr(), titel, ort: e.ort, hoehe, preis, notiz: e.notiz.trim(), fotos: e.fotos, verkauf: null, ausstellungen: [], createdAt: jetzt() });
      S.entwurf = null; S.filter = "alle"; S.ort = null; S.suche = ""; werkeY = 0;
      navigator.storage?.persist?.().catch(() => {});
      toast(`Gespeichert als Nr. ${w.nr}.`); ersetze(`#/werk/${w.id}`);
    }
  } else if (f.id === "verkaufForm") {
    const preis = zahl(v("preis"));
    if (Number.isNaN(preis)) return fehler(f, "Den Preis bitte als Zahl, zum Beispiel 250.", "preis");
    await sichern("werke", { ...S.werke.get(f.dataset.id), verkauf: { an: v("an"), preis, datum: v("datum") } });
    toast("Verkauf eingetragen."); zurueck(`#/werk/${f.dataset.id}`);
  } else if (f.id === "ausForm") {
    const a = { id: f.dataset.aus || uid(), wo: v("wo"), von: v("von"), bis: v("bis") };
    if (!a.wo) return fehler(f, "Wo wird das Werk gezeigt?", "wo");
    if (a.von && a.bis && a.bis < a.von) return fehler(f, "Das Ende liegt vor dem Anfang.", "bis");
    const w = S.werke.get(f.dataset.id);
    await sichern("werke", { ...w, ausstellungen: [...(w.ausstellungen || []).filter((x) => x.id !== a.id), a] });
    toast("Ausstellung eingetragen."); zurueck(`#/werk/${w.id}`);
  } else if (f.id === "syncForm") {
    const k = $(".knopf", f); k.disabled = true; k.textContent = "Verbinde …";
    try { await SYNC.verbinden(v("token")); zeigen(); } catch (e) { k.disabled = false; k.textContent = "Verbinden"; fehler(f, e.message); }
  }
}

/* ============ Sicherung ============ */
function herunterladen(blob, name) { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
const alsText = (b) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.split(",")[1]); r.onerror = () => no(r.error); r.readAsDataURL(b); });
const alsBlob = (b64) => { const s = atob(b64.replace(/\s/g, "")), a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return new Blob([a], { type: "image/jpeg" }); };
async function backup() {
  toast("Sicherung wird erstellt …");
  const teileB = [`{"format":"astwerk-sicherung","version":1,"erstellt":"${jetzt()}","werke":${JSON.stringify(lebende(S.werke))},"orte":${JSON.stringify(lebende(S.orte))},"fotos":{`];
  let erst = true;
  for (const id of new Set(lebende(S.werke).flatMap((w) => w.fotos))) { const f = await dbGet("fotos", id); if (f) { teileB.push(`${erst ? "" : ","}${JSON.stringify(id)}:"${await alsText(f.voll)}"`); erst = false; } }
  teileB.push("}}");
  herunterladen(new Blob(teileB, { type: "application/json" }), `astwerk-sicherung-${heute()}.json`);
  S.backup = jetzt(); await metaSetzen("backup", S.backup);
  toast("Sicherung gespeichert.");
}
function csv() {
  const z = (s) => `"${String(s ?? "").replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"`;
  const kopfz = ["Nummer", "Titel", "Zustand", "Ort", "Höhe cm", "Preis", "Verkauft an", "Verkaufspreis", "Verkauft am", "Ausstellungen", "Notiz"];
  const zeilen = werke().map((w) => [w.nr, w.titel, ZN[zustand(w)], w.verkauf ? "" : ortName(w.ort), zahlText(w.hoehe), zahlText(w.preis), w.verkauf?.an, zahlText(w.verkauf?.preis), datum(w.verkauf?.datum), (w.ausstellungen || []).map((a) => `${a.wo} (${zeitraum(a)})`).join("; "), w.notiz]);
  herunterladen(new Blob(["\ufeff" + [kopfz, ...zeilen].map((r) => r.map(z).join(";")).join("\r\n")], { type: "text/csv;charset=utf-8" }), `astwerk-liste-${heute()}.csv`);
}
/* Daten von außen (Sicherung, Abgleich) nur in sauberer Form übernehmen */
const ID = /^[\w-]{1,64}$/;
const str = (s, n) => typeof s === "string" ? s.slice(0, n) : "";
const num = (n) => typeof n === "number" && Number.isFinite(n) ? n : null;
const zeit = (s) => typeof s === "string" && !Number.isNaN(Date.parse(s)) ? s : "1970-01-01T00:00:00.000Z";
const tag = (s) => /^\d{4}-\d\d-\d\d$/.test(s) ? s : "";
function sauber(art, r) {
  if (!r || typeof r !== "object" || !ID.test(r.id)) return null;
  const b = { id: r.id, createdAt: zeit(r.createdAt), updatedAt: zeit(r.updatedAt) };
  if (art === "orte") return { ...b, name: str(r.name, 80) || "Ort", ...(r.deleted ? { deleted: true } : {}) };
  const nr = /^\d{4}\/\d{3,}$/.test(r.nr) ? r.nr : "0000/000";
  if (r.deleted) return { ...b, nr, deleted: true };
  return { ...b, nr, titel: str(r.titel, 120) || "Ohne Titel", ort: ID.test(r.ort) ? r.ort : "", hoehe: num(r.hoehe), preis: num(r.preis), notiz: str(r.notiz, 4000),
    fotos: (Array.isArray(r.fotos) ? r.fotos : []).filter((f) => ID.test(f)),
    verkauf: r.verkauf ? { an: str(r.verkauf.an, 200), preis: num(r.verkauf.preis), datum: tag(r.verkauf.datum) } : null,
    ausstellungen: (Array.isArray(r.ausstellungen) ? r.ausstellungen : []).filter((a) => a && ID.test(a.id)).map((a) => ({ id: a.id, wo: str(a.wo, 200), von: tag(a.von), bis: tag(a.bis) })) };
}
async function einspielen(datei) {
  let j; try { j = JSON.parse(await datei.text()); } catch { j = null; }
  if (j?.format !== "astwerk-sicherung" || !Array.isArray(j.werke) || !Array.isArray(j.orte)) { toast("Das ist keine Astwerk-Sicherung."); return; }
  if (!await frage({ titel: "Sicherung einspielen?", text: `${j.werke.length} ${j.werke.length === 1 ? "Werk" : "Werke"} vom ${new Date(j.erstellt).toLocaleDateString("de-DE")}. Fehlende und gelöschte Werke kommen zurück, neuere Änderungen auf diesem Gerät bleiben.`, ja: "Einspielen" })) return;
  toast("Wird eingespielt …");
  const vorhanden = new Set(await dbLesen("fotos", (o) => o.getAllKeys()));
  const neu = { werke: [], orte: [] };
  for (const art of ["werke", "orte"]) for (const roh of j[art]) {
    const r = sauber(art, roh); if (!r || r.deleted) continue;
    const l = S[art].get(r.id);
    if (!l || l.deleted) neu[art].push({ ...r, updatedAt: stempel(l) }); else if (r.updatedAt > l.updatedAt) neu[art].push(r);
  }
  let fehlt = 0;
  for (const id of new Set([...neu.werke, ...lebende(S.werke)].flatMap((w) => w.fotos))) if (!vorhanden.has(id) && typeof j.fotos?.[id] === "string") { try { await fremdesFoto(id, alsBlob(j.fotos[id])); } catch (e) { if (e?.name === "QuotaExceededError") throw e; fehlt++; } }
  await uebernehmen(neu); SYNC.geaendert(); gehe("#/");
  toast(fehlt ? `Eingespielt, aber ${fehlt} Fotos waren nicht lesbar.` : "Sicherung eingespielt.");
}
/** Schreibt Datensätze und löst doppelte Nummern auf: das früher angelegte Werk behält seine. */
async function uebernehmen(neu) {
  for (const art of ["werke", "orte"]) for (const r of neu[art]) S[art].set(r.id, r);
  const umnummeriert = [], gesehen = new Set();
  for (const w of lebende(S.werke).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))) {
    if (gesehen.has(w.nr)) { const n = { ...w, nr: naechsteNr(w.nr.slice(0, 4)), updatedAt: stempel(w) }; S.werke.set(n.id, n); umnummeriert.push(n); gesehen.add(n.nr); } else gesehen.add(w.nr);
  }
  await dbSchreiben(["werke", "orte"], (t) => { for (const w of [...neu.werke, ...umnummeriert]) t.objectStore("werke").put(w); for (const o of neu.orte) t.objectStore("orte").put(o); });
  return umnummeriert.length;
}

/* ============ Abgleich über ein PRIVATES GitHub-Repo ============
   daten.json (Werke, Orte) und fotos/<id>.jpg. Je Datensatz gewinnt die neuere Änderung. */
const SYNC = {
  REPO: "astwerk-daten", token: null, login: "", zuletzt: null, laeuft: null, stand: 0, timer: null, fehlerText: "", gemeldet: false,
  text() { return this.laeuft ? "Wird abgeglichen …" : this.fehlerText || (this.zuletzt ? `Zuletzt abgeglichen: ${new Date(this.zuletzt).toLocaleString("de-DE", { dateStyle: "medium", timeStyle: "short" })}` : "Noch nicht abgeglichen"); },
  geaendert() { this.stand++; this.plane(3000); },
  plane(ms) { if (!this.token) return; clearTimeout(this.timer); this.timer = setTimeout(() => this.los(), ms); },
  async ruf(pfad, { token = this.token, ok404 = false, ...opt } = {}) {
    let r;
    try { r = await fetch("https://api.github.com" + pfad, { cache: "no-store", ...opt, headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", Authorization: `Bearer ${token}` } }); }
    catch { throw new Error("Keine Verbindung zu GitHub. Es wird später noch einmal versucht."); }
    if (r.ok) return r.json();
    if (ok404 && (r.status === 404 || (r.status === 409 && !opt.method))) return null;   // 409 beim Lesen: Repo ist noch leer
    const e = new Error({ 401: "Der Schlüssel ist ungültig oder abgelaufen.", 403: "Der Schlüssel darf hier nicht schreiben. Nötig ist „Contents: Read and write“.", 404: "Der Speicher „astwerk-daten“ wurde nicht gefunden." }[r.status] || `GitHub meldet Fehler ${r.status}.`);
    e.status = r.status; throw e;
  },
  async pruefen(token) {
    const u = await this.ruf("/user", { token });
    const r = await this.ruf(`/repos/${u.login}/${this.REPO}`, { token });
    if (!r.private) throw new Error("Der Speicher „astwerk-daten“ ist öffentlich. Bitte auf GitHub auf „Private“ umstellen.");
    return { login: u.login, branch: r.default_branch };
  },
  async verbinden(token) {
    if (!token) throw new Error("Bitte den Schlüssel einfügen.");
    const { login } = await this.pruefen(token);
    this.token = token; this.login = login; this.gemeldet = false;
    await metaSetzen("token", token); await metaSetzen("login", login);
    toast("Verbunden."); this.plane(0);
  },
  async trennen() { clearTimeout(this.timer); this.token = null; this.login = ""; this.zuletzt = null; this.fehlerText = ""; for (const k of ["token", "login", "zuletzt"]) await metaSetzen(k, null); },
  los(laut = false) {
    if (!this.token) return Promise.resolve();
    if (this.laeuft) return this.laeuft;
    if (laut) this.gemeldet = false;
    this.laeuft = this.arbeit().then(async () => { this.fehlerText = ""; this.gemeldet = false; this.zuletzt = jetzt(); if (this.token) await metaSetzen("zuletzt", this.zuletzt); if (laut) toast("Alles abgeglichen."); })
      .catch((e) => { console.error(e); this.fehlerText = e.message; if (!this.gemeldet && (laut || navigator.onLine)) { toast(e.message); this.gemeldet = true; } })
      .finally(() => { this.laeuft = null; const s = $("#syncText"); if (s) s.textContent = this.text(); });
    return this.laeuft;
  },
  async arbeit() {
    const stand = this.stand, { login, branch } = await this.pruefen(this.token), basis = `/repos/${login}/${this.REPO}`;
    const schreibe = (pfad, content, sha) => this.ruf(`${basis}/contents/${pfad}`, { method: "PUT", body: JSON.stringify({ message: "Astwerk", content, branch, ...(sha ? { sha } : {}) }) });
    // 1. Stand holen und zusammenführen, 2. Fotos hochladen, 3. Daten hochladen, 4. fehlende Fotos holen
    let fern = await this.holen(basis, branch);
    for (let versuch = 0; ; versuch++) {
      for (const id of new Set(lebende(S.werke).flatMap((w) => w.fotos))) if (!fern.fotos.has(id)) {
        const f = await dbGet("fotos", id);
        if (f) { await schreibe(`fotos/${id}.jpg`, await alsText(f.voll)).catch((e) => { if (e.status !== 422) throw e; }); fern.fotos.set(id, null); }
      }
      if (!this.anders(fern.daten)) break;
      const text = JSON.stringify({ format: "astwerk-daten", version: 1, werke: [...S.werke.values()], orte: [...S.orte.values()] });
      try { await schreibe("daten.json", await alsText(new Blob([text])), fern.sha); break; }
      catch (e) { if ((e.status !== 409 && e.status !== 422) || versuch >= 3) throw e; fern = await this.holen(basis, branch); }   // anderes Gerät war schneller
    }
    const da = new Set(await dbLesen("fotos", (o) => o.getAllKeys()));
    let geholt = 0;
    for (const id of new Set(lebende(S.werke).flatMap((w) => w.fotos))) if (!da.has(id) && fern.fotos.get(id)) {
      const b = await this.ruf(`${basis}/git/blobs/${fern.fotos.get(id)}`);
      await fremdesFoto(id, alsBlob(b.content)); geholt++;
    }
    if (geholt) bilderLaden();
    if (this.stand !== stand) this.plane(1500);
  },
  async holen(basis, branch) {
    const baum = await this.ruf(`${basis}/git/trees/${encodeURIComponent(branch)}?recursive=1`, { ok404: true });
    const fotos = new Map(); let sha = null, daten = null;
    for (const e of baum?.tree || []) { const m = /^fotos\/([\w-]+)\.jpg$/.exec(e.path); if (m) fotos.set(m[1], e.sha); else if (e.path === "daten.json") sha = e.sha; }
    if (sha) {
      const b = await this.ruf(`${basis}/git/blobs/${sha}`);
      try { daten = JSON.parse(await alsBlob(b.content).text()); } catch { daten = null; }
      if (daten?.format !== "astwerk-daten" || !Array.isArray(daten.werke) || !Array.isArray(daten.orte)) throw new Error("Die Daten im Speicher sind nicht lesbar. Es wurde nichts verändert.");
      const neu = { werke: [], orte: [] };
      for (const art of ["werke", "orte"]) { daten[art] = daten[art].map((r) => sauber(art, r)).filter(Boolean); for (const r of daten[art]) { const l = S[art].get(r.id); if (!l || r.updatedAt > l.updatedAt) neu[art].push(r); } }
      if (neu.werke.length || neu.orte.length) { await uebernehmen(neu); if (!aufFormular() && !$("dialog[open]") && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName)) zeigen(true); }
    }
    return { fotos, sha, daten };
  },
  /** Gibt es hier etwas, das der Speicher noch nicht hat? */
  anders(daten) {
    for (const art of ["werke", "orte"]) { const f = new Map((daten?.[art] || []).map((r) => [r.id, r.updatedAt])); for (const r of S[art].values()) if (f.get(r.id) !== r.updatedAt) return true; }
    return false;
  }
};

/* ============ Start ============ */
(async () => {
  try {
    DB = await dbOeffnen();
    for (const st of ["werke", "orte"]) for (const r of await dbLesen(st, (o) => o.getAll())) S[st].set(r.id, r);
    S.backup = await dbGet("meta", "backup") || null;
    SYNC.token = await dbGet("meta", "token") || null; SYNC.login = await dbGet("meta", "login") || ""; SYNC.zuletzt = await dbGet("meta", "zuletzt") || null;
    S.tiefe = history.state?.t ?? 0; history.replaceState({ t: S.tiefe }, "");
    await fotosAufraeumen().catch(console.error);
    zeigen();
  } catch (e) {
    console.error(e);
    app.innerHTML = '<div class="leer"><h2>Astwerk kann hier nicht speichern</h2><p>Bitte nicht im privaten Modus öffnen und die Seite neu laden.</p></div>';
    return;
  }
  SYNC.plane(300);
  addEventListener("online", () => SYNC.plane(300));
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") SYNC.plane(300); });
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(console.error);
})();
