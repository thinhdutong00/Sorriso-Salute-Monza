# Foglio Google delle richieste

Ogni richiesta inviata dai moduli del sito viene spedita via email (Resend) e registrata nel foglio privato **Sorriso e Salute Monza Thinh leads**, scheda `Richieste dal sito`:
https://docs.google.com/spreadsheets/d/1vYklvN33eHghgxe30p6bluJxV50cHls0yPPEMnNge78/edit

## Percorso

1. I moduli inviano a `POST /api/send-lead` le risposte e la provenienza raccolta da `src/scripts/leadAttribution.ts`.
2. `api/send-lead.js` invia l'email e poi chiama la web app Apps Script (`lib/lead-sheet.js`).
3. Lo script `integrations/google-apps-script/lead-crm.gs`, associato al foglio, aggiunge la riga e scrive l'esito nella scheda nascosta `_Log integrazione`.

La riga viene scritta anche quando l'email non parte (per esempio a quota Resend esaurita): in quel caso `Comunicazioni` inizia con `ATTENZIONE: email allo studio non inviata` e il paziente vede comunque l'errore di invio. Se il foglio non risponde, l'email parte lo stesso e l'errore finisce nei log della funzione Vercel. Senza variabili configurate il sito continua a inviare solo l'email.

## Colonne

`Data`, `Nome e cognome`, `Telefono`, `Email`, `Città`, `Provenienza`, `Annuncio`, `Contattato`, `Data e ora di contatto`, `Comunicazioni`, `Preventivo`, `Accettato`, più la colonna tecnica `ID richiesta`.

Le prime sette e `Comunicazioni` sono compilate dal sito. `Contattato`, `Data e ora di contatto`, `Preventivo` e `Accettato` sono della segreteria. Le intestazioni non vanno rinominate o spostate: lo script rifiuta le richieste se non corrispondono. La scheda `Riepilogo` conta le richieste per mese e provenienza ed esclude le righe di prova.

`Provenienza` vale Google Ads, Google organico, Google Maps, Diretto, Altro o Non rilevata. `Annuncio` mostra l'ID dell'annuncio (`utm_content`) o la campagna per Google Ads e la pagina di ingresso per gli altri canali. Il valore dei click ID non viene salvato. `Città` è sempre `Monza`: i moduli non chiedono la città del paziente.

## Attivazione

1. Nel foglio: Estensioni > Apps Script, incollare `lead-crm.gs`, eseguire una volta `configura` e autorizzare.
2. Distribuire come app web (esecuzione come proprietario, accesso a chiunque) e copiare l'URL `/exec`.
3. Impostare le variabili su Vercel e rifare il deploy. Il segreto è nella cella B1 della scheda nascosta `_Config`, che poi va eliminata.

| Variabile | Valore |
| --- | --- |
| `GOOGLE_SHEETS_WEBHOOK_URL` | URL `/exec` della distribuzione web di Apps Script |
| `GOOGLE_SHEETS_WEBHOOK_SECRET` | Segreto creato dalla funzione `configura` dello script |
| `GOOGLE_SHEETS_RECORD_TYPE` | `REALE` in Production, `TEST` in Preview |

In Preview il nome inizia con `TEST – `: la riga è evidenziata in giallo e non entra nel riepilogo.

## Dati personali

Il foglio contiene recapiti e informazioni sanitarie riferite dai pazienti: deve restare privato e condiviso solo con chi gestisce le richieste. L'informativa privacy del sito va aggiornata per citare Google come fornitore.
