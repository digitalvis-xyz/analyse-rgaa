'use strict';
/** Stockage fichier : résultats d'analyse (purgés après N jours) et leads (CSV). */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');

const SCANS = path.join(config.dataDir, 'scans');
const LEADS = path.join(config.dataDir, 'leads.csv');
fs.mkdirSync(SCANS, { recursive: true });

const newId = () => crypto.randomBytes(16).toString('hex'); // 128 bits, non devinable
const validId = (id) => /^[a-f0-9]{32}$/.test(String(id || ''));

function saveScan(id, data) {
  fs.writeFileSync(path.join(SCANS, `${id}.json`), JSON.stringify(data));
}
function getScan(id) {
  if (!validId(id)) return null;
  try { return JSON.parse(fs.readFileSync(path.join(SCANS, `${id}.json`), 'utf8')); } catch { return null; }
}
function updateScan(id, patch) {
  const s = getScan(id); if (!s) return null;
  const next = { ...s, ...patch }; saveScan(id, next); return next;
}
function screenshotPath(id) {
  if (!validId(id)) return null;
  const p = path.join(SCANS, `${id}.jpg`);
  return fs.existsSync(p) ? p : null;
}
function findByReportToken(token) {
  if (!validId(token)) return null;
  // Index léger : le jeton de rapport est stocké dans un fichier pointeur.
  try { const id = fs.readFileSync(path.join(SCANS, `r-${token}.ptr`), 'utf8').trim(); return getScan(id); } catch { return null; }
}
function linkReportToken(token, id) {
  fs.writeFileSync(path.join(SCANS, `r-${token}.ptr`), id);
}

const LEAD_COLUMNS = ['date', 'source', 'nom', 'email', 'etablissement', 'fonction', 'recontact', 'interet', 'note', 'site_analyse', 'anomalies', 'a_verifier', 'rapport'];
const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // neutralise l'injection de formules (Excel / LibreOffice)
  return '"' + s.replace(/"/g, '""') + '"';
};
function appendLead(lead) {
  const isNew = !fs.existsSync(LEADS);
  const line = LEAD_COLUMNS.map((k) => csvCell(lead[k])).join(';') + '\n';
  fs.appendFileSync(LEADS, (isNew ? '﻿' + LEAD_COLUMNS.join(';') + '\n' : '') + line);
}
function leadsCsv() { return fs.existsSync(LEADS) ? fs.readFileSync(LEADS) : Buffer.from('﻿' + LEAD_COLUMNS.join(';') + '\n'); }

/** Supprime les analyses (et captures) plus anciennes que la durée de rétention. */
function purge() {
  const limit = Date.now() - config.retentionDays * 86400000;
  let n = 0;
  for (const f of fs.readdirSync(SCANS)) {
    const p = path.join(SCANS, f);
    try { if (fs.statSync(p).mtimeMs < limit) { fs.unlinkSync(p); n++; } } catch { /* ignore */ }
  }
  return n;
}

module.exports = { newId, validId, saveScan, getScan, updateScan, screenshotPath, findByReportToken, linkReportToken, appendLead, leadsCsv, purge };
