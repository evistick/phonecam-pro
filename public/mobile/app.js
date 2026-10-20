/**
 * app.js — Lensvia Mobile Client (iPhone & Android)
 * Live camera QR scanning with auto-connect, WebRTC 1080p 60fps streaming & full controls
 */

(function () {
    'use strict';

    // ─── State ──────────────────────────────────────────────
    const state = {
        socket: null,
        rtc: null,
        rtcs: {}, // multi-peer: peerId -> LensviaRTC
        roomId: null,
        roomKey: null,
        serverUrl: null,
        stream: null,
        scannerStream: null,
        isScanning: false,
        scanAnimationId: null,
        knownPeers: new Set(),
        audioContext: null,
        gainNode: null,
        facingMode: 'environment', // 'user' or 'environment'
        flashOn: false,
        micOn: true,
        rawVideoTrack: null,
        currentResolution: '1080p',
        currentFPS: 60,
        currentFilter: 'none',
        brightness: 100,
        contrast: 100,
        saturation: 100,
        zoom: 1,
        capabilities: null,
        reconnecting: false,
        statsVisible: false,
        settingsVisible: false,
        orientation: 'auto', // 'auto' | 'portrait' | 'landscape'
        blackout: false,
        beautyOn: false,
        scanRetryTimer: null,
        camRetryTimer: null,
        connectTimer: null,
        beautyConfig: { on: false, smooth: 85, glow: 62, sharp: 45, faceMode: true }
    };

    // ─── DOM Elements ───────────────────────────────────────
    const $ = (sel) => document.querySelector(sel);
    const connectScreen = $('#connect-screen');
    const cameraScreen = $('#camera-screen');
    const scannerContainer = $('#scanner-container');
    const manualContainer = $('#manual-container');
    const scannerVideo = $('#scanner-video');
    const scannerCanvas = $('#scanner-canvas');
    const roomInput = $('#room-input');
    const connectBtn = $('#connect-btn');
    const connectStatus = $('#connect-status');
    const localVideo = $('#local-video');
    const connectionIndicator = $('#connection-indicator');
    const connectionLabel = $('#connection-label');
    const batteryLevel = $('#battery-level');
    const resolutionLabel = $('#resolution-label');
    const statsOverlay = $('#stats-overlay');
    const settingsPanel = $('#settings-panel');
    const beautyToggle = $('#beauty-toggle');
    const quickBeautyBtn = $('#btn-quick-beauty');

    // ─── Initialize ─────────────────────────────────────────
    const LAST_ROOM_KEY = 'lensvia-last-room';

    function init() {
        // Migración por renombre PhoneCam → Lensvia: conserva sala e ID.
        try {
            if (!localStorage.getItem('lensvia-last-room') && localStorage.getItem('phonecam-last-room')) {
                localStorage.setItem('lensvia-last-room', localStorage.getItem('phonecam-last-room'));
            }
            if (!localStorage.getItem('lensvia-device-id') && localStorage.getItem('phonecam-device-id')) {
                localStorage.setItem('lensvia-device-id', localStorage.getItem('phonecam-device-id'));
            }
        } catch (e) {}
        const params = new URLSearchParams(window.location.search);
        const roomFromUrl = params.get('room');
        // Clave de acceso de la sala: llega dentro de la URL del QR. Es lo que
        // autoriza a este teléfono a entrar; sin ella el servidor lo rechaza.
        const keyFromUrl = params.get('key');

        // Si el QR se abrio por HTTP y el certificado del PC todavia no es de
        // confianza, la camara no arrancaria (getUserMedia exige un origen
        // seguro). En vez de dejarlo en un error silencioso, se muestra la guia
        // de dos pasos; en cuanto el certificado vale, la pagina salta sola.
        if (window.LENSVIA_NEEDS_TRUST) {
            showTrustScreen(params);
            return;
        }

        if (roomFromUrl) {
            if (keyFromUrl) state.roomKey = keyFromUrl;
            roomInput.value = roomFromUrl;
            state.roomId = roomFromUrl.toUpperCase();
            connect();
        } else {
            // Sesión anterior: si el usuario ya se conectó a una sala desde este
            // navegador, se reentra solo (el servidor avisa si ya no existe y
            // se vuelve al escáner).
            const prev = savedRoom();
            if (prev && prev.room) {
                state.roomId = prev.room;
                if (prev.key) state.roomKey = prev.key;
                roomInput.value = prev.room;
                showStatus('Reconectando a la sesión anterior...', '');
                connect();
            } else {
                // Siempre arrancar en el escáner de QR. La conexión se decide al
                // escanear el QR del PC o al seleccionar el iPhone desde el desktop.
                startQRScanner();
            }
        }

        // Event listeners
        connectBtn.addEventListener('click', () => connect());
        roomInput.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') connect();
        });
        roomInput.addEventListener('input', () => {
            roomInput.value = roomInput.value.toUpperCase();
        });

        // Switch between Scanner and Manual Code
        $('#btn-toggle-manual').addEventListener('click', () => {
            stopQRScanner();
            scannerContainer.style.display = 'none';
            manualContainer.style.display = 'block';
        });

        $('#btn-back-scanner').addEventListener('click', () => {
            manualContainer.style.display = 'none';
            scannerContainer.style.display = 'flex';
            startQRScanner();
        });

        // Camera controls
        $('#btn-switch-camera').addEventListener('click', switchCamera);
        $('#btn-flash').addEventListener('click', toggleFlash);
        $('#btn-mic').addEventListener('click', toggleMic);
        $('#btn-stats').addEventListener('click', toggleStats);
        $('#btn-settings').addEventListener('click', toggleSettings);
        $('#btn-close-settings').addEventListener('click', () => toggleSettings(false));
        $('#btn-disconnect').addEventListener('click', disconnect);

        // Liquid-glass UI: tap the camera to hide/reveal controls; tap scrim to close settings
        $('#video-container').addEventListener('click', () => {
            if (!state.settingsVisible) document.body.classList.toggle('ui-hidden');
        });
        $('#settings-scrim').addEventListener('click', () => toggleSettings(false));

        // Resolution buttons
        document.querySelectorAll('#resolution-group .toggle-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('#resolution-group .toggle-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                changeResolution(btn.dataset.value);
            });
        });

        // FPS buttons
        document.querySelectorAll('#fps-group .toggle-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('#fps-group .toggle-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                changeFPS(parseInt(btn.dataset.value));
            });
        });

        // Filter buttons
        document.querySelectorAll('#filter-group .filter-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('#filter-group .filter-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                applyFilter(btn.dataset.value);
            });
        });

        // Beauty on-device toggle
        beautyToggle.addEventListener('click', () => {
            applyBeautyConfig({ on: !state.beautyConfig.on });
            syncBeautyUI();
            emitBeautyToPC();
        });

        // Quick beauty on/off in the camera bar (dual with PC)
        quickBeautyBtn.addEventListener('click', () => {
            applyBeautyConfig({ on: !state.beautyConfig.on });
            syncBeautyUI();
            emitBeautyToPC();
        });

        syncBeautyUI();

        // Orientation buttons
        document.querySelectorAll('#orientation-group .toggle-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('#orientation-group .toggle-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                applyOrientation(btn.dataset.value);
            });
        });

        // Blackout toggle (botón rápido; el overlay también reactiva al tocar)
        const bbq = $('#btn-blackout-quick');
        if (bbq) bbq.addEventListener('click', toggleBlackout);
        $('#blackout-overlay').addEventListener('click', toggleBlackout);

        // Pantalla completa con botón que cambia según el estado
        const fsb = $('#btn-fullscreen');
        if (fsb) fsb.addEventListener('click', toggleFullscreen);
        document.addEventListener('fullscreenchange', syncFullscreenUI);
        document.addEventListener('webkitfullscreenchange', syncFullscreenUI);

        // iOS: getUserMedia requiere un toque del usuario para mostrar el prompt de permiso.
        $('#scan-retry-btn').addEventListener('click', () => {
            stopQRScanner();
            hideScanRetry();
            startQRScanner();
        });
        $('#cam-retry-btn').addEventListener('click', () => {
            hideCamRetry();
            if (state.stream) { try { state.stream.getTracks().forEach(t => t.stop()); } catch (e) { /* noop */ } }
            state.stream = null;
            startCamera();
        });
        if (localVideo) localVideo.addEventListener('loadeddata', hideCamRetry);

        // Sliders
        $('#zoom-slider').addEventListener('input', (e) => {
            state.zoom = parseFloat(e.target.value);
            $('#zoom-value').textContent = state.zoom.toFixed(1) + 'x';
            applyZoom();
        });

        $('#exposure-slider').addEventListener('input', (e) => {
            const val = parseFloat(e.target.value);
            $('#exposure-value').textContent = val.toFixed(1);
            applyExposure(val);
        });

        $('#brightness-slider').addEventListener('input', (e) => {
            state.brightness = parseInt(e.target.value);
            $('#brightness-value').textContent = state.brightness + '%';
            applyVideoFilters();
        });

        $('#contrast-slider').addEventListener('input', (e) => {
            state.contrast = parseInt(e.target.value);
            $('#contrast-value').textContent = state.contrast + '%';
            applyVideoFilters();
        });

        $('#saturation-slider').addEventListener('input', (e) => {
            state.saturation = parseInt(e.target.value);
            $('#saturation-value').textContent = state.saturation + '%';
            applyVideoFilters();
        });

        $('#gain-slider').addEventListener('input', (e) => {
            const val = parseInt(e.target.value);
            $('#gain-value').textContent = val + '%';
            applyMicGain(val / 100);
        });

        monitorBattery();
        document.addEventListener('dblclick', (e) => e.preventDefault());
    }

    // ─── Real-Time QR Scanner ───────────────────────────────
    // iOS/WKWebView: getUserMedia necesita un gesto del usuario para mostrar el
    // prompt de permiso. Si el arranque (sin gesto) no produce frames, se ofrece
    // un botón de toque que reintenta la cámara.
    function hideScanRetry() {
        const ov = $('#scan-retry-overlay');
        if (ov) ov.style.display = 'none';
        if (state.scanRetryTimer) {
            clearTimeout(state.scanRetryTimer);
            state.scanRetryTimer = null;
        }
    }

    function showScanRetry(msg) {
        const lb = $('#scan-retry-msg');
        if (lb) lb.textContent = msg || 'Toca para activar la cámara';
        const ov = $('#scan-retry-overlay');
        if (ov) ov.style.display = 'flex';
    }

    function hideCamRetry() {
        const ov = $('#cam-retry-overlay');
        if (ov) ov.style.display = 'none';
        if (state.camRetryTimer) {
            clearTimeout(state.camRetryTimer);
            state.camRetryTimer = null;
        }
    }

    function showCamRetry(msg) {
        const lb = $('#cam-retry-msg');
        if (lb) lb.textContent = msg || 'Toca para activar la cámara';
        const ov = $('#cam-retry-overlay');
        if (ov) ov.style.display = 'flex';
    }

    async function startQRScanner() {
        if (state.isScanning) return;
        state.isScanning = true;
        hideScanRetry();
        if (state.scanAnimationId) {
            cancelAnimationFrame(state.scanAnimationId);
            state.scanAnimationId = null;
        }

        // Vigilancia de salud programada ANTES de getUserMedia: en iOS esa promesa
        // puede quedar colgada hasta que el usuario toque (sin gesto no se muestra
        // el prompt de permiso). El timer debe dispararse igual para ofrecer el botón.
        state.scanRetryTimer = setTimeout(() => {
            if (!state.isScanning) return;
            if (!scannerVideo.videoWidth || scannerVideo.readyState < scannerVideo.HAVE_ENOUGH_DATA) {
                showScanRetry('Toca para activar la cámara y escanear el QR');
            }
        }, 2500);

        try {
            const stream = await navigator.mediaDevices.getUserMedia({
                video: {
                    facingMode: 'environment',
                    width: { ideal: 1280 },
                    height: { ideal: 720 }
                },
                audio: false
            });

            // Si lo cancelaron mientras esperábamos el permiso, no usar el stream.
            if (!state.isScanning) {
                try { stream.getTracks().forEach(t => t.stop()); } catch (e) { /* noop */ }
                return;
            }
            if (state.scannerStream) {
                try { state.scannerStream.getTracks().forEach(t => t.stop()); } catch (e) { /* noop */ }
            }
            state.scannerStream = stream;

            scannerVideo.srcObject = state.scannerStream;
            scannerVideo.setAttribute('playsinline', 'true');
            await scannerVideo.play();

            if (!state.isScanning) return;
            scanQRCodeFrame();

            // Si el permiso aún no se concedió (sin gesto), la cámara no entrega frames:
            // el timer de salud ya programado arriba mostrará el botón de toque.
        } catch (err) {
            console.warn('Scanner camera error:', err);
            // Mantener la pantalla del escáner y reintentar con un toque.
            // La opción de código manual sigue disponible debajo.
            showScanRetry('Se necesita el permiso de la cámara para escanear el QR');
        }
    }

    function stopQRScanner() {
        state.isScanning = false;
        hideScanRetry();
        if (state.scanAnimationId) {
            cancelAnimationFrame(state.scanAnimationId);
            state.scanAnimationId = null;
        }
        if (state.scannerStream) {
            state.scannerStream.getTracks().forEach(t => t.stop());
            state.scannerStream = null;
        }
    }

    // Vuelve a la pantalla de escáner / ingreso manual y detiene cualquier
    // cámara que haya quedado activa tras una conexión fallida.
    function returnToConnect() {
        stopQRScanner();
        if (state.stream) {
            try { state.stream.getTracks().forEach(t => t.stop()); } catch (e) { /* noop */ }
            state.stream = null;
        }
        cameraScreen.classList.remove('active');
        connectScreen.classList.add('active');
        manualContainer.style.display = 'none';
        scannerContainer.style.display = 'flex';
    }

    function scanQRCodeFrame() {
        if (!state.isScanning) return;

        if (scannerVideo.readyState === scannerVideo.HAVE_ENOUGH_DATA) {
            hideScanRetry();
            const canvas = scannerCanvas;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });

            canvas.width = scannerVideo.videoWidth;
            canvas.height = scannerVideo.videoHeight;

            ctx.drawImage(scannerVideo, 0, 0, canvas.width, canvas.height);
            const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);

            if (typeof jsQR !== 'undefined') {
                const code = jsQR(imageData.data, imageData.width, imageData.height, {
                    inversionAttempts: 'attemptBoth'
                });

                if (code && code.data) {
                    console.log('🎯 QR Code detected:', code.data);
                    handleScannedQR(code.data);
                    return;
                }
            }
        }

        state.scanAnimationId = requestAnimationFrame(scanQRCodeFrame);
    }

    function handleScannedQR(data) {
        // Haptic feedback & audio beep
        if ('vibrate' in navigator) {
            navigator.vibrate([80, 40, 80]);
        }

        stopQRScanner();

        let targetRoom = data.trim();
        let targetHost = null;
        let targetKey = null;

        // Check if QR contains full URL
        try {
            if (data.startsWith('http://') || data.startsWith('https://')) {
                const url = new URL(data);
                const roomParam = url.searchParams.get('room');
                if (roomParam) {
                    targetRoom = roomParam.toUpperCase();
                }
                // La clave de la sala viaja en el QR: si se redirige a otro
                // origen hay que conservarla o el servidor pide NEED_KEY.
                const keyParam = url.searchParams.get('key');
                if (keyParam) targetKey = keyParam;
                targetHost = url.origin;
            }
        } catch (e) {}

        state.roomId = targetRoom.toUpperCase();
        roomInput.value = state.roomId;

        if (targetHost && targetHost !== window.location.origin) {
            // Redirect to the server from the QR code
            const target = `${targetHost}/mobile/?room=${state.roomId}${targetKey ? `&key=${encodeURIComponent(targetKey)}` : ''}`;
            window.location.href = target;
            return;
        }

        if (targetKey) state.roomKey = targetKey;
        connect();
    }

    // ─── Device identity (para "buscar dispositivos en la red") ─
    function deviceMeta() {
        const ua = navigator.userAgent;
        let model = 'iPhone';
        if (/iPad/.test(ua)) model = 'iPad';
        else if (/iPod/.test(ua)) model = 'iPod';
        else if (/Android/i.test(ua)) model = 'Android';
        let os = '';
        const iosM = ua.match(/OS (\d+)(?:_(\d+))?/);
        if (iosM) os = 'iOS ' + iosM[1] + '.' + (iosM[2] || '0');
        else { const am = ua.match(/Android (\d+(?:\.\d+)?)/); if (am) os = 'Android ' + am[1]; }
        return {
            name: model,
            model: os ? (model + ' (' + os + ')') : model,
            platform: /Android/i.test(ua) ? 'android' : 'ios'
        };
    }

    function getDeviceId() {
        let id = null;
        try { id = localStorage.getItem('lensvia-device-id'); } catch (e) { /* noop */ }
        if (!id) {
            id = 'dev-' + Math.random().toString(36).slice(2, 10);
            try { localStorage.setItem('lensvia-device-id', id); } catch (e) { /* noop */ }
        }
        return id;
    }

    function registerDevice() {
        if (!state.socket || !state.roomId) return;
        const m = deviceMeta();
        state.socket.emit('register-device', {
            deviceId: getDeviceId(),
            name: m.name,
            model: m.model,
            platform: m.platform,
            native: /Capacitor|Cordova|ionic/i.test(navigator.userAgent)
        });
    }

    // ─── Last-room auto-reconnect ───────────────────────────
    // Se guardan sala, clave y momento de la conexión para poder reentrar
    // solo al recargar la página (antes se perdía la sesión y había que
    // volver a escanear el QR).
    const LAST_KEY_KEY = 'lensvia-last-room-key';
    const LAST_TS_KEY = 'lensvia-last-room-ts';
    const RECONNECT_MAX_AGE = 12 * 60 * 60 * 1000; // 12 h

    function saveRoom(room, key) {
        try { localStorage.setItem(LAST_ROOM_KEY, room); } catch (e) { /* noop */ }
        try { if (key) localStorage.setItem(LAST_KEY_KEY, key); } catch (e) { /* noop */ }
        try { localStorage.setItem(LAST_TS_KEY, String(Date.now())); } catch (e) { /* noop */ }
    }

    function savedRoom() {
        try {
            const room = (localStorage.getItem(LAST_ROOM_KEY) || '').trim().toUpperCase();
            if (!room) return null;
            const ts = parseInt(localStorage.getItem(LAST_TS_KEY) || '0', 10) || 0;
            // Sin marca de tiempo (sesión antigua) se acepta: el servidor
            // avisará si la sala ya no existe y se vuelve al escáner.
            if (ts && (Date.now() - ts) > RECONNECT_MAX_AGE) return null;
            const key = localStorage.getItem(LAST_KEY_KEY) || '';
            return { room, key };
        } catch (e) { return null; }
    }

    // ─── Pantalla de confianza del certificado ─────────────
    // El QR abre la página por HTTP (para que Safari no enseñe la pantalla de
    // "sitio no seguro"). Si el certificado del PC todavía no es de confianza,
    // la cámara no arrancaría: aquí se guía en dos pasos y, en cuanto el
    // certificado es válido, se salta solo al HTTPS conservando sala y clave.
    function showTrustScreen(params) {
        const screen = $('#trust-screen');
        const hint = $('#trust-hint');
        if (!screen) return;
        $('#connect-screen').style.display = 'none';
        screen.style.display = 'flex';

        const room = (params.get('room') || state.roomId || '').toUpperCase();
        // La misma página por HTTPS, con la sala y la clave que trae el QR.
        const secureUrl = () => window.LENSVIA_HTTPS_URL
            || `https://${location.hostname}:3000${location.pathname}${location.search}`;

        // La descarga va por HTTP: por HTTPS Safari avisaría del certificado
        // justo al intentar bajar el perfil.
        const install = $('#trust-install');
        if (install) install.href = `${location.origin}/Lensvia-Trust.mobileconfig`;

        const open = $('#trust-open');
        if (open) open.addEventListener('click', () => { location.href = secureUrl(); });

        // Si el certificado ya es de confianza, el iframe de /trust-check avisa
        // al padre y la página se redirige sola al HTTPS (lo monta el script del
        // <head>). Si a los pocos segundos seguimos aquí, es que no lo es.
        if (hint) {
            hint.textContent = room ? `Sala ${room}. Comprobando el certificado…`
                : 'Comprobando el certificado…';
            setTimeout(() => {
                hint.textContent = 'El certificado todavía no es de confianza: completa los dos pasos de arriba.';
            }, 3500);
        }
    }

    // ─── Connection ─────────────────────────────────────────
    // El usuario puede teclear "CODIGO CLAVE" (o solo "CODIGO", si ya vino
    // desde el QR). Se separa el código de sala de su clave de acceso.
    function splitRoomAndKey(raw) {
        const text = String(raw || '').trim();
        const m = text.match(/^([A-Za-z0-9]{4,12})\s+(\S+)$/);
        if (m) return { room: m[1].toUpperCase(), key: m[2] };
        return { room: text.toUpperCase(), key: state.roomKey || '' };
    }

    function connect(explicitRoom) {
        stopQRScanner();

        const parsed = splitRoomAndKey(explicitRoom || roomInput.value || state.roomId || '');
        const room = parsed.room;
        if (!room) {
            showStatus('Ingresa el código de sala', 'error');
            return;
        }
        state.roomKey = parsed.key || null;

        state.roomId = room;
        saveRoom(room, state.roomKey);
        showStatus('Conectando...', '');
        connectBtn.disabled = true;

        // Evita sockets duplicados si se llama dos veces seguidas
        if (state.socket) {
            try {
                if (state.socket.connected) return;
                state.socket.connect();
                return;
            } catch (e) {}
        }

        state.socket = io({
            transports: ['websocket', 'polling'],
            reconnection: true,
            reconnectionAttempts: LENSVIA.RECONNECT.MAX_ATTEMPTS,
            reconnectionDelay: LENSVIA.RECONNECT.BASE_DELAY,
            reconnectionDelayMax: LENSVIA.RECONNECT.MAX_DELAY
        });

        // Aviso (sin patada): si tras 12s no conectó, avisa pero SIGUE
        // reintentando solo mientras la página siga abierta.
        if (state.connectTimer) clearTimeout(state.connectTimer);
        state.connectTimer = setTimeout(() => {
            if (!state.socket || state.socket.connected) return;
            showStatus('Conectando... verifica la IP, sigo reintentando', 'error');
            connectBtn.disabled = false;
        }, 12000);

        state.socket.on('connect', () => {
            console.log('🔌 Socket connected');
            if (state.connectTimer) { clearTimeout(state.connectTimer); state.connectTimer = null; }
            registerDevice();
            state.socket.emit('join-room', { room: state.roomId, role: 'mobile', key: state.roomKey }, (response) => {
                if (response.error) {
                    const sinClave = response.code === 'NEED_KEY';
                    showStatus(sinClave
                        ? 'Código incorrecto. Escanea el QR o teclea "CÓDIGO clave".'
                        : 'Sala no encontrada. Verifica el código.', 'error');
                    connectBtn.disabled = false;
                    // No quedarse en una pantalla de cámara negra: volver al escáner/manual
                    // y limpiar la sala guardada que ya no existe.
                    returnToConnect();
                    try { localStorage.removeItem(LAST_ROOM_KEY); } catch (e) { /* noop */ }
                    try { localStorage.removeItem(LAST_KEY_KEY); } catch (e) { /* noop */ }
                    try { localStorage.removeItem(LAST_TS_KEY); } catch (e) { /* noop */ }
                    startQRScanner();
                    return;
                }
                showStatus('Conectado, iniciando cámara...', 'success');
                startCamera();
                registerDevice();
            });
        });

        state.socket.on('connect_error', () => {
            showStatus('Error de conexión al servidor', 'error');
            connectBtn.disabled = false;
        });

        state.socket.on('disconnect', () => {
            updateConnectionUI('disconnected');
            if (!state.reconnecting) {
                showStatus('Desconectado del servidor', 'error');
            }
        });

        state.socket.on('reconnect_attempt', () => {
            state.reconnecting = true;
            updateConnectionUI('connecting');
            showStatus('Reconectando...', '');
        });

        state.socket.on('reconnect_failed', () => {
            state.reconnecting = true;
            updateConnectionUI('connecting');
            showStatus('Reconectando...', '');
        });

        state.socket.on('reconnect_error', () => {
            updateConnectionUI('connecting');
        });

        state.socket.on('reconnect', () => {
            state.reconnecting = false;
            // Limpiar los peers WebRTC de la sesión anterior (quedaron "muertos" al
            // desconectarse el socket). Recreated en initWebRTC de forma limpia.
            for (const id of Object.keys(state.rtcs)) {
                try { state.rtcs[id].close(); } catch (e) { /* noop */ }
                delete state.rtcs[id];
            }
            state.socket.emit('join-room', { room: state.roomId, role: 'mobile', key: state.roomKey }, (res) => {
                if (res && res.error) {
                    // La sala ya no existe (servidor reiniciado): volver a escanear
                    try { localStorage.removeItem(LAST_ROOM_KEY); } catch (e) {}
                    try { localStorage.removeItem(LAST_KEY_KEY); } catch (e) {}
                    try { localStorage.removeItem(LAST_TS_KEY); } catch (e) {}
                    returnToConnect();
                    startQRScanner();
                    return;
                }
                if (state.stream) {
                    initWebRTC();
                }
                registerDevice();
            });
        });

        state.socket.on('select-device', (data) => {
            if (!state.stream) startCamera();
        });

        state.socket.on('peer-joined', (data) => {
            if (data.role === 'desktop' || data.role === 'monitor') {
                console.log('🖥️ Peer joined:', data.id);
                state.knownPeers.add(data.id);
                if (state.stream) {
                    addPeer(data.id);
                }
            }
        });

        state.socket.on('peer-left', (data) => {
            if (data.role === 'desktop' || data.role === 'monitor') {
                state.knownPeers.delete(data.id);
                removePeer(data.id);
            }
        });

        setupRemoteControls();
    }

    // Abre la cámara sí o sí: intenta lo pedido y solo degrada si falla.
    async function openCameraStream(prefs) {
        const audioPrefs = {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false
        };
        const attempts = [
            prefs,
            { facingMode: state.facingMode, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
            { facingMode: state.facingMode, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } },
            { facingMode: state.facingMode },
            true
        ];
        let lastErr = null;
        for (const video of attempts) {
            try {
                return await navigator.mediaDevices.getUserMedia({ video, audio: audioPrefs });
            } catch (e) { lastErr = e; }
        }
        throw lastErr;
    }

    // Sincroniza estado y botones con lo que la cámara REALMENTE entregó.
    function syncQualityUI() {
        const track = state.stream?.getVideoTracks()[0];
        if (!track) return;
        const s = track.getSettings();
        if (s.frameRate) state.currentFPS = Math.round(s.frameRate);
        const h = s.height || 0;
        let best = '480p', bestD = 1e9;
        for (const k of Object.keys(LENSVIA.RESOLUTIONS)) {
            const d = Math.abs(LENSVIA.RESOLUTIONS[k].height - h);
            if (d < bestD) { bestD = d; best = k; }
        }
        state.currentResolution = best;
        resolutionLabel.textContent = `${s.width}x${s.height}`;
        document.querySelectorAll('#resolution-group .toggle-btn').forEach(b => {
            b.classList.toggle('active', b.dataset.value === best);
        });
        let bestFps = null, bestFpsD = 6;
        document.querySelectorAll('#fps-group .toggle-btn').forEach(b => {
            const d = Math.abs(parseInt(b.dataset.value) - state.currentFPS);
            if (d < bestFpsD) { bestFpsD = d; bestFps = b.dataset.value; }
        });
        document.querySelectorAll('#fps-group .toggle-btn').forEach(b => {
            b.classList.toggle('active', b.dataset.value === bestFps);
        });
    }

    // ─── Camera ─────────────────────────────────────────────
    async function startCamera() {
        // Activar la pantalla de cámara de inmediato para poder ofrecer el botón de
        // toque si getUserMedia se cuelga (permiso sin gesto en iOS).
        connectScreen.classList.remove('active');
        cameraScreen.classList.add('active');

        // Timer ANTES de getUserMedia: la promesa puede quedar colgada hasta que el
        // usuario toque, así que el aviso debe poder mostrarse igualmente.
        hideCamRetry();
        state.camRetryTimer = setTimeout(() => {
            if (localVideo && !localVideo.videoWidth) {
                showCamRetry('Toca para activar la cámara');
            }
        }, 2500);

        try {
            const res = LENSVIA.RESOLUTIONS[state.currentResolution];
            state.stream = await openCameraStream({
                facingMode: state.facingMode,
                width: { ideal: res.width },
                height: { ideal: res.height },
                frameRate: { ideal: state.currentFPS }
            });
            localVideo.srcObject = state.stream;
            try { await localVideo.play(); } catch (e) { /* noop */ }

            detectCapabilities();

            const videoTrack = state.stream.getVideoTracks()[0];
            state.rawVideoTrack = videoTrack;
            syncQualityUI();

            // La cámara arranca ya en la orientación que toque (en "Auto",
            // según cómo esté sostenido el teléfono) y se queda escuchando
            // los giros mientras dure la conexión.
            await applyOrientation(state.orientation);
            watchDeviceOrientation();

            setupAudioProcessing();
            initWebRTC();

            // La belleza nunca bloquea la entrada: si falla al arrancar,
            // la cámara igual queda funcionando sin filtro.
            if (state.beautyConfig.on) {
                try {
                    await startBeauty();
                } catch (e) {
                    console.warn('Beauty start failed, continuing without filter:', e);
                }
            }

        } catch (err) {
            console.error('Camera error:', err);
            showStatus('Error al acceder a la cámara: ' + err.message, 'error');
            connectBtn.disabled = false;
            cameraScreen.classList.remove('active');
            connectScreen.classList.add('active');
        }
    }

    // ─── Camera Capabilities ────────────────────────────────
    function detectCapabilities() {
        const videoTrack = state.stream.getVideoTracks()[0];
        if (!videoTrack) return;

        const caps = videoTrack.getCapabilities ? videoTrack.getCapabilities() : {};
        state.capabilities = caps;

        if (caps.zoom) {
            $('#zoom-group').style.display = 'block';
            const slider = $('#zoom-slider');
            slider.min = caps.zoom.min;
            slider.max = caps.zoom.max;
            slider.step = caps.zoom.step || 0.1;
        }

        if (caps.exposureCompensation) {
            $('#exposure-group').style.display = 'block';
            const slider = $('#exposure-slider');
            slider.min = caps.exposureCompensation.min;
            slider.max = caps.exposureCompensation.max;
            slider.step = caps.exposureCompensation.step || 0.1;
        }

        if (state.socket) {
            state.socket.emit('capabilities', {
                zoom: !!caps.zoom,
                torch: !!caps.torch,
                exposure: !!caps.exposureCompensation,
                focusMode: caps.focusMode || [],
                whiteBalanceMode: caps.whiteBalanceMode || [],
                facingMode: caps.facingMode || []
            });
        }
    }

    // ─── WebRTC ─────────────────────────────────────────────
    // Multiple peers supported: one LensviaRTC per receiver
    // (desktop panel + OBS browser source can be connected at once)
    function addPeer(peerId) {
        if (state.rtcs[peerId]) return;

        const rtc = new LensviaRTC('mobile', state.socket, state.roomId, peerId);
        rtc.createPeerConnection();

        rtc.onConnectionStateChange = (connState) => {
            updateConnectionUI(connState);
            if (connState === 'failed') {
                // Renegociación completa con ese peer (topada: si la red está
                // muerta, lo resuelve el socket-reconnect, no un bucle)
                rtc._failTries = (rtc._failTries || 0) + 1;
                if (rtc._failTries > 4) return;
                setTimeout(() => {
                    const cur = state.rtcs[peerId];
                    if (!cur || cur !== rtc) return;
                    try {
                        const st = cur.peerConnection && cur.peerConnection.connectionState;
                        if (st !== 'failed' && st !== 'closed') return;
                    } catch (e) { return; }
                    if (!state.socket || !state.socket.connected || !state.stream) return;
                    removePeer(peerId);
                    addPeer(peerId);
                }, 2500);
            }
        };

        rtc.onStats = (stats) => {
            updateStatsUI(stats);
            if (state.socket) {
                state.socket.emit('stats-update', stats);
            }
        };

        state.rtcs[peerId] = rtc;
        rtc.addStreamAndOffer(state.stream);
    }

    function removePeer(peerId) {
        const rtc = state.rtcs[peerId];
        if (rtc) {
            rtc.close();
            delete state.rtcs[peerId];
        }
        if (Object.keys(state.rtcs).length === 0) {
            updateConnectionUI('disconnected');
        }
    }

    function initWebRTC() {
        if (!state.stream) return;
        // Ensure we have a peer connection for every known peer
        if (state.knownPeers.size > 0) {
            state.knownPeers.forEach(peerId => addPeer(peerId));
        } else if (Object.keys(state.rtcs).length === 0) {
            addPeer(null);
        }
    }

    // ─── Audio Processing ───────────────────────────────────
    function setupAudioProcessing() {
        try {
            state.audioContext = new (window.AudioContext || window.webkitAudioContext)();
            const source = state.audioContext.createMediaStreamSource(state.stream);
            state.gainNode = state.audioContext.createGain();
            state.gainNode.gain.value = 1.0;

            const destination = state.audioContext.createMediaStreamDestination();
            source.connect(state.gainNode);
            state.gainNode.connect(destination);

            const processedAudioTrack = destination.stream.getAudioTracks()[0];
            const originalAudioTrack = state.stream.getAudioTracks()[0];
            if (originalAudioTrack && processedAudioTrack) {
                state.stream.removeTrack(originalAudioTrack);
                state.stream.addTrack(processedAudioTrack);
            }
        } catch (e) {
            console.warn('Audio processing not available:', e);
        }
    }

    // ─── Camera Controls ────────────────────────────────────
    async function switchCamera() {
        state.facingMode = state.facingMode === 'user' ? 'environment' : 'user';

        const beautyReset = state.beautyOn;
        if (beautyReset) {
            const rawV = LensviaBeauty.stop();
            if (rawV && rawV.readyState !== 'ended') rawV.stop();
            state.beautyOn = false;
        }

        state.stream.getTracks().forEach(track => track.stop());

        const res = LENSVIA.RESOLUTIONS[state.currentResolution];
        try {
            state.stream = await navigator.mediaDevices.getUserMedia({
                video: {
                    facingMode: state.facingMode,
                    width: { ideal: res.width },
                    height: { ideal: res.height },
                    frameRate: { ideal: state.currentFPS }
                },
                audio: {
                    echoCancellation: false,
                    noiseSuppression: false,
                    autoGainControl: false
                }
            });

            localVideo.srcObject = state.stream;
            detectCapabilities();
            setupAudioProcessing();

            for (const rtc of Object.values(state.rtcs)) {
                if (rtc && rtc.peerConnection) {
                    const videoTrack = state.stream.getVideoTracks()[0];
                    const audioTrack = state.stream.getAudioTracks()[0];
                    await rtc.replaceVideoTrack(videoTrack);
                    if (audioTrack) await rtc.replaceAudioTrack(audioTrack);
                }
            }

            state.rawVideoTrack = state.stream.getVideoTracks()[0];
            const settings = state.stream.getVideoTracks()[0].getSettings();
            resolutionLabel.textContent = `${settings.width}x${settings.height}`;

            state.flashOn = false;
            updateFlashUI();
            applyVideoFilters();

            if (beautyReset) await startBeauty();
        } catch (err) {
            console.error('Switch camera error:', err);
        }
    }

    function toggleFlash() {
        const track = state.rawVideoTrack || state.stream?.getVideoTracks()[0];
        if (!track) return;

        const caps = track.getCapabilities ? track.getCapabilities() : {};
        if (!caps.torch) {
            // En iPhone (Safari) no hay linterna: el boton avisa en vez de
            // no hacer nada en silencio.
            console.warn('Flash not supported on this lens');
            showStatus('Este dispositivo no tiene flash controlable', 'error');
            return;
        }

        state.flashOn = !state.flashOn;
        track.applyConstraints({
            advanced: [{ torch: state.flashOn }]
        }).catch(e => console.warn('Flash error:', e));

        updateFlashUI();

        if (state.socket) {
            state.socket.emit('camera-status', { flash: state.flashOn });
        }
    }

    function updateFlashUI() {
        const btn = $('#btn-flash');
        const icon = $('#flash-icon');
        if (state.flashOn) {
            btn.classList.add('flash-on');
            icon.textContent = '💡';
        } else {
            btn.classList.remove('flash-on');
            icon.textContent = '⚡';
        }
    }

    function toggleMic() {
        state.micOn = !state.micOn;
        const audioTracks = state.stream?.getAudioTracks();
        if (audioTracks) {
            audioTracks.forEach(track => track.enabled = state.micOn);
        }

        const btn = $('#btn-mic');
        const icon = $('#mic-icon');
        if (state.micOn) {
            btn.classList.add('active');
            icon.textContent = '🎤';
        } else {
            btn.classList.remove('active');
            icon.textContent = '🔇';
        }
    }

    function toggleStats() {
        state.statsVisible = !state.statsVisible;
        statsOverlay.classList.toggle('hidden', !state.statsVisible);
        $('#btn-stats').classList.toggle('active', state.statsVisible);
    }

    function toggleSettings(force) {
        const show = typeof force === 'boolean' ? force : !state.settingsVisible;
        state.settingsVisible = show;
        settingsPanel.classList.toggle('hidden', !show);
        $('#settings-scrim').classList.toggle('hidden', !show);
        $('#btn-settings').classList.toggle('active', show);
    }

    async function changeResolution(preset) {
        state.currentResolution = preset;

        const track = state.rawVideoTrack || state.stream?.getVideoTracks()[0];
        if (track) {
            // ideal: estable en todos los teléfonos (exact peleaba con el
            // sensor: congelaba y reportaba rarezas como 2714x1526).
            // El ahorro real viene del tope de bitrate de abajo.
            // Las dimensiones se piden YA GIRADAS si se está en vertical, para
            // que cambiar de resolución no rompa la orientación.
            const d = dimsForOrientation(desiredOrientation());
            try {
                await track.applyConstraints({
                    width: { ideal: d.width },
                    height: { ideal: d.height }
                });
            } catch (e) {
                console.warn('Resolution change error:', e);
            }

            const settings = track.getSettings();
            resolutionLabel.textContent = `${settings.width}x${settings.height}`;
            applyPreviewOrientation(realTrackOrientation());
        }

        // El tope de bitrate SÍ cambia con la resolución (antes quedaba fijo).
        const cap = (LENSVIA.BITRATE_BY_RES && LENSVIA.BITRATE_BY_RES[preset])
            || LENSVIA.BITRATE.high * 1000;
        for (const id of Object.keys(state.rtcs)) {
            try {
                await state.rtcs[id].setVideoLimits({ maxBitrate: cap, maxFramerate: state.currentFPS });
            } catch (e) {}
        }

        if (state.socket) {
            state.socket.emit('camera-status', { resolution: preset });
        }
    }

    async function changeFPS(fps) {
        state.currentFPS = fps;

        const track = state.rawVideoTrack || state.stream?.getVideoTracks()[0];
        if (track) {
            try {
                await track.applyConstraints({
                    frameRate: { ideal: fps }
                });
            } catch (e) {
                console.warn('FPS change error:', e);
            }
        }

        for (const id of Object.keys(state.rtcs)) {
            try {
                await state.rtcs[id].setVideoLimits({ maxFramerate: fps });
            } catch (e) {}
        }

        // La belleza fija su ritmo al arrancar: reiniciarla para que tome los fps
        if (state.stream && state.beautyOn) {
            try {
                stopBeauty();
                await startBeauty();
            } catch (e) {
                console.warn('Beauty restart error:', e);
            }
        }

        if (state.socket) {
            state.socket.emit('camera-status', { fps });
        }
    }

    function applyFilter(filterName) {
        state.currentFilter = filterName;
        const filterDef = LENSVIA.FILTERS[filterName];
        if (filterDef) {
            localVideo.style.filter = filterDef.css === 'none' ? '' : filterDef.css;
        }
        applyVideoFilters();

        if (state.socket) {
            state.socket.emit('filter-change', { filter: filterName });
        }
    }

    function applyVideoFilters() {
        const filterDef = LENSVIA.FILTERS[state.currentFilter] || LENSVIA.FILTERS.none;
        let cssFilter = filterDef.css === 'none' ? '' : filterDef.css;

        const adjustments = [];
        if (state.brightness !== 100) adjustments.push(`brightness(${state.brightness / 100})`);
        if (state.contrast !== 100) adjustments.push(`contrast(${state.contrast / 100})`);
        if (state.saturation !== 100) adjustments.push(`saturate(${state.saturation / 100})`);

        localVideo.style.filter = [cssFilter, ...adjustments].filter(Boolean).join(' ') || 'none';
    }

    // ─── Orientación REAL de la cámara ────────────────────────────────
    // Antes esto solo aplicaba una clase CSS con transform: rotate al preview:
    // la cámara NUNCA cambiaba de formato y el PC seguía recibiendo el video
    // horizontal. Ahora se cambia de verdad, se comprueba lo que la cámara
    // entregó y se le avisa al PC para que su ventana se ponga vertical.

    // Cómo está sostenido el teléfono ahora mismo.
    function physicalOrientation() {
        let ang = null;
        if (screen.orientation && typeof screen.orientation.angle === 'number') ang = screen.orientation.angle;
        else if (typeof window.orientation === 'number') ang = window.orientation;
        if (ang === null || isNaN(ang)) {
            return (window.innerHeight > window.innerWidth) ? 'portrait' : 'landscape';
        }
        ang = ((Math.round(ang) % 360) + 360) % 360;
        return (ang === 90 || ang === 270) ? 'landscape' : 'portrait';
    }

    // Orientación efectiva que se quiere ahora: la forzada por el PC, o la
    // física del teléfono si estamos en "Auto".
    function desiredOrientation() {
        if (state.orientation === 'portrait') return 'portrait';
        if (state.orientation === 'landscape') return 'landscape';
        return physicalOrientation();
    }

    // Los presets están en horizontal; para vertical se piden giradas.
    function dimsForOrientation(orientation) {
        const res = LENSVIA.RESOLUTIONS[state.currentResolution] || LENSVIA.RESOLUTIONS['720p'];
        return orientation === 'portrait'
            ? { width: res.height, height: res.width }
            : { width: res.width, height: res.height };
    }

    // Lo que la cámara REALMENTE está mandando ahora mismo.
    function realTrackOrientation() {
        const track = state.rawVideoTrack || state.stream?.getVideoTracks()[0];
        const s = track && track.getSettings ? track.getSettings() : null;
        if (s && s.width && s.height) return s.height > s.width ? 'portrait' : 'landscape';
        return 'landscape';
    }

    // El preview ya NO se rota con CSS: si la cámara manda vertical de verdad,
    // girarlo otra vez lo dejaría tumbado. Solo se ajusta el encuadre para que
    // el cuadro vertical entre entero en vez de recortarse.
    function applyPreviewOrientation(real) {
        localVideo.classList.remove('orient-portrait', 'orient-landscape');
        localVideo.classList.toggle('vertical', real === 'portrait');
        localVideo.classList.toggle('horizontal', real !== 'portrait');
    }

    async function applyOrientation(mode) {
        state.orientation = mode;
        document.querySelectorAll('#orientation-group .toggle-btn').forEach(b => {
            b.classList.toggle('active', b.dataset.value === mode);
        });

        const desired = desiredOrientation();
        const track = state.rawVideoTrack || state.stream?.getVideoTracks()[0];

        if (track) {
            const d = dimsForOrientation(desired);
            try {
                await track.applyConstraints({ width: { ideal: d.width }, height: { ideal: d.height } });
            } catch (e) {
                console.warn('Orientation change error:', e);
            }
        }

        // Manda lo que la cámara entregó de verdad: hay teléfonos que giran
        // solos según cómo se sostienen, y otros que ignoran las dimensiones
        // pedidas. El PC se informa del formato real, no del pedido.
        const real = realTrackOrientation();
        applyPreviewOrientation(real);

        const s = track && track.getSettings ? track.getSettings() : null;
        if (state.socket) {
            state.socket.emit('camera-status', {
                orientation: mode,
                realOrientation: real,
                width: (s && s.width) || 0,
                height: (s && s.height) || 0
            });
        }
        return real;
    }

    // En "Auto" se sigue la rotación física del teléfono. Con retardo corto
    // para no pedir la cámara en cada pompadeo del sensor.
    let orientRotateTimer = null;
    function onDeviceRotate() {
        if (state.orientation !== 'auto') return;
        clearTimeout(orientRotateTimer);
        orientRotateTimer = setTimeout(() => { applyOrientation('auto'); }, 400);
    }
    function watchDeviceOrientation() {
        if (screen.orientation && screen.orientation.addEventListener) {
            screen.orientation.addEventListener('change', onDeviceRotate);
        } else {
            window.addEventListener('orientationchange', onDeviceRotate);
        }
    }

    function toggleBlackout() {
        state.blackout = !state.blackout;
        const overlay = $('#blackout-overlay');
        const btn = $('#btn-blackout-quick');
        if (state.blackout) {
            overlay.style.display = 'flex';
            if (btn) {
                btn.classList.add('active');
                btn.querySelector('span').textContent = '☀️';
                btn.querySelector('small').textContent = 'Ver';
            }
            if (navigator.wakeLock) {
                navigator.wakeLock.request('screen').catch(() => {});
            }
        } else {
            overlay.style.display = 'none';
            if (btn) {
                btn.classList.remove('active');
                btn.querySelector('span').textContent = '🌙';
                btn.querySelector('small').textContent = 'Negra';
            }
        }
        if (state.socket) {
            state.socket.emit('camera-status', { blackout: state.blackout });
        }
    }

    function toggleFullscreen() {
        const doc = document;
        const fsEl = doc.fullscreenElement || doc.webkitFullscreenElement;
        if (fsEl) {
            const exit = doc.exitFullscreen || doc.webkitExitFullscreen;
            if (exit) exit.call(doc);
        } else {
            const el = doc.documentElement;
            const req = el.requestFullscreen || el.webkitRequestFullscreen;
            if (!req) {
                showStatus('Tu navegador no permite pantalla completa', 'error');
                return;
            }
            try {
                const p = req.call(el);
                if (p && p.catch) p.catch(() => showStatus('No se pudo activar pantalla completa', 'error'));
            } catch (e) {
                showStatus('No se pudo activar pantalla completa', 'error');
            }
        }
    }

    function syncFullscreenUI() {
        const on = !!(document.fullscreenElement || document.webkitFullscreenElement);
        const btn = $('#btn-fullscreen');
        if (btn) btn.classList.toggle('active', on);
        const ico = $('#fullscreen-icon');
        if (ico) ico.textContent = on ? '🗗' : '⛶';
        if (btn) btn.querySelector('small').textContent = on ? 'Salir' : 'Pantalla';
    }

    async function applyZoom() {
        const track = state.rawVideoTrack || state.stream?.getVideoTracks()[0];
        if (!track) return;

        try {
            await track.applyConstraints({
                advanced: [{ zoom: state.zoom }]
            });
        } catch (e) {
            console.warn('Zoom error:', e);
        }
    }

    async function applyExposure(value) {
        const track = state.rawVideoTrack || state.stream?.getVideoTracks()[0];
        if (!track) return;

        try {
            await track.applyConstraints({
                advanced: [{ exposureCompensation: value }]
            });
        } catch (e) {
            console.warn('Exposure error:', e);
        }
    }

    function applyMicGain(value) {
        if (state.gainNode) {
            state.gainNode.gain.value = value;
        }
    }

    // ─── Remote Controls (from Desktop) ─────────────────────
    function setupRemoteControls() {
        state.socket.on('camera-switch', () => switchCamera());
        state.socket.on('flash-toggle', () => toggleFlash());
        state.socket.on('mic-toggle', () => toggleMic());

        state.socket.on('zoom-change', (data) => {
            state.zoom = data.value;
            $('#zoom-slider').value = data.value;
            $('#zoom-value').textContent = data.value.toFixed(1) + 'x';
            applyZoom();
        });

        state.socket.on('resolution-change', (data) => {
            document.querySelectorAll('#resolution-group .toggle-btn').forEach(b => {
                b.classList.toggle('active', b.dataset.value === data.value);
            });
            changeResolution(data.value);
        });

        state.socket.on('fps-change', (data) => {
            document.querySelectorAll('#fps-group .toggle-btn').forEach(b => {
                b.classList.toggle('active', parseInt(b.dataset.value) === data.value);
            });
            changeFPS(data.value);
        });

        state.socket.on('filter-change', (data) => {
            document.querySelectorAll('#filter-group .filter-btn').forEach(b => {
                b.classList.toggle('active', b.dataset.value === data.filter);
            });
            applyFilter(data.filter);
        });

        state.socket.on('brightness-change', (data) => {
            state.brightness = data.value;
            $('#brightness-slider').value = data.value;
            $('#brightness-value').textContent = data.value + '%';
            applyVideoFilters();
        });

        state.socket.on('contrast-change', (data) => {
            state.contrast = data.value;
            $('#contrast-slider').value = data.value;
            $('#contrast-value').textContent = data.value + '%';
            applyVideoFilters();
        });

        state.socket.on('saturation-change', (data) => {
            state.saturation = data.value;
            $('#saturation-slider').value = data.value;
            $('#saturation-value').textContent = data.value + '%';
            applyVideoFilters();
        });

        state.socket.on('mic-gain', (data) => {
            applyMicGain(data.value);
            $('#gain-slider').value = data.value * 100;
            $('#gain-value').textContent = Math.round(data.value * 100) + '%';
        });

        state.socket.on('orientation-change', (data) => {
            applyOrientation(data.value);
        });

        state.socket.on('beauty-config', (data) => {
            applyBeautyConfig(data);
            syncBeautyUI();
        });
    }

    // ─── On-device Beauty (iPhone) ──────────────────────────
    async function startBeauty() {
        if (state.beautyOn || !state.stream) return;
        const rawStream = state.stream;
        const rawV = rawStream.getVideoTracks()[0];
        if (!rawV) return;
        const cfg = state.beautyConfig;
        const track = await LensviaBeauty.start({
            rawStream: rawStream,
            fps: state.currentFPS,
            vendorBase: '/shared/vendor/mediapipe/',
            smooth: cfg.smooth,
            glow: cfg.glow,
            sharp: cfg.sharp,
            faceMode: cfg.faceMode
        });
        if (!track) return;
        const audioTracks = rawStream.getAudioTracks();
        state.rawVideoTrack = rawV;
        rawStream.removeTrack(rawV);
        state.stream = new MediaStream([track, ...audioTracks]);
        state.beautyOn = true;
        localVideo.srcObject = state.stream;
        for (const rtc of Object.values(state.rtcs)) {
            if (rtc && rtc.peerConnection) await rtc.replaceVideoTrack(track);
        }
    }

    function stopBeauty() {
        if (!state.beautyOn) return;
        const processedStream = state.stream;
        const audioTracks = processedStream ? processedStream.getAudioTracks() : [];
        const rawV = LensviaBeauty.stop();
        state.rawVideoTrack = rawV || state.rawVideoTrack;
        state.beautyOn = false;
        state.stream = new MediaStream([...(rawV ? [rawV] : []), ...audioTracks]);
        localVideo.srcObject = state.stream;
        for (const rtc of Object.values(state.rtcs)) {
            if (rtc && rtc.peerConnection && rawV) rtc.replaceVideoTrack(rawV);
        }
    }

    function applyBeautyConfig(cfg) {
        state.beautyConfig = Object.assign({}, state.beautyConfig, cfg);
        if (cfg.on && !state.beautyOn) {
            startBeauty();
        } else if (!cfg.on && state.beautyOn) {
            stopBeauty();
        } else if (state.beautyOn) {
            LensviaBeauty.configure(state.beautyConfig);
        }
    }

    function syncBeautyUI() {
        const cfg = state.beautyConfig;
        beautyToggle.classList.toggle('active', !!cfg.on);
        beautyToggle.textContent = cfg.on ? 'Activado' : 'Desactivado';
        if (quickBeautyBtn) quickBeautyBtn.classList.toggle('active', !!cfg.on);
    }

    function emitBeautyToPC() {
        if (!state.socket) return;
        const cfg = state.beautyConfig;
        state.socket.emit('beauty-config', { on: cfg.on, smooth: cfg.smooth, glow: cfg.glow, sharp: cfg.sharp });
    }

    // ─── Battery Monitor ────────────────────────────────────
    async function monitorBattery() {
        try {
            if ('getBattery' in navigator) {
                const battery = await navigator.getBattery();
                const update = () => {
                    const level = Math.round(battery.level * 100);
                    const charging = battery.charging;
                    batteryLevel.textContent = level + '%';
                    $('#battery-icon').textContent = charging ? '🔌' : (level > 20 ? '🔋' : '🪫');

                    if (state.socket) {
                        state.socket.emit('battery-status', { level, charging });
                    }
                };
                battery.addEventListener('levelchange', update);
                battery.addEventListener('chargingchange', update);
                update();
            }
        } catch (e) {
            batteryLevel.textContent = 'N/A';
        }
    }

    // ─── UI Updates ─────────────────────────────────────────
    function updateConnectionUI(connState) {
        document.body.classList.remove('ui-hidden');
        connectionIndicator.className = 'indicator';
        switch (connState) {
            case 'connected':
                connectionIndicator.classList.add('connected');
                connectionLabel.textContent = 'Conectado';
                break;
            case 'connecting':
            case 'new':
                connectionIndicator.classList.add('connecting');
                connectionLabel.textContent = 'Conectando...';
                break;
            default:
                connectionIndicator.classList.add('disconnected');
                connectionLabel.textContent = 'Desconectado';
        }
    }

    function updateStatsUI(stats) {
        if (!state.statsVisible) return;
        $('#stat-resolution').textContent = stats.video.width ?
            `${stats.video.width}×${stats.video.height}` : '--';
        $('#stat-fps').textContent = stats.video.fps ? Math.round(stats.video.fps) : '--';
        $('#stat-bitrate').textContent = stats.video.bitrate ?
            `${stats.video.bitrate} kbps` : '--';
        $('#stat-latency').textContent = stats.connection.rtt ?
            `${stats.connection.rtt} ms` : '--';
    }

    function showStatus(msg, type) {
        connectStatus.textContent = msg;
        connectStatus.className = 'status-msg ' + (type || '');
        // El panel manual está oculto mientras se escanea el QR, así que el
        // mensaje no se veía nunca. Se refleja también en el escáner.
        const scannerStatus = document.getElementById('scanner-status');
        if (scannerStatus) {
            scannerStatus.textContent = msg || '';
            scannerStatus.className = 'scanner-status ' + (type || '');
        }
    }

    function disconnect() {
        if (state.connectTimer) { clearTimeout(state.connectTimer); state.connectTimer = null; }
        Object.values(state.rtcs).forEach(rtc => rtc.close());
        if (state.socket) state.socket.disconnect();
        if (state.beautyOn) { try { LensviaBeauty.stop(); } catch (e) { /* noop */ } state.beautyOn = false; }
        if (state.rawVideoTrack) { try { state.rawVideoTrack.stop(); } catch (e) { /* noop */ } state.rawVideoTrack = null; }
        if (state.stream) state.stream.getTracks().forEach(t => t.stop());
        if (state.audioContext) state.audioContext.close();

        state.stream = null;
        state.rtcs = {};
        state.socket = null;
        try { localStorage.removeItem(LAST_ROOM_KEY); } catch (e) { /* noop */ }

        cameraScreen.classList.remove('active');
        connectScreen.classList.add('active');
        connectBtn.disabled = false;
        showStatus('Desconectado', '');

        // Re-enable scanner
        manualContainer.style.display = 'none';
        scannerContainer.style.display = 'flex';
        startQRScanner();
    }

    // ─── Keep Awake & Lifecycle ─────────────────────────────
    async function requestWakeLock() {
        try {
            if ('wakeLock' in navigator) {
                await navigator.wakeLock.request('screen');
                console.log('🔒 Wake lock active');
            }
        } catch (e) {}
    }

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
            requestWakeLock();
            if (state.stream) {
                const videoTrack = state.stream.getVideoTracks()[0];
                if (videoTrack && videoTrack.readyState === 'ended') {
                    startCamera();
                }
            }
            // Al volver a la página, reanuda el socket si se había caído
            // para reconectar solo sin tocar nada.
            if (state.roomId && state.socket && !state.socket.connected) {
                try { state.socket.connect(); } catch (e) {}
            }
            // En iOS la cámara se para al ir a segundo plano: al volver, la
            // negociación con el PC suele haber muerto. Se rehace para que
            // el usuario no tenga que tocar nada.
            if (state.stream && state.socket && state.socket.connected) {
                let rehacer = false;
                for (const id of Array.from(state.knownPeers)) {
                    const rtc = state.rtcs[id];
                    let st = 'closed';
                    try { st = (rtc && rtc.peerConnection) ? rtc.peerConnection.connectionState : 'closed'; } catch (e) { st = 'closed'; }
                    if (!rtc || st === 'closed' || st === 'failed') {
                        removePeer(id);
                        rehacer = true;
                    }
                }
                if (rehacer) initWebRTC();
            }
        }
    });
    window.addEventListener('online', () => {
        if (state.roomId && state.socket && !state.socket.connected) {
            try { state.socket.connect(); } catch (e) {}
        }
    });

    document.addEventListener('beauty-detector-unavailable', () => {
        // El detector de rostro no cargó: se revierte la belleza y se avisa para
        // no quedarse con un "Activado" que no hace nada ni emborrona el video.
        if (state.beautyOn) stopBeauty();
        state.beautyConfig.on = false;
        state.beautyConfig.faceMode = true;
        syncBeautyUI();
        if (beautyToggle) beautyToggle.textContent = 'Error belleza';
        showStatus('La belleza no está disponible en este navegador', 'error');
    });

    document.addEventListener('DOMContentLoaded', () => {
        init();
        requestWakeLock();
    });

})();
