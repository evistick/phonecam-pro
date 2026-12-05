/**
 * app.js — Lensvia Mobile Client (iPhone & Android)
 * Live camera QR scanning with auto-connect, WebRTC 1080p 60fps streaming & full controls
 */

(function () {
    'use strict';

    const LOCK_LANDSCAPE = true;

    // ─── State ──────────────────────────────────────────────
    // Puerto HTTP del servidor donde se conecta la app nativa (sin TLS). Antes
    // estaba escrito como número suelto en varios sitios.
    const NATIVE_HTTP_PORT = 3001;

    const state = {
        socket: null,
        rtc: null,
        rtcs: {}, // multi-peer: peerId -> LensviaRTC
        knownPeers: new Set(),
        roomId: null,
        roomKey: null,
        lastAutoJoin: null,
        serverUrl: null,
        stream: null,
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
        orientation: 'landscape',
        blackout: false,
        beautyOn: false,
        connectTimer: null,
        lastConnState: 'disconnected',
        autoJoinTimer: null,
        beautyConfig: { on: false, smooth: 85, glow: 62, sharp: 45, faceMode: true }
    };

    // ─── DOM Elements ───────────────────────────────────────
    const $ = (sel) => document.querySelector(sel);
    const connectScreen = $('#connect-screen');
    const cameraScreen = $('#camera-screen');
    const connectBtn = $('#connect-btn');
    const connectStatus = $('#connect-status');
    const localVideo = $('#local-video');
    const connectionIndicator = $('#connection-indicator');
    const connectionLabel = $('#connection-label');
    const batteryLevel = $('#battery-level');
    const resolutionLabel = $('#resolution-label');
    localVideo.addEventListener('resize', updateResolutionLabel);
    const statsOverlay = $('#stats-overlay');
    const settingsPanel = $('#settings-panel');
    const beautyToggle = $('#beauty-toggle');
    const quickBeautyBtn = $('#btn-quick-beauty');

    // ─── Idioma ─────────────────────────────────────────────
    function initI18n() {
        const i18n = window.LensviaI18n;
        if (!i18n) return;
        // En la app nativa no hay QR, pero un enlace directo puede traer ?lang=.
        const paramLang = i18n.normalizeLang(new URLSearchParams(location.search).get('lang'));
        if (paramLang && (!i18n.hasStoredLang() || !i18n.isManualLang())) {
            i18n.setLang(paramLang);
        } else {
            i18n.init();
        }
        document.title = i18n.t('mobile.title');
        buildLangSelect();
        document.addEventListener('lensvia:langchange', () => {
            document.title = i18n.t('mobile.title');
            updateConnectionUI(state.lastConnState || 'disconnected');
            syncBeautyUI();
            syncFullscreenUI();
            syncBlackoutUI();
        });
    }

    function buildLangSelect() {
        const sel = $('#lang-select');
        const i18n = window.LensviaI18n;
        if (!sel || !i18n) return;
        sel.innerHTML = '';
        i18n.LANGUAGES.forEach((lang) => {
            const opt = document.createElement('option');
            opt.value = lang.code;
            opt.textContent = lang.label;
            sel.appendChild(opt);
        });
        sel.value = i18n.getLang();
        sel.addEventListener('change', () => i18n.setLang(sel.value, { manual: true }));
        document.addEventListener('lensvia:langchange', () => { sel.value = i18n.getLang(); });
    }

    // ─── Initialize ─────────────────────────────────────────
    const LAST_ROOM_KEY = 'lensvia-last-room';

    function init() {
        // Idioma antes que nada: la pantalla de conexión y los avisos ya salen
        // traducidos. En la app nativa no hay QR: manda la última elección o
        // el idioma del sistema.
        initI18n();

        // Migración por renombre PhoneCam → Lensvia: conserva sala, ID y servidor.
        try {
            if (!localStorage.getItem('lensvia-last-room') && localStorage.getItem('phonecam-last-room')) {
                localStorage.setItem('lensvia-last-room', localStorage.getItem('phonecam-last-room'));
            }
            if (!localStorage.getItem('lensvia-device-id') && localStorage.getItem('phonecam-device-id')) {
                localStorage.setItem('lensvia-device-id', localStorage.getItem('phonecam-device-id'));
            }
            if (!localStorage.getItem('lensvia-server') && localStorage.getItem('phonecam-server')) {
                localStorage.setItem('lensvia-server', localStorage.getItem('phonecam-server'));
            }
        } catch (e) {}
        // Pre-fill saved server IP in manual mode
        const savedServer = localStorage.getItem('lensvia-server');
        const serverInput = document.getElementById('server-input');
        if (savedServer && serverInput) {
            serverInput.value = savedServer.replace(/^https?:\/\//, '').replace(/\/+$/, '');
        }

        const params = new URLSearchParams(window.location.search);
        const roomFromUrl = params.get('room');
        // Clave de acceso de la sala (viene en la URL del QR). Sin ella el
        // servidor rechaza la entrada.
        const keyFromUrl = params.get('key');

        if (roomFromUrl) {
            if (keyFromUrl) state.roomKey = keyFromUrl;
            state.roomId = roomFromUrl.toUpperCase();
            connect();
        } else {
            // Sesión anterior: si ya se conectó a una sala desde este móvil,
            // se reentra solo (el servidor avisa si ya no existe).
            const prev = savedRoom();
            if (prev && prev.room) {
                state.roomId = prev.room;
                if (prev.key) state.roomKey = prev.key;
                showStatus(t('mobile.reconnectPrev'), '');
                connect();
            } else if (savedServer) {
                // App nativa: sin QR. Se conecta y el servidor manda la sala
                // activa con 'auto-join' para entrar sola.
                showStatus(t('native.connectingPc'), '');
                connect();
            } else {
                // Primer uso: hay que decirle la IP del PC una vez.
                showStatus(t('native.enterIp'), '');
            }
        }

        // Event listeners
        connectBtn.addEventListener('click', () => connect());
        if (serverInput) {
            serverInput.addEventListener('keypress', (e) => {
                if (e.key === 'Enter') connect();
            });
        }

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

    // ─── Cámara ─────────────────────────────────────────────

    // Vuelve a la pantalla de conexión y detiene cualquier cámara que haya
    // quedado activa tras una conexión fallida.
    function returnToConnect() {
        if (state.stream) {
            try { state.stream.getTracks().forEach(t => t.stop()); } catch (e) { /* noop */ }
            state.stream = null;
        }
        cameraScreen.classList.remove('active');
        connectScreen.classList.add('active');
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
    // solo al reabrir la app (antes se perdía la sesión y había que volver
    // a escanear el QR).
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
            if (ts && (Date.now() - ts) > RECONNECT_MAX_AGE) return null;
            const key = localStorage.getItem(LAST_KEY_KEY) || '';
            return { room, key };
        } catch (e) { return null; }
    }

    // El usuario puede teclear "CODIGO CLAVE" (o solo "CODIGO" si ya vino del QR).
    function splitRoomAndKey(raw) {
        const text = String(raw || '').trim();
        const m = text.match(/^([A-Za-z0-9]{4,12})\s+(\S+)$/);
        if (m) return { room: m[1].toUpperCase(), key: m[2] };
        return { room: text.toUpperCase(), key: state.roomKey || '' };
    }

    // Entra a la sala actual y, si todo va bien, enciende la cámara.
    function joinRoom() {
        state.socket.emit('join-room', { room: state.roomId, role: 'mobile', key: state.roomKey }, (response) => {
            if (response.error) {
                const sinClave = response.code === 'NEED_KEY';
                const oferta = state.lastAutoJoin;
                // La sala guardada ya no existe, pero el servidor ofreció la
                // activa: entrar a esa en vez de obligar a tocar Conectar.
                if (!sinClave && oferta && oferta.roomId && oferta.roomId !== state.roomId) {
                    state.roomId = oferta.roomId;
                    state.roomKey = oferta.key;
                    state.lastAutoJoin = null;
                    saveRoom(state.roomId, state.roomKey);
                    showStatus(t('native.roomUpdated'), 'success');
                    joinRoom();
                    return;
                }
                showStatus(sinClave
                    ? t('native.wrongCode')
                    : t('native.roomNotFound'), 'error');
                connectBtn.disabled = false;
                returnToConnect();
                try { localStorage.removeItem(LAST_ROOM_KEY); } catch (e) { /* noop */ }
                try { localStorage.removeItem(LAST_KEY_KEY); } catch (e) { /* noop */ }
                try { localStorage.removeItem(LAST_TS_KEY); } catch (e) { /* noop */ }
                return;
            }
            showStatus(t('mobile.connectedStarting'), 'success');
            startCamera();
            registerDevice();
        });
    }

    // Acepta "192.168.1.5", "192.168.1.5:3001" o una URL completa y devuelve
    // una URL limpia sin barra final. Sin puerto usa el HTTP de la app nativa.
    function normalize(server) {
        server = server.trim();
        if (!server) return null;
        if (!/^https?:\/\//i.test(server)) {
            server = 'http://' + server;
        }
        const schemeEnd = server.indexOf('://') + 3;
        const hostAndPath = server.slice(schemeEnd);
        const slash = hostAndPath.indexOf('/');
        const host = slash === -1 ? hostAndPath : hostAndPath.slice(0, slash);
        const path = slash === -1 ? '' : hostAndPath.slice(slash);
        const hostWithPort = /:\d+$/.test(host) ? host : host + ':' + NATIVE_HTTP_PORT;
        return (server.slice(0, schemeEnd) + hostWithPort + path).replace(/\/+$/, '');
    }

    function connect(explicitRoom) {
        const parsed = splitRoomAndKey(explicitRoom || state.roomId || '');
        const room = parsed.room;
        if (room) {
            state.roomKey = parsed.key || null;
            state.roomId = room;
            saveRoom(room, state.roomKey);
        }

        // Prefer the IP typed in manual mode; otherwise fall back to the QR/saved server.
        const manualIp = document.getElementById('server-input')?.value.trim();
        let serverUrl;
        if (manualIp) {
            serverUrl = normalize(manualIp);
        } else {
            serverUrl = state.serverUrl || localStorage.getItem('lensvia-server') || null;
        }

        if (!serverUrl) {
            showStatus(t('native.enterIp'), 'error');
            return;
        }

        localStorage.setItem('lensvia-server', serverUrl);
        state.serverUrl = serverUrl;

        showStatus(t('mobile.connecting'), '');
        connectBtn.disabled = true;

        // Evita sockets duplicados si se llama dos veces seguidas
        if (state.socket) {
            try {
                if (state.socket.connected) return;
                state.socket.connect();
                return;
            } catch (e) {}
        }

        // 'native' le dice al servidor que es la app: si hay una sala activa se la
        // manda con 'auto-join' para entrar sola, sin escanear el QR.
        state.socket = io(serverUrl, {
            auth: { native: true },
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
            showStatus(t('mobile.connectingIp'), 'error');
            connectBtn.disabled = false;
        }, 12000);

        state.socket.on('connect', () => {
            console.log('🔌 Socket connected');
            if (state.connectTimer) { clearTimeout(state.connectTimer); state.connectTimer = null; }
            registerDevice();
            if (!state.roomId) {
                // Sin sala todavía: esperar a que el servidor mande la activa.
                showStatus(t('native.searchingRoom'), '');
                if (state.autoJoinTimer) clearTimeout(state.autoJoinTimer);
                state.autoJoinTimer = setTimeout(() => {
                    if (!state.roomId) {
                        showStatus(t('native.noRoomOpen'), 'error');
                    }
                }, 10000);
                return;
            }
            joinRoom();
        });

        // El servidor manda la sala activa cuando la app se abre sin QR.
        state.socket.on('auto-join', (data) => {
            if (state.autoJoinTimer) { clearTimeout(state.autoJoinTimer); state.autoJoinTimer = null; }
            if (!data || !data.roomId) return;
            state.lastAutoJoin = { roomId: String(data.roomId).toUpperCase(), key: data.key || null };
            if (state.roomId) return;
            state.roomId = state.lastAutoJoin.roomId;
            state.roomKey = state.lastAutoJoin.key;
            saveRoom(state.roomId, state.roomKey);
            showStatus(t('native.roomFound'), 'success');
            joinRoom();
        });

        state.socket.on('connect_error', () => {
            showStatus(t('mobile.serverError'), 'error');
            connectBtn.disabled = false;
        });

        state.socket.on('disconnect', () => {
            updateConnectionUI('disconnected');
            if (!state.reconnecting) {
                showStatus(t('mobile.serverDisconnected'), 'error');
            }
        });

        state.socket.on('reconnect_attempt', () => {
            state.reconnecting = true;
            updateConnectionUI('connecting');
        });

        state.socket.on('reconnect_failed', () => {
            state.reconnecting = true;
            updateConnectionUI('connecting');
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
                    // La sala ya no existe (servidor reiniciado): volver a la espera
                    try { localStorage.removeItem(LAST_ROOM_KEY); } catch (e) {}
                    try { localStorage.removeItem(LAST_KEY_KEY); } catch (e) {}
                    try { localStorage.removeItem(LAST_TS_KEY); } catch (e) {}
                    showStatus(t('native.roomGone'), 'error');
                    returnToConnect();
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
                if (data.role === 'desktop') {
                    state.socket.emit('camera-status', { micOn: state.micOn });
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
        updateResolutionLabel();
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
    // iOS muestra el permiso nativo al abrir la app (AppDelegate). Si el
    // auto-join llega mientras el usuario aún está respondiendo al diálogo,
    // getUserMedia puede fallar con NotAllowedError. En vez de rendirse, se
    // reintenta unos segundos: al aceptar, la cámara arranca sola.
    async function openCameraWhenAllowed(prefs) {
        let lastErr = null;
        for (let i = 0; i < 6; i++) {
            try {
                return await openCameraStream(prefs);
            } catch (e) {
                lastErr = e;
                const esperando = e && (
                    e.name === 'NotAllowedError' ||
                    e.name === 'NotReadableError' ||
                    e.name === 'AbortError'
                );
                if (!esperando) throw e;
                await new Promise((r) => setTimeout(r, 1500));
            }
        }
        throw lastErr;
    }

    async function startCamera() {
    // Activar la pantalla de cámara de inmediato.
    connectScreen.classList.remove('active');
    cameraScreen.classList.add('active');

    try {
            const res = LENSVIA.RESOLUTIONS[state.currentResolution];
            state.stream = await openCameraWhenAllowed({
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

            // La cámara arranca ya en la orientación que toque (en "Auto",
            // según cómo esté sostenido el teléfono) y se queda escuchando
            // los giros mientras dure la conexión.
            await applyOrientation(state.orientation);
            syncQualityUI();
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
            // Si iOS denegó el permiso, se explica dónde activarlo; al volver
            // a conectar la app lo reintenta sola (el prompt real ya lo mostró iOS).
            const denegado = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
            showStatus(denegado
                ? t('native.permissionDenied')
                : t('native.cameraError', { msg: err.message }), 'error');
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
        rtc.addStreamAndOffer(state.stream).then(() => {
            const cap = (LENSVIA.BITRATE_BY_RES && LENSVIA.BITRATE_BY_RES[state.currentResolution])
                || LENSVIA.BITRATE.high * 1000;
            rtc.setVideoLimits({ maxBitrate: cap, maxFramerate: state.currentFPS }).catch(() => {});
        }).catch(() => {});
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

    // ─── On-device Beauty (iPhone) ──────────────────────────
    async function startBeauty() {
        if (state.beautyOn || !state.stream) return;
        const rawStream = state.stream;
        const rawV = rawStream.getVideoTracks()[0];
        if (!rawV) return;
        const cfg = state.beautyConfig;
        const track = await LensviaBeauty.start({
            rawStream: rawStream,
            fps: Math.min(60, state.currentFPS),
            vendorBase: 'vendor/mediapipe/',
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
        beautyToggle.textContent = cfg.on ? t('settings.beautyOn') : t('settings.beautyOff');
        if (quickBeautyBtn) quickBeautyBtn.classList.toggle('active', !!cfg.on);
    }

    function emitBeautyToPC() {
        if (!state.socket) return;
        const cfg = state.beautyConfig;
        state.socket.emit('beauty-config', { on: cfg.on, smooth: cfg.smooth, glow: cfg.glow, sharp: cfg.sharp });
    }

    function toggleFlash() {
        const track = state.rawVideoTrack || state.stream?.getVideoTracks()[0];
        if (!track) return;

        const caps = track.getCapabilities ? track.getCapabilities() : {};
        if (!caps.torch) {
            // En iPhone (Safari/WKWebView) no hay linterna: el boton avisa en
            // vez de no hacer nada en silencio.
            console.warn('Flash not supported on this lens');
            showStatus(t('toast.noFlash'), 'error');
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

        // El PC debe reflejar el estado real del micrófono del teléfono.
        if (state.socket) {
            state.socket.emit('camera-status', { micOn: state.micOn });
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
            await applyVideoProfile(track);

            updateResolutionLabel();
            setTimeout(updateResolutionLabel, 300);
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
            await applyVideoProfile(track);
            updateResolutionLabel();
            setTimeout(updateResolutionLabel, 300);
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
        if (LOCK_LANDSCAPE) return 'landscape';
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

    function videoProfileConstraints() {
        const d = dimsForOrientation(desiredOrientation());
        return {
            width: { ideal: d.width, max: d.width },
            height: { ideal: d.height, max: d.height },
            frameRate: { ideal: state.currentFPS, max: state.currentFPS }
        };
    }

    async function applyVideoProfile(track) {
        if (!track) return;
        try {
            await track.applyConstraints(videoProfileConstraints());
        } catch (e) {
            const d = dimsForOrientation(desiredOrientation());
            try {
                await track.applyConstraints({
                    width: { ideal: d.width },
                    height: { ideal: d.height },
                    frameRate: { ideal: state.currentFPS }
                });
            } catch (e2) {
                console.warn('Video profile error:', e2);
            }
        }
    }

    function updateResolutionLabel() {
        if (localVideo.videoWidth && localVideo.videoHeight) {
            resolutionLabel.textContent = `${localVideo.videoWidth}x${localVideo.videoHeight}`;
            return;
        }
        const track = state.rawVideoTrack || state.stream?.getVideoTracks()[0];
        const s = track && track.getSettings ? track.getSettings() : null;
        if (s && s.width && s.height) resolutionLabel.textContent = `${s.width}x${s.height}`;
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
        if (LOCK_LANDSCAPE) mode = 'landscape';
        state.orientation = mode;
        document.querySelectorAll('#orientation-group .toggle-btn').forEach(b => {
            b.classList.toggle('active', b.dataset.value === mode);
        });

        const track = state.rawVideoTrack || state.stream?.getVideoTracks()[0];

        if (track) await applyVideoProfile(track);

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
                height: (s && s.height) || 0,
                micOn: state.micOn
            });
        }
        return real;
    }

    // En "Auto" se sigue la rotación física del teléfono. Con retardo corto
    // para no pedir la cámara en cada pompadeo del sensor.
    let orientRotateTimer = null;
    function onDeviceRotate() {
        if (LOCK_LANDSCAPE) {
            clearTimeout(orientRotateTimer);
            orientRotateTimer = setTimeout(() => { applyOrientation('landscape'); }, 400);
            return;
        }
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

    function syncBlackoutUI() {
        const overlay = $('#blackout-overlay');
        const btn = $('#btn-blackout-quick');
        if (!overlay || !btn) return;
        if (state.blackout) {
            overlay.style.display = 'flex';
            btn.classList.add('active');
            btn.querySelector('span').textContent = '☀️';
            btn.querySelector('small').textContent = t('ctrl.show');
        } else {
            overlay.style.display = 'none';
            btn.classList.remove('active');
            btn.querySelector('span').textContent = '🌙';
            btn.querySelector('small').textContent = t('ctrl.black');
        }
    }

    function toggleBlackout() {
        state.blackout = !state.blackout;
        syncBlackoutUI();
        if (state.blackout && navigator.wakeLock) {
            navigator.wakeLock.request('screen').catch(() => {});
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
                showStatus(t('toast.fullscreenUnsupported'), 'error');
                return;
            }
            try {
                const p = req.call(el);
                if (p && p.catch) p.catch(() => showStatus(t('toast.fullscreenFail'), 'error'));
            } catch (e) {
                showStatus(t('toast.fullscreenFail'), 'error');
            }
        }
    }

    function syncFullscreenUI() {
        const on = !!(document.fullscreenElement || document.webkitFullscreenElement);
        const btn = $('#btn-fullscreen');
        if (btn) btn.classList.toggle('active', on);
        const ico = $('#fullscreen-icon');
        if (ico) ico.textContent = on ? '🗗' : '⛶';
        if (btn) btn.querySelector('small').textContent = on ? t('ctrl.screenExit') : t('ctrl.screen');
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
        state.lastConnState = connState;
        switch (connState) {
            case 'connected':
                connectionIndicator.classList.add('connected');
                connectionLabel.textContent = t('conn.connected');
                break;
            case 'connecting':
            case 'new':
                connectionIndicator.classList.add('connecting');
                connectionLabel.textContent = t('conn.connecting');
                break;
            default:
                connectionIndicator.classList.add('disconnected');
                connectionLabel.textContent = t('conn.disconnected');
        }
    }

    function updateStatsUI(stats) {
        if (stats.video && stats.video.width && stats.video.height) {
            resolutionLabel.textContent = `${stats.video.width}x${stats.video.height}`;
        }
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
    }

    function disconnect() {
        if (state.connectTimer) { clearTimeout(state.connectTimer); state.connectTimer = null; }
        if (state.autoJoinTimer) { clearTimeout(state.autoJoinTimer); state.autoJoinTimer = null; }
        Object.values(state.rtcs).forEach(rtc => rtc.close());
        if (state.socket) state.socket.disconnect();
        if (state.beautyOn) { try { LensviaBeauty.stop(); } catch (e) { /* noop */ } state.beautyOn = false; }
        if (state.rawVideoTrack) { try { state.rawVideoTrack.stop(); } catch (e) { /* noop */ } state.rawVideoTrack = null; }
        if (state.stream) state.stream.getTracks().forEach(t => t.stop());
        if (state.audioContext) state.audioContext.close();

        state.stream = null;
        state.rtcs = {};
        state.knownPeers.clear();
        state.socket = null;
        try { localStorage.removeItem(LAST_ROOM_KEY); } catch (e) { /* noop */ }

        cameraScreen.classList.remove('active');
        connectScreen.classList.add('active');
        connectBtn.disabled = false;
        showStatus(t('native.disconnected'), '');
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
        if (beautyToggle) beautyToggle.textContent = t('beauty.error');
    });

    document.addEventListener('DOMContentLoaded', () => {
        init();
        requestWakeLock();
    });

})();
