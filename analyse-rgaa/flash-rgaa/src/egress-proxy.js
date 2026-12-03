'use strict';
/**
 * Proxy de sortie filtrant (anti-SSRF).
 *
 * Chromium est lancé avec ce proxy pour TOUTES ses requêtes (HTTP, HTTPS,
 * WebSocket, redirections, iframes, loopback compris). Pour chaque connexion :
 *   1. seuls les ports 80 et 443 sont autorisés ;
 *   2. le nom d'hôte est résolu ici, une seule fois ;
 *   3. toute adresse non publique (privée, loopback, link-local 169.254.x.x,
 *      métadonnées cloud, CGNAT, multicast, réservée…) est refusée ;
 *   4. la connexion est ouverte vers l'IP vérifiée (pas de second DNS :
 *      protège du DNS rebinding).
 * Le proxy n'écoute que sur 127.0.0.1.
 */
const http = require('http');
const net = require('net');
const dns = require('dns').promises;
const ipaddr = require('ipaddr.js');

const ALLOWED_PORTS = new Set([80, 443]);
const BLOCKED_SUFFIXES = ['.local', '.localhost', '.internal', '.lan', '.home', '.corp', '.intranet'];

function isPublicIp(ip) {
  let addr;
  try { addr = ipaddr.parse(ip); } catch { return false; }
  if (addr.kind() === 'ipv6' && addr.isIPv4MappedAddress()) addr = addr.toIPv4Address();
  return addr.range() === 'unicast';
}

/** Résout un hôte et renvoie une IP publique, ou lève une erreur. */
async function resolvePublic(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) {
    throw Object.assign(new Error('Hôte non autorisé'), { code: 'BLOCKED_HOST' });
  }
  if (net.isIP(host)) {
    if (!isPublicIp(host)) throw Object.assign(new Error('Adresse non publique'), { code: 'BLOCKED_IP' });
    return host;
  }
  const records = await dns.lookup(host, { all: true, verbatim: true });
  if (!records.length) throw Object.assign(new Error('Hôte introuvable'), { code: 'ENOTFOUND' });
  // Si UNE des adresses est privée, on refuse tout (anti-contournement).
  if (records.some((r) => !isPublicIp(r.address))) {
    throw Object.assign(new Error('Adresse non publique'), { code: 'BLOCKED_IP' });
  }
  return records[0].address;
}

function startEgressProxy({ log = () => {} } = {}) {
  const server = http.createServer(async (req, res) => {
    // Requête HTTP en clair via proxy : req.url est une URL absolue.
    let target;
    try { target = new URL(req.url); } catch { res.writeHead(400).end(); return; }
    const port = Number(target.port || 80);
    if (target.protocol !== 'http:' || !ALLOWED_PORTS.has(port)) { res.writeHead(403).end(); return; }
    let ip;
    try { ip = await resolvePublic(target.hostname); } catch (e) { log('blocked', target.hostname, e.code); res.writeHead(403).end(); return; }
    const headers = { ...req.headers, host: target.host };
    delete headers['proxy-connection'];
    const upstream = http.request({ host: ip, port, method: req.method, path: target.pathname + target.search, headers, timeout: 20000 }, (up) => {
      res.writeHead(up.statusCode || 502, up.headers);
      up.pipe(res);
    });
    upstream.on('timeout', () => upstream.destroy());
    upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(upstream);
  });

  // Tunnels HTTPS / WSS
  server.on('connect', async (req, clientSocket, head) => {
    const m = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(req.url || '');
    const port = m ? Number(m[2]) : 0;
    if (!m || !ALLOWED_PORTS.has(port)) { clientSocket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    let ip;
    try { ip = await resolvePublic(m[1]); } catch (e) { log('blocked', m[1], e.code); clientSocket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    const upstream = net.connect({ host: ip, port }, () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.setTimeout(30000, () => upstream.destroy());
    upstream.on('error', () => clientSocket.destroy());
    clientSocket.on('error', () => upstream.destroy());
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

module.exports = { startEgressProxy, resolvePublic, isPublicIp };
