const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { dataDirectory, getDatabase, replaceDatabase } = require('./src/database');
const { handle } = require('./src/api');

const publicDirectory = path.join(__dirname, 'public');
const port = Number(process.env.PORT || 4317);
const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml'
};

function sendAutomaticBackup() {
  try {
    const backups = handle({ method: 'GET' }, new URL('http://localhost/api/backups'), {}).body;
    const todayStamp = new Date().toISOString().slice(0, 10);
    if (!backups.some(item => item.name.startsWith(`backup-${todayStamp}T`))) {
      handle({ method: 'POST' }, new URL('http://localhost/api/backups'), {});
      console.log('Backup otomatis harian telah diverifikasi.');
    }
  } catch (error) {
    console.error(`Backup otomatis gagal: ${error.message}`);
  }
}

function restoreUploadedDatabase(fileBuffer) {
  if (fileBuffer.length < 16 || fileBuffer.subarray(0, 16).toString() !== 'SQLite format 3\u0000') {
    const error = new Error('File bukan database SQLite yang valid.');
    error.status = 400;
    throw error;
  }
  const uploadedPath = path.join(dataDirectory, 'backups', `restore-${randomUUID()}.sqlite`);
  fs.writeFileSync(uploadedPath, fileBuffer, { flag: 'wx' });
  try {
    let candidate;
    let integrity;
    let tables;
    try {
      candidate = new DatabaseSync(uploadedPath, { readOnly: true });
      integrity = candidate.prepare('PRAGMA integrity_check').get().integrity_check;
      tables = candidate.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name);
    } catch {
      const error = new Error('File bukan database SQLite yang valid atau berkasnya rusak.');
      error.status = 400;
      throw error;
    } finally {
      candidate?.close();
    }
    const requiredTables = ['accounts', 'transactions', 'budgets', 'goals', 'goal_movements'];
    if (integrity !== 'ok' || requiredTables.some(table => !tables.includes(table))) {
      const error = new Error('File bukan database Ruang Finansial yang valid atau integritasnya gagal.');
      error.status = 400;
      throw error;
    }
    getDatabase().exec('PRAGMA wal_checkpoint(TRUNCATE)');
    handle({ method: 'POST' }, new URL('http://localhost/api/backups'), {});
    replaceDatabase(uploadedPath);
  } finally {
    fs.rmSync(uploadedPath, { force: true });
  }
}

function sendJson(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}

const server = http.createServer((request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  if (url.pathname.startsWith('/api/')) {
    if (url.pathname === '/api/restore-upload' && request.method === 'POST') {
      const chunks = [];
      let total = 0;
      let tooLarge = false;
      request.on('data', chunk => {
        total += chunk.length;
        if (total > 100 * 1024 * 1024) tooLarge = true;
        else if (!tooLarge) chunks.push(chunk);
      });
      request.on('end', () => {
        try {
          if (tooLarge) {
            sendJson(response, 413, { error: 'Ukuran file backup melebihi batas 100 MB.' });
            return;
          }
          if (!chunks.length) throw Object.assign(new Error('File backup kosong.'), { status: 400 });
          restoreUploadedDatabase(Buffer.concat(chunks));
          sendJson(response, 200, { restored: true });
        } catch (error) {
          sendJson(response, error.status || 500, { error: error.message });
        }
      });
      return;
    }
    let raw = '';
    request.on('data', chunk => {
      raw += chunk;
      if (raw.length > 1_000_000) request.destroy();
    });
    request.on('end', () => {
      try {
        const body = raw ? JSON.parse(raw) : {};
        const result = handle(request, url, body);
        if (result.file) {
          response.writeHead(200, {
            'Content-Type': 'application/vnd.sqlite3',
            'Content-Disposition': `attachment; filename="${path.basename(result.file)}"`
          });
          fs.createReadStream(result.file).pipe(response);
          return;
        }
        sendJson(response, result.status, result.body);
      } catch (error) {
        sendJson(response, error.status || 500, { error: error.message || 'Terjadi kesalahan pada server.' });
      }
    });
    return;
  }

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405).end();
    return;
  }
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch { response.writeHead(400).end(); return; }
  const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const file = path.resolve(publicDirectory, relativePath);
  if (!file.startsWith(`${publicDirectory}${path.sep}`) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Tidak ditemukan');
    return;
  }
  response.writeHead(200, {
    'Content-Type': contentTypes[path.extname(file)] || 'application/octet-stream',
    'Cache-Control': 'no-cache'
  });
  if (request.method === 'HEAD') response.end();
  else fs.createReadStream(file).pipe(response);
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Ruang Finansial tersedia di http://127.0.0.1:${port}`);
});

const startupBackup = setTimeout(sendAutomaticBackup, 1_000);
const scheduledBackup = setInterval(sendAutomaticBackup, 12 * 60 * 60 * 1000);
startupBackup.unref();
scheduledBackup.unref();

server.on('close', () => { clearTimeout(startupBackup); clearInterval(scheduledBackup); });