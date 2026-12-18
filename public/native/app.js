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
        socketUrl: null,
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
        rawAudioTrack: null,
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
        // Mismo look que el filtro de captura (el que ya quedó pulido).
        beautyConfig: { on: false, smooth: 55, glow: 25, sharp: 0, faceMode: true },
        // Filtro independiente del modo foto/video.
        captureBeautyConfig: { on: false, smooth: 55, glow: 25, sharp: 0, faceMode: true },
        // Motor de belleza activo: 'v2' (WebGL2) o 'v1' (fallback).
        beautyEngine: null,
        beautyStarting: false,
        beautyStartToken: 0,
        livePipeActive: false,
        livePipeBusy: false,
        livePipeQueued: false,
        livePipeRestart: false,
        livePipeChain: Promise.resolve(),
        liveGradeBurned: false,
        liveFilterSentKey: '',
        cameraToken: 0,
        cameraOpening: false,
        liveQualityPending: false,
        captureBeautyEngine: null,

        // Main menu / screens: 'menu' | 'scan' | 'capture'
        mode: 'menu',
        screen: 'menu',

        // Local photo & video capture (native app only)
        captureStream: null,
        captureRawStream: null,
        captureBeautyOn: false,
        captureBeautyBusy: false,
        captureBeautyUnavailable: false,
        captureBeautyChain: Promise.resolve(),
        captureFacing: 'environment',
        captureFilter: 'none',
        captureMode: 'photo',
        captureRecording: false,
        captureRecorder: null,
        captureSession: null,
        captureGL: null,
        capture2D: null,
        captureDrawRAF: 0,
        captureStartToken: 0,
        captureRecordToken: 0,
        captureRecordingLock: null,
        captureRecordTimer: null,
        captureRecordStartedAt: 0,
        captureLastFile: null,
        captureLastURL: null,
        captureLastKind: null,
        captureLastEntry: null,
        captureToastTimer: null
    };

    // ─── DOM Elements ───────────────────────────────────────
    const $ = (sel) => document.querySelector(sel);
    const menuScreen = $('#menu-screen');
    const connectScreen = $('#connect-screen');
    const cameraScreen = $('#camera-screen');
    const captureScreen = $('#capture-screen');
    const captureVideoContainer = $('#capture-video-container');
    let captureVideo = $('#capture-video');
    const captureCanvas = $('#capture-canvas');
    const connectBtn = $('#connect-btn');
    const connectStatus = $('#connect-status');
    const localVideo = $('#local-video');
    const connectionIndicator = $('#connection-indicator');
    const connectionLabel = $('#connection-label');
    const connMenuBtn = $('#btn-conn-menu');
    const connMenu = $('#conn-menu');
    const connMenuState = $('#conn-menu-state');
    const connMenuHost = $('#conn-menu-host');
    const connMenuExit = $('#conn-menu-exit');
    const connMenuDisconnect = $('#conn-menu-disconnect');
    const connMenuCancel = $('#conn-menu-cancel');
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
            updateCaptureUI();
            syncHomeStatus();
        });
    }

    function buildLangSelect() {
        const i18n = window.LensviaI18n;
        if (!i18n) return;
        const selects = [$('#lang-select'), $('#settings-lang')].filter(Boolean);
        if (!selects.length) return;
        selects.forEach((sel) => {
            sel.innerHTML = '';
            i18n.LANGUAGES.forEach((lang) => {
                const opt = document.createElement('option');
                opt.value = lang.code;
                opt.textContent = lang.label;
                sel.appendChild(opt);
            });
            sel.value = i18n.getLang();
            sel.addEventListener('change', () => i18n.setLang(sel.value, { manual: true }));
        });
        document.addEventListener('lensvia:langchange', () => {
            selects.forEach((sel) => { sel.value = i18n.getLang(); });
        });
    }

    // ─── Initialize ─────────────────────────────────────────
    const LAST_ROOM_KEY = 'lensvia-last-room';

    function init() {
        // Idioma antes que nada: la pantalla de conexión y los avisos ya salen
        // traducidos. En la app nativa no hay QR: manda la última elección o
        // el idioma del sistema.
        initI18n();
        loadBeautyConfig();
        loadCaptureBeautyConfig();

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
        } else {
            // Sesión anterior: se recuerda para cuando el usuario entre a
            // "Cámara para escanear". Al abrir la app ya NO se conecta sola:
            // primero se muestra el menú principal.
            const prev = savedRoom();
            if (prev && prev.room) {
                state.roomId = prev.room;
                if (prev.key) state.roomKey = prev.key;
            }
        }

        // Main menu
        $('#menu-scan').addEventListener('click', enterScanMode);
        $('#menu-capture').addEventListener('click', enterCaptureMode);
        $('#connect-back').addEventListener('click', leaveScanMode);
        $('#btn-menu-from-settings').addEventListener('click', leaveScanMode);

        // Bottom navigation (glass) + settings tab
        $('#nav-home').addEventListener('click', () => setMenuTab('home'));
        $('#nav-settings').addEventListener('click', () => setMenuTab('settings'));
        $('#nav-camera').addEventListener('click', () => {
            setMenuTab('home');
            enterCaptureMode();
        });
        $('#settings-beauty').addEventListener('click', toggleMenuBeauty);

        // Home: pills de estado y accesos rápidos
        const homePc = $('#home-status-pc');
        if (homePc) homePc.addEventListener('click', () => enterScanMode({ manual: true }));
        const homeBeauty = $('#home-status-beauty');
        if (homeBeauty) homeBeauty.addEventListener('click', toggleMenuBeauty);
        const quickQr = $('#quick-qr');
        if (quickQr) quickQr.addEventListener('click', openQrScanner);

        // Herramientas nuevas
        const featureFilter = $('#feature-filter');
        if (featureFilter) featureFilter.addEventListener('click', () => {
            enterCaptureMode();
            // La cámara puede tardar en arrancar; la hoja no depende de ella.
            setTimeout(openFilterSheet, 400);
        });
        const featurePhoto = $('#feature-photo');
        if (featurePhoto) featurePhoto.addEventListener('click', () => openEditor('photo'));
        const featureVideo = $('#feature-video');
        if (featureVideo) featureVideo.addEventListener('click', () => openEditor('video'));

        // Galería interna: una pestaña con lo capturado en Lensvia y otra que
        // abre el carrete del teléfono mediante el selector nativo de iOS.
        const featureGallery = $('#feature-gallery');
        if (featureGallery) featureGallery.addEventListener('click', () => openGallery('app'));
        const featurePhoneGallery = $('#feature-phone-gallery');
        if (featurePhoneGallery) featurePhoneGallery.addEventListener('click', () => openGallery('phone'));
        initGalleryControls();

        // Escáner QR del PC (pantalla de conexión)
        const qrLaunch = $('#btn-connect-qr');
        if (qrLaunch) qrLaunch.addEventListener('click', openQrScanner);
        const qrClose = $('#qr-close');
        if (qrClose) qrClose.addEventListener('click', () => closeQrScanner(false));

        // Pegar desde el portapapeles: en iPhone evita teclear IP, código y clave.
        const pasteServer = $('#btn-paste-server');
        if (pasteServer) pasteServer.addEventListener('click', () => pasteIntoConnection('server'));
        const pasteRoom = $('#btn-paste-room');
        if (pasteRoom) pasteRoom.addEventListener('click', () => pasteIntoConnection('room'));

        const helpToggle = $('#connect-help-toggle');
        if (helpToggle) helpToggle.addEventListener('click', () => setConnectHelp(!isConnectHelpOpen()));
        document.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape') return;
            if (!$('#qr-overlay')?.classList.contains('hidden')) {
                closeQrScanner(false);
            } else if (!connMenu?.classList.contains('hidden')) {
                closeConnMenu();
            }
        });
        document.addEventListener('visibilitychange', () => {
            if (document.hidden && !$('#qr-overlay')?.classList.contains('hidden')) {
                closeQrScanner(false);
            }
        });

        // Feedback táctil global: el botón crece un poco al pulsarlo.
        document.addEventListener('pointerdown', (e) => {
            const btn = e.target && e.target.closest
                ? e.target.closest('button, .menu-card, .nav-item, .quick-tile, .filter-chip')
                : null;
            if (!btn || btn.disabled) return;
            if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
            btn.classList.remove('tap-pop');
            void btn.offsetWidth;
            btn.classList.add('tap-pop');
        }, { passive: true });
        document.addEventListener('animationend', (e) => {
            if (e.animationName === 'tap-pop' && e.target && e.target.classList) {
                e.target.classList.remove('tap-pop');
            }
        });

        // Event listeners
        connectBtn.addEventListener('click', () => connect());
        if (serverInput) {
            serverInput.addEventListener('keypress', (e) => {
                if (e.key === 'Enter') connect();
            });
            // Permite escribir puntos (IP) y ":" (IP:puerto); el teclado
            // decimal de iOS ya muestra el punto.
            serverInput.addEventListener('input', () => {
                const clean = sanitizeServerValue(serverInput.value);
                if (clean !== serverInput.value) {
                    const pos = serverInput.selectionStart;
                    serverInput.value = clean;
                    const next = Math.max(0, (pos || clean.length) - (serverInput.value.length - clean.length));
                    try { serverInput.setSelectionRange(next, next); } catch (e) { /* noop */ }
                }
            });
            serverInput.addEventListener('blur', () => {
                serverInput.value = sanitizeServerValue(serverInput.value).replace(/[.:]+$/, '');
            });
        }

        // Local photo & video capture controls
        initCaptureControls();

        // Camera controls
        $('#btn-switch-camera').addEventListener('click', switchCamera);
        $('#btn-flash').addEventListener('click', toggleFlash);
        $('#btn-mic').addEventListener('click', toggleMic);
        $('#btn-stats').addEventListener('click', toggleStats);
        $('#btn-settings').addEventListener('click', toggleSettings);
        $('#btn-close-settings').addEventListener('click', () => toggleSettings(false));
        $('#btn-disconnect').addEventListener('click', disconnect);

        // Tocar "Conectado" (arriba a la izquierda) abre el cuadro con
        // Salir / Desconectar, sin tener que entrar en Ajustes.
        if (connMenuBtn) connMenuBtn.addEventListener('click', openConnMenu);
        if (connMenuCancel) connMenuCancel.addEventListener('click', closeConnMenu);
        if (connMenu) connMenu.addEventListener('click', (e) => {
            if (e.target === connMenu) closeConnMenu();
        });
        if (connMenuExit) connMenuExit.addEventListener('click', () => {
            closeConnMenu();
            leaveScanMode();
        });
        if (connMenuDisconnect) connMenuDisconnect.addEventListener('click', () => {
            closeConnMenu();
            disconnect();
        });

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
            if (state.mode === 'scan') syncLivePipeline();
        });

        $('#contrast-slider').addEventListener('input', (e) => {
            state.contrast = parseInt(e.target.value);
            $('#contrast-value').textContent = state.contrast + '%';
            applyVideoFilters();
            if (state.mode === 'scan') syncLivePipeline();
        });

        $('#saturation-slider').addEventListener('input', (e) => {
            state.saturation = parseInt(e.target.value);
            $('#saturation-value').textContent = state.saturation + '%';
            applyVideoFilters();
            if (state.mode === 'scan') syncLivePipeline();
        });

        $('#gain-slider').addEventListener('input', (e) => {
            const val = parseInt(e.target.value);
            $('#gain-value').textContent = val + '%';
            applyMicGain(val / 100);
        });

        bindFilterSheet();
        bindEditor();
        updateCaptureUI();
        showScreen('menu');
        setMenuTab('home');
        syncSettingsView();
        bindPermissionGate();
        showPermissionGate();

        monitorBattery();
        document.addEventListener('dblclick', (e) => e.preventDefault());
    }

    // ─── Pantallas y navegación ─────────────────────────────

    // Cuatro pantallas reales: menú, conexión, cámara en vivo y captura.
    // state.mode solo distingue los tres modos de uso.
    function showScreen(name) {
        const screens = {
            menu: menuScreen,
            connect: connectScreen,
            camera: cameraScreen,
            capture: captureScreen
        };
        Object.keys(screens).forEach((key) => {
            if (screens[key]) screens[key].classList.toggle('active', key === name);
        });
        state.screen = name;
        state.mode = (name === 'connect' || name === 'camera') ? 'scan' : name;
        document.body.classList.remove('ui-hidden');
    }

    // Pestañas del inicio: Inicio y Configuración comparten pantalla; el botón
    // central de cámara entra directo a Fotos y videos.
    function setMenuTab(tab) {
        const settings = tab === 'settings';
        const homeView = $('#home-view');
        const settingsView = $('#settings-view');
        if (!homeView || !settingsView) return;

        homeView.classList.toggle('hidden', settings);
        settingsView.classList.toggle('hidden', !settings);

        const homeBtn = $('#nav-home');
        const settingsBtn = $('#nav-settings');
        if (homeBtn) {
            homeBtn.classList.toggle('active', !settings);
            if (settings) homeBtn.removeAttribute('aria-current');
            else homeBtn.setAttribute('aria-current', 'page');
        }
        if (settingsBtn) {
            settingsBtn.classList.toggle('active', settings);
            if (settings) settingsBtn.setAttribute('aria-current', 'page');
            else settingsBtn.removeAttribute('aria-current');
        }

        const scroller = $('.menu-scroll');
        if (scroller) scroller.scrollTop = 0;
        if (settings) syncSettingsView();
        syncHomeStatus();
    }

    function syncSettingsView() {
        const sw = $('#settings-beauty');
        if (sw) sw.setAttribute('aria-checked', state.beautyConfig.on ? 'true' : 'false');
        const sel = $('#settings-lang');
        if (sel && window.LensviaI18n) sel.value = window.LensviaI18n.getLang();
    }

    // ─── Inicio: estado + accesos rápidos ──────────────────

    function syncHomeStatus() {
        const online = !!(state.socket && state.socket.connected && state.roomId);
        const pcText = $('#home-pc-text');
        if (pcText) pcText.textContent = online ? t('home.pcConnected') : t('home.pcOffline');
        const pcPill = $('#home-status-pc');
        if (pcPill) pcPill.classList.toggle('online', online);

        const on = !!state.beautyConfig.on;
        const bText = $('#home-beauty-text');
        if (bText) bText.textContent = t(on ? 'home.beautyOn' : 'home.beautyOff');
        const bPill = $('#home-status-beauty');
        if (bPill) bPill.classList.toggle('on', on);
    }

    // ─── Permisos de cámara y micrófono ─────────────────────
    // iOS solo muestra cada diálogo una vez. Si el micrófono se queda sin
    // conceder, los videos se graban sin sonido y no hay forma de saberlo
    // hasta reproducirlos; por eso se piden juntos al primer arranque.
    const PERMISSIONS_OK_KEY = 'lensvia-permissions-ok';

    function permissionsGranted() {
        try { return localStorage.getItem(PERMISSIONS_OK_KEY) === '1'; } catch (e) { return false; }
    }

    function markPermissionsGranted() {
        try { localStorage.setItem(PERMISSIONS_OK_KEY, '1'); } catch (e) { /* noop */ }
    }

    function setPermissionStatus(text) {
        const status = $('#perm-status');
        if (status) status.textContent = text || '';
    }

    function bindPermissionGate() {
        const gate = $('#perm-gate');
        const allow = $('#perm-allow');
        const skip = $('#perm-skip');
        if (!gate || !allow || !skip) return;
        allow.addEventListener('click', () => { requestStartupPermissions(); });
        skip.addEventListener('click', () => gate.classList.add('hidden'));
    }

    function showPermissionGate() {
        const gate = $('#perm-gate');
        if (!gate || permissionsGranted()) return;
        gate.classList.remove('hidden');
    }

    async function requestStartupPermissions() {
        const gate = $('#perm-gate');
        const allow = $('#perm-allow');
        if (!gate) return;
        if (allow) allow.disabled = true;
        setPermissionStatus(t('perm.checking'));
        let micOk = false;
        let camOk = false;
        // Primero el micrófono: iOS descarta el segundo diálogo si ya hay uno
        // abierto, y el micrófono es justo lo que faltaba para el audio.
        if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
            try {
                const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
                micOk = true;
                mic.getTracks().forEach((track) => { try { track.stop(); } catch (e) { /* noop */ } });
            } catch (e) {
                micOk = false;
            }
            // Margen para que iOS cierre el diálogo del micrófono antes de
            // abrir el de la cámara.
            await new Promise((resolve) => setTimeout(resolve, 450));
            try {
                const cam = await navigator.mediaDevices.getUserMedia({
                    video: { facingMode: 'user' }
                });
                camOk = true;
                cam.getTracks().forEach((track) => { try { track.stop(); } catch (e) { /* noop */ } });
            } catch (e) {
                camOk = false;
            }
        }
        if (allow) allow.disabled = false;
        if (micOk && camOk) {
            markPermissionsGranted();
            setPermissionStatus(t('perm.granted'));
            setTimeout(() => gate.classList.add('hidden'), 900);
            return;
        }
        if (!micOk && !camOk) setPermissionStatus(t('perm.denied'));
        else if (!micOk) setPermissionStatus(t('perm.micDenied'));
        else setPermissionStatus(t('perm.cameraDenied'));
    }

    // ─── Escáner QR (sincronizar con la app de escritorio) ─

    let qrStream = null;
    let qrRAF = 0;
    let qrToken = 0;
    let qrLastCheck = 0;

    // ─── Conexión: URL, código de sala y ayuda ──────────────

    // Cierra el socket actual y olvida su dirección. Sin esto, tras un intento
    // fallido el socket seguía reintentando contra la IP vieja y el QR nuevo
    // (u otra IP escrita a mano) no se usaba nunca: se quedaba "Conectando…".
    function resetSocket() {
        if (state.connectTimer) { clearTimeout(state.connectTimer); state.connectTimer = null; }
        if (state.autoJoinTimer) { clearTimeout(state.autoJoinTimer); state.autoJoinTimer = null; }
        if (state.socket) {
            try { state.socket.removeAllListeners(); } catch (e) { /* noop */ }
            try { state.socket.disconnect(); } catch (e) { /* noop */ }
            state.socket = null;
        }
        state.socketUrl = null;
        state.lastAutoJoin = null;
        state.reconnecting = false;
    }

    // Acepta "192.168.1.5", "192.168.1.5:3001" o la URL completa que copia el
    // PC (http://ip:3001/mobile/?room=…&key=…). Devuelve también sala y clave
    // si vienen dentro de la URL.
    function parseConnectionText(raw) {
        const text = String(raw || '').trim();
        if (!text || /\s/.test(text)) return null;

        let candidate = text;
        if (!/^https?:\/\//i.test(candidate)) {
            if (/[?&]room=/i.test(candidate)) candidate = 'http://' + candidate;
            else candidate = normalize(candidate);
        }

        let url;
        try { url = new URL(candidate); } catch (e) { return null; }
        if (!url.hostname || !/^[a-z0-9.-]+$/i.test(url.hostname)) return null;

        return {
            serverUrl: url.origin,
            room: (url.searchParams.get('room') || '').trim().toUpperCase(),
            key: url.searchParams.get('key') || ''
        };
    }

    function isConnectHelpOpen() {
        const box = $('#connect-help-box');
        return !!(box && !box.classList.contains('hidden'));
    }

    function setConnectHelp(open) {
        const box = $('#connect-help-box');
        const toggle = $('#connect-help-toggle');
        if (box) box.classList.toggle('hidden', !open);
        if (toggle) toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    }

    function showConnectError(serverUrl) {
        let host = serverUrl || '';
        try { host = new URL(serverUrl).host; } catch (e) { /* noop */ }
        showStatus(t('native.connectFailed', { host }) + ' ' + t('native.connectHint'), 'error');
        setConnectHelp(true);
    }

    // Rellena IP + código desde el portapapeles. Si el texto es una URL
    // completa del PC, se separan host, sala y clave automáticamente.
    async function pasteIntoConnection(target) {
        const serverInput = $('#server-input');
        const roomInput = $('#room-input');
        let text = '';
        try {
            text = (await navigator.clipboard.readText()) || '';
        } catch (e) {
            text = '';
        }
        text = text.trim();
        if (!text) {
            showStatus(t('native.pasteFailed'), 'error');
            return;
        }

        const parsed = parseConnectionText(text);
        if (parsed && parsed.room) {
            if (serverInput) serverInput.value = parsed.serverUrl.replace(/^https?:\/\//i, '');
            if (roomInput) roomInput.value = parsed.room + (parsed.key ? ' ' + parsed.key : '');
            showStatus(t('native.pasted'), 'success');
            return;
        }
        if (parsed && parsed.serverUrl) {
            if (target === 'server' && serverInput) {
                serverInput.value = parsed.serverUrl.replace(/^https?:\/\//i, '');
            } else if (roomInput) {
                roomInput.value = text;
            }
            showStatus(t('native.pasted'), 'success');
            return;
        }
        if (target === 'server' && serverInput) {
            const clean = sanitizeServerValue(text);
            if (clean) serverInput.value = clean;
        } else if (roomInput) {
            const m = text.match(/^([A-Za-z0-9]{4,12})\s+(\S+)$/);
            roomInput.value = m ? `${m[1].toUpperCase()} ${m[2]}` : text;
        }
        showStatus(t('native.pasted'), 'success');
    }

    function setQrHint(text, type) {
        const el = $('#qr-hint');
        if (!el) return;
        el.textContent = text;
        el.classList.remove('error', 'success');
        if (type) el.classList.add(type);
    }

    async function openQrScanner() {
        const overlay = $('#qr-overlay');
        if (!overlay) return;
        closeQrScanner(true);
        qrToken += 1;
        const token = qrToken;
        qrLastCheck = 0;
        overlay.classList.remove('hidden');
        document.body.classList.add('qr-open');
        setQrHint(t('native.qrScanning'));

        if (!window.jsQR) {
            setQrHint(t('native.qrCameraError'), 'error');
            return;
        }
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            setQrHint(t('native.qrCameraError'), 'error');
            return;
        }

        try {
            let stream = null;
            let lastErr = null;
            // Si iOS aún no soltó la cámara (permisos, sesión anterior), se
            // reintenta un momento antes de rendirse.
            for (let i = 0; i < 4; i++) {
                if (token !== qrToken) return;
                try {
                    stream = await navigator.mediaDevices.getUserMedia({
                        audio: false,
                        video: {
                            facingMode: { ideal: 'environment' },
                            width: { ideal: 1920 },
                            height: { ideal: 1080 }
                        }
                    });
                    break;
                } catch (e) {
                    lastErr = e;
                    const busy = e && (e.name === 'NotReadableError' || e.name === 'AbortError' || e.name === 'NotReadyError');
                    if (!busy || i === 3) throw e;
                    await new Promise((r) => setTimeout(r, 350 * (i + 1)));
                }
            }
            if (!stream) throw lastErr || new Error('Camera unavailable');
            if (token !== qrToken) {
                stream.getTracks().forEach((tr) => { try { tr.stop(); } catch (e) { /* noop */ } });
                return;
            }
            qrStream = stream;
            const video = $('#qr-video');
            if (video) {
                video.srcObject = stream;
                try { await video.play(); } catch (e) { /* noop */ }
            }
            scanQrFrame(token);
        } catch (e) {
            console.warn('QR camera error:', e);
            if (token === qrToken) setQrHint(t('native.qrCameraError'), 'error');
        }
    }

    function closeQrScanner(silent) {
        qrToken += 1;
        if (qrRAF) { cancelAnimationFrame(qrRAF); qrRAF = 0; }
        if (qrStream) {
            qrStream.getTracks().forEach((tr) => { try { tr.stop(); } catch (e) { /* noop */ } });
            qrStream = null;
        }
        const video = $('#qr-video');
        if (video) {
            try { video.pause(); } catch (e) { /* noop */ }
            video.srcObject = null;
        }
        const overlay = $('#qr-overlay');
        if (overlay) overlay.classList.add('hidden');
        document.body.classList.remove('qr-open');
        if (!silent) setQrHint(t('native.qrHint'));
    }

    function scanQrFrame(token) {
        if (token !== qrToken) return;
        const video = $('#qr-video');
        const canvas = $('#qr-canvas');
        if (!video || !canvas || !window.jsQR) return;

        const now = performance.now();
        if (now - qrLastCheck > 90 && video.readyState >= 2 && video.videoWidth) {
            qrLastCheck = now;
            const vw = video.videoWidth;
            const vh = video.videoHeight;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });

            // El marco del escáner está en el centro: primero se decodifica un
            // recorte central (más píxeles por módulo del QR) y, si falla, el
            // fotograma completo. Así funciona con QR pequeños en el monitor.
            const side = Math.round(Math.min(vw, vh) * 0.72);
            const attempts = [
                { sx: Math.round((vw - side) / 2), sy: Math.round((vh - side) / 2), sw: side, sh: side, max: 800 },
                { sx: 0, sy: 0, sw: vw, sh: vh, max: 720 }
            ];

            let code = null;
            for (const a of attempts) {
                const w = Math.max(1, Math.min(a.max, a.sw));
                const h = Math.max(1, Math.round(a.sh * (w / a.sw)));
                if (canvas.width !== w || canvas.height !== h) {
                    canvas.width = w;
                    canvas.height = h;
                }
                try {
                    ctx.drawImage(video, a.sx, a.sy, a.sw, a.sh, 0, 0, w, h);
                    const img = ctx.getImageData(0, 0, w, h);
                    code = window.jsQR(img.data, w, h, { inversionAttempts: 'attemptBoth' });
                } catch (e) { code = null; }
                if (code && code.data) break;
            }

            if (code && code.data) {
                if (applyQrPayload(code.data)) return;
                setQrHint(t('native.qrInvalid'), 'error');
            }
        }
        qrRAF = requestAnimationFrame(() => scanQrFrame(token));
    }

    function applyQrPayload(text) {
        const raw = String(text || '').trim();
        if (!raw) return false;
        let url = null;
        try { url = new URL(raw); } catch (e) { url = null; }
        if (!url || !/^https?:$/.test(url.protocol) || !url.hostname) return false;

        const room = (url.searchParams.get('room') || '').trim().toUpperCase();
        const key = url.searchParams.get('key') || '';
        const lang = url.searchParams.get('lang') || '';
        const host = url.hostname;
        const port = url.port;

        // Siempre se corta el socket anterior (aunque estuviera reintentando):
        // si no, se seguía usando la IP vieja y el QR nuevo no conectaba.
        resetSocket();
        state.serverUrl = null;

        // Cualquier apertura de cámara o de belleza de la sesión anterior queda
        // invalidada: si llega tarde, no debe pisar la cámara nueva ni dejar
        // tracks viejos reteniendo el hardware en iOS.
        state.cameraToken++;
        state.beautyStartToken++;
        state.beautyStarting = false;

        // Si la sesión anterior seguía viva (cámara, belleza o WebRTC), se
        // cierra del todo: un track crudo de belleza reteniendo la cámara o un
        // peer viejo hacía que el nuevo getUserMedia fallara en iOS.
        for (const id of Object.keys(state.rtcs)) {
            try { state.rtcs[id].close(); } catch (e) { /* noop */ }
            delete state.rtcs[id];
        }
        state.knownPeers.clear();
        disposeLiveCameraTracks();

        const input = $('#server-input');
        if (input) input.value = port && port !== String(NATIVE_HTTP_PORT) ? `${host}:${port}` : host;
        const roomInput = $('#room-input');
        if (roomInput) roomInput.value = room || '';

        if (room) {
            state.roomId = room;
            state.roomKey = key || null;
            saveRoom(room, key);
        }
        if (lang && window.LensviaI18n) {
            try { window.LensviaI18n.setLang(lang, { manual: false }); } catch (e) { /* noop */ }
        }

        closeQrScanner(true);
        showScreen('connect');
        syncHomeStatus();
        showStatus(t('native.qrSynced'), 'success');
        // Margen para que iOS libere la cámara del escáner antes de pedir la
        // del streaming (si no, el primer getUserMedia puede dar NotReadable).
        setTimeout(() => {
            if (state.screen === 'connect') connect();
        }, 650);
        return true;
    }

    // La IP solo admite dígitos, puntos y ":" (para IP:puerto). En el teclado
    // decimal de iOS ya aparece el punto, así se puede escribir 192.168.1.20.
    function sanitizeServerValue(raw) {
        return String(raw || '')
            .replace(/,/g, '.')
            .replace(/[^0-9.:]/g, '')
            .replace(/\.{2,}/g, '.')
            .slice(0, 45);
    }

    function toggleMenuBeauty() {
        applyBeautyConfig({ on: !state.beautyConfig.on });
        syncBeautyUI();
        updateCaptureBeautyUI();
        syncSettingsView();
        syncHomeStatus();
        emitBeautyToPC();
    }

    function enterScanMode(opts) {
        const manual = !!(opts && opts.manual);
        if (state.mode === 'capture') {
            showScreen('menu');
            stopCaptureSession();
        }
        showScreen('connect');

        if (manual) {
            // Entrada manual (pill del inicio): se queda en la pantalla para
            // escribir la IP o escanear el QR del PC.
            showStatus(t('native.enterIp'), '');
            return;
        }

        if (state.roomId) {
            showStatus(t('mobile.reconnectPrev'), '');
        } else {
            const manualIp = document.getElementById('server-input')?.value.trim();
            const server = manualIp || state.serverUrl || localStorage.getItem('lensvia-server');
            if (server) {
                showStatus(t('native.connectingPc'), '');
            } else {
                showStatus(t('native.enterIp'), '');
                return;
            }
        }
        connect();
    }

    function leaveScanMode() {
        teardownScanSession();
        showScreen('menu');
        setMenuTab('home');
        syncHomeStatus();
    }

    // Cierra socket, WebRTC y cámara SIN borrar la sala guardada: así al
    // volver a "Cámara para escanear" desde el menú se reconecta solo.
    function teardownScanSession() {
        state.cameraToken++;
        state.beautyStartToken++;
        state.beautyStarting = false;
        if (state.connectTimer) { clearTimeout(state.connectTimer); state.connectTimer = null; }
        if (state.autoJoinTimer) { clearTimeout(state.autoJoinTimer); state.autoJoinTimer = null; }

        for (const id of Object.keys(state.rtcs)) {
            try { state.rtcs[id].close(); } catch (e) { /* noop */ }
            delete state.rtcs[id];
        }
        state.knownPeers.clear();

        if (state.socket) {
            try { state.socket.disconnect(); } catch (e) { /* noop */ }
            state.socket = null;
        }

        disposeLiveCameraTracks();
        state.reconnecting = false;
        state.settingsVisible = false;
        settingsPanel.classList.add('hidden');
        $('#settings-scrim').classList.add('hidden');
    }

    // Vuelve a la pantalla de conexion y detiene cualquier camara/belleza que
    // haya quedado activa tras una conexion fallida.
    function returnToConnect() {
        state.cameraToken++;
        state.beautyStartToken++;
        state.beautyStarting = false;
        disposeLiveCameraTracks();
        showScreen('connect');
    }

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
    // La clave guardada solo se reutiliza para la MISMA sala: si cambia el
    // código, no se manda una clave de otra sala.
    function splitRoomAndKey(raw) {
        const text = String(raw || '').trim();
        if (!text) return { room: '', key: '' };
        const m = text.match(/^([A-Za-z0-9]{4,12})\s+(\S+)$/);
        if (m) return { room: m[1].toUpperCase(), key: m[2] };
        const room = text.toUpperCase();
        const key = (state.roomId === room && state.roomKey) ? state.roomKey : '';
        return { room, key };
    }

    // Entra a la sala actual y, si todo va bien, enciende la cámara.
    function joinRoom() {
        state.socket.emit('join-room', { room: state.roomId, role: 'mobile', key: state.roomKey }, (response) => {
            if (state.mode !== 'scan') return;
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
                    ? t('native.needKey')
                    : t('native.roomNotFound'), 'error');
                connectBtn.disabled = false;
                returnToConnect();
                try { localStorage.removeItem(LAST_ROOM_KEY); } catch (e) { /* noop */ }
                try { localStorage.removeItem(LAST_KEY_KEY); } catch (e) { /* noop */ }
                try { localStorage.removeItem(LAST_TS_KEY); } catch (e) { /* noop */ }
                return;
            }
            if (response && response.roomId && String(response.roomId).toUpperCase() !== state.roomId) {
                state.roomId = String(response.roomId).toUpperCase();
                saveRoom(state.roomId, state.roomKey);
                const ri = $('#room-input');
                if (ri) ri.value = state.roomId;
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
        const serverInput = $('#server-input');
        const roomInput = $('#room-input');
        const manualValue = serverInput ? serverInput.value.trim() : '';

        // El campo de IP también acepta una URL completa pegada del PC.
        let parsedServer = null;
        if (manualValue) {
            parsedServer = parseConnectionText(manualValue);
            if (!parsedServer) {
                showStatus(t('native.badUrl'), 'error');
                return;
            }
        }

        let serverUrl = parsedServer && parsedServer.serverUrl
            ? parsedServer.serverUrl
            : (state.serverUrl || localStorage.getItem('lensvia-server') || null);

        let room = parsedServer ? parsedServer.room : '';
        let key = parsedServer ? parsedServer.key : '';

        // Código escrito o pegado en su propio campo ("CODIGO CLAVE").
        const roomText = roomInput ? roomInput.value.trim() : '';
        if (roomText) {
            const r = splitRoomAndKey(roomText);
            if (r.room) {
                if (!/^[A-Z0-9]{4,12}$/.test(r.room)) {
                    showStatus(t('native.badRoom'), 'error');
                    return;
                }
                room = r.room;
                if (r.key) key = r.key;
            }
        }
        if (!room && explicitRoom) {
            const r = splitRoomAndKey(explicitRoom);
            room = r.room;
            key = r.key || key;
        }
        if (!room && state.roomId) {
            room = state.roomId;
            key = key || state.roomKey || '';
        }

        if (room) {
            state.roomKey = key || null;
            state.roomId = room;
            saveRoom(room, state.roomKey);
        }

        if (!serverUrl) {
            showStatus(t('native.enterIp'), 'error');
            return;
        }

        localStorage.setItem('lensvia-server', serverUrl);
        state.serverUrl = serverUrl;

        showStatus(t('mobile.connecting'), '');
        connectBtn.disabled = true;

        // Evita sockets duplicados si se llama dos veces seguidas. Si la IP
        // cambió (otro QR u otra red), se destruye el socket viejo: antes se
        // reutilizaba y el teléfono se quedaba "Conectando…" a la IP anterior.
        if (state.socket && state.socketUrl === serverUrl) {
            if (state.socket.connected) {
                if (state.roomId) joinRoom();
                else showStatus(t('native.searchingRoom'), '');
                return;
            }
            try { state.socket.connect(); } catch (e) { resetSocket(); }
            return;
        }
        if (state.socket) resetSocket();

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
        state.socketUrl = serverUrl;

        // Aviso (sin patada): si tras 12s no conectó, avisa pero SIGUE
        // reintentando solo mientras la página siga abierta.
        if (state.connectTimer) clearTimeout(state.connectTimer);
        state.connectTimer = setTimeout(() => {
            if (!state.socket || state.socket.connected) return;
            showConnectError(serverUrl);
            connectBtn.disabled = false;
        }, 12000);

        state.socket.on('connect', () => {
            if (state.mode !== 'scan') return;
            syncHomeStatus();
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
            if (state.mode !== 'scan') return;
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
            if (state.mode !== 'scan') return;
            showConnectError(state.socketUrl || serverUrl);
            connectBtn.disabled = false;
        });

        state.socket.on('disconnect', () => {
            syncHomeStatus();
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
            if (state.mode !== 'scan') return;
            state.reconnecting = false;
            // Limpiar los peers WebRTC de la sesión anterior (quedaron "muertos" al
            // desconectarse el socket). Recreated en initWebRTC de forma limpia.
            for (const id of Object.keys(state.rtcs)) {
                try { state.rtcs[id].close(); } catch (e) { /* noop */ }
                delete state.rtcs[id];
            }
            state.socket.emit('join-room', { room: state.roomId, role: 'mobile', key: state.roomKey }, (res) => {
                if (state.mode !== 'scan') return;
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
            if (state.mode === 'scan' && !state.stream) startCamera();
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
    // El audio va en variantes: primero sin procesado (WebRTC limpio), luego
    // genérico y al final sin micrófono. Si el micro está denegado o iOS no
    // admite echoCancellation, la cámara en vivo igual arranca para transmitir.
    // --- Live camera negotiation (same approach as capture mode) ---
    const LIVE_AUDIO_CONSTRAINTS = {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false
    };

    function orientedLiveProfile(width, height, frameRate) {
        const orient = desiredOrientation();
        return orient === 'portrait'
            ? { width: height, height: width, frameRate }
            : { width, height, frameRate };
    }

    function liveOutputDims() {
        const res = LENSVIA.RESOLUTIONS[state.currentResolution] || LENSVIA.RESOLUTIONS['1080p'];
        const orient = desiredOrientation();
        return orient === 'portrait'
            ? { width: res.height, height: res.width }
            : { width: res.width, height: res.height };
    }

    function liveTargetProfile() {
        const d = liveOutputDims();
        return {
            width: d.width,
            height: d.height,
            frameRate: Math.max(1, Math.round(Number(state.currentFPS) || 30))
        };
    }

    function liveVideoProfiles() {
        const res = LENSVIA.RESOLUTIONS[state.currentResolution] || LENSVIA.RESOLUTIONS['1080p'];
        const orient = desiredOrientation();
        const fps = Math.max(1, Math.round(Number(state.currentFPS) || 30));
        const list = [];
        const addSize = (w, h, f) => {
            const p = orient === 'portrait'
                ? { width: h, height: w, frameRate: f }
                : { width: w, height: h, frameRate: f };
            if (!list.some(x => x.width === p.width && x.height === p.height && x.frameRate === p.frameRate)) {
                list.push(p);
            }
        };
        const baseW = res.width;
        const baseH = res.height;
        const short = Math.min(baseW, baseH);

        // El perfil pedido va primero.
        addSize(baseW, baseH, fps);

        if (fps >= 50) {
            // Igual que en captura: si 1080p solo expone 30 fps, se pide
            // 4K/1440p a 60 y el canvas de salida reduce al tamano pedido.
            const prio = short >= 1080
                ? [[1920, 1080], [3840, 2160], [2560, 1440], [1280, 720]]
                : (short >= 720
                    ? [[1280, 720], [1920, 1080], [3840, 2160], [2560, 1440]]
                    : [[1280, 720], [1920, 1080], [3840, 2160], [2560, 1440]]);
            for (const s of prio) addSize(s[0], s[1], 60);
            addSize(baseW, baseH, 30);
            addSize(1920, 1080, 30);
            addSize(1280, 720, 30);
        } else if (fps >= 24) {
            addSize(1920, 1080, fps);
            addSize(1280, 720, fps);
            addSize(baseW, baseH, 60);
        } else {
            addSize(baseW, baseH, 15);
            addSize(1280, 720, 15);
            addSize(1920, 1080, 15);
            addSize(baseW, baseH, 30);
            addSize(1920, 1080, 30);
            addSize(1280, 720, 30);
        }
        return list;
    }

    function liveSettingsMatchProfile(settings, profile) {
        const w = Number(settings.width) || 0;
        const h = Number(settings.height) || 0;
        const fps = Number(settings.frameRate) || 0;
        if (!w || !h || !fps) return false;
        const sizeOk = (w === profile.width && h === profile.height)
            || (w === profile.height && h === profile.width);
        if (!sizeOk) return false;
        if (profile.frameRate >= 50) return fps >= 55;
        if (profile.frameRate >= 24) return fps >= profile.frameRate - 4 && fps <= profile.frameRate + 6;
        return fps >= Math.max(8, profile.frameRate - 3) && fps <= profile.frameRate + 6;
    }

    function liveStreamScore(settings, wantFPS) {
        const w = Number(settings.width) || 0;
        const h = Number(settings.height) || 0;
        const fps = Number(settings.frameRate) || 0;
        const short = Math.min(w, h);
        if (!short) return -1;
        const resRank = short >= 2000 ? 4 : short >= 1000 ? 3 : short >= 700 ? 2 : 1;
        if (wantFPS >= 50) {
            const fpsTier = fps >= 55 ? 3 : (fps >= 24 ? 2 : 1);
            return fpsTier * 1000000 + resRank * 10000 + Math.min(fps, 60) * 10 + Math.min(short, 3840);
        }
        if (wantFPS >= 24) {
            const fpsTier = (fps >= 24 && fps <= 40) ? 3 : (fps >= 55 ? 2 : 1);
            return fpsTier * 1000000 + resRank * 10000 + Math.min(fps, 60) * 10 + Math.min(short, 3840);
        }
        const fpsTier = (fps >= 12 && fps <= 22) ? 3 : (fps >= 24 ? 2 : 1);
        return fpsTier * 1000000 + resRank * 10000 + Math.min(fps, 60) * 10 + Math.min(short, 3840);
    }

    async function openLiveCameraVariant(videoConstraints) {
        const audioVariants = [LIVE_AUDIO_CONSTRAINTS, true, false];
        let lastError = null;
        for (const audio of audioVariants) {
            try {
                const constraints = audio
                    ? { video: videoConstraints, audio }
                    : { video: videoConstraints };
                return await navigator.mediaDevices.getUserMedia(constraints);
            } catch (e) {
                lastError = e;
                const name = e && e.name;
                const constraint = String((e && e.constraint) || '');
                // Si fallo solo el audio (permiso o restriccion no admitida),
                // se prueba el siguiente audio con el mismo perfil de video.
                if (audio) {
                    const audioConstraint = /echo|cancel|noise|gain|audio/i.test(constraint);
                    const videoConstraint = /width|height|frame|facing|aspect|video/i.test(constraint);
                    if (name === 'NotAllowedError' || name === 'SecurityError' ||
                        name === 'NotFoundError' || name === 'TypeError' ||
                        audioConstraint || (name === 'OverconstrainedError' && !videoConstraint)) {
                        continue;
                    }
                }
                break;
            }
        }
        throw lastError || new Error('getUserMedia failed');
    }

    async function openLiveCameraNegotiated(isStale) {
        const profiles = liveVideoProfiles();
        const wantFPS = Math.round(Number(state.currentFPS) || 30);
        let fallback = null;
        let fallbackScore = -1;
        let lastError = null;
        const dismiss = (stream) => {
            if (!stream) return;
            try { stream.getTracks().forEach((t) => { try { t.stop(); } catch (e) { /* noop */ } }); } catch (e) { /* noop */ }
        };
        const stale = () => (isStale && isStale());

        outer:
        for (const profile of profiles) {
            if (stale()) return null;
            const variants = [
                {
                    facingMode: state.facingMode,
                    width: { exact: profile.width },
                    height: { exact: profile.height },
                    frameRate: { exact: profile.frameRate }
                },
                {
                    facingMode: state.facingMode,
                    width: { ideal: profile.width },
                    height: { ideal: profile.height },
                    frameRate: { ideal: profile.frameRate, max: profile.frameRate }
                }
            ];
            for (const video of variants) {
                if (stale()) return null;
                let candidate = null;
                try {
                    candidate = await openLiveCameraVariant(video);
                } catch (e) {
                    lastError = e;
                    const name = e && e.name;
                    if (name === 'NotAllowedError' || name === 'SecurityError' ||
                        name === 'NotFoundError' || name === 'NotReadableError' ||
                        name === 'NotReadyError' || name === 'AbortError') {
                        break outer;
                    }
                    continue;
                }
                if (stale()) {
                    dismiss(candidate);
                    return null;
                }
                const vTrack = candidate.getVideoTracks()[0];
                const settings = vTrack && vTrack.getSettings ? vTrack.getSettings() : {};
                if (liveSettingsMatchProfile(settings, profile)) {
                    return { stream: candidate, profile, settings };
                }
                const score = liveStreamScore(settings, wantFPS);
                if (score > fallbackScore) {
                    fallback = video;
                    fallbackScore = score;
                }
                dismiss(candidate);
            }
        }
        if (fallback) {
            if (stale()) return null;
            try {
                const candidate = await openLiveCameraVariant(fallback);
                if (stale()) {
                    dismiss(candidate);
                    return null;
                }
                const vTrack = candidate.getVideoTracks()[0];
                const settings = vTrack && vTrack.getSettings ? vTrack.getSettings() : {};
                return { stream: candidate, fallback: true, settings };
            } catch (e) {
                lastError = e;
            }
        }
        throw lastError || new Error('No camera available');
    }

    async function openLiveCameraWhenAllowed(token) {
        let lastErr = null;
        const isStale = () => token !== undefined && (token !== state.cameraToken || state.mode !== 'scan');
        for (let i = 0; i < 8; i++) {
            if (isStale()) return null;
            try {
                return await openLiveCameraNegotiated(isStale);
            } catch (e) {
                lastErr = e;
                if (isStale()) return null;
                const name = e && e.name;
                const esperando = name === 'NotAllowedError' || name === 'NotReadableError' ||
                    name === 'NotReadyError' || name === 'AbortError';
                if (!esperando) throw e;
                await new Promise((r) => setTimeout(r, 1500));
            }
        }
        throw lastErr;
    }

    async function applyLiveProfileConstraints(track, profile) {
        if (!track || !profile) return false;
        const cur = track.getSettings ? track.getSettings() : {};
        if (liveSettingsMatchProfile(cur, profile)) return true;
        const variants = [
            {
                width: { exact: profile.width },
                height: { exact: profile.height },
                frameRate: { exact: profile.frameRate }
            },
            {
                width: { ideal: profile.width },
                height: { ideal: profile.height },
                frameRate: { ideal: profile.frameRate, max: profile.frameRate }
            }
        ];
        for (const constraints of variants) {
            try {
                await Promise.race([
                    track.applyConstraints(constraints),
                    new Promise((_, reject) => setTimeout(() => reject(new Error('constraints timeout')), 900))
                ]);
            } catch (e) {
                continue;
            }
            const s = track.getSettings ? track.getSettings() : {};
            if (liveSettingsMatchProfile(s, profile)) return true;
        }
        return false;
    }

    async function applyLiveVideoLimits() {
        const cap = (LENSVIA.BITRATE_BY_RES && LENSVIA.BITRATE_BY_RES[state.currentResolution])
            || LENSVIA.BITRATE.high * 1000;
        const fps = Math.max(1, Math.round(Number(state.currentFPS) || 30));
        for (const rtc of Object.values(state.rtcs)) {
            if (!rtc || !rtc.peerConnection) continue;
            try {
                await rtc.setVideoLimits({ maxBitrate: cap, maxFramerate: fps });
            } catch (e) { /* noop */ }
        }
    }

    // Sincroniza estado y botones con lo que la camara realmente entrega.
    function syncQualityUI() {
        const outTrack = state.stream?.getVideoTracks()[0];
        if (!outTrack) return;
        const rawTrack = state.rawVideoTrack && state.rawVideoTrack.readyState !== 'ended'
            ? state.rawVideoTrack : outTrack;
        const outS = outTrack.getSettings ? outTrack.getSettings() : {};
        const rawS = rawTrack && rawTrack.getSettings ? rawTrack.getSettings() : {};
        const outFps = Number(outS.frameRate) || 0;
        const rawFps = Number(rawS.frameRate) || 0;
        // No se pisa el fps pedido por el usuario con el de la camara cruda:
        // el pipeline puede emitir a 60 aunque el sensor vaya a 20, y pisarlo
        // hacia que un cambio de fps encolado se reescribiera al valor viejo.
        if (!state.currentFPS) state.currentFPS = Math.round(rawFps || outFps || 60);

        let w = 0;
        let h = 0;
        if (state.livePipeActive) {
            if (localVideo.videoWidth && localVideo.videoHeight) {
                w = localVideo.videoWidth;
                h = localVideo.videoHeight;
            } else if (state.beautyEngine === 'v2' && window.LensviaBeauty2 && LensviaBeauty2.getStats) {
                const st = LensviaBeauty2.getStats();
                if (st && st.width && st.height) { w = st.width; h = st.height; }
            }
        }
        if (!w || !h) {
            w = Number(outS.width) || 0;
            h = Number(outS.height) || 0;
        }
        if ((!w || !h) && state.livePipeActive) {
            w = Number(rawS.width) || 0;
            h = Number(rawS.height) || 0;
        }
        if (!w || !h) {
            w = Number(rawS.width) || 0;
            h = Number(rawS.height) || 0;
        }
        if (!h) return;

        const long = Math.max(w, h);
        const short = Math.min(w, h);
        let best = state.currentResolution || '1080p';
        let bestD = 1e9;
        for (const k of Object.keys(LENSVIA.RESOLUTIONS)) {
            const r = LENSVIA.RESOLUTIONS[k];
            const d = Math.abs(Math.max(r.width, r.height) - long) + Math.abs(Math.min(r.width, r.height) - short);
            if (d < bestD) { bestD = d; best = k; }
        }
        state.currentResolution = best;
        updateResolutionLabel();
        document.querySelectorAll('#resolution-group .toggle-btn').forEach(b => {
            b.classList.toggle('active', b.dataset.value === best);
        });
        let bestFps = null;
        let bestFpsD = 1e9;
        document.querySelectorAll('#fps-group .toggle-btn').forEach(b => {
            const d = Math.abs(parseInt(b.dataset.value) - state.currentFPS);
            if (d < bestFpsD) { bestFpsD = d; bestFps = b.dataset.value; }
        });
        document.querySelectorAll('#fps-group .toggle-btn').forEach(b => {
            b.classList.toggle('active', b.dataset.value === bestFps);
        });
        return { width: w, height: h, fps: state.currentFPS };
    }

    async function replaceLiveTracksOnRtcs() {
        const v = state.stream && state.stream.getVideoTracks()[0];
        const a = state.stream && state.stream.getAudioTracks()[0];
        for (const rtc of Object.values(state.rtcs)) {
            if (!rtc || !rtc.peerConnection) continue;
            if (v) { try { await rtc.replaceVideoTrack(v); } catch (e) { /* noop */ } }
            if (a) { try { await rtc.replaceAudioTrack(a); } catch (e) { /* noop */ } }
        }
    }

    function cleanupStaleLivePeers() {
        for (const id of Array.from(state.knownPeers)) {
            const rtc = state.rtcs[id];
            let st = 'closed';
            try { st = (rtc && rtc.peerConnection) ? rtc.peerConnection.connectionState : 'closed'; } catch (e) { st = 'closed'; }
            if (!rtc || st === 'closed' || st === 'failed') {
                removePeer(id);
            }
        }
    }

    async function startCamera() {
        if (state.mode !== 'scan') return;
        const token = ++state.cameraToken;
        state.cameraOpening = true;

        // Activar la pantalla de camara de inmediato.
        showScreen('camera');
        try { disposeLiveCameraTracks(); } catch (e) { /* noop */ }

        try {
            try {
                const opened = await openLiveCameraWhenAllowed(token);
                if (!opened) return;
                const stream = opened.stream;
                if (token !== state.cameraToken || state.mode !== 'scan') {
                    try { stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* noop */ }
                    return;
                }
                state.stream = stream;
                localVideo.srcObject = state.stream;
                try {
                    const playPromise = localVideo.play();
                    if (playPromise && playPromise.catch) playPromise.catch(() => {});
                } catch (e) { /* noop */ }

                detectCapabilities();

                const videoTrack = state.stream.getVideoTracks()[0];
                state.rawVideoTrack = videoTrack;

                await applyOrientation(state.orientation, { skipApply: true });
                if (token !== state.cameraToken || state.mode !== 'scan' || state.stream !== stream) return;
                watchDeviceOrientation();

                setupAudioProcessing();
                cleanupStaleLivePeers();
                initWebRTC();
                applyLiveGradeToPreview();

                // La salida (belleza/filtro/reduccion a la resolucion pedida cuando
                // la camara nego cio 4K60) se arranca sin bloquear la conexion WebRTC.
                await syncLivePipeline(true, true);
                if (token !== state.cameraToken || state.mode !== 'scan' || !state.stream) return;
                syncQualityUI();
                applyLiveGradeToPreview();
                await replaceLiveTracksOnRtcs();
                await applyLiveVideoLimits();
                if (state.socket) {
                    state.socket.emit('camera-status', {
                        resolution: state.currentResolution,
                        fps: state.currentFPS,
                        micOn: state.micOn
                    });
                }
            } catch (err) {
                // Una apertura vieja que falla tarde no debe tapar ni cambiar a la
                // pantalla de conexion de la sesion nueva.
                if (token !== state.cameraToken) return;
                console.error('Camera error:', err);
                try { disposeLiveCameraTracks(); } catch (e) { /* noop */ }
                const denegado = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
                showStatus(denegado
                    ? t('native.permissionDenied')
                    : t('native.cameraError', { msg: err.message }), 'error');
                connectBtn.disabled = false;
                showScreen('connect');
            }
        } finally {
            if (token === state.cameraToken) {
                state.cameraOpening = false;
                if (state.liveQualityPending) {
                    state.liveQualityPending = false;
                    try { queueLiveQualityReconfig(); } catch (e) { /* noop */ }
                }
            }
        }
    }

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
        }).catch((e) => {
            console.warn('Offer failed:', e);
        });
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
        if (!state.stream || !state.stream.getAudioTracks().length) return;
        try {
            if (state.audioContext) {
                try { state.audioContext.close(); } catch (e) { /* noop */ }
                state.audioContext = null;
                state.gainNode = null;
            }
            if (!state.audioContext) state.audioContext = new (window.AudioContext || window.webkitAudioContext)();
            const source = state.audioContext.createMediaStreamSource(state.stream);
            state.gainNode = state.audioContext.createGain();
            state.gainNode.gain.value = 1.0;

            const destination = state.audioContext.createMediaStreamDestination();
            source.connect(state.gainNode);
            state.gainNode.connect(destination);

            const processedAudioTrack = destination.stream.getAudioTracks()[0];
            const originalAudioTrack = state.stream.getAudioTracks()[0];
            state.rawAudioTrack = originalAudioTrack || null;
            if (processedAudioTrack) processedAudioTrack.enabled = state.micOn !== false;
            if (originalAudioTrack && processedAudioTrack) {
                state.stream.removeTrack(originalAudioTrack);
                state.stream.addTrack(processedAudioTrack);
            }
        } catch (e) {
            console.warn('Audio processing not available:', e);
        }
    }

    // --- Live camera controls / beauty + filter pipeline ---
    let liveQualityBusy = false;
    let liveQualityQueued = false;
    let liveQualityChain = Promise.resolve();
    let orientationWatchBound = false;

    function releaseLiveAudio() {
        if (state.audioContext) {
            try { state.audioContext.close(); } catch (e) { /* noop */ }
        }
        state.audioContext = null;
        state.gainNode = null;
        const rawAudio = state.rawAudioTrack;
        state.rawAudioTrack = null;
        if (rawAudio && rawAudio.readyState !== 'ended') {
            try { rawAudio.stop(); } catch (e) { /* noop */ }
        }
    }

    function stopLiveBeautyEngine() {
        state.livePipeActive = false;
        state.liveGradeBurned = false;
        state.beautyStarting = false;
        let rawV = null;
        const eng = state.beautyEngine;
        state.beautyEngine = null;
        if (eng === 'v2' && window.LensviaBeauty2) {
            try { rawV = LensviaBeauty2.stop(); } catch (e) { /* noop */ }
        } else if (eng === 'v1' && window.LensviaBeauty) {
            try { rawV = LensviaBeauty.stop(); } catch (e) { /* noop */ }
        }
        return rawV || null;
    }

    function disposeLiveCameraTracks() {
        state.beautyStartToken++;
        state.livePipeActive = false;
        state.liveGradeBurned = false;
        state.beautyStarting = false;
        state.beautyOn = false;
        state.livePipeQueued = false;
        state.livePipeRestart = false;
        state.liveQualityPending = false;
        state.liveFilterSentKey = '';
        stopLiveBeautyEngine();
        const stopTrack = (t) => {
            if (t && t.readyState !== 'ended') { try { t.stop(); } catch (e) { /* noop */ } }
        };
        if (state.stream) {
            try { state.stream.getTracks().forEach(stopTrack); } catch (e) { /* noop */ }
        }
        stopTrack(state.rawVideoTrack);
        state.rawVideoTrack = null;
        state.stream = null;
        releaseLiveAudio();
        if (localVideo) localVideo.srcObject = null;
    }

    function liveGradeConfig() {
        const filter = LENSVIA.FILTERS[state.currentFilter] ? state.currentFilter : 'none';
        const num = (v, def) => {
            const n = Number(v);
            return isFinite(n) ? n : def;
        };
        return {
            filter,
            brightness: num(state.brightness, 100),
            contrast: num(state.contrast, 100),
            saturation: num(state.saturation, 100)
        };
    }

    function liveGradeHasEffect(grade) {
        return grade.filter !== 'none' || grade.brightness !== 100
            || grade.contrast !== 100 || grade.saturation !== 100;
    }

    function computeLivePipelineDesired() {
        const cfg = state.beautyConfig || {};
        const faceMode = cfg.faceMode !== false;
        const smooth = Number(cfg.smooth) || 0;
        const glow = Number(cfg.glow) || 0;
        const sharp = Number(cfg.sharp) || 0;
        const beautyEffect = !!(cfg.on && faceMode && (smooth > 0 || glow > 0 || sharp > 0));
        const grade = liveGradeConfig();
        const hasGrade = liveGradeHasEffect(grade);
        const res = LENSVIA.RESOLUTIONS[state.currentResolution] || LENSVIA.RESOLUTIONS['1080p'];
        const orient = desiredOrientation();
        const targetW = orient === 'portrait' ? res.height : res.width;
        const targetH = orient === 'portrait' ? res.width : res.height;
        const rawV = state.rawVideoTrack;
        const s = rawV && rawV.getSettings ? rawV.getSettings() : {};
        const rw = Number(s.width) || 0;
        const rh = Number(s.height) || 0;
        const capNeeded = !!(rw && rh && (rw > targetW || rh > targetH));
        return {
            beautyEffect,
            grade,
            hasGrade,
            capNeeded,
            needEngine: beautyEffect || hasGrade || capNeeded,
            targetW,
            targetH
        };
    }

    function configureLiveBeautyEngine(desired) {
        const cur = desired || computeLivePipelineDesired();
        const cfg = state.beautyConfig || {};
        const grade = cur.grade || liveGradeConfig();
        const beautyEffect = !!cur.beautyEffect;
        try {
            if (state.beautyEngine === 'v2') {
                LensviaBeauty2.configure({
                    smooth: beautyEffect ? (Number(cfg.smooth) || 0) : 0,
                    glow: beautyEffect ? (Number(cfg.glow) || 0) : 0,
                    sharp: beautyEffect ? (Number(cfg.sharp) || 0) : 0,
                    faceMode: beautyEffect,
                    filter: grade.filter,
                    brightness: grade.brightness,
                    contrast: grade.contrast,
                    saturation: grade.saturation
                });
            } else if (state.beautyEngine === 'v1') {
                LensviaBeauty.configure({
                    smooth: beautyEffect ? (Number(cfg.smooth) || 0) : 0,
                    glow: beautyEffect ? (Number(cfg.glow) || 0) : 0,
                    sharp: beautyEffect ? (Number(cfg.sharp) || 0) : 0,
                    faceMode: beautyEffect
                });
            }
        } catch (e) { /* noop */ }
    }

    function applyLiveGradeToPreview() {
        applyVideoFilters();
    }

    async function useRawLiveStream(replaceRtc) {
        const rawV = state.rawVideoTrack;
        if (!rawV) return;
        const audioTracks = state.stream ? state.stream.getAudioTracks() : [];
        const next = new MediaStream([rawV, ...audioTracks]);
        state.stream = next;
        state.livePipeActive = false;
        state.liveGradeBurned = false;
        if (localVideo) {
            localVideo.srcObject = next;
            try {
                const p = localVideo.play();
                if (p && p.catch) p.catch(() => {});
            } catch (e) { /* noop */ }
        }
        applyLiveGradeToPreview();
        if (replaceRtc !== false) {
            for (const rtc of Object.values(state.rtcs)) {
                if (!rtc || !rtc.peerConnection) continue;
                try { await rtc.replaceVideoTrack(rawV); } catch (e) { /* noop */ }
            }
        }
    }

    function emitFilterToPC(force) {
        if (!state.socket) return;
        const burned = !!(state.livePipeActive && state.liveGradeBurned);
        const filter = LENSVIA.FILTERS[state.currentFilter] ? state.currentFilter : 'none';
        const key = filter + '|' + (burned ? '1' : '0');
        if (!force && state.liveFilterSentKey === key) return;
        state.liveFilterSentKey = key;
        state.socket.emit('filter-change', { filter, burned });
    }

    function syncLivePipeline(restart, fromCameraOpening) {
        if (state.mode !== 'scan') return Promise.resolve();
        // Durante la apertura de camara los cambios remotos solo actualizan el
        // estado: startCamera/reopenLiveCamera reconcilian al terminar. Si ya
        // hay una reconciliacion en marcha, se encola para no perder el cambio.
        if (state.cameraOpening && !fromCameraOpening) {
            if (state.livePipeBusy) {
                state.livePipeQueued = true;
                return state.livePipeChain;
            }
            return Promise.resolve();
        }
        if (restart) state.livePipeRestart = true;
        if (state.livePipeBusy) {
            state.livePipeQueued = true;
            return state.livePipeChain;
        }
        state.livePipeBusy = true;
        state.livePipeChain = (async () => {
            try {
                do {
                    state.livePipeQueued = false;
                    const doRestart = !!state.livePipeRestart;
                    state.livePipeRestart = false;
                    await reconcileLivePipeline(doRestart);
                } while ((state.livePipeQueued || state.livePipeRestart) && state.mode === 'scan');
            } catch (e) {
                console.warn('Live pipeline error:', e);
            } finally {
                state.livePipeBusy = false;
                state.livePipeQueued = false;
                state.livePipeRestart = false;
            }
        })();
        return state.livePipeChain;
    }

    function stopStartedEngine(engine) {
        try {
            if (engine === 'v2' && window.LensviaBeauty2) LensviaBeauty2.stop();
            else if (engine === 'v1' && window.LensviaBeauty) LensviaBeauty.stop();
        } catch (e) { /* noop */ }
    }

    async function reconcileLivePipeline(restart) {
        if (state.mode !== 'scan') return;
        const rawV = state.rawVideoTrack;
        const token = ++state.beautyStartToken;
        if (!rawV || rawV.readyState === 'ended') {
            if (state.beautyEngine) stopLiveBeautyEngine();
            state.livePipeActive = false;
            state.liveGradeBurned = false;
            state.beautyOn = false;
            state.beautyStarting = false;
            return;
        }
        state.beautyStarting = true;
        const desired = computeLivePipelineDesired();

        if (!desired.needEngine) {
            const hadEngine = !!state.beautyEngine || state.livePipeActive;
            if (state.beautyEngine) stopLiveBeautyEngine();
            if (hadEngine) {
                await useRawLiveStream(true);
            } else {
                state.livePipeActive = false;
                state.liveGradeBurned = false;
                applyLiveGradeToPreview();
            }
            state.beautyOn = false;
            state.beautyStarting = false;
            emitFilterToPC();
            updateResolutionLabel();
            await applyLiveVideoLimits();
            return;
        }

        if (state.livePipeActive && state.beautyEngine && !restart) {
            configureLiveBeautyEngine(desired);
            state.beautyOn = desired.beautyEffect;
            state.liveGradeBurned = state.beautyEngine === 'v2';
            applyLiveGradeToPreview();
            state.beautyStarting = false;
            emitFilterToPC();
            return;
        }

        const wasActive = state.livePipeActive || !!state.beautyEngine;
        if (state.beautyEngine) {
            stopLiveBeautyEngine();
            state.livePipeActive = false;
            state.liveGradeBurned = false;
        }
        if (wasActive) {
            await useRawLiveStream(true);
            if (token !== state.beautyStartToken || state.mode !== 'scan' || state.rawVideoTrack !== rawV) {
                state.beautyStarting = false;
                return;
            }
        }

        const audioTracks = state.stream ? state.stream.getAudioTracks() : [];
        const source = new MediaStream([rawV]);
        const cfg = state.beautyConfig || {};
        const grade = desired.grade;
        const fps = Math.max(15, Math.min(60, Math.round(Number(state.currentFPS) || 60)));
        const baseOpts = {
            rawStream: source,
            fps,
            maxWidth: desired.targetW,
            vendorBase: 'vendor/mediapipe/',
            smooth: desired.beautyEffect ? (Number(cfg.smooth) || 0) : 0,
            glow: desired.beautyEffect ? (Number(cfg.glow) || 0) : 0,
            sharp: desired.beautyEffect ? (Number(cfg.sharp) || 0) : 0,
            faceMode: desired.beautyEffect,
            waitDetector: false,
            filter: grade.filter,
            brightness: grade.brightness,
            contrast: grade.contrast,
            saturation: grade.saturation
        };

        let track = null;
        let engine = null;
        if (window.LensviaBeauty2) {
            try {
                track = await LensviaBeauty2.start(baseOpts);
                if (track) engine = 'v2';
            } catch (e) {
                console.warn('Live beauty v2 failed:', e);
                track = null;
            }
        }
        if (token !== state.beautyStartToken || state.mode !== 'scan' || state.rawVideoTrack !== rawV) {
            if (engine === 'v2') stopStartedEngine('v2');
            state.beautyStarting = false;
            return;
        }

        let latest = computeLivePipelineDesired();
        if (!track && latest.needEngine && !latest.beautyEffect && window.LensviaBeauty2) {
            // Si fallo la deteccion de rostro pero aun hay filtro/color o
            // reduccion de resolucion, el motor v2 sigue sirviendo sin detector.
            try {
                track = await LensviaBeauty2.start(Object.assign({}, baseOpts, {
                    smooth: 0, glow: 0, sharp: 0, faceMode: false,
                    filter: latest.grade.filter,
                    brightness: latest.grade.brightness,
                    contrast: latest.grade.contrast,
                    saturation: latest.grade.saturation
                }));
                if (track) engine = 'v2';
            } catch (e) {
                console.warn('Live filter pipeline v2 failed:', e);
                track = null;
            }
            if (token !== state.beautyStartToken || state.mode !== 'scan' || state.rawVideoTrack !== rawV) {
                if (engine === 'v2') stopStartedEngine('v2');
                state.beautyStarting = false;
                return;
            }
        }
        if (!track && latest.needEngine && latest.beautyEffect && !latest.hasGrade && window.LensviaBeauty) {
            // Red de seguridad: motor anterior si WebGL2 no esta disponible.
            try {
                track = await LensviaBeauty.start({
                    rawStream: source,
                    fps,
                    vendorBase: 'vendor/mediapipe/',
                    smooth: Number(cfg.smooth) || 0,
                    glow: Number(cfg.glow) || 0,
                    sharp: Number(cfg.sharp) || 0,
                    faceMode: true
                });
                if (track) engine = 'v1';
            } catch (e) {
                console.warn('Live beauty v1 failed:', e);
                track = null;
            }
            if (token !== state.beautyStartToken || state.mode !== 'scan' || state.rawVideoTrack !== rawV) {
                if (engine === 'v1') stopStartedEngine('v1');
                state.beautyStarting = false;
                return;
            }
        }

        if (!track) {
            if (token === state.beautyStartToken) {
                state.beautyEngine = null;
                state.livePipeActive = false;
                state.liveGradeBurned = false;
                state.beautyOn = false;
                state.beautyStarting = false;
                applyLiveGradeToPreview();
                emitFilterToPC();
                updateResolutionLabel();
                await applyLiveVideoLimits();
            }
            return;
        }

        latest = computeLivePipelineDesired();
        if (!latest.needEngine) {
            stopStartedEngine(engine);
            state.beautyEngine = null;
            state.livePipeActive = false;
            state.liveGradeBurned = false;
            state.beautyOn = false;
            state.beautyStarting = false;
            await useRawLiveStream(true);
            emitFilterToPC();
            return;
        }

        state.beautyEngine = engine;
        state.livePipeActive = true;
        state.liveGradeBurned = engine === 'v2';
        state.beautyOn = latest.beautyEffect;
        state.beautyStarting = false;
        configureLiveBeautyEngine(latest);

        state.stream = new MediaStream([track, ...audioTracks]);
        if (localVideo) {
            localVideo.srcObject = state.stream;
            try {
                const p = localVideo.play();
                if (p && p.catch) p.catch(() => {});
            } catch (e) { /* noop */ }
        }
        applyLiveGradeToPreview();
        emitFilterToPC();
        updateResolutionLabel();
        for (const rtc of Object.values(state.rtcs)) {
            if (!rtc || !rtc.peerConnection) continue;
            try { await rtc.replaceVideoTrack(track); } catch (e) { /* noop */ }
        }
        await applyLiveVideoLimits();
    }

    async function reopenLiveCamera(reason) {
        if (state.mode !== 'scan') return false;
        const token = ++state.cameraToken;
        state.cameraOpening = true;
        disposeLiveCameraTracks();
        try {
            let opened = null;
            try {
                opened = await openLiveCameraWhenAllowed(token);
            } catch (err) {
                if (token !== state.cameraToken) return false;
                console.error('Camera reopen error:', err);
                const denegado = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
                showStatus(denegado
                    ? t('native.permissionDenied')
                    : t('native.cameraError', { msg: err.message }), 'error');
                connectBtn.disabled = false;
                returnToConnect();
                return false;
            }
            if (!opened) return false;
            const stream = opened.stream;
            if (token !== state.cameraToken || state.mode !== 'scan') {
                try { stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* noop */ }
                return false;
            }
            state.stream = stream;
            const videoTrack = stream.getVideoTracks()[0];
            state.rawVideoTrack = videoTrack;
            localVideo.srcObject = state.stream;
            try {
                const p = localVideo.play();
                if (p && p.catch) p.catch(() => {});
            } catch (e) { /* noop */ }
            detectCapabilities();
            await applyOrientation(state.orientation, { skipApply: true });
            if (token !== state.cameraToken || state.mode !== 'scan') return false;
            watchDeviceOrientation();
            setupAudioProcessing();
            applyLiveGradeToPreview();
            await syncLivePipeline(true, true);
            if (token !== state.cameraToken || state.mode !== 'scan') return false;
            syncQualityUI();
            applyLiveGradeToPreview();
            await replaceLiveTracksOnRtcs();
            await applyLiveVideoLimits();
            if (Object.keys(state.rtcs).length === 0 && state.socket) initWebRTC();
            state.flashOn = false;
            updateFlashUI();
            if (state.socket) {
                state.socket.emit('camera-status', {
                    resolution: state.currentResolution,
                    fps: state.currentFPS,
                    micOn: state.micOn
                });
            }
            return true;
        } finally {
            if (token === state.cameraToken) {
                state.cameraOpening = false;
                if (state.liveQualityPending) {
                    state.liveQualityPending = false;
                    try { queueLiveQualityReconfig(); } catch (e) { /* noop */ }
                }
            }
        }
    }

    async function switchCamera() {
        if (state.mode !== 'scan' || state.cameraOpening) return;
        state.facingMode = state.facingMode === 'user' ? 'environment' : 'user';
        await reopenLiveCamera('switch');
    }

    async function applyLiveQualityNow() {
        if (state.mode !== 'scan' || !state.rawVideoTrack || state.rawVideoTrack.readyState === 'ended') {
            applyLiveGradeToPreview();
            return;
        }
        const rawTrack = state.rawVideoTrack;
        const profile = liveTargetProfile();
        const cur = rawTrack.getSettings ? rawTrack.getSettings() : {};
        if (liveSettingsMatchProfile(cur, profile)) {
            await syncLivePipeline(true);
            if (state.mode !== 'scan' || state.rawVideoTrack !== rawTrack) return;
            syncQualityUI();
            applyLiveGradeToPreview();
            await applyLiveVideoLimits();
            return;
        }
        const ok = await applyLiveProfileConstraints(rawTrack, profile);
        if (state.mode !== 'scan' || state.rawVideoTrack !== rawTrack) return;
        if (ok) {
            await syncLivePipeline(true);
            if (state.mode !== 'scan' || state.rawVideoTrack !== rawTrack) return;
            syncQualityUI();
            applyLiveGradeToPreview();
            await applyLiveVideoLimits();
            return;
        }
        await reopenLiveCamera('quality');
    }

    function queueLiveQualityReconfig() {
        if (state.mode !== 'scan') {
            applyLiveGradeToPreview();
            return Promise.resolve();
        }
        // Si la camara se esta abriendo/reabriendo, se marca pendiente para
        // aplicar el cambio apenas termine la apertura (la negociacion en
        // curso pudo haberse iniciado con la resolucion/fps anteriores).
        if (state.cameraOpening) {
            state.liveQualityPending = true;
            return Promise.resolve();
        }
        if (!state.rawVideoTrack) {
            applyLiveGradeToPreview();
            return Promise.resolve();
        }
        if (liveQualityBusy) {
            liveQualityQueued = true;
            return liveQualityChain;
        }
        liveQualityBusy = true;
        liveQualityChain = (async () => {
            try {
                do {
                    liveQualityQueued = false;
                    await applyLiveQualityNow();
                } while (liveQualityQueued && state.mode === 'scan');
            } catch (e) {
                console.warn('Live quality reconfig error:', e);
            } finally {
                liveQualityBusy = false;
            }
        })();
        return liveQualityChain;
    }

    async function startBeauty() {
        return syncLivePipeline();
    }

    function stopBeauty() {
        return syncLivePipeline();
    }

    const BEAUTY_CFG_KEY = 'lensvia-beauty-config';

    function clampBeautyValue(v, fallback) {
        const n = Number(v);
        if (!isFinite(n)) return fallback;
        return Math.max(0, Math.min(100, Math.round(n)));
    }

    function loadBeautyConfig() {
        try {
            const raw = localStorage.getItem(BEAUTY_CFG_KEY);
            if (!raw) return;
            const saved = JSON.parse(raw);
            if (!saved || typeof saved !== 'object') return;
            // 85/62/45 era el look antiguo (efecto máscara). Si nadie lo
            // cambió, se usa el mismo look natural que el filtro de captura.
            if (saved.smooth === 85 && saved.glow === 62 && saved.sharp === 45) {
                localStorage.removeItem(BEAUTY_CFG_KEY);
                return;
            }
            state.beautyConfig.smooth = clampBeautyValue(saved.smooth, state.beautyConfig.smooth);
            state.beautyConfig.glow = clampBeautyValue(saved.glow, state.beautyConfig.glow);
            state.beautyConfig.sharp = clampBeautyValue(saved.sharp, state.beautyConfig.sharp);
            state.beautyConfig.faceMode = saved.faceMode === undefined ? state.beautyConfig.faceMode : !!saved.faceMode;
        } catch (e) { /* noop */ }
    }

    function saveBeautyConfig() {
        try {
            const cfg = state.beautyConfig;
            localStorage.setItem(BEAUTY_CFG_KEY, JSON.stringify({
                smooth: cfg.smooth,
                glow: cfg.glow,
                sharp: cfg.sharp,
                faceMode: cfg.faceMode
            }));
        } catch (e) { /* noop */ }
    }

    // ─── Filtro propio de la cámara (fotos y video) ─────────
    // Deliberadamente separado de BEAUTY_CFG_KEY: retocar el filtro de captura
    // no cambia la belleza que se envía al PC en el modo sincronización.
    const CAPTURE_BEAUTY_CFG_KEY = 'lensvia-capture-beauty-config';

    function activeBeautyConfig() {
        return state.mode === 'capture' ? state.captureBeautyConfig : state.beautyConfig;
    }

    function loadCaptureBeautyConfig() {
        try {
            const raw = localStorage.getItem(CAPTURE_BEAUTY_CFG_KEY);
            if (!raw) return;
            const saved = JSON.parse(raw);
            if (!saved || typeof saved !== 'object') return;
            // Migración: los valores 85/62/45 eran los antiguos por defecto y
            // se veían artificiales (efecto "máscara"). Si nadie los cambió,
            // se pasa al look nuevo sin tocar los ajustes personalizados.
            if (saved.smooth === 85 && saved.glow === 62 && saved.sharp === 45) {
                localStorage.removeItem(CAPTURE_BEAUTY_CFG_KEY);
                return;
            }
            const cfg = state.captureBeautyConfig;
            cfg.smooth = clampBeautyValue(saved.smooth, cfg.smooth);
            cfg.glow = clampBeautyValue(saved.glow, cfg.glow);
            cfg.sharp = clampBeautyValue(saved.sharp, cfg.sharp);
            cfg.faceMode = saved.faceMode === undefined ? cfg.faceMode : !!saved.faceMode;
        } catch (e) { /* noop */ }
    }

    function saveCaptureBeautyConfig() {
        try {
            const cfg = state.captureBeautyConfig;
            localStorage.setItem(CAPTURE_BEAUTY_CFG_KEY, JSON.stringify({
                smooth: cfg.smooth,
                glow: cfg.glow,
                sharp: cfg.sharp,
                faceMode: cfg.faceMode
            }));
        } catch (e) { /* noop */ }
    }

    function applyBeautyConfig(cfg) {
        state.beautyConfig = Object.assign({}, state.beautyConfig, cfg);
        saveBeautyConfig();
        if (state.mode === 'scan') syncLivePipeline();
        syncFilterSheet();
    }

    // Un slider del filtro. En la camara de captura edita su propia config
    // (independiente de la transmision al PC); si se usa fuera de captura,
    // sigue respetando la belleza en vivo.
    function setBeautyParam(key, value) {
        if (state.mode === 'capture') {
            const cfg = state.captureBeautyConfig;
            cfg[key] = value;
            if (!cfg.on) cfg.on = true;
            saveCaptureBeautyConfig();
            updateCaptureBeautyUI();
            configureCaptureBeautyEngines(cfg);
            queueCaptureBeautySync();
            syncFilterSheet();
            return;
        }

        state.beautyConfig[key] = value;
        saveBeautyConfig();
        if (!state.beautyConfig.on) {
            state.beautyConfig.on = true;
            syncBeautyUI();
            updateCaptureBeautyUI();
        }
        syncLivePipeline();
        emitBeautyToPC();
        syncFilterSheet();
        syncSettingsView();
    }

    function syncFilterSheet() {
        const cfg = activeBeautyConfig();
        const pairs = [
            ['fs-smooth', 'fs-smooth-val', cfg.smooth],
            ['fs-glow', 'fs-glow-val', cfg.glow],
            ['fs-sharp', 'fs-sharp-val', cfg.sharp]
        ];
        for (const [inputId, outId, value] of pairs) {
            const input = document.getElementById(inputId);
            const out = document.getElementById(outId);
            if (input && !input.matches(':active')) input.value = value;
            if (out) out.textContent = value;
        }
    }

    function openFilterSheet() {
        syncFilterSheet();
        const sheet = $('#filter-sheet');
        if (sheet) sheet.classList.remove('hidden');
        document.body.classList.add('sheet-open');
    }

    function closeFilterSheet() {
        const sheet = $('#filter-sheet');
        if (sheet) sheet.classList.add('hidden');
        document.body.classList.remove('sheet-open');
    }

    function bindFilterSheet() {
        const sheet = $('#filter-sheet');
        if (!sheet) return;
        const close = $('#filter-sheet-close');
        if (close) close.addEventListener('click', closeFilterSheet);
        const scrim = sheet.querySelector('.filter-sheet-scrim');
        if (scrim) scrim.addEventListener('click', closeFilterSheet);
        const done = $('#filter-sheet-done');
        if (done) done.addEventListener('click', closeFilterSheet);

        const sliders = [
            ['fs-smooth', 'smooth'],
            ['fs-glow', 'glow'],
            ['fs-sharp', 'sharp']
        ];
        for (const [id, key] of sliders) {
            const input = document.getElementById(id);
            if (!input) continue;
            input.addEventListener('input', () => {
                setBeautyParam(key, clampBeautyValue(input.value, activeBeautyConfig()[key]));
            });
        }
    }

    function syncBeautyUI() {
        const cfg = state.beautyConfig;
        beautyToggle.classList.toggle('active', !!cfg.on);
        beautyToggle.textContent = cfg.on ? t('settings.beautyOn') : t('settings.beautyOff');
        if (quickBeautyBtn) quickBeautyBtn.classList.toggle('active', !!cfg.on);
        syncHomeStatus();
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

    // Cuadro centrado que aparece al tocar el chip de conexión.
    function openConnMenu() {
        if (!connMenu) return;
        toggleSettings(false);
        if (connMenuState) {
            connMenuState.textContent = connectionLabel.textContent || t('conn.connected');
        }
        if (connMenuHost) {
            let host = '';
            const stored = state.serverUrl || localStorage.getItem('lensvia-server') || '';
            try { host = new URL(stored).host; } catch (e) { host = String(stored).replace(/^https?:\/\//i, ''); }
            const room = state.roomId || '';
            connMenuHost.textContent = [host, room].filter(Boolean).join(' · ') || '—';
        }
        connMenu.classList.remove('hidden');
        document.body.classList.add('conn-menu-open');
        if (connMenuCancel) {
            try { connMenuCancel.focus({ preventScroll: true }); } catch (e) { /* noop */ }
        }
    }

    function closeConnMenu() {
        if (!connMenu) return;
        connMenu.classList.add('hidden');
        document.body.classList.remove('conn-menu-open');
    }

    async function changeResolution(preset) {
        if (!LENSVIA.RESOLUTIONS[preset]) return;
        state.currentResolution = preset;
        document.querySelectorAll('#resolution-group .toggle-btn').forEach(b => {
            b.classList.toggle('active', b.dataset.value === preset);
        });
        if (state.mode === 'scan' && state.rawVideoTrack) {
            await queueLiveQualityReconfig();
        }
        updateResolutionLabel();
        setTimeout(updateResolutionLabel, 300);
        applyPreviewOrientation(realTrackOrientation());
        if (state.socket) {
            state.socket.emit('camera-status', { resolution: state.currentResolution });
        }
    }

    async function changeFPS(fps) {
        const n = parseInt(fps, 10);
        if (!isFinite(n) || n <= 0) return;
        state.currentFPS = n;
        document.querySelectorAll('#fps-group .toggle-btn').forEach(b => {
            b.classList.toggle('active', parseInt(b.dataset.value, 10) === n);
        });
        if (state.mode === 'scan' && state.rawVideoTrack) {
            await queueLiveQualityReconfig();
        }
        updateResolutionLabel();
        setTimeout(updateResolutionLabel, 300);
        if (state.socket) {
            state.socket.emit('camera-status', { fps: state.currentFPS });
        }
    }

    function applyFilter(filterName, opts) {
        if (!LENSVIA.FILTERS[filterName]) filterName = 'none';
        state.currentFilter = filterName;
        document.querySelectorAll('#filter-group .filter-btn').forEach(b => {
            b.classList.toggle('active', b.dataset.value === filterName);
        });
        applyVideoFilters();
        if (state.mode === 'scan') {
            if (opts && opts.fromRemote) state.liveFilterSentKey = '';
            if (state.rawVideoTrack) syncLivePipeline();
            else emitFilterToPC(true);
        }
    }

    function applyVideoFilters() {
        if (state.livePipeActive && state.liveGradeBurned) {
            // El filtro y los ajustes ya van horneados en el track que se envia
            // al PC: no se vuelven a aplicar en CSS sobre el preview.
            localVideo.style.filter = 'none';
            return;
        }
        const filterDef = LENSVIA.FILTERS[state.currentFilter] || LENSVIA.FILTERS.none;
        const cssFilter = filterDef.css === 'none' ? '' : filterDef.css;

        const adjustments = [];
        if (state.brightness !== 100) adjustments.push('brightness(' + (state.brightness / 100) + ')');
        if (state.contrast !== 100) adjustments.push('contrast(' + (state.contrast / 100) + ')');
        if (state.saturation !== 100) adjustments.push('saturate(' + (state.saturation / 100) + ')');

        localVideo.style.filter = [cssFilter, ...adjustments].filter(Boolean).join(' ') || 'none';
    }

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

    async function applyOrientation(mode, opts) {
        if (LOCK_LANDSCAPE) mode = 'landscape';
        const changed = state.orientation !== mode;
        state.orientation = mode;
        document.querySelectorAll('#orientation-group .toggle-btn').forEach(b => {
            b.classList.toggle('active', b.dataset.value === mode);
        });

        if (state.mode === 'scan' && !(opts && opts.skipApply) && changed && state.rawVideoTrack) {
            const profile = liveTargetProfile();
            const ok = await applyLiveProfileConstraints(state.rawVideoTrack, profile);
            if (state.mode !== 'scan') return realTrackOrientation();
            if (!ok) {
                await reopenLiveCamera('orientation');
                return realTrackOrientation();
            }
            await syncLivePipeline(true);
            syncQualityUI();
            applyLiveGradeToPreview();
            await applyLiveVideoLimits();
        }

        const real = realTrackOrientation();
        applyPreviewOrientation(real);
        const track = state.rawVideoTrack || state.stream?.getVideoTracks()[0];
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

    // En "Auto" se sigue la rotacion fisica del telefono con retardo corto.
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
        if (orientationWatchBound) return;
        orientationWatchBound = true;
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
            if (!data || !data.filter) return;
            document.querySelectorAll('#filter-group .filter-btn').forEach(b => {
                b.classList.toggle('active', b.dataset.value === data.filter);
            });
            applyFilter(data.filter, { fromRemote: true });
        });

        state.socket.on('brightness-change', (data) => {
            state.brightness = data.value;
            $('#brightness-slider').value = data.value;
            $('#brightness-value').textContent = data.value + '%';
            applyVideoFilters();
            if (state.mode === 'scan') syncLivePipeline();
        });

        state.socket.on('contrast-change', (data) => {
            state.contrast = data.value;
            $('#contrast-slider').value = data.value;
            $('#contrast-value').textContent = data.value + '%';
            applyVideoFilters();
            if (state.mode === 'scan') syncLivePipeline();
        });

        state.socket.on('saturation-change', (data) => {
            state.saturation = data.value;
            $('#saturation-slider').value = data.value;
            $('#saturation-value').textContent = data.value + '%';
            applyVideoFilters();
            if (state.mode === 'scan') syncLivePipeline();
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

    // ═══════════════════════════════════════════════════════
    // Fotos y videos con filtros (solo app nativa)
    // ═══════════════════════════════════════════════════════
    // La cámara se muestra con CSS para el usuario, pero la captura se
    // renderiza en un canvas WebGL para que el filtro quede "quemado" en la
    // foto y en el video (Safari no soporta ctx.filter).

    const CAPTURE_FILTERS = [
        { id: 'none', i18n: 'filters.none' },
        { id: 'grayscale', i18n: 'filters.bwShort' },
        { id: 'sepia', i18n: 'filters.sepia' },
        { id: 'vintage', i18n: 'filters.vintage' },
        { id: 'contrast', i18n: 'filters.contrastShort' },
        { id: 'invert', i18n: 'filters.invert' },
        { id: 'warm', i18n: 'filters.warm' },
        { id: 'cool', i18n: 'filters.cool' },
        { id: 'saturate', i18n: 'filters.saturate' }
    ];

    const CAPTURE_FILTER_INDEX = {
        none: 0,
        grayscale: 1,
        sepia: 2,
        vintage: 3,
        contrast: 4,
        invert: 5,
        warm: 6,
        cool: 7,
        saturate: 8
    };

    function initCaptureControls() {
        const back = $('#capture-back');
        if (back) back.addEventListener('click', leaveCaptureMode);
        const flip = $('#capture-flip');
        if (flip) flip.addEventListener('click', switchCaptureCamera);
        const beauty = $('#capture-beauty');
        if (beauty) beauty.addEventListener('click', toggleCaptureBeauty);
        const filterSettings = $('#capture-filter-settings');
        if (filterSettings) filterSettings.addEventListener('click', openFilterSheet);
        const shutter = $('#capture-shutter');
        if (shutter) shutter.addEventListener('click', onCaptureShutter);
        const photoMode = $('#capture-mode-photo');
        if (photoMode) photoMode.addEventListener('click', () => setCaptureMode('photo'));
        const videoMode = $('#capture-mode-video');
        if (videoMode) videoMode.addEventListener('click', () => setCaptureMode('video'));
        const gallery = $('#capture-gallery');
        if (gallery) gallery.addEventListener('click', reopenCapturePreview);
        const previewClose = $('#capture-preview-close');
        if (previewClose) previewClose.addEventListener('click', closeCapturePreview);
        const discard = $('#capture-discard');
        if (discard) discard.addEventListener('click', discardCapture);
        const save = $('#capture-save');
        if (save) save.addEventListener('click', shareCaptureFile);
    }

    // Los filtros de color (B&N, sepia…) se retiraron de la cámara: ahora el
    // único ajuste es Belleza (suavizado/blanqueo/nitidez) desde la hoja de
    // configuración. El índice se conserva porque el render WebGL lo usa.

    function setCaptureMode(mode) {
        if (state.captureRecording) return;
        const next = mode === 'video' ? 'video' : 'photo';
        if (next === state.captureMode) return;
        state.captureMode = next;
        updateCaptureUI();
        if (state.mode === 'capture') applyCaptureModeProfile().catch(() => {});
    }

    // La cámara se abre a 60 fps en vídeo y 30 en foto. Al cambiar de modo se
    // intenta primero aplicar la restricción en caliente; si iOS la ignora o
    // devuelve otro tamaño, se reabre la cámara con el perfil correcto
    // (1080p60 en vídeo). Un applyConstraints solo con frameRate puede hacer
    // que WebKit elija un preset 60 fps más pequeño, por eso van juntos.
    const CAPTURE_AUDIO_CONSTRAINTS = {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false
    };

    function captureVideoProfiles(wantVideo) {
        if (wantVideo) {
            // 1080p60 es el objetivo. WebKit en iOS se queda con el primer
            // formato de AVFoundation para cada tamaño: si el preset 1080p
            // solo expone 30 fps, se pide 4K/1440p a 60 y el canvas ya reduce
            // a 1080p (misma nitidez que la cámara, sin límite de WebKit).
            return [
                { width: 1920, height: 1080, frameRate: 60 },
                { width: 3840, height: 2160, frameRate: 60 },
                { width: 2560, height: 1440, frameRate: 60 },
                { width: 1280, height: 720, frameRate: 60 },
                { width: 1920, height: 1080, frameRate: 30 },
                { width: 1280, height: 720, frameRate: 30 }
            ];
        }
        return [
            { width: 1920, height: 1080, frameRate: 30 },
            { width: 1280, height: 720, frameRate: 30 }
        ];
    }

    // getSettings() puede devolver el tamaño girado en retrato; se acepta en
    // cualquiera de las dos orientaciones. El fps se comprueba de verdad tras
    // aplicar las restricciones: que la promesa resuelva no garantiza nada.
    function captureSettingsMatchProfile(settings, profile) {
        const w = Number(settings.width) || 0;
        const h = Number(settings.height) || 0;
        const fps = Number(settings.frameRate) || 0;
        if (!w || !h || !fps) return false;
        const sizeOk = (w === profile.width && h === profile.height)
            || (w === profile.height && h === profile.width);
        if (!sizeOk) return false;
        if (profile.frameRate >= 50) return fps >= 55;
        return fps >= Math.max(24, profile.frameRate - 4) && fps <= profile.frameRate + 4;
    }

    function captureStreamScore(settings, wantVideo) {
        const w = Number(settings.width) || 0;
        const h = Number(settings.height) || 0;
        const fps = Number(settings.frameRate) || 0;
        const short = Math.min(w, h);
        if (!short) return -1;
        const resRank = short >= 1000 ? 3 : short >= 700 ? 2 : 1;
        if (wantVideo) {
            // 1080p60 > 720p60 > 1080p30 > 720p30 > resoluciones menores.
            let tier = 0;
            if (fps >= 55 && resRank >= 2) tier = 3;
            else if (resRank >= 3) tier = 2;
            else if (resRank >= 2) tier = 1;
            return tier * 1000 + resRank * 100 + Math.min(fps, 60);
        }
        return resRank * 100000 + Math.min(fps, 60) * 100 + Math.min(short, 2000);
    }

    // Abre cámara+micrófono probando primero las restricciones de audio
    // preferidas y cayendo a audio:true / sin audio si el dispositivo falla.
    async function openCaptureCamera(videoConstraints) {
        const audioVariants = [CAPTURE_AUDIO_CONSTRAINTS, true, false];
        let lastError = null;
        for (const audio of audioVariants) {
            try {
                const constraints = audio
                    ? { video: videoConstraints, audio: audio }
                    : { video: videoConstraints };
                return await navigator.mediaDevices.getUserMedia(constraints);
            } catch (e) {
                lastError = e;
                const name = e && e.name;
                // Si falló una restricción de audio (por ejemplo echoCancellation
                // en un iPhone que no la admite), se prueba el siguiente audio
                // con el mismo perfil de video en vez de descartarlo.
                const constraint = String((e && e.constraint) || '');
                if (/echo|cancel|noise|gain/i.test(constraint)) {
                    continue;
                }
                // Si el perfil de vídeo pedido no existe o faltan permisos,
                // cambiar el audio no ayuda: pasar al siguiente perfil.
                if (name === 'OverconstrainedError' || name === 'NotAllowedError'
                    || name === 'NotFoundError' || name === 'SecurityError'
                    || name === 'TypeError') {
                    break;
                }
            }
        }
        throw lastError || new Error('getUserMedia failed');
    }

    async function applyCaptureModeProfile() {
        const wantVideo = state.captureMode === 'video';
        const profile = wantVideo
            ? { width: 1920, height: 1080, frameRate: 60 }
            : { width: 1920, height: 1080, frameRate: 30 };
        const track = state.captureRawStream
            ? state.captureRawStream.getVideoTracks()[0]
            : null;
        if (!track) return;
        const settings = track.getSettings ? track.getSettings() : {};
        if (captureSettingsMatchProfile(settings, profile)) return;
        const tryApply = async (constraints) => {
            await Promise.race([
                track.applyConstraints(constraints),
                new Promise((_, reject) => setTimeout(() => reject(new Error('constraints timeout')), 600))
            ]);
        };
        try {
            await tryApply({
                width: { exact: profile.width },
                height: { exact: profile.height },
                frameRate: { exact: profile.frameRate }
            });
        } catch (e) {
            try {
                await tryApply({
                    width: { ideal: profile.width },
                    height: { ideal: profile.height },
                    frameRate: { ideal: profile.frameRate, max: profile.frameRate }
                });
            } catch (e2) { /* reabrir abajo */ }
        }
        const applied = track.getSettings ? track.getSettings() : {};
        if (captureSettingsMatchProfile(applied, profile)) {
            updateCaptureUI();
            return;
        }
        if (state.mode === 'capture' && !state.captureRecording) {
            await startCaptureCamera();
        }
    }

    function updateCaptureUI() {
        const isVideo = state.captureMode === 'video';
        const shutter = $('#capture-shutter');
        if (shutter) {
            shutter.classList.toggle('recording', state.captureRecording);
            const ariaKey = state.captureRecording
                ? 'capture.shutterStop'
                : (isVideo ? 'capture.shutterVideo' : 'capture.shutterPhoto');
            shutter.setAttribute('data-i18n-aria', ariaKey);
            shutter.setAttribute('aria-label', t(ariaKey));
        }
        const badge = $('#capture-rec-badge');
        if (badge) badge.classList.toggle('hidden', !state.captureRecording);
        const photoBtn = $('#capture-mode-photo');
        const videoBtn = $('#capture-mode-video');
        if (photoBtn) photoBtn.classList.toggle('active', !isVideo);
        if (videoBtn) videoBtn.classList.toggle('active', isVideo);
        if (captureVideo) captureVideo.classList.toggle('mirrored', state.captureFacing === 'user');
        syncCaptureQualityBadge();
        updateCaptureBeautyUI();
    }

    // Muestra la resolución/fps reales del track que se está usando. Con
    // belleza activa el flujo mostrado/grabado sale del canvas del motor, así
    // que el badge lee ese tamaño y su fps medido (con la cámara como límite).
    function syncCaptureQualityBadge() {
        const el = $('#capture-quality');
        if (!el) return;
        const rawTrack = state.captureRawStream
            ? state.captureRawStream.getVideoTracks()[0]
            : null;
        if (!rawTrack) {
            el.textContent = '';
            el.classList.add('hidden');
            return;
        }
        const raw = rawTrack.getSettings ? rawTrack.getSettings() : {};
        let w = Number(raw.width) || 0;
        let h = Number(raw.height) || 0;
        let fps = Math.round(Number(raw.frameRate) || 0);
        if (state.captureBeautyOn) {
            const stats = captureBeautyStats();
            if (stats) {
                if (stats.width && stats.height) {
                    w = stats.width;
                    h = stats.height;
                }
                if (stats.fps) {
                    const measured = Math.round(stats.fps);
                    fps = fps ? Math.min(fps, measured) : measured;
                }
            } else {
                const outTrack = state.captureStream
                    ? state.captureStream.getVideoTracks()[0]
                    : null;
                const os = outTrack && outTrack.getSettings ? outTrack.getSettings() : {};
                if (Number(os.width)) w = Number(os.width);
                if (Number(os.height)) h = Number(os.height);
                const outFps = Math.round(Number(os.frameRate) || 0);
                if (outFps) fps = fps ? Math.min(fps, outFps) : outFps;
            }
        }
        if (!w || !h) {
            el.textContent = '';
            el.classList.add('hidden');
            return;
        }
        // La grabación nunca supera 1920 px de lado largo (el canvas reduce
        // 4K a 1080p), así que el badge no debe anunciar "4K" si el clip sale
        // a 1080p.
        const longest = Math.max(w, h);
        if (longest > 1920) {
            const scale = 1920 / longest;
            w = Math.round(w * scale);
            h = Math.round(h * scale);
        }
        const short = Math.min(w, h);
        const label = short >= 2000 ? '4K' : short >= 1000 ? '1080p' : short >= 700 ? '720p' : `${short}p`;
        const mode = state.captureMode === 'video' ? (fps ? `${label} · ${fps} fps` : label) : label;
        el.textContent = mode;
        el.classList.remove('hidden');
    }

    function updateCaptureBeautyUI() {
        const btn = $('#capture-beauty');
        if (!btn) return;
        const on = !!state.captureBeautyConfig.on;
        btn.classList.toggle('active', on);
        btn.classList.toggle('busy', !!state.captureBeautyBusy);
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    }

    async function enterCaptureMode() {
        if (state.mode === 'scan') teardownScanSession();
        showScreen('capture');
        updateCaptureUI();
        refreshCaptureThumb();
        await startCaptureCamera();
    }

    function leaveCaptureMode() {
        // Cambiar de pantalla primero: así onstop de una grabación en curso
        // sabe que ya no debe abrir la vista previa.
        closeFilterSheet();
        showScreen('menu');
        setMenuTab('home');
        stopCaptureSession();
    }

    function stopCaptureStream() {
        // Cortar primero el pipeline de belleza: deja de leer la cámara y
        // libera su canvas/track antes de apagar los tracks reales.
        stopCaptureBeautyPipeline();
        if (state.captureRawStream) {
            state.captureRawStream.getTracks().forEach((track) => {
                try { track.stop(); } catch (e) { /* noop */ }
            });
            state.captureRawStream = null;
        }
        if (state.captureStream) {
            state.captureStream.getTracks().forEach((track) => {
                try { track.stop(); } catch (e) { /* noop */ }
            });
            state.captureStream = null;
        }
        if (captureVideo) captureVideo.srcObject = null;
    }

    // ─── Belleza en captura (fotos y videos) ────────────────
    // Reutiliza el mismo motor que el modo en vivo. En vez de mostrar la
    // cámara cruda, el <video> reproduce la salida procesada del motor; así
    // el suavizado/luminosidad queda "quemado" en la foto y en el video.

    function useRawCaptureStream() {
        if (!state.captureRawStream || state.mode !== 'capture') return;
        state.captureBeautyOn = false;
        state.captureStream = state.captureRawStream;
        attachCaptureVideoStream(state.captureStream);
    }

    // iOS/WKWebView a veces conserva el tamaño del track anterior al cambiar
    // srcObject (por ejemplo, al apagar Belleza). Ahí la cámara deja de cubrir
    // toda la pantalla. Recrear el <video> al cambiar de fuente fuerza una
    // capa nueva con las dimensiones correctas y object-fit: cover.
    function attachCaptureVideoStream(stream) {
        if (!captureVideo || !stream) return;
        const old = captureVideo;
        const fresh = document.createElement('video');
        fresh.id = 'capture-video';
        fresh.autoplay = true;
        fresh.muted = true;
        fresh.playsInline = true;
        fresh.setAttribute('playsinline', '');
        fresh.setAttribute('webkit-playsinline', '');
        fresh.className = old.className || '';
        fresh.classList.toggle('mirrored', state.captureFacing === 'user');
        fresh.srcObject = stream;
        old.parentNode.insertBefore(fresh, old);
        try { old.pause(); } catch (e) { /* noop */ }
        try { old.srcObject = null; } catch (e) { /* noop */ }
        old.remove();
        captureVideo = fresh;
        const p = captureVideo.play && captureVideo.play();
        if (p && p.catch) p.catch(() => {});
    }

    // v2 es el motor WebGL2 (filtro guiado). Si el dispositivo no lo soporta,
    // se usa v1 (canvas 2D) como red de seguridad. La transmisión al PC tiene
    // su propio ciclo y no se detiene desde aquí.
    function stopCaptureBeautyEngines() {
        if (state.captureBeautyEngine === 'v2') {
            try { window.LensviaBeauty2 && LensviaBeauty2.stop(); } catch (e) { /* noop */ }
        } else if (state.captureBeautyEngine === 'v1') {
            try { LensviaBeauty.stop(); } catch (e) { /* noop */ }
        }
        state.captureBeautyEngine = null;
    }

    function configureCaptureBeautyEngines(cfg) {
        try { window.LensviaBeauty2 && LensviaBeauty2.configure(cfg); } catch (e) { /* noop */ }
        // v1 es un singleton compartido con la transmisión al PC: solo se
        // configura cuando es el motor de captura activo. Así el modo PC
        // conserva siempre sus propios ajustes.
        if (state.captureBeautyEngine === 'v1') {
            try { LensviaBeauty.configure(cfg); } catch (e) { /* noop */ }
        }
    }

    function stopCaptureBeautyPipeline() {
        stopCaptureBeautyEngines();
        state.captureBeautyOn = false;
        state.captureBeautyUnavailable = false;
    }

    // Cola secuencial: el detector MediaPipe tarda en cargar y no conviene
    // solapar un start con un stop (el motor de belleza es único).
    function queueCaptureBeautySync() {
        const serial = state.captureStartToken;
        state.captureBeautyBusy = true;
        updateCaptureBeautyUI();
        const run = () => {
            state.captureBeautyBusy = true;
            updateCaptureBeautyUI();
            return syncCaptureBeauty(serial)
                .catch((e) => { console.warn('Capture beauty error:', e); })
                .finally(() => {
                    state.captureBeautyBusy = false;
                    updateCaptureBeautyUI();
                });
        };
        state.captureBeautyChain = state.captureBeautyChain.then(run, run);
        return state.captureBeautyChain;
    }

    async function syncCaptureBeauty(serial) {
        if (serial !== state.captureStartToken || state.mode !== 'capture' || !state.captureRawStream) {
            stopCaptureBeautyPipeline();
            return;
        }
        if (!state.captureBeautyConfig.on) {
            stopCaptureBeautyPipeline();
            useRawCaptureStream();
            return;
        }
        await attachCaptureBeauty(serial);
    }

    async function attachCaptureBeauty(serial) {
        if (state.captureBeautyOn) {
            configureCaptureBeautyEngines(state.captureBeautyConfig);
            return;
        }
        const raw = state.captureRawStream;
        if (!raw) return;

        state.captureBeautyUnavailable = false;
        stopCaptureBeautyEngines();

        const cfg = state.captureBeautyConfig;
        const opts = {
            rawStream: raw,
            fps: 60,
            maxWidth: 1920,
            vendorBase: 'vendor/mediapipe/',
            smooth: cfg.smooth,
            glow: cfg.glow,
            sharp: cfg.sharp,
            faceMode: cfg.faceMode
        };
        let track = null;
        let engine = null;
        showCaptureToast(t('capture.beautyStarting'), '');
        if (window.LensviaBeauty2) {
            try {
                track = await LensviaBeauty2.start(opts);
                if (track) engine = 'v2';
            } catch (e) {
                console.warn('Capture beauty v2 failed:', e);
                track = null;
            }
        }
        // Red de seguridad: si WebGL2 no está disponible, motor anterior.
        if (!track && !state.captureBeautyUnavailable && window.LensviaBeauty) {
            try {
                track = await LensviaBeauty.start(opts);
                if (track) engine = 'v1';
            } catch (e) {
                console.warn('Capture beauty start failed:', e);
                track = null;
            }
        }
        state.captureBeautyEngine = engine;

        const stale = serial !== state.captureStartToken
            || state.mode !== 'capture'
            || state.captureRawStream !== raw;

        if (stale) {
            stopCaptureBeautyPipeline();
            return;
        }

        if (state.captureBeautyUnavailable || !track) {
            state.captureBeautyConfig.on = false;
            stopCaptureBeautyPipeline();
            useRawCaptureStream();
            updateCaptureBeautyUI();
            showCaptureToast(t('beauty.error'), 'error');
            return;
        }

        if (!state.captureBeautyConfig.on) {
            // El usuario apagó la belleza mientras cargaba el detector.
            stopCaptureBeautyPipeline();
            useRawCaptureStream();
            return;
        }

        state.captureBeautyOn = true;
        state.captureStream = new MediaStream([track, ...raw.getAudioTracks()]);
        attachCaptureVideoStream(state.captureStream);
        updateCaptureBeautyUI();
        if (state.mode === 'capture') showCaptureToast(t('capture.beautyOn'), 'success');
    }

    function toggleCaptureBeauty() {
        if (state.captureRecording) {
            showCaptureToast(t('capture.stopFirst'), '');
            return;
        }
        const cfg = state.captureBeautyConfig;
        cfg.on = !cfg.on;
        updateCaptureBeautyUI();
        if (!cfg.on) showCaptureToast(t('capture.beautyOff'), '');
        queueCaptureBeautySync();
    }

    function stopCaptureSession() {
        state.captureStartToken++;
        // Si había una grabación en curso o terminando de volcar, se guarda lo
        // grabado en vez de descartarlo: el video debe quedar en la galería
        // aunque el usuario salga de la cámara justo al parar.
        const session = state.captureSession;
        if (session) finalizeCaptureSession(session);
        if (state.captureRecorder && state.captureRecorder.state !== 'inactive') {
            try { state.captureRecorder.stop(); } catch (e) { /* noop */ }
        }
        state.captureRecorder = null;
        state.captureSession = null;
        state.captureRecording = false;
        state.captureRecordingLock = null;
        if (state.captureRecordTimer) {
            clearInterval(state.captureRecordTimer);
            state.captureRecordTimer = null;
        }
        if (state.captureDrawRAF) {
            cancelAnimationFrame(state.captureDrawRAF);
            state.captureDrawRAF = 0;
        }
        stopCaptureStream();
        if (captureVideo) captureVideo.style.filter = '';
        closeCapturePreview();
        releaseCapturePreviewURL();
        state.captureLastFile = null;
        state.captureLastKind = null;
        state.captureLastEntry = null;
        clearCaptureThumb();
        hideCaptureToast();
        destroyCaptureGL();
        updateCaptureUI();
    }

    async function startCaptureCamera() {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            showCaptureToast(t('capture.noCamera'), 'error');
            return;
        }

        const token = ++state.captureStartToken;
        stopCaptureStream();
        showCaptureToast(t('capture.starting'), '');

        const wantVideo = state.captureMode === 'video';
        const profiles = captureVideoProfiles(wantVideo);
        let stream = null;
        let fallback = null;
        let fallbackScore = -1;
        let lastError = null;
        const tries = [];
        state.captureCameraTries = tries;
        const noteTry = (profile, how, result, settings, error) => {
            const got = settings && settings.width
                ? `${settings.width}x${settings.height}@${Math.round(Number(settings.frameRate) || 0)}`
                : '';
            tries.push({
                want: `${profile.width}x${profile.height}@${profile.frameRate}`,
                how,
                result,
                got,
                error: error ? (error.name || String(error.message || error)) : ''
            });
        };
        const dismiss = (candidate) => {
            if (!candidate) return;
            try {
                candidate.getTracks().forEach((track) => track.stop());
            } catch (e) { /* noop */ }
        };

        // Se pide tamaño y fps juntos (exact primero, ideal después) y se lee
        // getSettings() de vuelta. Si el dispositivo devuelve otro perfil (por
        // ejemplo 1080p30 al pedir 1080p60), ese stream no se usa: se pasa al
        // siguiente candidato 1080p60 → 720p60 → 1080p30 → 720p30.
        outer:
        for (const profile of profiles) {
            const variants = [
                {
                    facingMode: state.captureFacing,
                    width: { exact: profile.width },
                    height: { exact: profile.height },
                    frameRate: { exact: profile.frameRate }
                },
                {
                    facingMode: state.captureFacing,
                    width: { ideal: profile.width },
                    height: { ideal: profile.height },
                    frameRate: { ideal: profile.frameRate, max: profile.frameRate }
                }
            ];
            for (let vi = 0; vi < variants.length; vi++) {
                const video = variants[vi];
                const how = vi === 0 ? 'exact' : 'ideal';
                if (token !== state.captureStartToken || state.mode !== 'capture') return;
                let candidate = null;
                try {
                    candidate = await openCaptureCamera(video);
                } catch (e) {
                    lastError = e;
                    noteTry(profile, how, 'error', null, e);
                    continue;
                }
                if (token !== state.captureStartToken || state.mode !== 'capture') {
                    dismiss(candidate);
                    return;
                }
                if (wantVideo !== (state.captureMode === 'video')) {
                    dismiss(candidate);
                    await startCaptureCamera();
                    return;
                }
                const vTrack = candidate.getVideoTracks()[0];
                const settings = vTrack && vTrack.getSettings ? vTrack.getSettings() : {};
                if (captureSettingsMatchProfile(settings, profile)) {
                    noteTry(profile, how, 'ok', settings, null);
                    stream = candidate;
                    break outer;
                }
                noteTry(profile, how, 'mismatch', settings, null);
                // Respaldo por si ningún perfil coincide exactamente: guardar
                // las restricciones del mejor flujo real y cerrarlo mientras se
                // prueban los demás (no dejar dos sesiones de cámara abiertas).
                const score = captureStreamScore(settings, wantVideo);
                if (score > fallbackScore) {
                    fallback = video;
                    fallbackScore = score;
                }
                dismiss(candidate);
            }
        }
        if (!stream && fallback && token === state.captureStartToken && state.mode === 'capture') {
            try {
                const candidate = await openCaptureCamera(fallback);
                if (token !== state.captureStartToken || state.mode !== 'capture') {
                    dismiss(candidate);
                    return;
                }
                stream = candidate;
            } catch (e) {
                lastError = e;
            }
        }

        if (!stream) {
            console.error('Capture camera error:', lastError);
            if (token === state.captureStartToken && state.mode === 'capture') {
                showCaptureToast(t('capture.noCamera'), 'error');
            }
            return;
        }
        if (token !== state.captureStartToken || state.mode !== 'capture') {
            dismiss(stream);
            return;
        }
        // Si el usuario cambió foto/vídeo mientras getUserMedia estaba en
        // curso, el perfil negociado corresponde al modo anterior: reabrir.
        if (wantVideo !== (state.captureMode === 'video')) {
            dismiss(stream);
            await startCaptureCamera();
            return;
        }

        state.captureRawStream = stream;
        useRawCaptureStream();

        initCaptureRenderer();
        startCaptureRenderLoop();
        updateCaptureUI();

        // Si la belleza de captura estaba activada, se aplica también aquí.
        if (state.captureBeautyConfig.on) {
            await queueCaptureBeautySync();
        }

        setTimeout(() => {
            if (state.mode === 'capture' && !state.captureRecording && !state.captureBeautyBusy) {
                hideCaptureToast();
            }
        }, 900);
    }

    async function switchCaptureCamera() {
        if (state.captureRecording) {
            showCaptureToast(t('capture.stopFirst'), '');
            return;
        }
        state.captureFacing = state.captureFacing === 'environment' ? 'user' : 'environment';
        await startCaptureCamera();
    }

    function onCaptureShutter() {
        if (state.captureMode === 'photo') {
            capturePhoto();
        } else if (state.captureRecording) {
            stopCaptureRecording();
        } else {
            startCaptureRecording();
        }
    }

    function captureStamp() {
        const d = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    }

    // Área visible del preview (object-fit: cover) para que la foto salga
    // exactamente como la está viendo el usuario.
    function captureCrop() {
        if (!captureVideo || !captureVideo.videoWidth || !captureVideo.videoHeight) return null;
        const vw = captureVideo.videoWidth;
        const vh = captureVideo.videoHeight;
        const rect = captureVideoContainer && captureVideoContainer.getBoundingClientRect
            ? captureVideoContainer.getBoundingClientRect()
            : { width: window.innerWidth, height: window.innerHeight };
        const cw = rect.width || window.innerWidth || 1;
        const ch = rect.height || window.innerHeight || 1;
        const containerAspect = cw / ch;
        const videoAspect = vw / vh;

        let sx = 0;
        let sy = 0;
        let sw = vw;
        let sh = vh;
        if (videoAspect > containerAspect) {
            sw = vh * containerAspect;
            sx = (vw - sw) / 2;
        } else {
            sh = vw / containerAspect;
            sy = (vh - sh) / 2;
        }

        const maxSide = state.capture2D ? 1280 : 1920;
        let outW;
        let outH;
        if (containerAspect >= 1) {
            outW = Math.min(maxSide, sw);
            outH = outW / containerAspect;
        } else {
            outH = Math.min(maxSide, sh);
            outW = outH * containerAspect;
        }
        outW = Math.max(2, Math.round(outW / 2) * 2);
        outH = Math.max(2, Math.round(outH / 2) * 2);

        return {
            sx, sy, sw, sh,
            outW, outH,
            // Rect en coordenadas de textura (origen abajo, UNPACK_FLIP_Y).
            rectX: sx / vw,
            rectY: 1 - (sy + sh) / vh,
            rectW: sw / vw,
            rectH: sh / vh
        };
    }

    function compileCaptureShader(gl, type, source) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
            const info = gl.getShaderInfoLog(shader);
            gl.deleteShader(shader);
            throw new Error('Shader: ' + info);
        }
        return shader;
    }

    function initCaptureRenderer() {
        destroyCaptureGL();
        state.capture2D = null;

        let gl = null;
        try {
            gl = captureCanvas.getContext('webgl', {
                alpha: false,
                antialias: false,
                preserveDrawingBuffer: true,
                powerPreference: 'high-performance'
            });
        } catch (e) {
            gl = null;
        }

        if (!gl) {
            try { state.capture2D = captureCanvas.getContext('2d', { alpha: false }); } catch (e) { state.capture2D = null; }
            return;
        }

        const vertexSource = [
            'attribute vec2 aPos;',
            'varying vec2 vUv;',
            'void main() {',
            '  vUv = (aPos + 1.0) * 0.5;',
            '  gl_Position = vec4(aPos, 0.0, 1.0);',
            '}'
        ].join('\n');

        const fragmentSource = [
            'precision highp float;',
            'varying vec2 vUv;',
            'uniform sampler2D uTex;',
            'uniform vec4 uRect;',
            'uniform float uMirror;',
            'uniform int uFilter;',
            'vec3 sepiaColor(vec3 c) {',
            '  return vec3(',
            '    dot(c, vec3(0.393, 0.769, 0.189)),',
            '    dot(c, vec3(0.349, 0.686, 0.168)),',
            '    dot(c, vec3(0.272, 0.534, 0.131))',
            '  );',
            '}',
            'vec3 saturateColor(vec3 c, float s) {',
            '  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));',
            '  return mix(vec3(l), c, s);',
            '}',
            'vec3 contrastColor(vec3 c, float v) {',
            '  return (c - 0.5) * v + 0.5;',
            '}',
            'vec3 hueRotate(vec3 c, float a) {',
            '  float cs = cos(a);',
            '  float sn = sin(a);',
            '  vec3 k = vec3(0.57735);',
            '  return c * cs + cross(k, c) * sn + k * dot(k, c) * (1.0 - cs);',
            '}',
            'void main() {',
            '  vec2 uv = vUv;',
            '  if (uMirror > 0.5) uv.x = 1.0 - uv.x;',
            '  uv = uRect.xy + uv * uRect.zw;',
            '  vec4 tex = texture2D(uTex, uv);',
            '  vec3 c = tex.rgb;',
            '  if (uFilter == 1) {',
            '    c = vec3(dot(c, vec3(0.2126, 0.7152, 0.0722)));',
            '  } else if (uFilter == 2) {',
            '    c = sepiaColor(c);',
            '  } else if (uFilter == 3) {',
            '    c = mix(c, sepiaColor(c), 0.5);',
            '    c = contrastColor(c, 1.2) * 0.9;',
            '  } else if (uFilter == 4) {',
            '    c = contrastColor(c, 1.8) * 1.1;',
            '  } else if (uFilter == 5) {',
            '    c = 1.0 - c;',
            '  } else if (uFilter == 6) {',
            '    c = mix(c, sepiaColor(c), 0.3);',
            '    c = saturateColor(c, 1.4) * 1.05;',
            '  } else if (uFilter == 7) {',
            '    c = saturateColor(c, 0.8);',
            '    c = hueRotate(c, 3.14159265) * 1.05;',
            '  } else if (uFilter == 8) {',
            '    c = saturateColor(c, 2.5);',
            '  }',
            '  gl_FragColor = vec4(clamp(c, 0.0, 1.0), tex.a);',
            '}'
        ].join('\n');

        try {
            const program = gl.createProgram();
            gl.attachShader(program, compileCaptureShader(gl, gl.VERTEX_SHADER, vertexSource));
            gl.attachShader(program, compileCaptureShader(gl, gl.FRAGMENT_SHADER, fragmentSource));
            gl.linkProgram(program);
            if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
                throw new Error('Link: ' + gl.getProgramInfoLog(program));
            }
            gl.useProgram(program);

            const buffer = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
                -1, -1,
                 1, -1,
                -1,  1,
                 1,  1
            ]), gl.STATIC_DRAW);
            const aPos = gl.getAttribLocation(program, 'aPos');
            gl.enableVertexAttribArray(aPos);
            gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

            const tex = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);

            state.captureGL = {
                gl,
                program,
                buffer,
                tex,
                uTex: gl.getUniformLocation(program, 'uTex'),
                uRect: gl.getUniformLocation(program, 'uRect'),
                uMirror: gl.getUniformLocation(program, 'uMirror'),
                uFilter: gl.getUniformLocation(program, 'uFilter')
            };
        } catch (e) {
            console.warn('Capture WebGL unavailable:', e);
            state.captureGL = null;
            try { state.capture2D = captureCanvas.getContext('2d', { alpha: false }); } catch (e2) { state.capture2D = null; }
        }
    }

    function destroyCaptureGL() {
        const g = state.captureGL;
        if (!g) return;
        try { g.gl.deleteProgram(g.program); } catch (e) { /* noop */ }
        try { g.gl.deleteTexture(g.tex); } catch (e) { /* noop */ }
        try { g.gl.deleteBuffer(g.buffer); } catch (e) { /* noop */ }
        state.captureGL = null;
    }

    function startCaptureRenderLoop() {
        if (state.captureDrawRAF) cancelAnimationFrame(state.captureDrawRAF);
        state.captureDrawRAF = 0;
        // #capture-canvas está oculto: la vista previa es #capture-video. El
        // lienzo solo se necesita al hacer una foto o al codificar un
        // fotograma (renderCaptureFrame se llama justo antes de cada uso).
        // Redibujarlo a 60 fps era un subida+draw a 1080p desperdiciado.
        renderCaptureFrame();
    }

    function applyCaptureCpuFilter(ctx, width, height, filterName) {
        if (!filterName || filterName === 'none') return;
        const image = ctx.getImageData(0, 0, width, height);
        const d = image.data;
        const clamp255 = (v) => Math.max(0, Math.min(255, v));
        for (let i = 0; i < d.length; i += 4) {
            let r = d[i] / 255;
            let g = d[i + 1] / 255;
            let b = d[i + 2] / 255;
            let nr = r;
            let ng = g;
            let nb = b;
            const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            switch (filterName) {
                case 'grayscale':
                    nr = ng = nb = luma;
                    break;
                case 'sepia':
                    nr = 0.393 * r + 0.769 * g + 0.189 * b;
                    ng = 0.349 * r + 0.686 * g + 0.168 * b;
                    nb = 0.272 * r + 0.534 * g + 0.131 * b;
                    break;
                case 'vintage':
                    nr = (0.393 * r + 0.769 * g + 0.189 * b) * 0.5 + r * 0.5;
                    ng = (0.349 * r + 0.686 * g + 0.168 * b) * 0.5 + g * 0.5;
                    nb = (0.272 * r + 0.534 * g + 0.131 * b) * 0.5 + b * 0.5;
                    nr = (nr - 0.5) * 1.2 + 0.5;
                    ng = (ng - 0.5) * 1.2 + 0.5;
                    nb = (nb - 0.5) * 1.2 + 0.5;
                    nr *= 0.9; ng *= 0.9; nb *= 0.9;
                    break;
                case 'contrast':
                    nr = ((r - 0.5) * 1.8 + 0.5) * 1.1;
                    ng = ((g - 0.5) * 1.8 + 0.5) * 1.1;
                    nb = ((b - 0.5) * 1.8 + 0.5) * 1.1;
                    break;
                case 'invert':
                    nr = 1 - r; ng = 1 - g; nb = 1 - b;
                    break;
                case 'warm':
                    nr = ((0.393 * r + 0.769 * g + 0.189 * b) * 0.3 + r * 0.7);
                    ng = ((0.349 * r + 0.686 * g + 0.168 * b) * 0.3 + g * 0.7);
                    nb = ((0.272 * r + 0.534 * g + 0.131 * b) * 0.3 + b * 0.7);
                    nr = luma + (nr - luma) * 1.4;
                    ng = luma + (ng - luma) * 1.4;
                    nb = luma + (nb - luma) * 1.4;
                    nr *= 1.05; ng *= 1.05; nb *= 1.05;
                    break;
                case 'cool':
                    nr = luma + (r - luma) * 0.8;
                    ng = luma + (g - luma) * 0.8;
                    nb = luma + (b - luma) * 0.8;
                    const r2 = -0.574 * nr + 1.43 * ng + 0.144 * nb;
                    const g2 = ng;
                    const b2 = 0.426 * nr + nb;
                    nr = r2 * 1.05; ng = g2 * 1.05; nb = b2 * 1.05;
                    break;
                case 'saturate':
                    nr = luma + (r - luma) * 2.5;
                    ng = luma + (g - luma) * 2.5;
                    nb = luma + (b - luma) * 2.5;
                    break;
                default:
                    break;
            }
            d[i] = clamp255(nr * 255);
            d[i + 1] = clamp255(ng * 255);
            d[i + 2] = clamp255(nb * 255);
        }
        ctx.putImageData(image, 0, 0);
    }

    function renderCaptureFrame() {
        if (!captureVideo || captureVideo.readyState < 2 || !captureVideo.videoWidth) return;
        const dims = captureCrop();
        if (!dims) return;

        const lock = state.captureRecordingLock;
        const outW = lock ? lock.width : dims.outW;
        const outH = lock ? lock.height : dims.outH;
        const rect = lock ? lock.rect : {
            x: dims.rectX,
            y: dims.rectY,
            w: dims.rectW,
            h: dims.rectH
        };

        if (captureCanvas.width !== outW || captureCanvas.height !== outH) {
            captureCanvas.width = outW;
            captureCanvas.height = outH;
        }

        if (state.captureGL) {
            const g = state.captureGL;
            const gl = g.gl;
            gl.viewport(0, 0, outW, outH);
            gl.useProgram(g.program);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, g.tex);
            try {
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, captureVideo);
            } catch (e) {
                return;
            }
            gl.uniform1i(g.uTex, 0);
            gl.uniform4f(g.uRect, rect.x, rect.y, rect.w, rect.h);
            gl.uniform1f(g.uMirror, state.captureFacing === 'user' ? 1 : 0);
            gl.uniform1i(g.uFilter, CAPTURE_FILTER_INDEX[state.captureFilter] || 0);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            return;
        }

        if (state.capture2D) {
            const ctx = state.capture2D;
            ctx.save();
            ctx.clearRect(0, 0, outW, outH);
            if (state.captureFacing === 'user') {
                ctx.translate(outW, 0);
                ctx.scale(-1, 1);
            }
            ctx.drawImage(captureVideo, dims.sx, dims.sy, dims.sw, dims.sh, 0, 0, outW, outH);
            ctx.restore();
            if (state.captureFilter !== 'none') {
                try { applyCaptureCpuFilter(ctx, outW, outH, state.captureFilter); } catch (e) { /* noop */ }
            }
        }
    }

    function flashCapture() {
        const flash = $('#capture-flash');
        if (!flash) return;
        flash.classList.remove('fire');
        // Fuerza un reflow para que la animación se reproduzca otra vez.
        void flash.offsetWidth;
        flash.classList.add('fire');
    }

    async function capturePhoto() {
        if (!state.captureStream || !captureVideo.videoWidth) {
            showCaptureToast(t('capture.photoError'), 'error');
            return;
        }
        try {
            renderCaptureFrame();
            flashCapture();
            const blob = await new Promise((resolve) => {
                if (!captureCanvas.toBlob) { resolve(null); return; }
                captureCanvas.toBlob(resolve, 'image/jpeg', 0.95);
            });
            if (!blob) throw new Error('No image blob');
            const file = new File([blob], `lensvia-${captureStamp()}.jpg`, { type: 'image/jpeg' });
            // Guardado directo en la app: sin vista previa a pantalla completa.
            galleryAdd(file, 'photo').then((entry) => {
                if (!entry) return;
                state.captureLastEntry = entry;
                state.captureLastKind = 'photo';
                updateCaptureThumb();
            });
            showCaptureToast(t('capture.photoDone'), 'success');
        } catch (e) {
            console.error('Photo capture error:', e);
            showCaptureToast(t('capture.photoError'), 'error');
        }
    }

    function pickRecorderMime() {
        if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return '';
        const options = [
            'video/mp4',
            'video/mp4;codecs=avc1',
            'video/mp4;codecs=avc1.42E01E',
            'video/mp4;codecs=h264',
            'video/webm;codecs=vp8',
            'video/webm;codecs=vp9',
            'video/webm'
        ];
        for (const type of options) {
            try {
                if (MediaRecorder.isTypeSupported(type)) return type;
            } catch (e) { /* noop */ }
        }
        return '';
    }

    // Se graba el stream que ya se está viendo (cámara cruda o salida del motor
    // de belleza). Así la grabación no depende de canvas.captureStream(), que
    // en algunos WKWebView devuelve un track sin fotogramas y dejaba el video
    // vacío. La belleza ya viene "quemada" en ese stream.
    function captureRecordStream() {
        const stream = state.captureStream;
        if (!stream) return null;
        const tracks = [];
        stream.getVideoTracks().forEach((t) => {
            if (t.readyState === 'live') tracks.push(t);
        });
        stream.getAudioTracks().forEach((t) => {
            if (t.readyState === 'live') tracks.push(t);
        });
        return tracks.length ? new MediaStream(tracks) : null;
    }

    function hasWebCodecsRecorder() {
        return typeof window.VideoEncoder === 'function'
            && !!(window.Mp4Muxer && window.Mp4Muxer.Muxer && window.Mp4Muxer.ArrayBufferTarget);
    }

    function hasMediaRecorder() {
        return typeof MediaRecorder !== 'undefined';
    }

    // En iPhone/iPad el MediaRecorder de WKWebView puede entregar blobs de 0
    // bytes. Ahí se prefiere WebCodecs; en el resto de plataformas se mantiene
    // MediaRecorder (que además conserva el audio del micrófono).
    function isAppleMobile() {
        const ua = navigator.userAgent || '';
        return /iPhone|iPad|iPod/i.test(ua)
            || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);
    }

    function shouldPreferWebCodecs() {
        if (!hasWebCodecsRecorder() || webCodecsDisabled) return false;
        return isAppleMobile() || !hasMediaRecorder();
    }

    function saveCaptureDiagnostics(info) {
        try {
            localStorage.setItem('lensvia-last-record', JSON.stringify(info));
        } catch (e) { /* noop */ }
    }

    // Resumen del motor de belleza para diagnosticar el rendimiento real en
    // el iPhone (fps del render y si la detección corre en el worker).
    function captureBeautyStats() {
        try {
            if (state.captureBeautyEngine === 'v2' && window.LensviaBeauty2) {
                const s = window.LensviaBeauty2.getStats();
                return {
                    fps: s.fps,
                    detector: s.detDelegate,
                    detMs: s.detMs,
                    detectInterval: s.detectInterval,
                    width: s.width || 0,
                    height: s.height || 0,
                    size: `${s.width || 0}x${s.height || 0}`
                };
            }
        } catch (e) { /* noop */ }
        return null;
    }

    // Ajustes reales de la cámara cruda para `lensvia-last-record`.
    function captureCameraDiagnostics() {
        const track = state.captureRawStream && state.captureRawStream.getVideoTracks
            ? state.captureRawStream.getVideoTracks()[0]
            : null;
        const s = track && track.getSettings ? track.getSettings() : {};
        let caps = {};
        try {
            caps = track && track.getCapabilities ? track.getCapabilities() : {};
        } catch (e) { caps = {}; }
        return {
            cameraWidth: Number(s.width) || 0,
            cameraHeight: Number(s.height) || 0,
            cameraFps: Math.round(Number(s.frameRate) || 0),
            cameraFacing: s.facingMode || state.captureFacing || '',
            cameraMaxFps: Math.round(Number(caps.frameRate && caps.frameRate.max) || 0),
            cameraMaxWidth: Number(caps.width && caps.width.max) || 0,
            cameraTries: (state.captureCameraTries || []).slice(0, 18)
        };
    }

    function releaseCaptureSessionState(session) {
        if (state.captureSession !== session) return;
        state.captureSession = null;
        state.captureRecorder = null;
        state.captureRecording = false;
        state.captureRecordingLock = null;
        stopCaptureRecordTimer();
        updateCaptureUI();
    }

    // Cierra la sesión con el motor que esté usando. Se llama al salir de la
    // cámara o al cambiar de pantalla, para no perder el clip en curso.
    function finalizeCaptureSession(session) {
        if (!session || session.finalized) return;
        if (session.engine === 'webcodecs') {
            finishWebCodecsSession(session);
            return;
        }
        if (session.engine === 'media' && session.recorder) {
            finalizeMediaSession(session);
            return;
        }
        // El motor todavía se está preparando: se detendrá al terminar.
        session.stopRequested = true;
    }

    // ─── Motor WebCodecs ────────────────────────────────────
    // WKWebView puede dejar MediaRecorder sin datos (blobs de 0 bytes). Aquí
    // los fotogramas del canvas ya procesado (con belleza) se codifican con
    // VideoEncoder y se empaquetan en un MP4 real con mp4-muxer.
    //
    // Límites conocidos de WebKit que se evitan aquí:
    //  - bug 258669 (resuelto en WebKit reciente): el encoder H.264 no emitía
    //    nada por encima de ~912.000 px. Se permite 1920x1080 y se sondea el
    //    encoder antes de grabar; si el dispositivo no puede, se baja a 720p.
    //  - iOS 26.2: los perfiles High/Main se quedan colgados sin emitir datos.
    //    Se usa Baseline (avc1.42e0 / avc1.4200), con nivel 4.2 para 1080p60.
    //  - Un encoder "soportado" puede quedarse mudo: antes de grabar se
    //    codifican 3 fotogramas de prueba y se exige salida real.
    const WEBCODECS_MAX_PIXELS = 1920 * 1080;
    const webCodecsProbeCache = new Map();
    let webCodecsDisabled = false;

    // fps real que se puede esperar de la fuente: si la cámara quedó en 60
    // (1080p60 o 720p60) se graba a 60; si hubo que caer a 1080p30, a 30.
    function captureRecordingFps() {
        const raw = state.captureRawStream && state.captureRawStream.getVideoTracks
            ? state.captureRawStream.getVideoTracks()[0]
            : null;
        const s = raw && raw.getSettings ? raw.getSettings() : {};
        const rawFps = Number(s.frameRate) || 0;
        if (rawFps >= 50) return 60;
        if (rawFps >= 24) return Math.max(24, Math.min(60, Math.round(rawFps)));
        return 60;
    }

    function webCodecsSizeCandidates() {
        const w = captureCanvas.width;
        const h = captureCanvas.height;
        if (!w || !h) return [];
        const sizes = [];
        const add = (width, height) => {
            width = Math.max(2, Math.round(width / 2) * 2);
            height = Math.max(2, Math.round(height / 2) * 2);
            if (!sizes.some((s) => s.width === width && s.height === height)) {
                sizes.push({ width, height });
            }
        };
        const pixels = w * h;
        if (pixels <= WEBCODECS_MAX_PIXELS) {
            add(w, h);
        } else {
            const scale = Math.sqrt(WEBCODECS_MAX_PIXELS / pixels);
            add(w * scale, h * scale);
        }
        // Respaldos reales si el encoder del dispositivo rechaza 1080p:
        // primero ~720p (lado largo 1280) y luego ~540p (lado largo 960).
        const fitLongSide = (longSide) => {
            const scale = Math.min(1, longSide / Math.max(w, h));
            add(w * scale, h * scale);
        };
        fitLongSide(1280);
        fitLongSide(960);
        return sizes;
    }

    function probeWebCodecsConfig(config, width, height, fps) {
        const key = `${config.codec}:${width}x${height}@${fps}`;
        if (webCodecsProbeCache.has(key)) return Promise.resolve(webCodecsProbeCache.get(key));
        return new Promise((resolve) => {
            let settled = false;
            let encoder = null;
            let timer = 0;
            const finish = (ok) => {
                if (settled) return;
                settled = true;
                if (timer) clearTimeout(timer);
                try {
                    if (encoder && encoder.state !== 'closed') encoder.close();
                } catch (e) { /* noop */ }
                webCodecsProbeCache.set(key, ok);
                resolve(ok);
            };
            timer = setTimeout(() => finish(false), 2400);
            try {
                encoder = new window.VideoEncoder({
                    output: (chunk) => {
                        if (chunk && chunk.byteLength) finish(true);
                    },
                    error: () => finish(false)
                });
                encoder.configure(config);
                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d');
                if (!ctx) { finish(false); return; }
                ctx.fillStyle = '#7a7a7a';
                ctx.fillRect(0, 0, width, height);
                const frameUs = Math.round(1000000 / fps);
                for (let i = 0; i < 3; i++) {
                    const frame = new window.VideoFrame(canvas, {
                        timestamp: i * frameUs,
                        duration: frameUs
                    });
                    encoder.encode(frame, { keyFrame: i === 0 });
                    frame.close();
                }
                // flush() resolviendo no basta: el encoder pudo quedarse mudo.
                encoder.flush().then(() => finish(false), () => finish(false));
            } catch (e) {
                finish(false);
            }
        });
    }

    async function pickWebCodecsConfig(width, height, fps) {
        // Baseline H.264: 4.2 para 1080p60, 4.0 y 3.1 como respaldo.
        // Se evitan High/Main porque en iOS 26.2 no emiten fotogramas.
        const codecs = ['avc1.42e02a', 'avc1.42e028', 'avc1.42e01f'];
        const pixelRate = width * height * Math.max(30, fps);
        const bitrate = Math.round(Math.min(12000000, Math.max(2000000, pixelRate * 0.07)));
        for (const codec of codecs) {
            const config = {
                codec,
                width,
                height,
                bitrate,
                framerate: fps,
                latencyMode: 'realtime',
                avc: { format: 'avc' }
            };
            let supported = false;
            try {
                const support = await window.VideoEncoder.isConfigSupported(config);
                supported = !!(support && support.supported);
            } catch (e) {
                supported = false;
            }
            if (!supported) continue;
            if (await probeWebCodecsConfig(config, width, height, fps)) return config;
        }
        return null;
    }

    // ─── Audio del clip (WebCodecs) ─────────────────────────
    // En iPhone el video se codifica con VideoEncoder + mp4-muxer. Para que el
    // clip tenga sonido hay que codificar también el micrófono (AAC) y añadir
    // la pista al mismo MP4: MediaRecorder no es fiable en WKWebView.
    const AUDIO_WORKLET_SRC = `
class LensviaPcmTap extends AudioWorkletProcessor {
    constructor() {
        super();
        this.buffer = new Float32Array(1024);
        this.filled = 0;
    }
    process(inputs) {
        const input = inputs[0];
        if (!input || !input.length || !input[0] || !input[0].length) return true;
        const frames = input[0].length;
        const channels = input.length;
        for (let i = 0; i < frames; i++) {
            let sample = 0;
            for (let c = 0; c < channels; c++) sample += input[c][i];
            if (channels > 1) sample /= channels;
            this.buffer[this.filled++] = sample;
            if (this.filled === this.buffer.length) {
                const out = this.buffer;
                this.port.postMessage(out, [out.buffer]);
                this.buffer = new Float32Array(1024);
                this.filled = 0;
            }
        }
        return true;
    }
}
registerProcessor('lensvia-pcm-tap', LensviaPcmTap);
`;
    const AAC_SAMPLE_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
    const AUDIO_CHUNK_FRAMES = 1024;

    function withTimeout(promise, ms) {
        return Promise.race([
            promise,
            new Promise((resolve, reject) => setTimeout(() => reject(new Error('timeout')), ms))
        ]);
    }

    function createCaptureAudioContext() {
        try {
            const AC = window.AudioContext || window.webkitAudioContext;
            if (!AC) return null;
            let ctx = null;
            // 48 kHz es la frecuencia nativa del AAC del iPhone; así el audio
            // del micrófono y el encoder comparten muestreo.
            try {
                ctx = new AC({ sampleRate: 48000, latencyHint: 'interactive' });
            } catch (e) {
                ctx = null;
            }
            if (!ctx) ctx = new AC();
            // Safari exige reanudar el contexto dentro del gesto del usuario
            // (el toque de grabar); si no, el gráfico no produce muestras.
            try { ctx.resume(); } catch (e) { /* noop */ }
            return ctx;
        } catch (e) {
            return null;
        }
    }

    function closeCaptureAudioContext(ctx) {
        if (!ctx) return;
        try { if (ctx.state !== 'closed') ctx.close(); } catch (e) { /* noop */ }
    }

    async function ensureCaptureAudioTrack() {
        const raw = state.captureRawStream || state.captureStream;
        if (!raw || !raw.getAudioTracks) return null;
        let track = raw.getAudioTracks().find((t) => t.readyState === 'live');
        if (track) {
            try { track.enabled = true; } catch (e) { /* noop */ }
            return track;
        }
        // Si al abrir la cámara el micrófono no entró (o iOS detuvo la pista),
        // se pide solo el micrófono para que el clip no se quede mudo.
        raw.getAudioTracks().forEach((t) => {
            try { raw.removeTrack(t); } catch (e) { /* noop */ }
            try { t.stop(); } catch (e) { /* noop */ }
        });
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return null;
        try {
            const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
            track = mic.getAudioTracks()[0];
            if (!track) return null;
            try { raw.addTrack(track); } catch (e) { /* noop */ }
            return track;
        } catch (e) {
            return null;
        }
    }

    function audioDataToMono(data) {
        const frames = data && data.numberOfFrames ? data.numberOfFrames : 0;
        const channels = data && data.numberOfChannels ? data.numberOfChannels : 1;
        if (!frames) return null;
        const out = new Float32Array(frames);
        if (data.format === 'f32-planar') {
            try {
                data.copyTo(out, { planeIndex: 0, format: 'f32-planar' });
                return out;
            } catch (e) { /* mezcla manual */ }
            try {
                const plane = new Float32Array(frames);
                for (let c = 0; c < channels; c++) {
                    data.copyTo(plane, { planeIndex: c, format: 'f32-planar' });
                    for (let i = 0; i < frames; i++) out[i] += plane[i] / channels;
                }
                return out;
            } catch (e) { /* sigue abajo */ }
        }
        try {
            const tmp = new Float32Array(frames * channels);
            data.copyTo(tmp);
            for (let i = 0; i < frames; i++) out[i] = tmp[i * channels];
            return out;
        } catch (e) {
            return null;
        }
    }

    function pcmPeak(pcm) {
        if (!pcm || !pcm.length) return 0;
        let peak = 0;
        for (let i = 0; i < pcm.length; i++) {
            const value = pcm[i] < 0 ? -pcm[i] : pcm[i];
            if (value > peak) peak = value;
        }
        return peak;
    }

    function audioConfigSupported(config) {
        if (typeof window.AudioEncoder !== 'function') return Promise.resolve(false);
        if (typeof window.AudioEncoder.isConfigSupported !== 'function') return Promise.resolve(false);
        return window.AudioEncoder.isConfigSupported(config).then(
            (support) => !!(support && support.supported),
            () => false
        );
    }

    async function prepareCaptureAudio(session) {
        const fail = (reason) => {
            if (session) session.audioError = reason;
            return null;
        };
        const track = await ensureCaptureAudioTrack();
        if (!track) return fail('track');
        if (typeof window.AudioEncoder !== 'function') return fail('encoder');

        // Vía preferente: MediaStreamTrackProcessor entrega AudioData ya
        // listo para AAC, sin AudioContext ni worklets. En WKWebView es la
        // ruta más fiable (iOS 18+).
        if (typeof window.MediaStreamTrackProcessor === 'function') {
            let reader = null;
            let processor = null;
            try {
                processor = new window.MediaStreamTrackProcessor({ track: track });
                reader = processor.readable.getReader();
                const first = await withTimeout(reader.read(), 900);
                const data = first && first.value;
                if (data) {
                    const sampleRate = Math.round(data.sampleRate) || 0;
                    const pcm = audioDataToMono(data);
                    try { data.close(); } catch (e) { /* noop */ }
                    if (sampleRate && AAC_SAMPLE_RATES.indexOf(sampleRate) !== -1 && pcm && pcm.length) {
                        const config = {
                            codec: 'mp4a.40.2',
                            sampleRate: sampleRate,
                            numberOfChannels: 1,
                            bitrate: 128000
                        };
                        if (await audioConfigSupported(config) && await probeCaptureAudioEncoder(config, pcm)) {
                            closeCaptureAudioContext(session.audioContext);
                            session.audioContext = null;
                            session.audioError = '';
                            return {
                                mode: 'track',
                                track: track,
                                sampleRate: sampleRate,
                                config: config,
                                reader: reader,
                                processor: processor,
                                firstPcm: pcm,
                                onPcm: null
                            };
                        }
                        if (!session.audioError) session.audioError = 'aac-empty';
                    } else if (!session.audioError) {
                        session.audioError = 'rate:' + sampleRate;
                    }
                } else if (!session.audioError) {
                    session.audioError = 'stream-empty';
                }
            } catch (e) {
                if (!session.audioError) session.audioError = 'stream:' + ((e && e.message) || e);
            }
            try { if (reader) reader.cancel(); } catch (e) { /* noop */ }
            processor = null;
        }

        return prepareCaptureAudioGraph(session, track);
    }

    async function prepareCaptureAudioGraph(session, track) {
        const fail = (reason) => {
            if (session) session.audioError = reason;
            return null;
        };
        const ctx = session.audioContext;
        if (!ctx) return fail('context');
        const sampleRate = Math.round(ctx.sampleRate) || 48000;
        if (AAC_SAMPLE_RATES.indexOf(sampleRate) === -1) return fail('rate:' + sampleRate);
        const config = {
            codec: 'mp4a.40.2',
            sampleRate: sampleRate,
            numberOfChannels: 1,
            bitrate: 128000
        };
        if (!await audioConfigSupported(config)) return fail('unsupported');

        let source = null;
        let node = null;
        let mute = null;
        try {
            source = ctx.createMediaStreamSource(new MediaStream([track]));
            // El nodo tiene que llegar a destination para que el navegador lo
            // procese; con gain 0 el micrófono no se realimenta al altavoz.
            mute = ctx.createGain();
            mute.gain.value = 0;
            mute.connect(ctx.destination);
        } catch (e) {
            return fail('graph:' + ((e && e.message) || e));
        }

        const audio = {
            ctx: ctx,
            track: track,
            sampleRate: sampleRate,
            config: config,
            source: source,
            node: null,
            mute: mute,
            onPcm: null,
            firstPcm: null
        };

        // Preferencia: AudioWorklet. Si el sistema no deja cargarlo (algunos
        // WKWebView), se usa ScriptProcessor, que existe en todas partes.
        const workletReady = !!(ctx.audioWorklet && typeof window.AudioWorkletNode === 'function');
        if (workletReady) {
            const moduleUrl = URL.createObjectURL(new Blob([AUDIO_WORKLET_SRC], { type: 'application/javascript' }));
            try {
                await withTimeout(ctx.audioWorklet.addModule(moduleUrl), 1200);
                node = new window.AudioWorkletNode(ctx, 'lensvia-pcm-tap', {
                    numberOfInputs: 1,
                    numberOfOutputs: 1,
                    channelCount: 1,
                    channelCountMode: 'explicit'
                });
                node.port.onmessage = (event) => {
                    if (audio.onPcm) audio.onPcm(event.data);
                };
                source.connect(node);
                node.connect(mute);
            } catch (e) {
                node = null;
            } finally {
                try { URL.revokeObjectURL(moduleUrl); } catch (e) { /* noop */ }
            }
        }
        if (!node) {
            try {
                node = ctx.createScriptProcessor(2048, 1, 1);
                if (!node) throw new Error('missing');
                node.onaudioprocess = (event) => {
                    const channel = event.inputBuffer.getChannelData(0);
                    if (!channel || !channel.length) return;
                    if (!audio.onPcm) return;
                    const copy = new Float32Array(channel.length);
                    copy.set(channel);
                    audio.onPcm(copy);
                };
                source.connect(node);
                node.connect(mute);
            } catch (e) {
                try { if (node) node.disconnect(); } catch (e2) { /* noop */ }
                try { source.disconnect(); } catch (e2) { /* noop */ }
                try { mute.disconnect(); } catch (e2) { /* noop */ }
                return fail('tap:' + ((e && e.message) || e));
            }
        }
        audio.node = node;

        if (ctx.state !== 'running') {
            // En iOS el estado también puede ser "interrupted"; sin reanudar,
            // el gráfico no produce muestras y el clip saldría sin audio.
            try { await withTimeout(ctx.resume(), 500); } catch (e) { /* noop */ }
        }
        const waitForPcm = (ms) => new Promise((resolve) => {
            let settled = false;
            const done = (value) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                audio.onPcm = null;
                resolve(value);
            };
            const timer = setTimeout(() => done(null), ms);
            audio.onPcm = (pcm) => {
                if (pcm && pcm.length) done(pcm);
            };
        });
        // Espera la primera muestra real: si el contexto quedó suspendido no
        // habrá audio y el MP4 se graba solo con video.
        let firstPcm = await waitForPcm(900);
        if (!firstPcm) {
            try { await withTimeout(ctx.resume(), 400); } catch (e) { /* noop */ }
            firstPcm = await waitForPcm(700);
        }
        if (!firstPcm) {
            try { node.disconnect(); } catch (e) { /* noop */ }
            try { source.disconnect(); } catch (e) { /* noop */ }
            try { mute.disconnect(); } catch (e) { /* noop */ }
            return fail('silent');
        }
        // Valida que el encoder AAC de verdad emite datos en este dispositivo.
        if (!await probeCaptureAudioEncoder(config, firstPcm)) {
            try { node.disconnect(); } catch (e) { /* noop */ }
            try { source.disconnect(); } catch (e) { /* noop */ }
            try { mute.disconnect(); } catch (e) { /* noop */ }
            return fail('aac-empty');
        }
        audio.firstPcm = firstPcm;
        session.audioError = '';
        return audio;
    }

    function probeCaptureAudioEncoder(config, pcm) {
        return new Promise((resolve) => {
            let settled = false;
            let encoder = null;
            let timer = 0;
            const finish = (ok) => {
                if (settled) return;
                settled = true;
                if (timer) clearTimeout(timer);
                try { if (encoder && encoder.state !== 'closed') encoder.close(); } catch (e) { /* noop */ }
                resolve(ok);
            };
            timer = setTimeout(() => finish(false), 900);
            try {
                encoder = new window.AudioEncoder({
                    output: (chunk) => { if (chunk && chunk.byteLength) finish(true); },
                    error: () => finish(false)
                });
                encoder.configure(config);
                const data = new window.AudioData({
                    format: 'f32-planar',
                    sampleRate: config.sampleRate,
                    numberOfFrames: pcm.length,
                    numberOfChannels: 1,
                    timestamp: 0,
                    data: pcm
                });
                encoder.encode(data);
                try { data.close(); } catch (e) { /* noop */ }
                encoder.flush().then(
                    () => finish(false),
                    () => finish(false)
                );
            } catch (e) {
                finish(false);
            }
        });
    }

    function startCaptureAudioSession(session, audio, encoder) {
        if (!audio || !encoder) return false;
        session.audioSession = audio;
        session.audioEncoder = encoder;
        session.audioQueue = [];
        session.audioQueuedFrames = 0;
        session.audioFramesSent = 0;
        session.audioTimestampUs = null;
        session.audioSampleRate = audio.sampleRate;
        session.audioMuxTimestampUs = 0;
        session.audioPeak = 0;
        // La primera muestra se capturó justo antes de arrancar el video:
        // se usa como origen de tiempos para que audio e imagen coincidan.
        if (audio.firstPcm && audio.firstPcm.length) {
            session.audioTimestampUs = 0;
            session.audioPeak = pcmPeak(audio.firstPcm);
            session.audioQueue.push(audio.firstPcm);
            session.audioQueuedFrames = audio.firstPcm.length;
            while (session.audioQueuedFrames >= AUDIO_CHUNK_FRAMES) {
                encodeCaptureAudioChunk(session, AUDIO_CHUNK_FRAMES);
            }
        }
        audio.onPcm = (pcm) => {
            if (!pcm || !pcm.length || session.finalized) return;
            if (session.audioTimestampUs === null) {
                session.audioTimestampUs = Math.max(0, Math.round((performance.now() - session.startedAt) * 1000));
            }
            session.audioQueue.push(pcm);
            session.audioQueuedFrames += pcm.length;
            while (session.audioQueuedFrames >= AUDIO_CHUNK_FRAMES) {
                encodeCaptureAudioChunk(session, AUDIO_CHUNK_FRAMES);
            }
        };
        if (audio.mode === 'track') pumpCaptureAudioTrack(session, audio);
        return true;
    }

    // AAC-LC usa tramas de 1024 muestras. Safari no rellena `duration` en los
    // EncodedAudioChunk (el sample buffer de CoreMedia llega sin duración), y
    // mp4-muxer lanza un error si la duración no es un número: sin este
    // cálculo el MP4 se quedaba con la pista de audio vacía y sin sonido.
    // WebKit puede devolver las tramas AAC con cabecera ADTS (7 o 9 bytes) en
    // lugar de la trama cruda que espera un MP4. Si no se quita, el muxer
    // escribe datos inválidos y el video se reproduce mudo.
    function stripAdtsFraming(data) {
        if (data && data.length >= 7 && data[0] === 0xFF && (data[1] & 0xF6) === 0xF0) {
            const headerLen = (data[1] & 0x01) ? 7 : 9;
            const frameLen = ((data[3] & 0x03) << 11) | (data[4] << 3) | (data[5] >> 5);
            if (frameLen === data.length && data.length > headerLen) {
                return data.subarray(headerLen);
            }
        }
        return data;
    }

    function muxCaptureAudioChunk(session, chunk) {
        if (!chunk || !chunk.byteLength) return;
        try {
            const sampleRate = session.audioSampleRate || 48000;
            const frameDurationUs = 1024 * 1000000 / sampleRate;
            let data = new Uint8Array(chunk.byteLength);
            chunk.copyTo(data);
            data = stripAdtsFraming(data);
            const type = chunk.type === 'delta' ? 'delta' : 'key';
            const timestamp = session.audioMuxTimestampUs || 0;
            session.muxer.addAudioChunkRaw(data, type, timestamp, frameDurationUs);
            session.audioMuxTimestampUs = timestamp + frameDurationUs;
            session.audioEncoded++;
            if (!session.audioError) session.audioError = '';
        } catch (e) {
            session.audioError = 'mux:' + ((e && e.message) || e);
            session.error = String((e && e.message) || e);
        }
    }

    async function pumpCaptureAudioTrack(session, audio) {
        const reader = audio.reader;
        if (!reader) return;
        while (!session.finalized) {
            let result = null;
            try {
                result = await reader.read();
            } catch (e) {
                break;
            }
            if (!result || result.done) break;
            const data = result.value;
            if (!data) continue;
            const pcm = audioDataToMono(data);
            try { data.close(); } catch (e) { /* noop */ }
            if (pcm && pcm.length && audio.onPcm && !session.finalized) audio.onPcm(pcm);
        }
    }

    function encodeCaptureAudioChunk(session, frames) {
        const encoder = session.audioEncoder;
        if (!encoder || encoder.state !== 'configured') return;
        if (!frames || frames > session.audioQueuedFrames) return;
        const data = new Float32Array(frames);
        let filled = 0;
        while (filled < frames && session.audioQueue.length) {
            const chunk = session.audioQueue[0];
            const take = Math.min(chunk.length, frames - filled);
            data.set(take === chunk.length ? chunk : chunk.subarray(0, take), filled);
            filled += take;
            if (take === chunk.length) session.audioQueue.shift();
            else session.audioQueue[0] = chunk.subarray(take);
        }
        session.audioQueuedFrames -= frames;
        const peak = pcmPeak(data);
        if (peak > (session.audioPeak || 0)) session.audioPeak = peak;
        try {
            const ts = Math.round(session.audioTimestampUs || 0)
                + Math.round(session.audioFramesSent / session.audioSampleRate * 1000000);
            const audioData = new window.AudioData({
                format: 'f32-planar',
                sampleRate: session.audioSampleRate,
                numberOfFrames: frames,
                numberOfChannels: 1,
                timestamp: ts,
                data: data
            });
            encoder.encode(audioData);
            try { audioData.close(); } catch (e) { /* noop */ }
            session.audioFramesSent += frames;
        } catch (e) {
            session.error = String((e && e.message) || e);
        }
    }

    function detachCaptureAudio(audio) {
        if (!audio) return;
        audio.onPcm = null;
        if (audio.reader) {
            try { audio.reader.cancel(); } catch (e) { /* noop */ }
            audio.reader = null;
        }
        audio.processor = null;
        try {
            if (audio.node) {
                if (audio.node.port) audio.node.port.onmessage = null;
                audio.node.onaudioprocess = null;
                audio.node.disconnect();
            }
        } catch (e) { /* noop */ }
        try { if (audio.source) audio.source.disconnect(); } catch (e) { /* noop */ }
        try { if (audio.mute) audio.mute.disconnect(); } catch (e) { /* noop */ }
    }

    function disposeCaptureAudio(session) {
        if (!session) return;
        const audio = session.audioSession;
        session.audioSession = null;
        if (audio) {
            detachCaptureAudio(audio);
            closeCaptureAudioContext(audio.ctx);
        }
        if (session.audioEncoder) {
            try { session.audioEncoder.close(); } catch (e) { /* noop */ }
            session.audioEncoder = null;
        }
        if (session.audioContext && (!audio || session.audioContext !== audio.ctx)) {
            closeCaptureAudioContext(session.audioContext);
        }
        session.audioContext = null;
        session.audioQueue = [];
        session.audioQueuedFrames = 0;
    }

    async function flushCaptureAudioSession(session) {
        const audio = session.audioSession;
        session.audioSession = null;
        if (audio) {
            detachCaptureAudio(audio);
            closeCaptureAudioContext(audio.ctx);
        }
        if (session.audioEncoder) {
            try {
                if (session.audioQueuedFrames > 0) {
                    encodeCaptureAudioChunk(session, session.audioQueuedFrames);
                }
            } catch (e) { /* noop */ }
            try {
                await Promise.race([
                    session.audioEncoder.flush().catch(() => {}),
                    new Promise((resolve) => setTimeout(resolve, 1500))
                ]);
                session.audioEncoder.close();
            } catch (e) { /* noop */ }
            session.audioEncoder = null;
        }
        session.audioContext = null;
        session.audioQueue = [];
        session.audioQueuedFrames = 0;
    }

    async function startWebCodecsSession(session) {
        if (!hasWebCodecsRecorder() || webCodecsDisabled) return false;
        const fps = captureRecordingFps();
        session.fps = fps;
        const sizes = webCodecsSizeCandidates();
        for (const size of sizes) {
            const config = await pickWebCodecsConfig(size.width, size.height, fps);
            if (!config) continue;
            if (session.finalized) return false;
            const width = size.width;
            const height = size.height;

            // Micrófono en el mismo MP4. Si el encoder AAC no está disponible
            // en este dispositivo, el clip se graba solo con video.
            const audio = await prepareCaptureAudio(session);
            if (session.finalized) {
                detachCaptureAudio(audio);
                closeCaptureAudioContext(session.audioContext);
                session.audioContext = null;
                return false;
            }

            // El encoder de audio se configura antes de crear el muxer: si
            // falla, el MP4 se declara sin pista de audio (una pista vacía
            // dejaría el archivo sin sonido y con metadatos rotos).
            let audioEncoder = null;
            if (audio) {
                try {
                    audioEncoder = new window.AudioEncoder({
                        output: (chunk) => {
                            if (!session.muxer) return;
                            muxCaptureAudioChunk(session, chunk);
                        },
                        error: (e) => {
                            session.audioError = 'encoder:' + ((e && e.message) || e);
                            session.error = String((e && e.message) || e);
                        }
                    });
                    audioEncoder.configure(audio.config);
                } catch (e) {
                    session.audioError = 'encoder:' + ((e && e.message) || e);
                    try { if (audioEncoder && audioEncoder.state !== 'closed') audioEncoder.close(); } catch (e2) { /* noop */ }
                    audioEncoder = null;
                    detachCaptureAudio(audio);
                    disposeCaptureAudio(session);
                }
            }

            let muxer = null;
            let encoder = null;
            try {
                const muxerOptions = {
                    target: new window.Mp4Muxer.ArrayBufferTarget(),
                    video: { codec: 'avc', width: width, height: height, frameRate: fps },
                    fastStart: 'in-memory',
                    firstTimestampBehavior: 'cross-track-offset'
                };
                if (audio && audioEncoder) {
                    muxerOptions.audio = {
                        codec: 'aac',
                        numberOfChannels: audio.config.numberOfChannels,
                        sampleRate: audio.sampleRate
                    };
                }
                muxer = new window.Mp4Muxer.Muxer(muxerOptions);
                encoder = new window.VideoEncoder({
                    output: (chunk, meta) => {
                        try {
                            muxer.addVideoChunk(chunk, meta);
                            session.encodedChunks++;
                        } catch (e) {
                            session.error = String((e && e.message) || e);
                        }
                    },
                    error: (e) => { session.error = String((e && e.message) || e); }
                });
                encoder.configure(config);
            } catch (e) {
                console.warn('WebCodecs recorder unavailable:', e);
                try { if (encoder) encoder.close(); } catch (e2) { /* noop */ }
                try { if (audioEncoder) audioEncoder.close(); } catch (e2) { /* noop */ }
                detachCaptureAudio(audio);
                disposeCaptureAudio(session);
                return false;
            }

            // El canvas de grabación pasa a este tamaño (el encuadre es el
            // mismo; solo se reduce la resolución para que iOS pueda codificar).
            const lock = state.captureRecordingLock;
            state.captureRecordingLock = {
                width: width,
                height: height,
                rect: lock ? lock.rect : {
                    x: 0, y: 0, w: 1, h: 1
                }
            };
            renderCaptureFrame();

            session.engine = 'webcodecs';
            session.encoder = encoder;
            session.muxer = muxer;
            session.mime = 'video/mp4';
            session.codec = config.codec;
            session.recordWidth = width;
            session.recordHeight = height;
            session.startedAt = performance.now();
            if (audio && audioEncoder) startCaptureAudioSession(session, audio, audioEncoder);
            session.lastFrameTs = 0;
            session.frameCount = 0;
            session.frameTimer = setInterval(() => encodeCaptureFrame(session), 1000 / fps);
            encodeCaptureFrame(session);
            return true;
        }
        // Ningún tamaño funcionó en este dispositivo: se usa MediaRecorder.
        webCodecsDisabled = true;
        return false;
    }

    function encodeCaptureFrame(session) {
        if (!session || session.engine !== 'webcodecs' || session.finalized) return;
        const encoder = session.encoder;
        if (!encoder || encoder.state !== 'configured') return;
        if (encoder.encodeQueueSize > 6) return;
        if (!captureCanvas.width || !captureCanvas.height) return;
        try {
            renderCaptureFrame();
            const now = performance.now();
            const fps = session.fps || 60;
            let ts = Math.round((now - session.startedAt) * 1000);
            if (ts <= session.lastFrameTs) ts = session.lastFrameTs + 1000;
            const frame = new window.VideoFrame(captureCanvas, {
                timestamp: ts,
                duration: Math.round(1000000 / fps)
            });
            const keyFrame = session.frameCount === 0 || session.frameCount % fps === 0;
            encoder.encode(frame, { keyFrame: keyFrame });
            frame.close();
            session.lastFrameTs = ts;
            session.frameCount++;
        } catch (e) {
            session.error = String((e && e.message) || e);
        }
    }

    async function finishWebCodecsSession(session) {
        if (!session || session.finalized) return;
        if (session.frameTimer) {
            clearInterval(session.frameTimer);
            session.frameTimer = null;
        }
        // Un clip muy corto puede terminar antes del primer intervalo.
        if (session.frameCount === 0) encodeCaptureFrame(session);
        session.finalized = true;
        releaseCaptureSessionState(session);
        const beautyStats = captureBeautyStats();
        let blob = null;
        try {
            await flushCaptureAudioSession(session);
            if (session.encoder && session.encoder.state !== 'closed') {
                // En iOS flush() puede no resolver nunca si el encoder se
                // quedó mudo: no se espera indefinidamente.
                await Promise.race([
                    session.encoder.flush().catch(() => {}),
                    new Promise((resolve) => setTimeout(resolve, 2500))
                ]);
                try { session.encoder.close(); } catch (e) { /* noop */ }
            }
            if (session.muxer && session.encodedChunks > 0) {
                session.muxer.finalize();
                const buffer = session.muxer.target.buffer;
                if (buffer && buffer.byteLength) blob = new Blob([buffer], { type: 'video/mp4' });
            }
        } catch (e) {
            session.error = String((e && e.message) || e);
        }
        session.encoder = null;
        session.muxer = null;
        const audioOk = session.audioEncoded > 0 && (session.audioPeak || 0) > 0.0005;
        saveCaptureDiagnostics({
            engine: 'webcodecs',
            codec: session.codec || '',
            size: `${session.recordWidth || 0}x${session.recordHeight || 0}`,
            fps: session.fps || 0,
            frames: session.frameCount,
            encoded: session.encodedChunks,
            audio: session.audioEncoded || 0,
            audioError: session.audioError || '',
            audioApi: typeof window.AudioEncoder === 'function' ? 'webcodecs' : 'none',
            peak: Number(session.audioPeak) || 0,
            bytes: blob ? blob.size : 0,
            error: session.error || '',
            ...(session.camera || {}),
            beauty: beautyStats,
            at: Date.now()
        });
        if (!blob || !blob.size) {
            if (state.mode === 'capture') showCaptureToast(t('capture.videoError'), 'error');
            return;
        }
        const file = new File([blob], `lensvia-${captureStamp()}.mp4`, { type: 'video/mp4' });
        galleryAdd(file, 'video', session.poster, {
            audio: session.audioEncoded || 0,
            audioError: session.audioError || '',
            peak: Number(session.audioPeak) || 0
        }).then((entry) => {
            if (!entry) return;
            state.captureLastEntry = entry;
            state.captureLastKind = 'video';
            updateCaptureThumb();
        });
        if (state.mode === 'capture') {
            if (audioOk) showCaptureToast(t('capture.videoDone'), 'success');
            else showCaptureToast(t('capture.noAudio'), 'error');
        }
    }

    // ─── Motor MediaRecorder (respaldo) ─────────────────────
    function startMediaRecorderSession(session) {
        if (!hasMediaRecorder()) return false;
        const stream = captureRecordStream();
        if (!stream) return false;

        const mime = pickRecorderMime();
        const recorderOptions = mime ? { mimeType: mime } : {};
        const settings = stream.getVideoTracks()[0] && stream.getVideoTracks()[0].getSettings
            ? stream.getVideoTracks()[0].getSettings()
            : {};
        const vw = Number(settings.width) || captureVideo.videoWidth || 1920;
        const vh = Number(settings.height) || captureVideo.videoHeight || 1080;
        recorderOptions.videoBitsPerSecond = Math.min(16000000, Math.max(4000000, Math.round(vw * vh * 4)));

        let recorder = null;
        try {
            recorder = new MediaRecorder(stream, recorderOptions);
        } catch (e) {
            console.warn('Recorder with options failed, retrying defaults:', e);
            try {
                recorder = new MediaRecorder(stream);
            } catch (e2) {
                // Último recurso en WKWebView: grabar solo el video del stream.
                console.warn('Recorder with audio failed, trying video only:', e2);
                const videoOnly = new MediaStream(stream.getVideoTracks());
                try {
                    recorder = new MediaRecorder(videoOnly, recorderOptions);
                } catch (e3) {
                    try {
                        recorder = new MediaRecorder(videoOnly);
                    } catch (e4) {
                        console.error('Recorder unavailable:', e4);
                        return false;
                    }
                }
            }
        }

        session.engine = 'media';
        session.recorder = recorder;
        session.mime = mime;
        recorder.ondataavailable = (event) => {
            if (session.finalized) return;
            if (event.data && event.data.size) session.chunks.push(event.data);
        };
        recorder.onerror = () => {
            session.error = 'recorder error';
            finalizeMediaSession(session);
        };
        recorder.onstop = () => {
            // WebKit a veces entrega el último `dataavailable` después de
            // `onstop`; se espera un poco antes de construir el archivo.
            setTimeout(() => finalizeMediaSession(session), 500);
        };
        try {
            // Timeslice de 1 s: bloques periódicos por si `onstop` no llega.
            recorder.start(1000);
        } catch (e) {
            try {
                recorder.start();
            } catch (e2) {
                return false;
            }
        }
        return true;
    }

    function finalizeMediaSession(session) {
        if (!session || session.finalized) return;
        session.finalized = true;
        if (session.timer) {
            clearTimeout(session.timer);
            session.timer = null;
        }
        const recorder = session.recorder;
        // Recoge el último bloque si el recorder sigue activo.
        try {
            if (recorder && recorder.state !== 'inactive') recorder.stop();
        } catch (e) { /* noop */ }
        disposeCaptureAudio(session);
        releaseCaptureSessionState(session);

        const chunks = session.chunks.slice();
        session.chunks = [];
        saveCaptureDiagnostics({
            engine: 'mediarecorder',
            mime: (recorder && recorder.mimeType) || session.mime || '',
            chunks: chunks.length,
            bytes: chunks.reduce((n, c) => n + (c.size || 0), 0),
            error: session.error || '',
            ...(session.camera || {}),
            beauty: captureBeautyStats(),
            at: Date.now()
        });

        if (!chunks.length) {
            if (state.mode === 'capture') showCaptureToast(t('capture.videoError'), 'error');
            return;
        }

        const rawType = (recorder && recorder.mimeType) || session.mime || 'video/mp4';
        const type = rawType.split(';')[0] || 'video/mp4';
        const blob = new Blob(chunks, { type });
        if (!blob.size) {
            if (state.mode === 'capture') showCaptureToast(t('capture.videoError'), 'error');
            return;
        }
        const ext = /mp4/i.test(type) ? 'mp4' : 'webm';
        const file = new File([blob], `lensvia-${captureStamp()}.${ext}`, { type });
        // La captura se guarda directamente en la app: sin pantalla de vista
        // previa, solo aparece el cuadro a la izquierda con la miniatura.
        galleryAdd(file, 'video', session.poster).then((entry) => {
            if (!entry) return;
            state.captureLastEntry = entry;
            state.captureLastKind = 'video';
            updateCaptureThumb();
        });
        if (state.mode === 'capture') showCaptureToast(t('capture.videoDone'), 'success');
    }

    function capturePosterThumb() {
        try {
            if (!captureCanvas || !captureCanvas.width || !captureCanvas.height) return '';
            const max = 420;
            const scale = Math.min(1, max / Math.max(captureCanvas.width, captureCanvas.height));
            const cw = Math.max(1, Math.round(captureCanvas.width * scale));
            const ch = Math.max(1, Math.round(captureCanvas.height * scale));
            const c = document.createElement('canvas');
            c.width = cw;
            c.height = ch;
            c.getContext('2d').drawImage(captureCanvas, 0, 0, cw, ch);
            return c.toDataURL('image/jpeg', 0.72);
        } catch (e) {
            return '';
        }
    }

    async function startCaptureRecording() {
        if (state.captureRecording) return;
        // La sesión anterior, si aún está volcando, termina sola con su propio
        // temporizador; no bloquea volver a grabar de inmediato.
        if (!state.captureStream || !captureVideo || !captureVideo.videoWidth) {
            showCaptureToast(t('capture.videoError'), 'error');
            return;
        }
        if (!hasWebCodecsRecorder() && !hasMediaRecorder()) {
            showCaptureToast(t('capture.recordUnsupported'), 'error');
            return;
        }

        try { renderCaptureFrame(); } catch (e) { /* noop */ }
        const dims = captureCrop();
        if (!dims || !captureCanvas.width || !captureCanvas.height) {
            showCaptureToast(t('capture.videoError'), 'error');
            return;
        }
        // Fija el encuadre durante todo el clip.
        state.captureRecordingLock = {
            width: captureCanvas.width,
            height: captureCanvas.height,
            rect: {
                x: dims.rectX,
                y: dims.rectY,
                w: dims.rectW,
                h: dims.rectH
            }
        };
        try { renderCaptureFrame(); } catch (e) { /* noop */ }

        // El AudioContext debe crearse dentro del gesto del usuario (toque de
        // grabar) para que Safari permita procesar el micrófono.
        const audioContext = state.captureMode === 'video'
            ? createCaptureAudioContext()
            : null;

        const recordToken = ++state.captureRecordToken;
        const session = {
            token: recordToken,
            engine: null,
            codec: '',
            recorder: null,
            encoder: null,
            muxer: null,
            frameTimer: null,
            frameCount: 0,
            encodedChunks: 0,
            recordWidth: 0,
            recordHeight: 0,
            fps: 0,
            camera: captureCameraDiagnostics(),
            lastFrameTs: 0,
            startedAt: 0,
            chunks: [],
            mime: '',
            error: '',
            finalized: false,
            timer: null,
            stopRequested: false,
            audioContext: audioContext,
            audioSession: null,
            audioEncoder: null,
            audioQueue: [],
            audioQueuedFrames: 0,
            audioFramesSent: 0,
            audioTimestampUs: null,
            audioSampleRate: 0,
            audioMuxTimestampUs: 0,
            audioPeak: 0,
            audioEncoded: 0,
            audioError: '',
            poster: capturePosterThumb()
        };
        state.captureSession = session;
        state.captureRecording = true;
        startCaptureRecordTimer();
        updateCaptureUI();

        let started = false;
        if (shouldPreferWebCodecs()) {
            started = await startWebCodecsSession(session);
        }
        if (session.finalized) return;
        if (state.captureSession !== session) {
            // Se salió de la cámara mientras se preparaba el motor.
            if (session.engine === 'webcodecs') finishWebCodecsSession(session);
            else session.stopRequested = true;
            return;
        }
        if (!started && session.stopRequested) {
            session.finalized = true;
            disposeCaptureAudio(session);
            releaseCaptureSessionState(session);
            return;
        }
        if (!started && hasMediaRecorder()) {
            started = startMediaRecorderSession(session);
        }
        if (!started && hasWebCodecsRecorder() && !webCodecsDisabled) {
            started = await startWebCodecsSession(session);
        }
        if (state.captureSession !== session) {
            if (session.engine === 'webcodecs') finishWebCodecsSession(session);
            else if (session.engine === 'media' && session.recorder) finalizeMediaSession(session);
            return;
        }
        if (!started) {
            session.finalized = true;
            disposeCaptureAudio(session);
            releaseCaptureSessionState(session);
            showCaptureToast(t('capture.recordUnsupported'), 'error');
            return;
        }
        if (session.stopRequested) stopCaptureRecording();
    }

    function stopCaptureRecording() {
        const session = state.captureSession;
        if (!session || session.finalized) return;
        if (!session.engine) {
            // El motor todavía se está preparando: se cierra al estar listo.
            session.stopRequested = true;
            return;
        }
        state.captureRecording = false;
        stopCaptureRecordTimer();
        updateCaptureUI();
        if (session.engine === 'webcodecs') {
            finishWebCodecsSession(session);
            return;
        }
        // MediaRecorder: parar y esperar el último bloque.
        const recorder = session.recorder;
        if (session.timer) clearTimeout(session.timer);
        try {
            if (recorder && recorder.state !== 'inactive') recorder.stop();
        } catch (e) { /* noop */ }
        session.timer = setTimeout(() => {
            session.timer = null;
            try {
                if (recorder && recorder.state !== 'inactive') recorder.stop();
            } catch (e) { /* noop */ }
            // Margen corto para que llegue el último `dataavailable`.
            setTimeout(() => finalizeMediaSession(session), 350);
        }, 6000);
    }

    function startCaptureRecordTimer() {
        stopCaptureRecordTimer();
        state.captureRecordStartedAt = Date.now();
        const label = $('#capture-rec-time');
        if (label) label.textContent = '00:00';
        state.captureRecordTimer = setInterval(() => {
            const seconds = Math.floor((Date.now() - state.captureRecordStartedAt) / 1000);
            const mins = String(Math.floor(seconds / 60)).padStart(2, '0');
            const secs = String(seconds % 60).padStart(2, '0');
            if (label) label.textContent = `${mins}:${secs}`;
            syncCaptureQualityBadge();
        }, 250);
    }

    function stopCaptureRecordTimer() {
        if (state.captureRecordTimer) {
            clearInterval(state.captureRecordTimer);
            state.captureRecordTimer = null;
        }
    }

    function releaseCapturePreviewURL() {
        if (state.captureLastURL) {
            try { URL.revokeObjectURL(state.captureLastURL); } catch (e) { /* noop */ }
            state.captureLastURL = null;
        }
        const img = $('#capture-preview-img');
        const video = $('#capture-preview-video');
        if (img) {
            img.removeAttribute('src');
            img.classList.add('hidden');
        }
        if (video) {
            try { video.pause(); } catch (e) { /* noop */ }
            video.removeAttribute('src');
            video.classList.add('hidden');
        }
    }

    function showCapturePreview(file, kind) {
        releaseCapturePreviewURL();
        const url = URL.createObjectURL(file);
        state.captureLastFile = file;
        state.captureLastKind = kind;
        state.captureLastEntry = null;
        state.captureLastURL = url;

        const img = $('#capture-preview-img');
        const video = $('#capture-preview-video');
        if (kind === 'photo') {
            if (img) {
                img.src = url;
                img.classList.remove('hidden');
            }
            if (video) video.classList.add('hidden');
        } else {
            if (video) {
                video.src = url;
                video.classList.remove('hidden');
            }
            if (img) img.classList.add('hidden');
        }

        const preview = $('#capture-preview');
        if (preview) preview.classList.remove('hidden');
        updateCaptureThumb();
    }

    function closeCapturePreview() {
        const preview = $('#capture-preview');
        if (preview) preview.classList.add('hidden');
        const video = $('#capture-preview-video');
        if (video) {
            try { video.pause(); } catch (e) { /* noop */ }
        }
    }

    function discardCapture() {
        const entry = state.captureLastEntry;
        closeCapturePreview();
        releaseCapturePreviewURL();
        state.captureLastFile = null;
        state.captureLastKind = null;
        state.captureLastEntry = null;
        if (entry) {
            galleryDelete(entry);
        } else {
            clearCaptureThumb();
        }
    }

    function clearCaptureThumb() {
        const thumb = $('#capture-gallery');
        if (!thumb) return;
        thumb.innerHTML = '';
        thumb.classList.remove('is-video');
        thumb.classList.add('hidden');
    }

    // La miniatura de la izquierda muestra la última captura guardada. Para no
    // cargar todos los blobs de IndexedDB cada vez que se abre la cámara (en
    // iOS eso puede dejar el visor en negro), se guarda aparte una copia ligera
    // de la última miniatura en localStorage.
    const LAST_THUMB_KEY = 'lensvia-last-capture';

    function readLastCaptureThumb() {
        try {
            const raw = localStorage.getItem(LAST_THUMB_KEY);
            if (!raw) return null;
            const data = JSON.parse(raw);
            if (data && (data.thumb || data.kind)) return data;
        } catch (e) { /* noop */ }
        return null;
    }

    function saveLastCaptureThumb(entry) {
        try {
            if (!entry) {
                localStorage.removeItem(LAST_THUMB_KEY);
                return;
            }
            localStorage.setItem(LAST_THUMB_KEY, JSON.stringify({
                id: entry.id,
                kind: entry.kind,
                thumb: entry.thumb || ''
            }));
        } catch (e) { /* noop */ }
    }

    function updateCaptureThumb() {
        const thumb = $('#capture-gallery');
        if (!thumb) return;
        const latest = gallery.latest;
        const cached = latest ? null : readLastCaptureThumb();
        const kind = latest ? latest.kind : (cached ? cached.kind : state.captureLastKind);
        const hasMedia = !!(latest || cached || state.captureLastFile);
        thumb.innerHTML = '';
        thumb.classList.toggle('hidden', !hasMedia);
        thumb.classList.toggle('is-video', kind === 'video');
        if (!hasMedia) return;
        let src = '';
        if (latest) {
            src = latest.thumb || (latest.kind === 'photo' ? galleryPlayURL(latest) : '');
        } else if (cached) {
            src = cached.thumb || '';
        } else if (state.captureLastKind === 'photo') {
            src = state.captureLastURL || '';
        }
        if (src) {
            const img = document.createElement('img');
            img.src = src;
            img.alt = '';
            thumb.appendChild(img);
        } else {
            const icon = document.createElement('span');
            icon.textContent = '▶';
            thumb.appendChild(icon);
        }
    }

    // Al entrar en la cámara solo se pinta la miniatura guardada; los blobs se
    // leen cuando el usuario abre la galería.
    function refreshCaptureThumb() {
        updateCaptureThumb();
        return Promise.resolve();
    }

    function reopenCapturePreview() {
        // La miniatura funciona como botón de galería: abre la rejilla con
        // todas las capturas (la última queda arriba a la izquierda).
        openGallery('app');
    }

    async function shareMediaFile(file, fallbackURL) {
        if (!file) return false;
        const nav = navigator;
        if (nav.share) {
            try {
                if (typeof nav.canShare !== 'function' || nav.canShare({ files: [file] })) {
                    await nav.share({ files: [file], title: 'Lensvia' });
                    return true;
                }
            } catch (e) {
                if (e && e.name === 'AbortError') return true;
            }
        }

        // Fallback para navegadores sin Web Share con archivos.
        try {
            const url = fallbackURL || URL.createObjectURL(file);
            const a = document.createElement('a');
            a.href = url;
            a.download = file.name || 'lensvia';
            a.rel = 'noopener';
            document.body.appendChild(a);
            a.click();
            a.remove();
            if (!fallbackURL) setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) { /* noop */ } }, 10000);
            showCaptureToast(t('capture.downloadStarted'), '');
            return true;
        } catch (e) {
            showCaptureToast(t('capture.shareError'), 'error');
            return false;
        }
    }

    async function shareCaptureFile() {
        await shareMediaFile(state.captureLastFile, state.captureLastURL);
    }

    // ─── Galería interna (IndexedDB) ────────────────────────
    // Las capturas se guardan como Blob en el almacenamiento de la app: ocupan
    // espacio real del iPhone y siguen ahí al cerrar la app. La pestaña
    // "Teléfono" abre el selector nativo de fotos/videos del carrete.

    const GALLERY_DB_NAME = 'lensvia-gallery';
    const GALLERY_STORE = 'media';
    const gallery = {
        db: null,
        items: [],
        latest: null,
        phone: [],
        current: null,
        urls: new Map()
    };

    function initGalleryControls() {
        const close = $('#gallery-close');
        if (close) close.addEventListener('click', closeGallery);
        const tabApp = $('#gallery-tab-app');
        if (tabApp) tabApp.addEventListener('click', () => setGalleryTab('app'));
        const tabPhone = $('#gallery-tab-phone');
        if (tabPhone) tabPhone.addEventListener('click', () => setGalleryTab('phone'));
        const pick = $('#gallery-phone-pick');
        const input = $('#gallery-phone-input');
        if (pick && input) pick.addEventListener('click', () => input.click());
        if (input) input.addEventListener('change', () => {
            onPhoneGalleryPicked(input.files);
            input.value = '';
        });
        const grid = $('#gallery-grid');
        if (grid) grid.addEventListener('click', (e) => {
            const item = e.target.closest('.gallery-item');
            if (!item) return;
            const entry = gallery.items.find((it) => String(it.id) === item.dataset.id);
            if (entry) openGalleryEntry(entry, 'app');
        });
        const phoneGrid = $('#gallery-phone-grid');
        if (phoneGrid) phoneGrid.addEventListener('click', (e) => {
            const item = e.target.closest('.gallery-item');
            if (!item) return;
            const entry = gallery.phone[Number(item.dataset.index)];
            if (entry) openGalleryEntry(entry, 'phone');
        });
        const viewerClose = $('#gallery-viewer-close');
        if (viewerClose) viewerClose.addEventListener('click', closeGalleryViewer);
        const viewerDelete = $('#gallery-viewer-delete');
        if (viewerDelete) viewerDelete.addEventListener('click', deleteGalleryCurrent);
        const viewerImport = $('#gallery-viewer-import');
        if (viewerImport) viewerImport.addEventListener('click', importGalleryCurrent);
        const viewerShare = $('#gallery-viewer-share');
        if (viewerShare) viewerShare.addEventListener('click', shareGalleryCurrent);
        document.addEventListener('lensvia:langchange', () => {
            const overlay = $('#gallery-overlay');
            if (overlay && !overlay.classList.contains('hidden')) renderGallery();
            const viewer = $('#gallery-viewer');
            if (viewer && !viewer.classList.contains('hidden')) updateGalleryViewerMeta();
        });
    }

    function galleryOpenDB() {
        if (gallery.db) return Promise.resolve(gallery.db);
        return new Promise((resolve, reject) => {
            if (!window.indexedDB) {
                reject(new Error('IndexedDB no disponible'));
                return;
            }
            const req = indexedDB.open(GALLERY_DB_NAME, 1);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(GALLERY_STORE)) {
                    const store = db.createObjectStore(GALLERY_STORE, { keyPath: 'id', autoIncrement: true });
                    store.createIndex('createdAt', 'createdAt');
                }
            };
            req.onsuccess = () => {
                gallery.db = req.result;
                resolve(gallery.db);
            };
            req.onerror = () => reject(req.error || new Error('IndexedDB'));
        });
    }

    function galleryPlayURL(entry) {
        if (!entry) return '';
        const key = 'play-' + entry.id;
        let url = gallery.urls.get(key);
        if (!url) {
            try {
                url = URL.createObjectURL(entry.blob);
                gallery.urls.set(key, url);
            } catch (e) { url = ''; }
        }
        return url;
    }

    // Miniatura cuadrada para la rejilla (y para la miniatura de la cámara).
    function galleryThumbFromFile(file, kind) {
        return new Promise((resolve) => {
            let url = '';
            let finished = false;
            const done = (thumb) => {
                if (finished) return;
                finished = true;
                if (url) { try { URL.revokeObjectURL(url); } catch (e) { /* noop */ } }
                resolve(thumb || '');
            };
            try { url = URL.createObjectURL(file); } catch (e) { resolve(''); return; }
            const max = 420;
            const draw = (source, w, h) => {
                try {
                    const scale = Math.min(1, max / Math.max(w, h));
                    const cw = Math.max(1, Math.round(w * scale));
                    const ch = Math.max(1, Math.round(h * scale));
                    const canvas = document.createElement('canvas');
                    canvas.width = cw;
                    canvas.height = ch;
                    canvas.getContext('2d').drawImage(source, 0, 0, cw, ch);
                    done(canvas.toDataURL('image/jpeg', 0.72));
                } catch (e) { done(''); }
            };
            if (kind === 'photo') {
                const img = new Image();
                const timer = setTimeout(() => done(''), 5000);
                img.onload = () => {
                    clearTimeout(timer);
                    draw(img, img.naturalWidth || 1, img.naturalHeight || 1);
                };
                img.onerror = () => { clearTimeout(timer); done(''); };
                img.src = url;
                return;
            }
            const video = document.createElement('video');
            video.muted = true;
            video.playsInline = true;
            video.preload = 'metadata';
            const timer = setTimeout(() => done(''), 6000);
            video.onloadeddata = () => {
                try { video.currentTime = Math.min(0.2, (video.duration || 1) * 0.1); }
                catch (e) {
                    clearTimeout(timer);
                    draw(video, video.videoWidth || 1, video.videoHeight || 1);
                }
            };
            video.onseeked = () => {
                clearTimeout(timer);
                draw(video, video.videoWidth || 1, video.videoHeight || 1);
            };
            video.onerror = () => { clearTimeout(timer); done(''); };
            video.src = url;
        });
    }

    function galleryAdd(file, kind, poster, info) {
        if (!file) return Promise.resolve(null);
        const entry = {
            kind: kind === 'video' ? 'video' : 'photo',
            name: file.name || ('lensvia-' + captureStamp()),
            type: file.type || (kind === 'video' ? 'video/mp4' : 'image/jpeg'),
            size: file.size || 0,
            createdAt: Date.now(),
            thumb: poster || '',
            blob: file
        };
        if (info && typeof info.audio === 'number') entry.audio = info.audio;
        if (info && info.audioError) entry.audioError = info.audioError;
        if (info && typeof info.peak === 'number') entry.peak = info.peak;
        return galleryOpenDB().then((db) => new Promise((resolve, reject) => {
            const tx = db.transaction(GALLERY_STORE, 'readwrite');
            const req = tx.objectStore(GALLERY_STORE).add(entry);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        })).then((id) => {
            entry.id = id;
            gallery.items.unshift(entry);
            gallery.latest = entry;
            saveLastCaptureThumb(entry);
            if (navigator.storage && navigator.storage.persist) {
                try {
                    const p = navigator.storage.persist();
                    if (p && p.catch) p.catch(() => {});
                } catch (e) { /* noop */ }
            }
            // La miniatura se genera en segundo plano: la captura ya está
            // guardada y disponible aunque el video tarde en decodificar.
            galleryThumbFromFile(file, entry.kind).then((thumb) => {
                if (!thumb || !gallery.items.some((it) => it.id === entry.id)) return;
                entry.thumb = thumb;
                galleryPut(entry);
                if (gallery.latest && gallery.latest.id === entry.id) saveLastCaptureThumb(entry);
                updateCaptureThumb();
                const overlay = $('#gallery-overlay');
                if (overlay && !overlay.classList.contains('hidden')) renderGallery();
            }).catch(() => {});
            updateCaptureThumb();
            return entry;
        }).catch((e) => {
            console.warn('Gallery save error:', e);
            showCaptureToast(t('gallery.error'), 'error');
            return null;
        });
    }

    function galleryPut(entry) {
        return galleryOpenDB().then((db) => new Promise((resolve, reject) => {
            const tx = db.transaction(GALLERY_STORE, 'readwrite');
            const req = tx.objectStore(GALLERY_STORE).put(entry);
            req.onsuccess = () => resolve();
            req.onerror = () => reject(req.error);
        })).catch(() => {});
    }

    function galleryLoad() {
        return galleryOpenDB().then((db) => new Promise((resolve, reject) => {
            const tx = db.transaction(GALLERY_STORE, 'readonly');
            const req = tx.objectStore(GALLERY_STORE).getAll();
            req.onsuccess = () => resolve(req.result || []);
            req.onerror = () => reject(req.error);
        })).then((items) => {
            gallery.items = items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
            gallery.latest = gallery.items[0] || null;
            saveLastCaptureThumb(gallery.latest);
            return gallery.items;
        }).catch((e) => {
            console.warn('Gallery load error:', e);
            gallery.items = [];
            gallery.latest = null;
            return gallery.items;
        });
    }

    function galleryDelete(entry) {
        if (!entry || !entry.id) return Promise.resolve();
        const id = entry.id;
        return galleryOpenDB().then((db) => new Promise((resolve) => {
            const tx = db.transaction(GALLERY_STORE, 'readwrite');
            const req = tx.objectStore(GALLERY_STORE).delete(id);
            req.onsuccess = () => resolve();
            req.onerror = () => resolve();
        })).catch(() => {}).then(() => {
            gallery.items = gallery.items.filter((it) => it.id !== id);
            if (gallery.latest && gallery.latest.id === id) {
                gallery.latest = gallery.items[0] || null;
            }
            saveLastCaptureThumb(gallery.latest);
            const key = 'play-' + id;
            const url = gallery.urls.get(key);
            if (url) {
                try { URL.revokeObjectURL(url); } catch (e) { /* noop */ }
                gallery.urls.delete(key);
            }
            if (gallery.current && gallery.current.entry && gallery.current.entry.id === id) {
                closeGalleryViewer();
            }
            updateCaptureThumb();
            renderGallery();
        });
    }

    function galleryEntryFile(entry) {
        if (!entry) return null;
        const type = entry.type || (entry.kind === 'video' ? 'video/mp4' : 'image/jpeg');
        const name = entry.name || (entry.kind === 'video' ? 'lensvia.mp4' : 'lensvia.jpg');
        try {
            if (entry.blob instanceof File && entry.blob.name === name) return entry.blob;
            return new File([entry.blob], name, { type });
        } catch (e) {
            return entry.blob;
        }
    }

    function formatGallerySize(bytes) {
        if (!bytes || bytes < 1024) return (bytes || 0) + ' B';
        if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' KB';
        if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
        return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
    }

    function galleryItemElement(entry, index, source) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'gallery-item' + (entry.kind === 'video' ? ' is-video' : '');
        if (source === 'app') btn.dataset.id = String(entry.id);
        else btn.dataset.index = String(index);
        const thumb = entry.thumb || (entry.kind === 'photo'
            ? (source === 'app' ? galleryPlayURL(entry) : entry.url)
            : '');
        if (thumb) {
            const img = document.createElement('img');
            img.src = thumb;
            img.alt = '';
            btn.appendChild(img);
        } else {
            const ph = document.createElement('span');
            ph.className = 'gallery-item-placeholder';
            ph.textContent = entry.kind === 'video' ? '▶' : '🖼️';
            btn.appendChild(ph);
        }
        if (entry.kind === 'video') {
            const badge = document.createElement('span');
            badge.className = 'gallery-item-badge';
            badge.textContent = 'VIDEO';
            btn.appendChild(badge);
        }
        return btn;
    }

    function renderGallery() {
        const grid = $('#gallery-grid');
        const empty = $('#gallery-empty');
        if (grid) {
            grid.innerHTML = '';
            gallery.items.forEach((entry, index) => {
                grid.appendChild(galleryItemElement(entry, index, 'app'));
            });
        }
        if (empty) empty.classList.toggle('show', gallery.items.length === 0);
        const phoneGrid = $('#gallery-phone-grid');
        const phoneEmpty = $('#gallery-phone-empty');
        if (phoneGrid) {
            phoneGrid.innerHTML = '';
            gallery.phone.forEach((entry, index) => {
                phoneGrid.appendChild(galleryItemElement(entry, index, 'phone'));
            });
        }
        if (phoneEmpty) phoneEmpty.classList.toggle('show', gallery.phone.length === 0);
        const storage = $('#gallery-storage');
        if (storage) {
            const total = gallery.items.reduce((sum, it) => sum + (it.size || 0), 0);
            storage.textContent = gallery.items.length
                ? t('gallery.meta', { count: gallery.items.length, size: formatGallerySize(total) })
                : '';
        }
    }

    function setGalleryTab(tab) {
        const isPhone = tab === 'phone';
        const appTab = $('#gallery-tab-app');
        const phoneTab = $('#gallery-tab-phone');
        const appPanel = $('#gallery-panel-app');
        const phonePanel = $('#gallery-panel-phone');
        if (appTab) { appTab.classList.toggle('active', !isPhone); appTab.setAttribute('aria-selected', String(!isPhone)); }
        if (phoneTab) { phoneTab.classList.toggle('active', isPhone); phoneTab.setAttribute('aria-selected', String(isPhone)); }
        if (appPanel) appPanel.classList.toggle('hidden', isPhone);
        if (phonePanel) phonePanel.classList.toggle('hidden', !isPhone);
    }

    async function openGallery(tab) {
        const overlay = $('#gallery-overlay');
        if (!overlay) return;
        overlay.classList.remove('hidden');
        setGalleryTab(tab === 'phone' ? 'phone' : 'app');
        await galleryLoad();
        renderGallery();
    }

    function closeGallery() {
        const overlay = $('#gallery-overlay');
        if (overlay) overlay.classList.add('hidden');
        closeGalleryViewer();
    }

    function openGalleryEntry(entry, source) {
        if (!entry) return;
        gallery.current = { entry, source };
        const viewer = $('#gallery-viewer');
        const img = $('#gallery-viewer-img');
        const video = $('#gallery-viewer-video');
        const title = $('#gallery-viewer-title');
        const del = $('#gallery-viewer-delete');
        const imp = $('#gallery-viewer-import');
        if (!viewer || !img || !video) return;

        try { video.pause(); } catch (e) { /* noop */ }
        video.removeAttribute('src');
        video.classList.add('hidden');
        img.removeAttribute('src');
        img.classList.add('hidden');

        const url = source === 'phone' ? entry.url : galleryPlayURL(entry);
        if (entry.kind === 'video') {
            try { video.muted = false; video.volume = 1; } catch (e) { /* noop */ }
            video.src = url;
            video.classList.remove('hidden');
            try { video.load(); } catch (e) { /* noop */ }
        } else {
            img.src = url;
            img.classList.remove('hidden');
        }
        if (title) title.textContent = entry.kind === 'video' ? t('capture.video') : t('capture.photo');
        if (del) del.classList.toggle('hidden', source !== 'app');
        if (imp) imp.classList.toggle('hidden', source !== 'phone');
        updateGalleryViewerMeta();
        viewer.classList.remove('hidden');
    }

    function updateGalleryViewerMeta() {
        const cur = gallery.current;
        const meta = $('#gallery-viewer-meta');
        if (!cur || !meta) return;
        const title = $('#gallery-viewer-title');
        if (title) title.textContent = cur.entry.kind === 'video' ? t('capture.video') : t('capture.photo');
        const size = cur.source === 'phone' ? (cur.entry.file && cur.entry.file.size) : cur.entry.size;
        const parts = [
            cur.entry.kind === 'video' ? t('capture.video') : t('capture.photo'),
            formatGallerySize(size || 0)
        ];
        if (cur.entry.kind === 'video' && typeof cur.entry.audio === 'number') {
            const audible = cur.entry.audio > 0
                && (typeof cur.entry.peak !== 'number' || cur.entry.peak > 0.0005);
            if (audible) {
                parts.push(t('capture.audioOn'));
            } else {
                const reason = cur.entry.audio > 0
                    ? 'silent'
                    : (cur.entry.audioError || '');
                parts.push(t('capture.audioOff') + (reason ? ': ' + reason : ''));
            }
        }
        parts.push(t('gallery.shareHint'));
        meta.textContent = parts.filter(Boolean).join(' · ');
    }

    function closeGalleryViewer() {
        const viewer = $('#gallery-viewer');
        if (viewer) viewer.classList.add('hidden');
        const img = $('#gallery-viewer-img');
        const video = $('#gallery-viewer-video');
        if (img) {
            img.removeAttribute('src');
            img.classList.add('hidden');
        }
        if (video) {
            try { video.pause(); } catch (e) { /* noop */ }
            video.removeAttribute('src');
            video.classList.add('hidden');
        }
        gallery.current = null;
    }

    async function shareGalleryCurrent() {
        const cur = gallery.current;
        if (!cur) return;
        if (cur.source === 'phone') {
            await shareMediaFile(cur.entry.file, cur.entry.url);
        } else {
            await shareMediaFile(galleryEntryFile(cur.entry));
        }
    }

    async function deleteGalleryCurrent() {
        const cur = gallery.current;
        if (!cur || cur.source !== 'app') return;
        if (!window.confirm(t('gallery.deleteConfirm'))) return;
        await galleryDelete(cur.entry);
        showCaptureToast(t('gallery.deleted'), '');
    }

    async function importGalleryCurrent() {
        const cur = gallery.current;
        if (!cur || cur.source !== 'phone') return;
        const entry = await galleryAdd(cur.entry.file, cur.entry.kind);
        if (!entry) return;
        showCaptureToast(t('gallery.imported'), 'success');
        closeGalleryViewer();
        setGalleryTab('app');
        renderGallery();
    }

    async function onPhoneGalleryPicked(fileList) {
        const files = Array.prototype.slice.call(fileList || []);
        gallery.phone.forEach((item) => {
            if (item.url) { try { URL.revokeObjectURL(item.url); } catch (e) { /* noop */ } }
        });
        gallery.phone = [];
        for (const file of files) {
            const kind = /^video\//i.test(file.type) ? 'video' : 'photo';
            const thumb = await galleryThumbFromFile(file, kind);
            let url = '';
            try { url = URL.createObjectURL(file); } catch (e) { continue; }
            gallery.phone.push({ kind, file, url, thumb, name: file.name, size: file.size });
        }
        renderGallery();
    }

    function showCaptureToast(message, type) {
        const el = $('#capture-toast');
        if (!el) return;
        el.textContent = message;
        el.className = 'capture-toast' + (type ? ' ' + type : '');
        // El reflow permite reiniciar la transición si ya estaba visible.
        void el.offsetWidth;
        el.classList.add('show');
        if (state.captureToastTimer) clearTimeout(state.captureToastTimer);
        state.captureToastTimer = setTimeout(() => {
            el.classList.remove('show');
            state.captureToastTimer = null;
        }, 2400);
    }

    function hideCaptureToast() {
        const el = $('#capture-toast');
        if (el) el.classList.remove('show');
        if (state.captureToastTimer) {
            clearTimeout(state.captureToastTimer);
            state.captureToastTimer = null;
        }
    }

    // ─── Editor de foto y video ─────────────────────────────
    // Aplica brillo, contraste, saturación y calidez con WebGL (el filtro de
    // canvas 2D no existe en WKWebView) y exporta la foto o el video editado.

    const editor = {
        kind: null,
        url: null,
        raf: 0,
        token: 0,
        ready: false,
        gl: null,
        glInfo: null,
        image: null,
        video: null,
        params: { brightness: 0, contrast: 100, saturation: 100, warmth: 0 },
        recording: false,
        recorder: null,
        chunks: [],
        audioCtx: null
    };

    const EDITOR_VERT = [
        'attribute vec2 aPos;',
        'varying vec2 vUv;',
        'void main() { vUv = (aPos + 1.0) * 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }'
    ].join('\n');

    const EDITOR_FRAG = [
        'precision highp float;',
        'varying vec2 vUv;',
        'uniform sampler2D uTex;',
        'uniform float uBrightness;',
        'uniform float uContrast;',
        'uniform float uSaturation;',
        'uniform float uWarmth;',
        'void main() {',
        '  vec3 c = texture2D(uTex, vUv).rgb;',
        '  c += uBrightness;',
        '  c = (c - 0.5) * uContrast + 0.5;',
        '  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));',
        '  c = mix(vec3(l), c, uSaturation);',
        '  c.r += uWarmth * 0.12;',
        '  c.g += uWarmth * 0.03;',
        '  c.b -= uWarmth * 0.12;',
        '  gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);',
        '}'
    ].join('\n');

    function editorCanvasEl() { return $('#editor-canvas'); }

    function initEditorGL() {
        if (editor.glInfo) return editor.glInfo;
        const canvas = editorCanvasEl();
        if (!canvas) return null;
        let gl = null;
        try {
            gl = canvas.getContext('webgl', { alpha: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
        } catch (e) { gl = null; }
        if (!gl) return null;

        function shader(type, src) {
            const s = gl.createShader(type);
            gl.shaderSource(s, src);
            gl.compileShader(s);
            return s;
        }
        const program = gl.createProgram();
        gl.attachShader(program, shader(gl.VERTEX_SHADER, EDITOR_VERT));
        gl.attachShader(program, shader(gl.FRAGMENT_SHADER, EDITOR_FRAG));
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            console.warn('Editor GL link:', gl.getProgramInfoLog(program));
            return null;
        }
        gl.useProgram(program);

        const buffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
        const aPos = gl.getAttribLocation(program, 'aPos');
        gl.enableVertexAttribArray(aPos);
        gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);

        editor.gl = gl;
        editor.glInfo = {
            program,
            tex,
            uTex: gl.getUniformLocation(program, 'uTex'),
            uBrightness: gl.getUniformLocation(program, 'uBrightness'),
            uContrast: gl.getUniformLocation(program, 'uContrast'),
            uSaturation: gl.getUniformLocation(program, 'uSaturation'),
            uWarmth: gl.getUniformLocation(program, 'uWarmth')
        };
        return editor.glInfo;
    }

    function editorSource() {
        return editor.kind === 'video' ? editor.video : editor.image;
    }

    function drawEditorFrame() {
        const g = editor.glInfo;
        const gl = editor.gl;
        const canvas = editorCanvasEl();
        const src = editorSource();
        if (!g || !gl || !canvas || !src) return;
        if (editor.kind === 'video' && src.readyState < 2) return;
        if (editor.kind === 'photo' && !src.complete) return;

        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.useProgram(g.program);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, g.tex);
        try {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
        } catch (e) {
            return;
        }
        gl.uniform1i(g.uTex, 0);
        gl.uniform1f(g.uBrightness, editor.params.brightness / 250);
        gl.uniform1f(g.uContrast, editor.params.contrast / 100);
        gl.uniform1f(g.uSaturation, editor.params.saturation / 100);
        gl.uniform1f(g.uWarmth, editor.params.warmth / 100);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    function startEditorLoop() {
        if (editor.raf) cancelAnimationFrame(editor.raf);
        const tick = () => {
            if (!editor.ready || editor.kind !== 'video' || !editor.video) { editor.raf = 0; return; }
            if (editor.kind === 'video' && editor.video.readyState >= 2) drawEditorFrame();
            editor.raf = requestAnimationFrame(tick);
        };
        editor.raf = requestAnimationFrame(tick);
    }

    function setEditorSize(w, h, max) {
        const canvas = editorCanvasEl();
        if (!canvas) return;
        const scale = Math.min(1, max / Math.max(w, h));
        canvas.width = Math.max(2, Math.round(w * scale));
        canvas.height = Math.max(2, Math.round(h * scale));
        if (editor.gl) editor.gl.viewport(0, 0, canvas.width, canvas.height);
    }

    function syncEditorSliders() {
        const pairs = [
            ['ed-brightness', 'ed-brightness-val', editor.params.brightness],
            ['ed-contrast', 'ed-contrast-val', editor.params.contrast],
            ['ed-saturation', 'ed-saturation-val', editor.params.saturation],
            ['ed-warmth', 'ed-warmth-val', editor.params.warmth]
        ];
        for (const [inputId, outId, value] of pairs) {
            const input = document.getElementById(inputId);
            const out = document.getElementById(outId);
            if (input) input.value = value;
            if (out) out.textContent = value;
        }
    }

    function resetEditorParams() {
        editor.params = { brightness: 0, contrast: 100, saturation: 100, warmth: 0 };
        syncEditorSliders();
    }

    function showEditorToast(message) {
        const el = $('#editor-toast');
        if (!el) return;
        el.textContent = message;
        el.classList.add('show');
        if (editor.toastTimer) clearTimeout(editor.toastTimer);
        editor.toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
    }

    function setEditorBusy(busy) {
        const save = $('#editor-save');
        if (save) {
            save.disabled = !!busy;
            save.textContent = busy ? t('editor.exporting') : t('editor.save');
        }
    }

    function clearEditorSource() {
        editor.token += 1;
        if (editor.raf) { cancelAnimationFrame(editor.raf); editor.raf = 0; }
        if (editor.recorder && editor.recorder.state !== 'inactive') {
            try { editor.recorder.onstop = null; editor.recorder.stop(); } catch (e) { /* noop */ }
        }
        editor.recorder = null;
        editor.recording = false;
        if (editor.video) {
            try { editor.video.pause(); } catch (e) { /* noop */ }
            try { editor.video.removeAttribute('src'); editor.video.load(); } catch (e) { /* noop */ }
        }
        if (editor.audioCtx) {
            try { editor.audioCtx.close(); } catch (e) { /* noop */ }
            editor.audioCtx = null;
        }
        if (editor.url) {
            try { URL.revokeObjectURL(editor.url); } catch (e) { /* noop */ }
            editor.url = null;
        }
        editor.image = null;
        editor.video = null;
        editor.ready = false;
        const canvas = editorCanvasEl();
        if (canvas) { canvas.width = 2; canvas.height = 2; }
    }

    function openEditor(kind) {
        const overlay = $('#editor-overlay');
        if (!overlay) return;
        closeEditor(true);
        editor.kind = kind === 'video' ? 'video' : 'photo';
        resetEditorParams();
        const title = $('#editor-title');
        if (title) title.textContent = t(editor.kind === 'video' ? 'menu.editVideo' : 'menu.editPhoto');
        const empty = $('#editor-empty');
        if (empty) empty.classList.remove('hidden');
        overlay.classList.remove('hidden');
        document.body.classList.add('editor-open');
        setEditorBusy(false);
        syncEditorSliders();

        const file = $('#editor-file');
        if (file) {
            file.value = '';
            file.accept = editor.kind === 'video' ? 'video/*' : 'image/*';
            // Dispara el selector dentro del gesto del usuario.
            try { file.click(); } catch (e) { /* noop */ }
        }
    }

    function closeEditor(silent) {
        const overlay = $('#editor-overlay');
        if (overlay) overlay.classList.add('hidden');
        document.body.classList.remove('editor-open');
        clearEditorSource();
        if (!silent && editor.toastTimer) { clearTimeout(editor.toastTimer); editor.toastTimer = null; }
        const toast = $('#editor-toast');
        if (toast) toast.classList.remove('show');
    }

    function loadEditorFile(file) {
        if (!file) return;
        clearEditorSource();
        resetEditorParams();
        editor.url = URL.createObjectURL(file);
        const empty = $('#editor-empty');
        if (empty) empty.classList.add('hidden');
        setEditorBusy(true);

        if (editor.kind === 'video' || /^video\//i.test(file.type)) {
            editor.kind = 'video';
            const v = $('#editor-video');
            if (!v) return;
            editor.video = v;
            v.muted = true;
            v.loop = true;
            v.playsInline = true;
            v.setAttribute('playsinline', '');
            v.src = editor.url;
            const onReady = async () => {
                v.removeEventListener('loadedmetadata', onReady);
                setEditorSize(v.videoWidth || 1280, v.videoHeight || 720, 1280);
                if (!initEditorGL()) {
                    setEditorBusy(false);
                    showEditorToast(t('editor.glError'));
                    return;
                }
                editor.ready = true;
                setEditorBusy(false);
                try { await v.play(); } catch (e) { /* noop */ }
                startEditorLoop();
            };
            v.addEventListener('loadedmetadata', onReady);
        } else {
            editor.kind = 'photo';
            const img = $('#editor-image');
            if (!img) return;
            editor.image = img;
            img.onload = () => {
                setEditorSize(img.naturalWidth || 1280, img.naturalHeight || 720, 1600);
                if (!initEditorGL()) {
                    setEditorBusy(false);
                    showEditorToast(t('editor.glError'));
                    return;
                }
                editor.ready = true;
                drawEditorFrame();
                setEditorBusy(false);
            };
            img.onerror = () => { setEditorBusy(false); showEditorToast(t('editor.error')); };
            img.src = editor.url;
        }
    }

    function pickRecorderMimeSafe() {
        try { return pickRecorderMime(); } catch (e) { return ''; }
    }

    async function shareEditorFile(blob, name) {
        const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
        const nav = navigator;
        if (nav.share && typeof nav.canShare === 'function') {
            try {
                if (nav.canShare({ files: [file] })) {
                    await nav.share({ files: [file], title: 'Lensvia' });
                    return;
                }
            } catch (e) {
                if (e && e.name === 'AbortError') return;
            }
        }
        try {
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = name;
            a.rel = 'noopener';
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 4000);
        } catch (e) {
            showEditorToast(t('capture.shareError'));
        }
    }

    async function editorSave() {
        if (!editor.ready) { showEditorToast(t('editor.empty')); return; }
        if (editor.kind === 'photo') {
            const canvas = editorCanvasEl();
            drawEditorFrame();
            const blob = await new Promise((resolve) => {
                if (!canvas || !canvas.toBlob) { resolve(null); return; }
                canvas.toBlob(resolve, 'image/jpeg', 0.95);
            });
            if (!blob) { showEditorToast(t('editor.error')); return; }
            showEditorToast(t('editor.saved'));
            await shareEditorFile(blob, `lensvia-edit-${Date.now()}.jpg`);
            return;
        }
        await exportEditorVideo();
    }

    async function exportEditorVideo() {
        if (editor.recording) return;
        const v = editor.video;
        const canvas = editorCanvasEl();
        if (!v || !canvas) return;
        if (typeof MediaRecorder === 'undefined' || !canvas.captureStream) {
            showEditorToast(t('editor.videoUnsupported'));
            return;
        }

        editor.recording = true;
        const token = ++editor.token;
        setEditorBusy(true);
        showEditorToast(t('editor.exporting'));
        if (editor.raf) { cancelAnimationFrame(editor.raf); editor.raf = 0; }
        v.loop = false;
        try { v.pause(); } catch (e) { /* noop */ }
        try { v.currentTime = 0; } catch (e) { /* noop */ }

        const videoStream = canvas.captureStream(30);
        const tracks = videoStream.getVideoTracks().slice();

        try {
            const AC = window.AudioContext || window.webkitAudioContext;
            if (AC) {
                const ctx = new AC();
                editor.audioCtx = ctx;
                v.muted = false;
                const srcNode = ctx.createMediaElementSource(v);
                const dest = ctx.createMediaStreamDestination();
                srcNode.connect(dest);
                tracks.push(...dest.stream.getAudioTracks());
                if (ctx.state === 'suspended') await ctx.resume();
            }
        } catch (e) {
            console.warn('Editor audio capture unavailable:', e);
        }

        const mime = pickRecorderMimeSafe();
        let recorder = null;
        try {
            recorder = new MediaRecorder(new MediaStream(tracks), mime ? { mimeType: mime } : {});
        } catch (e) {
            try { recorder = new MediaRecorder(new MediaStream(tracks)); } catch (e2) {
                editor.recording = false;
                setEditorBusy(false);
                showEditorToast(t('editor.videoUnsupported'));
                return;
            }
        }

        editor.recorder = recorder;
        editor.chunks = [];
        recorder.ondataavailable = (event) => {
            if (token === editor.token && event.data && event.data.size) editor.chunks.push(event.data);
        };
        recorder.onstop = async () => {
            if (token !== editor.token) return;
            editor.recording = false;
            editor.recorder = null;
            setEditorBusy(false);
            const type = recorder.mimeType || mime || 'video/mp4';
            const ext = /mp4/i.test(type) ? 'mp4' : 'webm';
            const blob = new Blob(editor.chunks, { type });
            editor.chunks = [];
            v.muted = true;
            v.loop = true;
            try { v.currentTime = 0; } catch (e) { /* noop */ }
            try { await v.play(); } catch (e) { /* noop */ }
            startEditorLoop();
            if (blob.size) {
                showEditorToast(t('editor.saved'));
                await shareEditorFile(blob, `lensvia-edit-${Date.now()}.${ext}`);
            } else {
                showEditorToast(t('editor.error'));
            }
        };

        const stopOnEnd = () => {
            if (recorder.state !== 'inactive') { try { recorder.stop(); } catch (e) { /* noop */ } }
        };
        v.addEventListener('ended', stopOnEnd, { once: true });

        try {
            startEditorLoop();
            recorder.start();
            await v.play();
        } catch (e) {
            console.error('Video export error:', e);
            if (recorder.state !== 'inactive') { try { recorder.stop(); } catch (e2) { /* noop */ } }
            editor.recording = false;
            setEditorBusy(false);
            showEditorToast(t('editor.error'));
        }
    }

    function bindEditor() {
        const close = $('#editor-close');
        if (close) close.addEventListener('click', () => closeEditor(false));
        const pick = $('#editor-pick');
        if (pick) pick.addEventListener('click', () => $('#editor-file')?.click());
        const save = $('#editor-save');
        if (save) save.addEventListener('click', editorSave);
        const file = $('#editor-file');
        if (file) file.addEventListener('change', () => {
            const f = file.files && file.files[0];
            if (f) loadEditorFile(f);
            else setEditorBusy(false);
        });

        const sliders = [
            ['ed-brightness', 'brightness'],
            ['ed-contrast', 'contrast'],
            ['ed-saturation', 'saturation'],
            ['ed-warmth', 'warmth']
        ];
        for (const [id, key] of sliders) {
            const input = document.getElementById(id);
            if (!input) continue;
            input.addEventListener('input', () => {
                editor.params[key] = parseInt(input.value, 10) || 0;
                const out = document.getElementById(id + '-val');
                if (out) out.textContent = editor.params[key];
                if (editor.kind === 'photo') drawEditorFrame();
            });
        }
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
        Object.values(state.rtcs).forEach(rtc => { try { rtc.close(); } catch (e) { /* noop */ } });
        if (state.socket) state.socket.disconnect();
        disposeLiveCameraTracks();

        state.rtcs = {};
        state.knownPeers.clear();
        state.socket = null;
        try { localStorage.removeItem(LAST_ROOM_KEY); } catch (e) { /* noop */ }

        showScreen('connect');
        connectBtn.disabled = false;
        showStatus(t('native.disconnected'), '');
    }

    // --- Keep Awake & Lifecycle ---
    async function requestWakeLock() {
        try {
            if ('wakeLock' in navigator) {
                await navigator.wakeLock.request('screen');
                console.log('🔒 Wake lock active');
            }
        } catch (e) {}
    }

    document.addEventListener('visibilitychange', () => {
        // iOS para la cámara al ir a segundo plano: si estaba grabando, se
        // cierra el clip para no perderlo y no dejar el MediaRecorder colgado.
        if (document.visibilityState === 'hidden') {
            if (state.mode === 'capture' && state.captureRecording) stopCaptureRecording();
            return;
        }

        requestWakeLock();

        if (state.mode === 'capture') {
            const captureTrack = state.captureStream && state.captureStream.getVideoTracks()[0];
            if (!captureTrack || captureTrack.readyState === 'ended') {
                startCaptureCamera();
            }
            return;
        }

        if (state.mode !== 'scan') return;

        if (state.stream || state.rawVideoTrack) {
            const outTrack = state.stream && state.stream.getVideoTracks()[0];
            const rawTrack = state.rawVideoTrack;
            const outEnded = !outTrack || outTrack.readyState === 'ended';
            const rawEnded = !rawTrack || rawTrack.readyState === 'ended';
            if (outEnded || rawEnded) {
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
    });
    window.addEventListener('online', () => {
        if (state.roomId && state.socket && !state.socket.connected) {
            try { state.socket.connect(); } catch (e) {}
        }
    });

    document.addEventListener('beauty-detector-unavailable', () => {
        // El detector de rostro no cargó: se revierte la belleza y se avisa para
        // no quedarse con un "Activado" que no hace nada ni emborrona el video.
        if (state.mode === 'capture') {
            // attachCaptureBeauty() comprueba esta marca al terminar de cargar
            // y deja la cámara cruda con el aviso correspondiente.
            state.captureBeautyUnavailable = true;
            state.captureBeautyConfig.on = false;
            updateCaptureBeautyUI();
            return;
        }
        state.beautyConfig.on = false;
        state.beautyConfig.faceMode = true;
        try { syncLivePipeline(); } catch (e) { /* noop */ }
        syncBeautyUI();
        if (beautyToggle) beautyToggle.textContent = t('beauty.error');
    });

    document.addEventListener('DOMContentLoaded', () => {
        init();
        syncHomeStatus();
        requestWakeLock();
    });

})();
