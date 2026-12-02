// Registrazione delle richieste nel foglio Google "Richieste dal sito"
// tramite la web app Apps Script (integrations/google-apps-script/lead-crm.gs).

import { randomUUID } from "node:crypto";

const SITE_HOSTS = new Set(["sorrisoesalutemonza.it", "www.sorrisoesalutemonza.it"]);
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const SHEET_TIMEOUT_MS = 8_000;

// Righe dell'email che non servono alla segreteria nel foglio.
const HIDDEN_DETAIL_LABELS = new Set([
  "Variante modulo",
  "ID servizio",
  "ID trattamento",
  "Origine modulo",
  "Modalità modulo",
  "Privacy Policy",
  "Referrer iniziale",
  "Pagina sorgente modulo",
  "Pagina corrente all'invio",
]);
const DETAIL_SECTION_TITLES = new Set([
  "Richiesta",
  "Richiesta implantologia",
  "Richiesta urgenza odontoiatrica",
  "Dettagli richiesta",
]);

const text = (value, maxLength) =>
  typeof value === "string"
    ? value.replace(CONTROL_CHARACTERS, "").trim().slice(0, maxLength)
    : "";

// Un ID stabile inviato dal modulo evita righe doppie; altrimenti se ne crea uno.
export const resolveRequestId = (value) =>
  typeof value === "string" && UUID_V4.test(value.trim())
    ? value.trim().toLowerCase()
    : randomUUID();

// Solo percorsi interni, senza query né frammento, come richiesto dallo script.
export const safePath = (value) => {
  const raw = text(value, 1000);
  if (!raw) return "";

  let path = raw;
  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      if (!SITE_HOSTS.has(url.hostname.toLowerCase())) return "";
      path = url.pathname;
    } catch {
      return "";
    }
  }

  path = path.split(/[?#]/)[0].slice(0, 500);
  return path.startsWith("/") && !path.startsWith("//") ? path : "";
};

const parseReferrer = (value) => {
  try {
    const url = new URL(text(value, 1000));
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
};

const normalizedSignal = (value) =>
  text(value, 300).toLowerCase().replace(/[\s-]+/g, "_");

// Regole conservative: con segnali mancanti o ambigui la provenienza resta
// "Non rilevata" invece di essere attribuita a un canale.
export const classifyProvenance = (lead) => {
  const source = normalizedSignal(lead.utmSource);
  const medium = normalizedSignal(lead.utmMedium);
  const hasClickId = Boolean(lead.gclid || lead.gbraid || lead.wbraid);
  const referrer = parseReferrer(lead.initialReferrer);
  const host = referrer?.hostname.toLowerCase() || "";
  const path = referrer?.pathname.toLowerCase() || "";
  const googleSearchHost = /^(?:www\.)?google\.(?:com|cat|[a-z]{2}|(?:co|com)\.[a-z]{2})$/;
  const searchHost = googleSearchHost.test(host);
  const mapsHost =
    host === "maps.app.goo.gl" ||
    (host.startsWith("maps.") && googleSearchHost.test(host.slice(5)));
  const mapsToken = new Set(["google_maps", "google_business_profile", "gbp", "gmb", "maps"]);
  const paidMedium = new Set(["cpc", "ppc", "paid", "paid_search", "paidsearch", "display"]);
  const organicMedium = new Set(["organic", "seo", "search"]);

  if (hasClickId || (source === "google" && paidMedium.has(medium))) return "Google Ads";
  if (mapsToken.has(source) || mapsToken.has(medium)) return "Google Maps";
  if (source && source !== "google") return "Altro";
  if (source === "google" && organicMedium.has(medium)) return "Google organico";
  if (mapsHost || (searchHost && /^\/maps(?:\/|$)/.test(path))) return "Google Maps";

  const incompleteTags =
    medium || lead.utmCampaign || lead.utmId || lead.utmAdgroup || lead.utmContent || lead.utmTerm;
  if (incompleteTags) return "Non rilevata";
  if (searchHost && (path === "/" || /^\/search(?:\/|$)/.test(path))) return "Google organico";
  if (source || searchHost) return "Non rilevata";
  if (referrer && !SITE_HOSTS.has(host)) return "Altro";
  if (!referrer) return "Diretto";
  return "Non rilevata";
};

// Le stesse righe dell'email, senza i campi tecnici: finiscono in "Comunicazioni".
export const buildSheetDetails = (sections) =>
  sections
    .filter(({ title }) => DETAIL_SECTION_TITLES.has(title))
    .flatMap(({ rows }) => rows)
    .filter(([label]) => !HIDDEN_DETAIL_LABELS.has(label))
    .map(([label, value]) => `${label}: ${text(value, 1000).replace(/\s*\n\s*/g, " ")}`)
    .join("\n")
    .slice(0, 3000);

const validWebhookUrl = (value) => {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname === "script.google.com" &&
      /^\/macros\/s\/[^/]+\/exec$/.test(url.pathname)
    );
  } catch {
    return false;
  }
};

// Non lancia mai eccezioni: un errore del foglio non deve far perdere la
// richiesta del paziente. Restituisce "saved", "duplicate", "not-configured" o "failed".
export const deliverLeadToSheet = async ({ requestId, lead, details, emailSent }) => {
  const webhookUrl = (process.env.GOOGLE_SHEETS_WEBHOOK_URL || "").trim();
  const secret = (process.env.GOOGLE_SHEETS_WEBHOOK_SECRET || "").trim();
  if (!webhookUrl || !secret) return "not-configured";
  if (!validWebhookUrl(webhookUrl) || secret.length < 32) {
    console.error("Foglio richieste: configurazione del webhook non valida");
    return "failed";
  }

  const payload = {
    secret,
    requestId,
    recordType: (process.env.GOOGLE_SHEETS_RECORD_TYPE || "").trim() === "TEST" ? "TEST" : "REALE",
    provenienza: classifyProvenance(lead),
    emailInviata: emailSent === true,
    nomeCognome: text(lead.nome, 120),
    telefono: text(lead.telefono, 30),
    email: text(lead.email, 254),
    dettagli: text(details, 3000),
    messaggio: text(lead.messaggio, 3000),
    pagina: safePath(lead.currentPage) || safePath(lead.sourcePage),
    paginaIngresso: safePath(lead.landingPage),
    campagna: text(lead.utmCampaign, 300),
    idCampagna: text(lead.utmId, 64),
    idGruppoAnnunci: text(lead.utmAdgroup, 64),
    idAnnuncio: text(lead.utmContent, 64),
    parolaChiave: text(lead.utmTerm, 300),
  };

  try {
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      redirect: "follow",
      signal: AbortSignal.timeout(SHEET_TIMEOUT_MS),
    });
    const result = await response.json().catch(() => null);
    const body = result && typeof result === "object" ? result : {};

    if (!response.ok || body.ok !== true || body.requestId !== payload.requestId) {
      // Solo stato e messaggio tecnico dello script: nessun recapito nei log.
      console.error(
        "Foglio richieste: registrazione rifiutata",
        response.status,
        typeof body.error === "string" ? body.error : "",
      );
      return "failed";
    }
    return body.duplicate === true ? "duplicate" : "saved";
  } catch (error) {
    console.error(
      "Foglio richieste: richiesta non riuscita",
      error instanceof Error ? error.name : "UnknownError",
    );
    return "failed";
  }
};
