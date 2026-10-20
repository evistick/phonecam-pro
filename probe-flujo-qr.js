/* Prueba del flujo "escanear QR sin aviso de certificado" */
const { app, BrowserWindow } = require('electron');
const https = require('https');
const http = require('http');

process.env.HTTP_PORT = '3011';
process.env.PORT = '3010';
const { startServer, getPort, getProtocol, LOCAL_IP } = require('./server.js');

const out = { qr: {}, trustScreen: {}, trustCheck: {}, profile: {}, apiTrust: {}, errores: [] };

function req(mod, opts) {
    return new Promise((res) => {
        const r = mod.request({ ...opts, rejectUnauthorized: false }, (x) => {
            let d = '';
            x.on('data', (c) => (d += c));
            x.on('end', () => res({ status: x.statusCode, type: x.headers['content-type'] || '', body: d }));
        });
        r.on('error', () => res({ status: 0, type: '', body: '' }));
        r.end();
    });
}

app.whenReady().then(async () => {
    startServer(async () => {
        try {
            await new Promise((r) => setTimeout(r, 800));
            const ip = LOCAL_IP;
            const hp = getPort();
            const httpPort = 3011;

            // 1. /api/qrcode -> QR del navegador debe apuntar a HTTP
            const qr = await req(http, { hostname: ip, port: httpPort, path: '/api/qrcode/AB12CD', headers: { host: '127.0.0.1' } });
            // localOnly exige loopback
            const qrLb = await req(http, { hostname: '127.0.0.1', port: httpPort, path: '/api/qrcode/AB12CD' });
            const q = JSON.parse(qrLb.body || '{}');
            out.qr = {
                webUrl: q.webUrl || '',
                appUrl: q.appUrl || '',
                webEsHttp: (q.webUrl || '').startsWith('http://'),
                mismasUrls: q.webUrl === q.appUrl,
                tieneSala: (q.webUrl || '').includes('room=AB12CD'),
                tieneClave: (q.webUrl || '').includes('key=')
            };

            // 2. /trust-check responde y SIN X-Frame-Options (para el iframe)
            const tc = await req(https, { hostname: '127.0.0.1', port: hp, path: '/trust-check' });
            const tcLan = await req(https, { hostname: ip, port: hp, path: '/trust-check' });
            out.trustCheck = {
                status: tcLan.status,
                avisaAlPadre: tcLan.body.includes('lensviaTrust'),
                frameable: !/x-frame-options/i.test(tc.body)
            };

            // 3. el perfil se descarga tambien por HTTP (sin aviso de certificado)
            const prof = await req(http, { hostname: ip, port: httpPort, path: '/Lensvia-Trust.mobileconfig' });
            out.profile = {
                status: prof.status,
                tipo: prof.type,
                esPerfil: prof.body.includes('com.apple.security.root')
            };

            // 4. /api/trust devuelve la URL por HTTP
            const tr = await req(http, { hostname: '127.0.0.1', port: httpPort, path: '/api/trust' });
            const t = JSON.parse(tr.body || '{}');
            out.apiTrust = { url: t.url || '', esHttp: (t.url || '').startsWith('http://') };

            // 5. La pagina movil por HTTP: en Electron el certificado local SIEMPRE
            //    se acepta, asi que lo esperado es que salte sola al HTTPS.
            const win = new BrowserWindow({ width: 420, height: 780, show: false });
            win.webContents.on('console-message', (_e, _l, msg) => {
                if (/error|failed|uncaught/i.test(msg)) out.errores.push(msg.slice(0, 160));
            });
            const entry = `http://${ip}:${httpPort}/mobile/?room=AB12CD&key=prueba123`;
            await win.loadURL(entry);
            await new Promise((r) => setTimeout(r, 2500));
            const after = win.webContents.getURL();
            out.trustScreen = {
                urlInicial: entry,
                urlFinal: after,
                saltoSoloAlHttps: after.startsWith('https://'),
                conservaSala: after.includes('room=AB12CD'),
                conservaClave: after.includes('key=prueba123'),
                enPantallaConfianza: await win.webContents.executeJavaScript(
                    "(() => { const t = document.getElementById('trust-screen'); return !!(t && t.style.display === 'flex'); })()"
                ).catch(() => false),
                hayBotonInstalar: await win.webContents.executeJavaScript(
                    "(() => { const a = document.getElementById('trust-install'); return a ? a.getAttribute('href') : null; })()"
                ).catch(() => null)
            };

            // 6. Camino "ya confiable": como hace la app real, se aceptan los
            //    certificados locales. Entonces el iframe de /trust-check avisa
            //    al padre y la pagina debe saltar SOLA al HTTPS.
            app.on('certificate-error', (event, _wc, url, _err, _cert, callback) => {
                try {
                    const u = new URL(url);
                    if (u.hostname === ip || u.hostname === '127.0.0.1' || u.hostname === 'localhost') {
                        event.preventDefault();
                        return callback(true);
                    }
                } catch (e) { /* noop */ }
                callback(false);
            });
            const win2 = new BrowserWindow({ width: 420, height: 780, show: false });
            await win2.loadURL(entry);
            await new Promise((r) => setTimeout(r, 3000));
            const after2 = win2.webContents.getURL();
            out.confiable = {
                urlFinal: after2,
                saltoSoloAlHttps: after2.startsWith('https://'),
                conservaSala: after2.includes('room=AB12CD'),
                conservaClave: after2.includes('key=prueba123'),
                yaNoEnGuia: await win2.webContents.executeJavaScript(
                    "(() => { const t = document.getElementById('trust-screen'); return !t || t.style.display !== 'flex'; })()"
                ).catch(() => null)
            };

            console.log('RESULTADO ' + JSON.stringify(out, null, 1));
            app.exit(0);
        } catch (e) {
            out.errores.push(String(e && e.stack || e));
            console.log('RESULTADO ' + JSON.stringify(out, null, 1));
            app.exit(1);
        }
    });
});
