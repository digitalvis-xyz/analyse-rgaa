'use strict';
/** Envoi d'e-mails via SMTP (OVH : ssl0.ovh.net:465). Sans configuration SMTP, rien n'est envoyé. */
const nodemailer = require('nodemailer');
const config = require('./config');

let transport = null;
if (config.smtp.host) {
  transport = nodemailer.createTransport({
    host: config.smtp.host, port: config.smtp.port, secure: config.smtp.secure,
    auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
  });
}

async function send({ to, subject, text, html, replyTo }) {
  if (!transport || !to) { console.log('[mail] SMTP non configuré, envoi ignoré :', subject); return false; }
  try {
    await transport.sendMail({ from: config.mailFrom, to, subject, text, html, replyTo });
    return true;
  } catch (e) {
    console.error('[mail] échec :', e.message);
    return false;
  }
}

module.exports = { send, enabled: () => Boolean(transport) };
