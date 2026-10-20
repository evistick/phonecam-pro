/**
 * Prueba de seguridad de las salas. Levanta el servidor y comprueba, de verdad:
 *  1. La clave de sala es obligatoria para entrar (sin ella: NEED_KEY).
 *  2. Con la clave correcta, el móvil entra.
 *  3. Un socket que NO está en la sala no puede inyectar señalización
 *     (offer/answer/ice) en ella.
 *  4. /api/virtualcam rechaza dimensiones absurdas (evita tumbar el proceso).
 *  5. La URL del QR incluye la clave.
 *  6. La cámara virtual NO se apaga cuando un tercero entra como 'desktop'
 *     y se desconecta.
 */
const path = require('path');
const http = require('http');
const { io: ioClient } = require(path.join(__dirname, 'node_modules', 'socket.io-client'));

// Las pruebas hablan HTTP directo contra el servidor principal; en producción
// ese puerto va por HTTPS con la CA local. Con esta variable el servidor se
// levanta en HTTP solo para la prueba (mismas rutas y misma señalización).
process.env.LENSVIA_HTTP_ONLY = '1';

const { startServer, getPort } = require('./server');

// El servidor puede cambiar de puerto si el 3000 está ocupado (por ejemplo si
// la app de escritorio está abierta), así que el puerto se lee en cada uso.
const base = () => `http://127.0.0.1:${getPort()}`;
const results = [];
function check(name, ok, detail) {
    results.push({ name, ok, detail: detail || '' });
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' :: ' + detail : ''}`);
}

function connect(opts) {
    return ioClient(base(), {
        transports: ['websocket'],
        ...opts
    });
}

function emit(sock, ev, payload) {
    return new Promise((resolve) => sock.emit(ev, payload, (res) => resolve(res)));
}

// Para eventos cuyo handler solo recibe callback (create-room), enviar un
// payload delante haría que el servidor viera el objeto como callback y nunca
// respondiera.
function emitAck(sock, ev) {
    return new Promise((resolve) => sock.emit(ev, (res) => resolve(res)));
}

// Petición simple al servidor por HTTP.
function httpRequest(pathname, method, body) {
    return new Promise((resolve, reject) => {
        const payload = body ? JSON.stringify(body) : null;
        const headers = {};
        if (payload) {
            headers['Content-Type'] = 'application/json';
            headers['Content-Length'] = Buffer.byteLength(payload);
        }
        const req = http.request(
            { hostname: '127.0.0.1', port: getPort(), path: pathname, method, headers },
            (res) => {
                let data = '';
                res.on('data', (c) => { data += c; });
                res.on('end', () => resolve({ status: res.statusCode, body: data }));
            }
        );
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
    });
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

startServer(() => {
    (async () => {
        const desktop = connect();
        const mobile = connect();
        const intruder = connect();
        await Promise.all([
            new Promise((r) => desktop.on('connect', r)),
            new Promise((r) => mobile.on('connect', r)),
            new Promise((r) => intruder.on('connect', r))
        ]);

        // 1) Crear sala
        const created = await emitAck(desktop, 'create-room');
        check('Sala creada con clave', !!(created.roomId && created.key), `room=${created.roomId} key=${String(created.key).slice(0, 8)}…`);

        // 2) Entrar SIN clave → debe rechazar
        const sinClave = await emit(mobile, 'join-room', { room: created.roomId, role: 'mobile' });
        check('Entra sin clave', !!(sinClave && sinClave.code === 'NEED_KEY'), JSON.stringify(sinClave));

        // 3) Entrar con clave incorrecta → rechazar
        const claveMala = await emit(mobile, 'join-room', { room: created.roomId, role: 'mobile', key: 'no-es-la-clave' });
        check('Entra con clave incorrecta', !!(claveMala && claveMala.code === 'NEED_KEY'), JSON.stringify(claveMala));

        // 4) Entrar con la clave buena → aceptar
        const ok = await emit(mobile, 'join-room', { room: created.roomId, role: 'mobile', key: created.key });
        check('Entra con la clave correcta', !!(ok && ok.success), JSON.stringify(ok));

        // 5) Inyección: el intruso no pertenece a la sala e intenta.offer
        let inyectado = false;
        mobile.on('offer', () => { inyectado = true; });
        await wait(200);
        intruder.emit('offer', { room: created.roomId, sdp: { sdp: 'fake' } });
        await wait(700);
        check('Inyección de offer desde fuera de la sala', inyectado === false,
            inyectado ? 'LEAK: el intruso se coló en la negociación' : 'bloqueada');

        // 6) Inyección de ice-candidate también
        let iceInyectado = false;
        mobile.on('ice-candidate', () => { iceInyectado = true; });
        intruder.emit('ice-candidate', { room: created.roomId, candidate: { candidate: 'fake' } });
        await wait(700);
        check('Inyección de ice-candidate desde fuera', iceInyectado === false, iceInyectado ? 'LEAK' : 'bloqueada');

        // 7) Dimensiones absurdas para tumbar el proceso hijo
        const mala = await httpRequest('/api/virtualcam', 'POST', { w: 100000, h: 100000, fps: 30 });
        check('Rechaza w/h absurdos (OOM)', mala.status === 400, `status=${mala.status}`);
        const buena = await httpRequest('/api/virtualcam', 'POST', { w: 1920, h: 1080, fps: 30 });
        check('Acepta 1920x1080@30', buena.status === 200, `status=${buena.status}`);
        const parada = await httpRequest('/api/virtualcam/stop', 'POST', {});
        check('Detiene la cámara virtual', parada.status === 200, `status=${parada.status}`);

        // 8) El QR incluye la clave
        const qr = await httpRequest(`/api/qrcode/${created.roomId}`, 'GET');
        const qrJson = JSON.parse(qr.body);
        check('La URL del QR lleva la clave', !!(qrJson.key && qrJson.url.includes('key=')), qrJson.url);

        // 9) Un tercero como 'desktop' que entra y sale NO debe apagar la vcam
        await httpRequest('/api/virtualcam', 'POST', { w: 320, h: 240, fps: 15 });
        const estado1 = JSON.parse((await httpRequest('/api/virtualcam/status', 'GET')).body);
        const intruso2 = connect();
        await new Promise((r) => intruso2.on('connect', r));
        await emit(intruso2, 'join-room', { room: created.roomId, role: 'desktop', key: created.key });
        await wait(300);
        intruso2.disconnect();
        await wait(700);
        const estado2 = JSON.parse((await httpRequest('/api/virtualcam/status', 'GET')).body);
        check('Tercer desktop no apaga la cámara virtual',
            estado1.active === true && estado2.active === true,
            `antes=${estado1.active} despues=${estado2.active}`);
        await httpRequest('/api/virtualcam/stop', 'POST', {});

        // 10) Al irse el móvil real, la cámara sí se apaga
        await httpRequest('/api/virtualcam', 'POST', { w: 320, h: 240, fps: 15 });
        mobile.disconnect();
        await wait(900);
        const estado3 = JSON.parse((await httpRequest('/api/virtualcam/status', 'GET')).body);
        check('El móvil real sí apaga la cámara al salir', estado3.active === false, `active=${estado3.active}`);

        // 11) El visor de OBS entra desde este PC (loopback) sin clave
        const monitor = connect();
        await new Promise((r) => monitor.on('connect', r));
        const obsLocal = await emit(monitor, 'join-room', { room: created.roomId, role: 'monitor' });
        check('El visor de OBS entra sin clave (loopback)', !!(obsLocal && obsLocal.success), JSON.stringify(obsLocal));

        // 12) El visor de OBS también entra con la clave (otro equipo)
        const monitor2 = connect();
        await new Promise((r) => monitor2.on('connect', r));
        const obsConClave = await emit(monitor2, 'join-room', { room: created.roomId, role: 'monitor', key: created.key });
        check('El visor de OBS entra con la clave', !!(obsConClave && obsConClave.success), JSON.stringify(obsConClave));

        // 13) La página del visor de OBS se sirve y acepta la sala por URL
        const paginaObs = await httpRequest(`/obs/?room=${created.roomId}&key=${created.key}`, 'GET');
        check('El visor de OBS se sirve con la sala en la URL',
            paginaObs.status === 200 && paginaObs.body.includes("params.get('room')"),
            `status=${paginaObs.status}`);

        monitor.disconnect();
        monitor2.disconnect();

        desktop.disconnect();
        intruder.disconnect();
        await wait(300);

        const fallos = results.filter((r) => !r.ok).length;
        console.log(`\n${results.length - fallos}/${results.length} pruebas correctas`);
        process.exit(fallos ? 1 : 0);
    })().catch((e) => { console.error('Error en la prueba:', e); process.exit(1); });
});
