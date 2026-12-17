/**
 * server.js — Lensvia Server
 * Servidor local HTTP + Socket.IO de señalización con QR
 */

const express = require('express');
const http = require('http');
const https = require('https');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const QRCode = require('qrcode');

const app = express();
let PORT = parseInt(process.env.PORT || 3000, 10);

// Marcas de identidad: permiten saber si el puerto :3000 lo tiene Lensvia o
// cualquier otro programa (y así no abrir la ventana contra un proceso ajeno).
const APP_TAG = 'lensvia';

// ─── Get local IP ──────────────────────────────────────────────
// Nombres de adaptadores que casi nunca son la red local real
// (VPNs, virtualizacion, Bluetooth, etc.) → se puntúan más bajo.
const VIRTUAL_ADAPTER_RE = /vpn|virtual|vmware|virtualbox|hyper|docker|tailscale|zerotier|pritunl|bluetooth|pan|tun|tap|vethernet|loopback_turbo|sstp/i;

function getLocalIPs() {
    const interfaces = os.networkInterfaces();
    const ips = [];
    for (const name of Object.keys(interfaces)) {
        for (const iface of interfaces[name]) {
            if (iface.family === 'IPv4' && !iface.internal) {
                ips.push({ name, addr: iface.address });
            }
        }
    }
    return ips;
}

function ipScore(entry) {
    let score = 0;
    // Las IPs link-local (169.254.x.x, APIPA) no se pueden rutear → puntuación mínima.
    if (entry.addr.startsWith('169.254.')) score -= 100;
    // Preferir rangos privados LAN típicos sobre otras redes.
    if (/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(entry.addr)) score += 20;
    // Penalizar adaptadores virtuales (VPN, virtualización, Bluetooth PAN, etc.).
    if (VIRTUAL_ADAPTER_RE.test(entry.name)) score -= 30;
    return score;
}

function bestLocalIP() {
    const candidates = getLocalIPs();
    if (!candidates.length) return '127.0.0.1';
    // Ordenar por puntuación descendente; empate → el que liste el SO primero.
    candidates.sort((a, b) => ipScore(b) - ipScore(a));
    return candidates[0].addr;
}

// IP calculada EN VIVO en cada petición: así, si el usuario cambia de red
// (y de IP) mientras el servidor sigue corriendo, el QR siempre refleja la IP
// actual y la conexión del iPhone sigue funcionando.
function getServerIP() {
    return bestLocalIP();
}

const LOCAL_IP = bestLocalIP();

// ─── Servidor ─────────────────────────────────────────────────
// La cámara en el navegador del iPhone SOLO funciona en un origen HTTPS de
// confianza. El QR abre la página por HTTP (para que Safari no enseñe el aviso
// de "sitio no seguro"); la propia página comprueba si el certificado ya es de
// confianza y salta sola al HTTPS. La CA se instala una vez con un perfil
// (.mobileconfig) y el servidor firma su certificado con ella.
const certsDir = require('./certs').getCertsDir();
let caInfo = null;
let certInfo = null;
let certIp = null;

function certIps() {
    const ips = [getServerIP(), ...getLocalIPs().map(i => i.addr)];
    return [...new Set(ips.filter(Boolean))];
}

function loadCertificates() {
    try {
        const { ensureCa, ensureServerCert } = require('./certs');
        caInfo = ensureCa(certsDir);
        certInfo = ensureServerCert(certsDir, caInfo, certIps());
        certIp = getServerIP();
        return certInfo;
    } catch (e) {
        console.warn('[certs] no se pudo preparar el certificado:', e.message);
        return null;
    }
}

const HTTP_ONLY = process.env.LENSVIA_HTTP_ONLY === '1';
let server;
if (!HTTP_ONLY) {
    const cert = loadCertificates();
    if (cert) {
        server = https.createServer({ key: cert.keyPem, cert: cert.certPem }, app);
        console.log('🔒 HTTPS activo (certificado firmado por la CA de Lensvia)');
    }
}
if (!server) {
    server = http.createServer(app);
    console.log('⚠️  Modo HTTP (la cámara del navegador móvil no funcionará)');
}

function getProtocol() {
    return server instanceof https.Server ? 'https' : 'http';
}

// ─── Socket.IO ─────────────────────────────────────────────────
// CORS restringido: solo se acepta el origen de esta misma máquina (la app
// nativa no envía Origin y también se acepta). Antes era '*', que permitía que
// cualquier web de la LAN se conectara a la señalización.
function corsOriginAllowed(origin, cb) {
    if (!origin) return cb(null, true);
    let host;
    try { host = new URL(origin).hostname; } catch (e) { return cb(null, false); }
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return cb(null, true);
    // El teléfono entra con la IP local del PC (el QR la genera este server).
    if (getLocalIPs().some(i => i.addr === host)) return cb(null, true);
    cb(null, false);
}

// 20 MB: basta para un frame NV12 4K (12.4 MB). Antes eran 100 MB por mensaje,
// lo que permitía agotar la memoria desde la LAN con pocos paquetes.
const MAX_FRAME_BYTES = 20 * 1024 * 1024;

const io = new Server(server, {
    cors: { origin: corsOriginAllowed },
    maxHttpBufferSize: MAX_FRAME_BYTES,
    pingTimeout: 20000
});

// HTTP fallback server (for the native iPhone app: no TLS needed on LAN)
let HTTP_PORT = parseInt(process.env.HTTP_PORT || 3001, 10);
const httpFallbackServer = http.createServer(app);
const ioHttp = new Server(httpFallbackServer, {
    cors: { origin: corsOriginAllowed },
    maxHttpBufferSize: MAX_FRAME_BYTES,
    pingTimeout: 20000
});

// ─── Static Files ──────────────────────────────────────────────
app.use(express.static(path.join(__dirname, 'public')));
// El manifest y el ícono de iOS piden /assets/icon.png, pero los iconos viven
// en la raíz del proyecto (no en public/). Sin esto salían 404 y el ícono de
// la app instalada y el manifest quedaban rotos.
app.use('/assets', express.static(path.join(__dirname, 'assets')));
// Límite de JSON: por defecto son 100 KB, suficiente para estas rutas y evita
// que un cliente de la LAN mande cuerpos gigantes.
app.use(express.json({ limit: '256kb' }));

// Cabeceras de seguridad básicas (antes no había ninguna).
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
});

// ¿La petición viene de esta misma máquina? (no de la LAN)
function isLoopbackReq(req) {
    const addr = req.socket.remoteAddress || '';
    return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

// Control de peticiones por IP: frena a quien intente repetir llamadas.
const apiHits = new Map();
function rateLimited(req, max, windowMs) {
    const key = req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const rec = apiHits.get(key);
    if (!rec || now - rec.start > windowMs) {
        apiHits.set(key, { start: now, n: 1 });
        if (apiHits.size > 500) apiHits.clear();
        return false;
    }
    rec.n++;
    return rec.n > max;
}
setInterval(() => apiHits.clear(), 60 * 1000).unref();

// Las rutas que controlan la cámara o filtran información solo se atienden si
// la petición viene del propio PC (el escritorio las llama en relative URL).
// Desde el móvil solo se sirven páginas estáticas y la señalización.
function localOnly(req, res, next) {
    if (!isLoopbackReq(req)) {
        return res.status(403).json({ error: 'Solo disponible desde el equipo donde corre Lensvia' });
    }
    next();
}

// ─── Routes ────────────────────────────────────────────────────

// Desktop UI (default)
app.get('/', (req, res) => {
    res.redirect('/desktop/');
});

// Mobile UI
app.get('/mobile/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'mobile', 'index.html'));
});

// Desktop UI
app.get('/desktop/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'desktop', 'index.html'));
});

// OBS clean view
app.get('/obs/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'obs', 'index.html'));
});

// Perfil de confianza para iOS: instala la CA de Lensvia en el móvil para que
// Safari acepte el HTTPS del servidor local (sin esto, la cámara no arranca
// en el navegador del iPhone). Se sirve por HTTP desde la LAN porque el perfil
// tiene que descargarlo el propio iPhone sin avisos de certificado.
app.get('/Lensvia-Trust.mobileconfig', (req, res) => {
    if (!caInfo) {
        return res.status(503).send('La CA de Lensvia aún no está lista');
    }
    const { buildMobileConfig } = require('./certs');
    res.set('Content-Type', 'application/x-apple-aspen-config');
    res.set('Content-Disposition', 'attachment; filename="Lensvia-Trust.mobileconfig"');
    res.send(buildMobileConfig(caInfo.caCert));
});

// URL y QR del perfil de confianza (el escritorio y la página móvil pueden
// ofrecerlo sin tener que teclear nada).
app.get('/api/trust', localOnly, async (req, res) => {
    if (!caInfo) {
        return res.status(503).json({ error: 'La CA de Lensvia aún no está lista' });
    }
    try {
        const ip = getServerIP();
        const url = `http://${ip}:${HTTP_PORT}/Lensvia-Trust.mobileconfig`;
        const qr = await QRCode.toDataURL(url, { width: 220, margin: 2 });
        res.json({ url, qr });
    } catch (err) {
        res.status(500).json({ error: 'No se pudo generar el QR' });
    }
});

// Comprobación de confianza del certificado. La página móvil (que se abre por
// HTTP) carga esto en un iframe; si el certificado ya es de confianza el iframe
// carga y avisa al padre, que salta solo al HTTPS. Si no lo es, el iframe falla
// en silencio y la página muestra los pasos para instalar el perfil.
app.get('/trust-check', (req, res) => {
    // Sin esta cabecera no deja embeber el iframe desde el origen HTTP.
    res.removeHeader('X-Frame-Options');
    res.type('html').send(
        '<!doctype html><meta charset="utf-8"><title>Lensvia</title>' +
        '<script>try{parent.postMessage({lensviaTrust:"ok"},"*")}catch(e){}</script>' +
        '<body style="font:13px system-ui;color:#666;margin:12px">Certificado correcto</body>'
    );
});

// QR Code API
app.get('/api/qrcode/:room', localOnly, async (req, res) => {
    const room = req.params.room;
    if (rateLimited(req, 120, 60 * 1000)) {
        return res.status(429).json({ error: 'Demasiadas peticiones' });
    }
    // La IP se recalcula en vivo para que refleje la red actual.
    // Si el puerto HTTP auxiliar está cambiando de puerto (ocupado por un
    // proceso viejo), se espera a que termine antes de generar el QR.
    if (!httpFallbackServer.listening) {
        await new Promise((resolve) => {
            let done = false;
            const finish = () => { if (!done) { done = true; resolve(); } };
            httpFallbackServer.once('listening', finish);
            setTimeout(finish, 1500);
        });
    }
    const ip = getServerIP();
    const roomInfo = rooms.get(room);
    const key = roomInfo ? roomInfo.secret : '';
    const pin = roomInfo && roomInfo.pin ? roomInfo.pin : '';
    // El escritorio manda su idioma para que el móvil abra ya traducido.
    const langParam = typeof req.query.lang === 'string' ? req.query.lang.slice(0, 12) : '';
    const langQuery = langParam ? `&lang=${encodeURIComponent(langParam)}` : '';
    // El QR abre el puerto HTTP auxiliar a propósito: así Safari nunca enseña
    // el aviso de "sitio no seguro". La página móvil comprueba el certificado
    // y salta sola al HTTPS (con la misma sala y clave) cuando ya es de
    // confianza. La app nativa también usa este mismo puerto HTTP.
    const entryUrl = `http://${ip}:${HTTP_PORT}/mobile/?room=${room}&key=${encodeURIComponent(key)}${langQuery}`;
    try {
        const opts = { width: 300, margin: 2, color: { dark: '#000000', light: '#ffffff' } };
        const qr = await QRCode.toDataURL(entryUrl, opts);
        res.json({ qr, url: entryUrl, appQr: qr, appUrl: entryUrl, webQr: qr, webUrl: entryUrl, key, pin });
    } catch (err) {
        res.status(500).json({ error: 'Failed to generate QR code' });
    }
});

// Puerto principal. No revela IP ni datos del equipo, por eso sí se puede
// consultar desde la red local.
app.get('/api/port', (req, res) => {
    res.json({ port: PORT });
});

// Server info API
app.get('/api/info', localOnly, (req, res) => {
    res.json({
        app: APP_TAG,
        ip: getServerIP(),
        ips: getLocalIPs().map(c => c.addr),
        port: PORT,
        protocol: getProtocol(),
        httpPort: HTTP_PORT,
        version: require('./package.json').version
    });
});

// ─── Virtual Camera (Lensvia DirectShow filter) ─────────
// Feeds the "Lensvia" virtual camera (obs-virtualsource.dll)
// through the OBSVirtualCamVideo shared-memory queue. The vcam-feed
// helper creates the queue and writes NV12 frames received on stdin.
const VCAM_PATH = path.join(__dirname, 'vcam-feed', 'vcam-feed.exe');
let vcam = { active: false, proc: null, w: 0, h: 0, fps: 0 };

// El filtro DirectShow que realmente muestra el vídeo es el de OBS Studio
// (obs-virtualsource.dll): sin él, el feeder puede escribir en la cola de
// memoria compartida pero no aparece ninguna cámara en el sistema, y el
// usuario ve "Lensvia" en el desplegable de Teams y no funciona.
const OBS_VCAM_CLSID = '{A3FCE0F5-3493-419F-958A-ABA1250EC20B}';

function vcamFilterInfo() {
    const result = { installed: false, name: '', path: '' };
    try {
        const { execFileSync } = require('child_process');
        const out = execFileSync('reg', ['query', `HKCR\\CLSID\\${OBS_VCAM_CLSID}`, '/ve'], {
            encoding: 'utf8',
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'ignore']
        });
        const m = out.match(/REG_SZ\s+(.+)/);
        if (m) result.name = m[1].trim();
        const out2 = execFileSync('reg', ['query', `HKCR\\CLSID\\${OBS_VCAM_CLSID}\\InprocServer32`, '/ve'], {
            encoding: 'utf8',
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'ignore']
        });
        const m2 = out2.match(/REG_SZ\s+(.+)/);
        if (m2) result.path = m2[1].trim();
        result.installed = true;
    } catch (e) {
        // No está instalado: se comprueba también el archivo habitual.
        const candidates = [
            'C:\\Program Files\\obs-studio\\bin\\64bit\\obs-virtualsource.dll',
            path.join(process.env.LOCALAPPDATA || '', 'Programs', 'obs-studio', 'bin', '64bit', 'obs-virtualsource.dll')
        ];
        for (const c of candidates) {
            if (c && fs.existsSync(c)) {
                result.installed = true;
                result.path = c;
                result.name = 'OBS Virtual Camera';
                break;
            }
        }
    }
    return result;
}

function startVcam(w, h, fps) {
    if (vcam.active) {
        return { ok: false, error: 'La cámara virtual ya está activa' };
    }
    if (!fs.existsSync(VCAM_PATH)) {
        return { ok: false, error: 'vcam-feed.exe no encontrado' };
    }
    const proc = spawn(VCAM_PATH, ['--w', String(w), '--h', String(h), '--fps', String(fps)], {
        stdio: ['pipe', 'ignore', 'pipe'],
        windowsHide: true
    });
    proc.stderr.on('data', (d) => console.log('[vcam] ' + String(d).trim()));
    proc.on('exit', (code) => {
        console.log(`[vcam] feeder exited (${code})`);
        if (vcam.proc === proc) {
            vcam.active = false;
            vcam.proc = null;
        }
    });
    proc.on('error', (err) => {
        console.error('[vcam] feeder error:', err);
        if (vcam.proc === proc) {
            vcam.active = false;
            vcam.proc = null;
        }
    });
    vcam = { active: true, proc, w, h, fps };
    console.log(`[vcam] started ${w}x${h} @${fps}fps`);
    return { ok: true };
}

function stopVcam() {
    if (!vcam.active || !vcam.proc) {
        vcam.active = false;
        return;
    }
    const proc = vcam.proc;
    vcam.active = false;
    vcam.proc = null;
    try { proc.stdin.end(); } catch { /* already closed */ }
    // Fallback kill if the feeder doesn't exit on EOF within 2s
    setTimeout(() => {
        try { proc.kill(); } catch { /* already gone */ }
    }, 2000);
    console.log('[vcam] stopped');
}

// Límites reales de la cámara virtual: antes solo se comprobaba que los valores
// fueran "veraces", así que un POST con w=h=100000 pedía 15 GB de memoria al
// proceso hijo y lo tumbaba.
const VCAM_MIN = 16;
const VCAM_MAX = 7680;
const VCAM_FPS_MIN = 1;
const VCAM_FPS_MAX = 120;

function validDim(v) {
    return Number.isInteger(v) && v >= VCAM_MIN && v <= VCAM_MAX && v % 2 === 0;
}
function validFps(v) {
    return Number.isInteger(v) && v >= VCAM_FPS_MIN && v <= VCAM_FPS_MAX;
}

app.post('/api/virtualcam', localOnly, (req, res) => {
    try {
        if (rateLimited(req, 30, 60 * 1000)) {
            return res.status(429).json({ error: 'Demasiadas peticiones' });
        }
        const { w, h, fps } = req.body || {};
        if (!validDim(w) || !validDim(h) || !validFps(fps)) {
            return res.status(400).json({
                error: `Resolución o fps no válidos (w/h: ${VCAM_MIN}-${VCAM_MAX} pares, fps: ${VCAM_FPS_MIN}-${VCAM_FPS_MAX})`
            });
        }
        const result = startVcam(w, h, fps);
        if (!result.ok) {
            return res.status(500).json({ error: result.error });
        }
        const filter = vcamFilterInfo();
        res.json({
            ok: true,
            device: filter.name || 'OBS Virtual Camera',
            filterInstalled: filter.installed,
            w, h, fps
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/virtualcam/stop', localOnly, (req, res) => {
    stopVcam();
    res.json({ ok: true });
});

// Virtual camera status
app.get('/api/virtualcam/status', localOnly, (req, res) => {
    const filter = vcamFilterInfo();
    res.json({
        active: vcam.active,
        w: vcam.w,
        h: vcam.h,
        fps: vcam.fps,
        device: filter.name || 'OBS Virtual Camera',
        filterInstalled: filter.installed,
        filterPath: filter.path
    });
});

// Room management
app.get('/api/devices/:room', localOnly, (req, res) => {
    const room = rooms.get(req.params.room);
    if (!room || !room.devices) {
        return res.json({ devices: [] });
    }
    res.json({ devices: Array.from(room.devices.values()) });
});

// ─── Room Management ───────────────────────────────────────────
const rooms = new Map();
const MAX_ROOMS = 64;

// El ID de sala se genera con crypto (Math.random no es criptográfico) y sin
// repetir caracteres: así los 6 caracteres son 6 bytes reales de entropía.
const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function randomString(len) {
    // Rechazo por sesgo: getRandomValues sería ideal, pero se descartan los
    // bytes fuera de rango para que cada carácter sea uniforme.
    const max = 256 - (256 % ROOM_ALPHABET.length);
    let out = '';
    while (out.length < len) {
        const bytes = crypto.randomBytes(len);
        for (let i = 0; i < bytes.length && out.length < len; i++) {
            if (bytes[i] < max) out += ROOM_ALPHABET[bytes[i] % ROOM_ALPHABET.length];
        }
    }
    return out;
}

function generateRoomId() {
    let id;
    do { id = randomString(6); } while (rooms.has(id));
    return id;
}

// Secreto de sala: es lo que autoriza a entrar. Va dentro de la URL del QR,
// así que quien tenga el QR (el teléfono) entra y un tercero en la LAN no.
function newRoomSecret() {
    return crypto.randomBytes(24).toString('base64url');
}

// PIN corto para conectar escribiendo solo "CODIGO PIN" (el secreto del QR es
// demasiado largo para teclearlo en el iPhone). Es un segundo factor débil,
// pensado para la misma red local; el QR sigue usando el secreto completo.
function newRoomPin() {
    return String(crypto.randomInt(100000, 1000000));
}

function secretMatches(room, provided) {
    if (!room || typeof room.secret !== 'string' || typeof provided !== 'string') return false;
    const a = Buffer.from(room.secret);
    const b = Buffer.from(provided);
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

// Acepta el secreto del QR o el PIN corto que muestra el PC.
function roomKeyMatches(room, provided) {
    if (!room || typeof provided !== 'string') return false;
    if (room.pin && provided === String(room.pin)) return true;
    return secretMatches(room, provided);
}

// ─── Socket.IO Events ──────────────────────────────────────────
function attachSocketHandlers(socketServer) {
    // Relay room events to BOTH socket servers (HTTPS desktop + HTTP app),
    // so signaling crosses between peers connected on different instances.
    const otherServer = socketServer === io ? ioHttp : io;
    function relay(roomId, event, data, sender) {
        if (!roomId) return;
        const payload = { ...data, from: sender.id };
        if (payload.to && payload.to !== sender.id) {
            // Targeted signaling (multi-receiver): send only to that peer
            sender.to(payload.to).emit(event, payload);
            otherServer.to(payload.to).emit(event, payload);
            return;
        }
        sender.to(roomId).emit(event, payload);
        otherServer.to(roomId).emit(event, payload);
    }

    function relayToRoom(roomId, event, data, sender, excludedIds) {
        if (!roomId) return;
        const payload = { ...data, from: sender ? sender.id : null };
        sender.to(roomId).emit(event, payload);
        otherServer.to(roomId).emit(event, payload);
    }

    // Broadcast to every socket in the room on BOTH servers (works even after sender disconnects)
    function emitRoom(roomId, event, data) {
        if (!roomId) return;
        socketServer.to(roomId).emit(event, data);
        otherServer.to(roomId).emit(event, data);
    }

    function findDevice(devices, socketId) {
        for (const [devId, dev] of devices) {
            if (dev.socketId === socketId) return dev;
        }
        return null;
    }

    function broadcastDevices(room, sender) {
        if (!room || !room.devices) return;
        const list = Array.from(room.devices.values());
        socketServer.to(room.id).emit('device-list', { devices: list });
        otherServer.to(room.id).emit('device-list', { devices: list });
    }

    socketServer.on('connection', (socket) => {
        console.log(`📱 Client connected: ${socket.id}`);
        let currentRoom = null;
        let clientRole = null;

        // App nativa (puerto HTTP): si hay una sola sala activa, se la mandamos
        // para que entre sola, sin escanear el QR. Solo a quien lo pide con el
        // flag 'native' en el handshake.
        if (socketServer === ioHttp && socket.handshake.auth && socket.handshake.auth.native) {
            if (rooms.size === 1) {
                const room = rooms.values().next().value;
                socket.emit('auto-join', { roomId: room.id, key: room.secret });
            }
        }


    // Create a new room
    socket.on('create-room', (callback) => {
        // Tope de salas: evita que alguien cree infinitas en bucle (DoS lento).
        if (rooms.size >= MAX_ROOMS) {
            const oldest = rooms.keys().next().value;
            if (oldest) rooms.delete(oldest);
        }
        const roomId = generateRoomId();
        const secret = newRoomSecret();
        const pin = newRoomPin();
        rooms.set(roomId, {
            id: roomId,
            secret,
            pin,
            ownerId: socket.id,
            desktops: [socket.id],
            monitors: [],
            mobile: null,
            devices: new Map(),
            created: Date.now()
        });
        currentRoom = roomId;
        clientRole = 'desktop';
        socket.join(roomId);
        console.log(`🏠 Room created: ${roomId} by ${socket.id}`);
        if (typeof callback === 'function') {
            // El secreto viaja en la respuesta: el escritorio lo usa al
            // reconectar y lo mete en la URL del QR para el teléfono. El PIN
            // es la alternativa corta para escribirla a mano en el iPhone.
            callback({ roomId, key: secret, pin, ip: getServerIP(), port: PORT });
        }
    });

    // Join existing room
    socket.on('join-room', (data, callback) => {
        let roomId = typeof data.room === 'string' ? data.room.trim().toUpperCase() : '';
        const role = data.role === 'desktop' || data.role === 'monitor' ? data.role : 'mobile';

        let room = rooms.get(roomId);
        // Si el código de sala no coincide pero la clave del QR sí es de una
        // sala activa, se entra a esa sala. Así un QR leído con un carácter
        // mal o un código antiguo no deja al móvil en "Sala no encontrada".
        if (!room && typeof data.key === 'string' && data.key) {
            for (const [id, candidate] of rooms) {
                if (secretMatches(candidate, data.key)) {
                    roomId = id;
                    room = candidate;
                    break;
                }
            }
            if (!room) {
                for (const [id, candidate] of rooms) {
                    if (candidate.pin && String(candidate.pin) === data.key) {
                        roomId = id;
                        room = candidate;
                        break;
                    }
                }
            }
        }
        if (!room) {
            if (typeof callback === 'function') {
                callback({ error: 'Room not found' });
            }
            return;
        }

        // Autorización por secreto de sala. Única excepción: el visor de OBS,
        // que se abre en el propio PC (petición desde loopback).
        const fromThisPc = socket.handshake.address === '127.0.0.1'
            || socket.handshake.address === '::1'
            || socket.handshake.address === '::ffff:127.0.0.1';
        const isLocalMonitor = role === 'monitor' && fromThisPc;
        if (!isLocalMonitor && !roomKeyMatches(room, data.key)) {
            if (typeof callback === 'function') {
                callback({ error: 'Unauthorized', code: 'NEED_KEY' });
            }
            return;
        }

        // Si había un borrado programado por desconexión, se cancela: volvió alguien.
        if (room.deleteTimer) {
            clearTimeout(room.deleteTimer);
            room.deleteTimer = null;
        }
        if (role === 'desktop' || role === 'monitor') {
            // El visor de OBS se guarda aparte: antes se metía en 'desktops' y
            // eso mantenía viva la sala para siempre (el temporizador de
            // borrado exige desktops.length === 0) y ocupaba una de las 64
            // salas disponibles.
            const list = role === 'monitor' ? 'monitors' : 'desktops';
            if (!room[list]) room[list] = [];
            if (!room[list].includes(socket.id)) room[list].push(socket.id);
        }
        if (role === 'mobile') {
            room.mobile = socket.id;
        }
        currentRoom = roomId;
        clientRole = role;
        socket.join(roomId);

        console.log(`📲 ${role} joined room: ${roomId}`);

        // Notify the other peers (cross-server)
        relay(roomId, 'peer-joined', { role, id: socket.id }, socket);

        // Notify the joiner about existing peers (multi-receiver support)
        if (room.desktops) {
            room.desktops.forEach(deskId => {
                if (deskId !== socket.id) {
                    socket.emit('peer-joined', { role: 'desktop', id: deskId });
                }
            });
        }

        if (typeof callback === 'function') {
            callback({ success: true, roomId });
        }

        // Fresh device list for the joined peer
        const joinedRoom = rooms.get(roomId);
        if (role === 'mobile' && joinedRoom && joinedRoom.devices && joinedRoom.devices.size) {
            broadcastDevices(joinedRoom, socket);
        }
    });

    // Mobile devices announce themselves so the desktop can list them
    // ("buscar dispositivos conectados a la red")
    socket.on('register-device', (data) => {
        if (!currentRoom || clientRole !== 'mobile') return;
        const room = rooms.get(currentRoom);
        if (!room) return;
        if (!room.devices) room.devices = new Map();
        room.devices.set(data.deviceId || socket.id, {
            deviceId: data.deviceId || socket.id,
            socketId: socket.id,
            name: data.name || 'iPhone',
            model: data.model || '',
            platform: data.platform || 'ios',
            native: !!data.native,
            battery: null,
            streaming: false,
            connectedAt: Date.now()
        });
        broadcastDevices(room, socket);
        console.log(`📱 Device registered in ${currentRoom}: ${data.name || 'iPhone'}`);
    });

    socket.on('select-device', (data) => {
        if (!currentRoom) return;
        const room = rooms.get(currentRoom);
        if (!room || !room.devices) return;
        if (!room.devices.has(data.deviceId)) return;
        relay(currentRoom, 'select-device', { deviceId: data.deviceId }, socket);
        socketServer.to(currentRoom).emit('device-selected', { deviceId: data.deviceId, from: 'desktop' });
        otherServer.to(currentRoom).emit('device-selected', { deviceId: data.deviceId, from: 'desktop' });
    });

    // WebRTC signaling: Offer
    // IMPORTANTE: se usa `currentRoom` (la sala donde el servidor verificó que
    // está este socket) y NO `data.room` del cliente. Con data.room, un cliente
    // que no era miembro podía inyectar señalización en cualquier sala.
    socket.on('offer', (data) => {
        if (!currentRoom) return;
        relay(currentRoom, 'offer', { sdp: data.sdp, from: socket.id }, socket);
    });

    // WebRTC signaling: Answer
    socket.on('answer', (data) => {
        if (!currentRoom) return;
        relay(currentRoom, 'answer', { sdp: data.sdp, from: socket.id }, socket);
    });

    // WebRTC signaling: ICE Candidate
    socket.on('ice-candidate', (data) => {
        if (!currentRoom) return;
        relay(currentRoom, 'ice-candidate', { candidate: data.candidate, from: socket.id }, socket);
    });

    // Camera control relay (desktop -> mobile)
    const controlEvents = [
        'camera-switch', 'flash-toggle', 'zoom-change', 'exposure-change',
        'focus-change', 'wb-change', 'resolution-change', 'fps-change',
        'filter-change', 'brightness-change', 'contrast-change',
        'saturation-change', 'mic-toggle', 'mic-gain', 'orientation-change',
        'beauty-config'

    ];

    controlEvents.forEach(event => {
        socket.on(event, (data) => {
            relay(currentRoom, event, data, socket);
        });
    });

    // Status relay (mobile -> desktop)
    const statusEvents = [
        'camera-status', 'stats-update', 'battery-status', 'capabilities'
    ];

    statusEvents.forEach(event => {
        socket.on(event, (data) => {
            relay(currentRoom, event, data, socket);
            if (clientRole !== 'mobile') return;
            const room = currentRoom ? rooms.get(currentRoom) : null;
            if (!room || !room.devices) return;
            const dev = findDevice(room.devices, socket.id);
            if (!dev) return;
            if (event === 'battery-status' && data && typeof data.level === 'number') {
                dev.battery = data.level;
            }
            if (event === 'stats-update') {
                dev.streaming = true;
            }
            broadcastDevices(room, socket);
        });
    });

    // Virtual camera frame feed (desktop -> vcam-feed.exe stdin)
    socket.on('vcam-frame', (data, cb) => {
        if (!vcam.active || !vcam.proc) {
            if (typeof cb === 'function') cb({ ok: false, error: 'vcam inactive' });
            return;
        }
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
        const frameSize = vcam.w * vcam.h * 1.5;
        if (buf.length !== frameSize) {
            if (typeof cb === 'function') cb({ ok: false, error: 'bad frame size' });
            return;
        }
        // Backpressure: drop frames if the consumer can't keep up
        let dropped = false;
        if (vcam.proc.stdin.writableLength > frameSize * 3) {
            dropped = true;
        } else {
            vcam.proc.stdin.write(buf);
        }
        if (typeof cb === 'function') cb({ ok: true, dropped });
    });

    // Disconnect
    socket.on('disconnect', () => {
        console.log(`❌ Client disconnected: ${socket.id}`);
        const room = currentRoom ? rooms.get(currentRoom) : null;
        // Antes: cualquier socket con rol 'mobile' o 'desktop' apagaba la cámara
        // virtual al desconectarse. Bastaba con que un tercero en la LAN se
        // uniera a la sala con rol 'desktop' y saliera para apagarla.
        // Ahora solo la apaga quien realmente sostenía la sesión:
        //   - el escritorio dueño de la sala, si no queda otro escritorio, o
        //   - el móvil registrado, si no queda otro móvil.
        const isOwner = !!(room && room.ownerId === socket.id);
        const wasMobile = !!(room && room.mobile === socket.id);

        if (currentRoom) {
            relay(currentRoom, 'peer-left', { role: clientRole, id: socket.id }, socket);

            // Clean up room if the main desktop leaves — con 60s de gracia
            // para que un micro-corte no mate la sala (el escritorio y el
            // teléfono reingresan a la misma sala al reconectar).
            if (clientRole === 'desktop') {
                const roomId = currentRoom;
                if (room && room.desktops) {
                    room.desktops = room.desktops.filter(id => id !== socket.id);
                }
                if (room && !room.deleteTimer) {
                    room.deleteTimer = setTimeout(() => {
                        const r = rooms.get(roomId);
                        if (r && (!r.desktops || r.desktops.length === 0)) {
                            rooms.delete(roomId);
                            console.log(`🗑️  Room deleted (timeout): ${roomId}`);
                        }
                        if (r) r.deleteTimer = null;
                    }, 60000);
                }
            } else if (clientRole === 'monitor') {
                if (room && room.monitors) {
                    room.monitors = room.monitors.filter(id => id !== socket.id);
                }
            } else if (clientRole === 'mobile' && room) {
                room.mobile = null;
                if (room.devices) {
                    for (const [devId, dev] of room.devices) {
                        if (dev.socketId === socket.id) room.devices.delete(devId);
                    }
                    broadcastDevices(room, socket);
                }
            }
        }

        if (vcam.active && room) {
            const stillDesktop = (room.desktops || []).length > 0;
            const stillMobile = !!room.mobile;
            if (isOwner && !stillDesktop) stopVcam();
            else if (wasMobile && !stillMobile) stopVcam();
        }
    });
});
}

attachSocketHandlers(io);
attachSocketHandlers(ioHttp);

// ─── Cleanup old rooms periodically ────────────────────────────
setInterval(() => {
    const now = Date.now();
    const maxAge = 24 * 60 * 60 * 1000; // 24 hours
    for (const [id, room] of rooms) {
        if (now - room.created > maxAge) {
            rooms.delete(id);
            console.log(`🗑️  Expired room cleaned: ${id}`);
        }
    }
}, 60 * 60 * 1000);

// ─── Start Server ──────────────────────────────────────────────
function findFreePort(start) {
    return new Promise((resolve) => {
        const probe = require('net').createServer();
        probe.unref();
        probe.on('error', () => resolve(findFreePort(start + 1)));
        probe.listen(start, '0.0.0.0', () => {
            const p = probe.address().port;
            probe.close(() => resolve(p));
        });
    });
}

function printBanner() {
    const protocol = getProtocol();
    const ver = require('./package.json').version;
    const line = '─'.repeat(58);
    console.log('');
    console.log(`┌${line}┐`);
    console.log(`  📸 Lensvia v${ver} — servidor local`);
    console.log(`├${line}┤`);
    console.log(`  🖥️  Desktop: ${protocol}://${LOCAL_IP}:${PORT}/desktop/`);
    console.log(`  📱 Mobile:  ${protocol}://${LOCAL_IP}:${PORT}/mobile/`);
    console.log(`  🎬 OBS:     ${protocol}://localhost:${PORT}/obs/`);
    console.log(`├${line}┤`);
    console.log(`  🌐 IP local: ${LOCAL_IP}`);
    console.log(`  🔌 ${protocol.toUpperCase()} :${PORT}   HTTP para el móvil: :${HTTP_PORT}`);
    console.log(`└${line}┘`);
    console.log('');
}

function startServer(cb) {
    let started = false;

    // Si el PC cambia de red (y con ella de IP), el certificado firmado deja
    // de cubrir la nueva IP y el iPhone lo rechaza. Se re-firma con la MISMA
    // CA (el perfil instalado en el móvil sigue valiendo) y se actualiza el
    // contexto TLS sin reiniciar el servidor.
    if (server instanceof https.Server && caInfo) {
        const watcher = setInterval(() => {
            const ip = getServerIP();
            if (ip === certIp) return;
            try {
                const { ensureServerCert } = require('./certs');
                const next = ensureServerCert(certsDir, caInfo, certIps());
                if (typeof server.setSecureContext === 'function') {
                    server.setSecureContext({ key: next.keyPem, cert: next.certPem });
                }
                certInfo = next;
                certIp = ip;
                console.log(`🔄 Certificado actualizado para la nueva IP (${ip})`);
            } catch (e) {
                console.warn('[certs] no se pudo actualizar el certificado:', e.message);
            }
        }, 30000);
        if (watcher.unref) watcher.unref();
    }

    // El servidor HTTP de la app iPhone antes no tenía manejador de 'error':
    // si el puerto estaba ocupado, el proceso de Electron moría de golpe.
    // Si 3001 lo tiene un proceso viejo (p. ej. un Lensvia huérfano de una
    // ejecución anterior), se usa el siguiente puerto libre y el QR apunta a
    // ese puerto real: antes el móvil acababa conectado al servidor viejo,
    // que no conocía la sala, y decía "Sala no encontrada".
    let httpPortRetries = 0;
    const tryListenHttpFallback = (port) => {
        HTTP_PORT = port;
        httpFallbackServer.listen(port, '0.0.0.0', () => {
            console.log(`🌐 HTTP app server listening on :${HTTP_PORT}`);
        });
    };
    httpFallbackServer.on('error', async (err) => {
        if (err && err.code === 'EADDRINUSE' && httpPortRetries < 20) {
            httpPortRetries++;
            console.warn(`⚠️  El puerto HTTP ${HTTP_PORT} está ocupado; buscando otro para la app iPhone...`);
            try {
                const next = await findFreePort(HTTP_PORT + 1);
                tryListenHttpFallback(next);
                return;
            } catch (e) { /* cae al error genérico */ }
        }
        console.error('Error del servidor HTTP auxiliar:', err && err.message);
    });

    // Always listen on the HTTP fallback port for the native app
    tryListenHttpFallback(HTTP_PORT);

    // Un 'error' sin manejador tumba el proceso: por eso es 'on' y no 'once'
    // (con 'once' el segundo error ya no tenía a quién avisar).
    server.on('error', async (err) => {
        if (!err || err.code !== 'EADDRINUSE') {
            console.error('Server error:', err && err.message);
            return;
        }
        // El puerto lo tiene otro proceso. Antes la app abría la ventana contra
        // lo que hubiera ahí; ahora busca un puerto libre y lo usa.
        console.warn(`⚠️  El puerto ${PORT} está ocupado por otro programa. Buscando uno libre...`);
        PORT = await findFreePort(PORT + 1);
        console.log(`ℹ️  Lensvia usará el puerto ${PORT}`);
        server.listen(PORT, '0.0.0.0', () => {
            if (!started) {
                started = true;
                printBanner();
                if (cb) cb();
            }
        });
    });

    if (server.listening) {
        if (cb) cb();
        return server;
    }

    server.listen(PORT, '0.0.0.0', () => {
        if (started) return;
        started = true;
        printBanner();
        if (cb) cb();
    });
    return server;
}

// Un error suelto no debe cerrar la app a mitad de una transmisión.
process.on('uncaughtException', (err) => {
    console.error('[lensvia] error no capturado:', err && err.stack ? err.stack : err);
});
process.on('unhandledRejection', (err) => {
    console.error('[lensvia] promesa rechazada sin manejar:', err);
});

if (require.main === module) {
    startServer();
}

module.exports = {
    startServer,
    server,
    LOCAL_IP,
    getPort: () => PORT,
    PORT,
    getProtocol
};

