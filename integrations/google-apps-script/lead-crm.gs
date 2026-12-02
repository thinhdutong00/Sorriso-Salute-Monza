/** @OnlyCurrentDoc */
// Web app associata al foglio "Sorriso e Salute Monza Thinh leads".
// Riceve le richieste già validate dal sito (api/send-lead.js) e aggiunge una riga
// nella scheda "Richieste dal sito". Va incollata nel progetto Apps Script del foglio.

const LEAD_SHEET_NAME_ = 'Richieste dal sito';
const LEAD_LOG_SHEET_NAME_ = '_Log integrazione';
const LEAD_CONFIG_SHEET_NAME_ = '_Config';
const LEAD_SITE_URL_ = 'https://sorrisoesalutemonza.it';
const LEAD_CITY_ = 'Monza';
const LEAD_TEST_PREFIX_ = 'TEST – ';
const LEAD_RECORD_TYPES_ = Object.freeze(['REALE', 'TEST']);
const LEAD_PROVENANCE_ = Object.freeze([
  'Google organico',
  'Google Ads',
  'Google Maps',
  'Diretto',
  'Altro',
  'Non rilevata',
]);

// Lo script rifiuta le richieste se un'intestazione viene rinominata o spostata.
const LEAD_HEADERS_ = Object.freeze([
  'Data',
  'Nome e cognome',
  'Telefono',
  'Email',
  'Città',
  'Provenienza',
  'Annuncio',
  'Contattato',
  'Data e ora di contatto',
  'Comunicazioni',
  'Preventivo',
  'Accettato',
]);
const LEAD_LOG_HEADERS_ = Object.freeze(['Data e ora', 'Stato', 'ID richiesta', 'Dettaglio']);
// Colonna tecnica: serve solo a non creare righe doppie.
const LEAD_ID_COLUMN_ = LEAD_HEADERS_.length + 1;
const LEAD_ID_HEADER_ = 'ID richiesta';

/**
 * Da eseguire una sola volta dall'editor, prima della distribuzione.
 * Crea il segreto condiviso con il sito e lo scrive nella scheda nascosta
 * "_Config" (cella B1) perché possa essere copiato nelle variabili di Vercel.
 * Dopo averlo copiato, la scheda "_Config" va eliminata.
 */
function configura() {
  const properties = PropertiesService.getScriptProperties();
  let secret = properties.getProperty('WEBHOOK_SECRET');
  if (!secret) {
    secret = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
    properties.setProperty('WEBHOOK_SECRET', secret);
  }
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  let configSheet = spreadsheet.getSheetByName(LEAD_CONFIG_SHEET_NAME_);
  if (!configSheet) configSheet = spreadsheet.insertSheet(LEAD_CONFIG_SHEET_NAME_);
  configSheet.getRange(1, 1, 1, 2).setValues([['WEBHOOK_SECRET', secret]]);
  configSheet.hideSheet();
}

function doPost(event) {
  let requestId = '';
  let spreadsheet = null;
  let lock;
  try {
    const payload = JSON.parse(event && event.postData && event.postData.contents || '');
    requestId = typeof payload.requestId === 'string' ? payload.requestId : '';
    validatePayload_(payload);

    const expectedSecret = PropertiesService.getScriptProperties().getProperty('WEBHOOK_SECRET');
    if (!expectedSecret || !secureEquals_(payload.secret, expectedSecret)) {
      throw new Error('Autorizzazione non valida.');
    }

    spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
    if (!spreadsheet) throw new Error('Foglio non configurato.');
    lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) throw new Error('Integrazione temporaneamente occupata.');

    const sheet = spreadsheet.getSheetByName(LEAD_SHEET_NAME_);
    if (!sheet) throw new Error('Scheda richieste non trovata.');
    verifyHeaders_(sheet, LEAD_HEADERS_);
    ensureIdColumn_(sheet);

    const lastRow = sheet.getLastRow();
    if (lastRow > 1) {
      const existing = sheet
        .getRange(2, LEAD_ID_COLUMN_, lastRow - 1, 1)
        .createTextFinder(payload.requestId)
        .matchCase(true)
        .matchEntireCell(true)
        .findNext();
      if (existing) {
        tryAppendLog_(spreadsheet, 'DUPLICATO', payload.requestId, 'Richiesta già presente; nessuna nuova riga creata.');
        return jsonResponse_({ ok: true, requestId: payload.requestId, duplicate: true });
      }
    }

    const insertedRow = lastRow + 1;
    sheet.appendRow(mapPayloadToRow_(payload, new Date()).concat(payload.requestId));
    try {
      copyRowRules_(sheet, insertedRow);
      sheet.getRange(insertedRow, 1).setNumberFormat('dd/mm/yyyy hh:mm');
      sheet.getRange(insertedRow, 3).setNumberFormat('@');
      sheet.getRange(insertedRow, 9).setNumberFormat('dd/mm/yyyy hh:mm');
      SpreadsheetApp.flush();
    } catch (error) {
      console.error('Formattazione riga non riuscita', internalErrorMessage_(error));
    }
    sortNewestFirst_(sheet);
    const emailNote = payload.emailInviata ? '' : ' Email allo studio non inviata.';
    tryAppendLog_(spreadsheet, 'OK', payload.requestId, `Richiesta creata come ${payload.recordType}; elenco ordinato per data decrescente.${emailNote}`);
    return jsonResponse_({ ok: true, requestId: payload.requestId, duplicate: false });
  } catch (error) {
    const safeMessage = safeErrorMessage_(error);
    console.error('Webhook request failed', safeMessage);
    if (spreadsheet) tryAppendLog_(spreadsheet, 'ERRORE', requestId, safeMessage);
    return jsonResponse_({ ok: false, requestId: requestId || null, duplicate: false, error: safeMessage });
  } finally {
    if (lock && lock.hasLock()) lock.releaseLock();
  }
}

// Controllo di stato: non espone dati delle richieste.
function doGet() {
  let sheetReady = false;
  try {
    sheetReady = !!SpreadsheetApp.getActiveSpreadsheet().getSheetByName(LEAD_SHEET_NAME_);
  } catch (_error) {
    sheetReady = false;
  }
  return jsonResponse_({
    ok: true,
    service: 'sorriso-salute-monza-leads',
    sheetReady,
    secretConfigured: !!PropertiesService.getScriptProperties().getProperty('WEBHOOK_SECRET'),
  });
}

function validatePayload_(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Payload non valido.');
  if (typeof payload.secret !== 'string' || payload.secret.length < 32) throw new Error('Segreto non valido.');
  if (typeof payload.requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(payload.requestId)) {
    throw new Error('ID richiesta non valido.');
  }
  if (LEAD_RECORD_TYPES_.indexOf(payload.recordType) === -1) throw new Error('Tipo record non valido.');
  if (LEAD_PROVENANCE_.indexOf(payload.provenienza) === -1) throw new Error('Provenienza non valida.');
  // Se il sito non lo indica, l'email si considera inviata.
  payload.emailInviata = payload.emailInviata !== false;

  const fields = {
    nomeCognome: 120,
    telefono: 30,
    email: 254,
    dettagli: 3000,
    messaggio: 3000,
    pagina: 500,
    paginaIngresso: 500,
    campagna: 300,
    idCampagna: 64,
    idGruppoAnnunci: 64,
    idAnnuncio: 64,
    parolaChiave: 300,
  };
  Object.keys(fields).forEach((key) => {
    const value = payload[key] == null ? '' : payload[key];
    if (typeof value !== 'string' || value.length > fields[key] || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
      throw new Error('Campo non valido.');
    }
    payload[key] = value;
  });
  if (payload.nomeCognome.length < 2 || payload.telefono.replace(/\D/g, '').length < 6) throw new Error('Recapiti non validi.');
  [payload.pagina, payload.paginaIngresso].forEach((page) => {
    if (page && (!page.startsWith('/') || page.startsWith('//') || /[?#]/.test(page))) throw new Error('Pagina non valida.');
  });
}

function verifyHeaders_(sheet, expected) {
  if (sheet.getLastColumn() < expected.length) throw new Error('Intestazioni foglio non valide.');
  const actual = sheet.getRange(1, 1, 1, expected.length).getDisplayValues()[0];
  if (actual.some((value, index) => value !== expected[index])) throw new Error('Intestazioni foglio non valide.');
}

function ensureIdColumn_(sheet) {
  if (sheet.getMaxColumns() < LEAD_ID_COLUMN_) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), LEAD_ID_COLUMN_ - sheet.getMaxColumns());
  }
  const headerRange = sheet.getRange(1, LEAD_ID_COLUMN_);
  const header = headerRange.getDisplayValue();
  if (header && header !== LEAD_ID_HEADER_) throw new Error('Intestazioni foglio non valide.');
  if (!header) headerRange.setValue(LEAD_ID_HEADER_);
}

function campaignLabel_(payload) {
  const campaign = payload.campagna.trim();
  const campaignId = payload.idCampagna.trim();
  if (campaign && campaignId && campaign !== campaignId) return `${campaign} (${campaignId})`;
  return campaign || campaignId;
}

// Google Ads: nome o ID dell'annuncio. Altri canali: pagina di ingresso.
function adOrPageLabel_(payload) {
  if (payload.provenienza === 'Google Ads') {
    const ad = payload.idAnnuncio.trim();
    if (ad) return /^\d+$/.test(ad) ? `Google Ads · ID ${ad}` : ad;
    const campaign = campaignLabel_(payload);
    return campaign ? `Campagna: ${campaign}` : 'Google Ads';
  }
  const path = String(payload.paginaIngresso || payload.pagina || '').trim();
  return path ? `${LEAD_SITE_URL_}${path}` : '';
}

function communications_(payload) {
  return [
    payload.emailInviata ? '' : 'ATTENZIONE: email allo studio non inviata',
    payload.dettagli,
    payload.parolaChiave ? `Parola chiave: ${payload.parolaChiave}` : '',
    payload.messaggio ? `Messaggio: ${payload.messaggio}` : '',
  ].filter(Boolean).join('\n');
}

function mapPayloadToRow_(payload, receivedAt) {
  // Le righe di prova si riconoscono dal nome: sono evidenziate e fuori dal riepilogo.
  const name = payload.recordType === 'TEST' ? `${LEAD_TEST_PREFIX_}${payload.nomeCognome}` : payload.nomeCognome;
  return [
    receivedAt,
    name,
    payload.telefono,
    payload.email,
    LEAD_CITY_,
    payload.provenienza,
    adOrPageLabel_(payload),
    'No',
    '',
    communications_(payload),
    'Non ancora inviato',
    '',
  ].map(sanitizeCell_);
}

function sortNewestFirst_(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow <= 2) return;
  // Esclude l'intestazione e sposta tutta la riga, incluso l'ID tecnico.
  sheet.getRange(2, 1, lastRow - 1, sheet.getLastColumn()).sort({ column: 1, ascending: false });
  SpreadsheetApp.flush();
}

function copyRowRules_(sheet, insertedRow) {
  if (insertedRow <= 2) return;
  const template = sheet.getRange(2, 1, 1, LEAD_HEADERS_.length);
  const target = sheet.getRange(insertedRow, 1, 1, LEAD_HEADERS_.length);
  template.copyTo(target, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
  target.setDataValidations(template.getDataValidations());
}

function tryAppendLog_(spreadsheet, status, requestId, detail) {
  try {
    let logSheet = spreadsheet.getSheetByName(LEAD_LOG_SHEET_NAME_);
    if (!logSheet) {
      logSheet = spreadsheet.insertSheet(LEAD_LOG_SHEET_NAME_);
      logSheet.getRange(1, 1, 1, LEAD_LOG_HEADERS_.length).setValues([LEAD_LOG_HEADERS_]);
      logSheet.setFrozenRows(1);
      logSheet.hideSheet();
    }
    const row = Math.max(logSheet.getLastRow() + 1, 2);
    logSheet.getRange(row, 1, 1, LEAD_LOG_HEADERS_.length).setValues([[new Date(), status, requestId || '', detail]]);
    logSheet.getRange(row, 1).setNumberFormat('dd/mm/yyyy hh:mm:ss');
    return true;
  } catch (error) {
    // Il log non deve mascherare la risposta del webhook.
    console.error('Log integrazione non disponibile', internalErrorMessage_(error));
    return false;
  }
}

// I valori che iniziano come formule vengono salvati come testo.
function sanitizeCell_(value) {
  if (typeof value !== 'string') return value;
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

function secureEquals_(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  let difference = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    difference |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0);
  }
  return difference === 0;
}

function safeErrorMessage_(error) {
  const allowed = new Set([
    'Payload non valido.',
    'Segreto non valido.',
    'ID richiesta non valido.',
    'Tipo record non valido.',
    'Provenienza non valida.',
    'Campo non valido.',
    'Recapiti non validi.',
    'Pagina non valida.',
    'Autorizzazione non valida.',
    'Foglio non configurato.',
    'Integrazione temporaneamente occupata.',
    'Scheda richieste non trovata.',
    'Intestazioni foglio non valide.',
  ]);
  return error && allowed.has(error.message) ? error.message : 'Errore interno del webhook.';
}

function internalErrorMessage_(error) {
  if (!error) return 'Errore senza dettagli.';
  return error.stack || error.message || String(error);
}

function jsonResponse_(body) {
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
}
