'use strict';
// Configuration lue dans l'environnement (voir .env.example).
const path = require('path');

const env = (k, d) => (process.env[k] !== undefined && process.env[k] !== '' ? process.env[k] : d);
const list = (k) => env(k, '').split(',').map((s) => s.trim()).filter(Boolean);

module.exports = {
  appName: env('APP_NAME', 'Flash RGAA'),
  port: parseInt(env('PORT', '8080'), 10),
  host: env('HOST', '0.0.0.0'),
  publicBaseUrl: env('PUBLIC_BASE_URL', 'http://localhost:8080').replace(/\/$/, ''),
  allowedOrigins: list('ALLOWED_ORIGINS'), // ex. https://www.mlcom.fr
  trustProxy: env('TRUST_PROXY', '0') === '1', // 1 si derrière Caddy/Nginx
  dataDir: path.resolve(env('DATA_DIR', path.join(__dirname, '..', 'data', 'runtime'))),

  // Accès
  standKey: env('STAND_KEY', ''), // /?stand=<clé> active le mode stand (sans limite de débit, champs internes)
  adminPassword: env('ADMIN_PASSWORD', ''), // export des leads : utilisateur "admin"

  // Moteur
  maxConcurrent: parseInt(env('MAX_CONCURRENT', '2'), 10),
  maxQueue: parseInt(env('MAX_QUEUE', '10'), 10),
  scanTimeoutMs: parseInt(env('SCAN_TIMEOUT_MS', '45000'), 10),
  rateLimitPerHour: parseInt(env('RATE_LIMIT_PER_HOUR', '8'), 10),
  retentionDays: parseInt(env('RETENTION_DAYS', '30'), 10),
  chromiumNoSandbox: env('CHROMIUM_NO_SANDBOX', '0') === '1',
  chromiumPath: env('CHROMIUM_PATH', ''),

  // E-mail (SMTP OVH : ssl0.ovh.net, port 465)
  smtp: {
    host: env('SMTP_HOST', ''),
    port: parseInt(env('SMTP_PORT', '465'), 10),
    secure: env('SMTP_SECURE', '1') === '1',
    user: env('SMTP_USER', ''),
    pass: env('SMTP_PASS', ''),
  },
  mailFrom: env('MAIL_FROM', 'L\'équipe mlcom <contact@mlcom.fr>'),
  notifyTo: env('NOTIFY_TO', ''), // boîte commerciale prévenue à chaque lead

  // Textes légaux et contact
  contactEmail: env('CONTACT_EMAIL', '[À COMPLÉTER]'),
  privacyContact: env('PRIVACY_CONTACT', '[À COMPLÉTER]'),
  leadRetention: env('LEAD_RETENTION', '[À COMPLÉTER : durée de conservation des contacts]'),
};
