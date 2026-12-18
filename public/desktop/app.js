/**
 * app.js — Lensvia Desktop Client
 * Handles video reception, recording, screenshots, overlays, and OBS integration
 */

(function () {
    'use strict';

    // ─── State ──────────────────────────────────────────────
    const state = {
        socket: null,
        rtc: null,
        roomId: null,
        roomKey: null,
        roomPin: null,
        remoteStream: null,
        mediaRecorder: null,
        recordedChunks: [],
        recording: false,
        recordStartTime: null,
        recordTimerInterval: null,
        mirrorH: false,
        mirrorV: false,
        gridVisible: false,
        overlayTextVisible: false,
        overlayTimestampVisible: false,
        timestampInterval: null,
        chromaKey: false,
        theme: 'dark',
        lang: null,
        connectionStatus: 'disconnected',
        micOn: true,
        flashOn: false,
        vcamActive: false,
        vcamEverStarted: false,
        vcamStarting: false,
        vcamManualOff: false,
        vcamErrCount: 0,
        vcamFps: 30,
        vcamTimer: null,
        vcamCanvas: null,
        vcamCtx: null,
        vcamW: 0,
        vcamH: 0,
        smooth: 55,
        glow: 25,
        sharp: 0,
        devices: [],
        connectMode: 'app',
        qrApp: null, urlApp: null,
        qrWeb: null, urlWeb: null,
        layoutBase: null,
        videoVertical: null,
        videoAspect: null,
        videoLandscapeBox: null,
        layoutTouched: false,
        lastAreaW: null, lastAreaH: null,
        activeDeviceId: null,
        smoothCanvas: null,
        smoothCtx: null,
        currentFilter: 'none',
        filterBurned: false,
        brightness: 0,
        contrast: 0,
        saturation: 0,
        faceMode: true,
        beautyEnabled: true,
        faceLoading: false,
        landmarker: null,
        faceLms: false,
        land: null,
        landPrev: null,
        landTarget: null,
        landT0: 0,
        landDur: 55,
        lastHit: 0,
        detCanvas: null,
        detCtx: null,
        detTs: 0,
        lastDet: 0,
        smoothLayer: null,
        smoothLayerCtx: null,
        maskCanvas: null,
        maskCtx: null,
        maskBlur: null,
        maskBlurCtx: null,
        previewRAF: null,
        dest: 'phone',
        audioCtx: null,
        audioAnalyser: null,
        audioRAF: null,
        audioVol: 0,
        audioGain: null,
        audioDestOn: false,
        audioSource: 'phone',
        audioSrcNode: null,
        audioSrcStream: null,
        localAudioStream: null,
        audioPeaks: [],
        vuPeakHold: 0,
        vuPeakTime: 0,
        clipUntil: 0
    };

    // ─── DOM Elements ───────────────────────────────────────
    const $ = (sel) => document.querySelector(sel);
    const connectPanel = $('#connect-panel');
    const videoPanel = $('#video-panel');
    const remoteVideo = $('#remote-video');
    const qrImage = $('#qr-image');
    const qrLoading = $('#qr-loading');
    const roomCode = $('#room-code');
    const roomPinEl = $('#room-pin');
    const mobileUrl = $('#mobile-url');
    const connectionBadge = $('#connection-badge');
    const connectionText = $('#connection-text');
    const deviceListEl = $('#device-list');
    const recordingIndicator = $('#recording-indicator');
    const recTimer = $('#rec-timer');
    const audioCanvas = $('#audio-canvas');
    const audioLevelText = $('#audio-level');
    const audioBadge = $('#audio-badge');
    const audioPeakText = $('#audio-peak');
    const vuFill = $('#vu-fill');
    const vuPeakEl = $('#vu-peak');
    const vuDb = $('#audio-db');
    const vuClip = $('#audio-clip');

    // ─── Initialize ─────────────────────────────────────────
    function init() {
        // Idioma primero: el resto de la UI ya puede leer textos traducidos.
        initI18n();

        // Floating window layout
        initWindows();

        // Nombre real de la cámara virtual (el filtro de OBS se llama
        // "OBS Virtual Camera"): el panel lo muestra para que el usuario
        // elija bien el dispositivo en Teams/Zoom.
        fetch('/api/virtualcam/status')
            .then((r) => r.json())
            .then((d) => setVcamDeviceName(d && d.device))
            .catch(() => { /* sin información: se deja el texto por defecto */ });

        // Connect to server (reintentos infinitos: reconecta solo)
        state.socket = io({
            transports: ['websocket', 'polling'],
            reconnection: true,
            reconnectionAttempts: LENSVIA.RECONNECT.MAX_ATTEMPTS,
            reconnectionDelay: LENSVIA.RECONNECT.BASE_DELAY,
            reconnectionDelayMax: LENSVIA.RECONNECT.MAX_DELAY
        });

        state.socket.on('connect', () => {
            console.log('🔌 Connected to server');
            if (state.roomId) {
                // Reconexión: volver a la MISMA sala (crear otra dejaría
                // al teléfono huérfano en la anterior).
                state.socket.emit('join-room', { room: state.roomId, role: 'desktop', key: state.roomKey }, (res) => {
                    if (res && res.error) {
                        state.roomId = null;
                        createRoom();
                        return;
                    }
                    refreshQr(state.roomId);
                    setupWebRTC();
                });
            } else {
                createRoom();
            }
        });

        state.socket.on('disconnect', () => {
            updateConnectionBadge('disconnected');
        });

        // Peer events
state.socket.on('peer-joined', (data) => {
            if (data.role === 'mobile') {
                console.log('📱 Mobile peer joined');
                updateConnectionBadge('connecting');
                state.filterBurned = false;
                applyPreviewFilter();
                showToast(t('toast.phoneConnected'), 'success');
                // Si el RTC no existe (por ejemplo tras una reconexión del teléfono,
                // en la que lo cerramos con peer-left), crearlo de nuevo para poder
                // recibir el stream.
                if (!state.rtc || !state.rtc.peerConnection) {
                    setupWebRTC();
                } else if (state.rtc.peerConnection.connectionState === 'closed') {
                    setupWebRTC();
                }
                if (state.dest === 'phone') emitBeautyConfig();
                // Reaplicar los ajustes guardados (resolución, fps, filtro y
                // belleza) para que el móvil seConfigure solo al conectarse.
                applySavedSettingsToPhone();
            }
        });

        state.socket.on('peer-left', (data) => {
            if (data.role === 'mobile') {
                console.log('📱 Mobile peer left');
                updateConnectionBadge('disconnected');
                showVideoPanel(false);
                state.remoteStream = null;
                state.filterBurned = false;
                // Si la fuente es micrófono/computadora, el audio sigue en vivo.
                if ((state.audioSource || 'phone') === 'phone') teardownAudioMonitor();
                if (state.vcamActive) {
                    stopVirtualCamera(false);
                }
                // Cerrar el WebRTC para que cuando el teléfono se vuelva a conectar
                // se negocie desde cero (evita usar un peerConnection muerto).
                closeRtc();
                showToast(t('toast.phoneDisconnected'), 'error');
            } else {
                // Otro receptor (monitor) se fue: no afecta al stream actual.
                if (state.rtc) {
                    state.rtc.remotePeerId = null;
                }
            }
        });

        // Status updates from mobile
        state.socket.on('stats-update', updateStats);
        state.socket.on('battery-status', updateBattery);
        state.socket.on('capabilities', updateCapabilities);
        state.socket.on('camera-status', updateCameraStatus);
        state.socket.on('filter-change', (data) => {
            const filterDef = LENSVIA.FILTERS[data.filter];
            if (filterDef) {
                state.currentFilter = data.filter;
                // El iPhone puede hornear el filtro en el vídeo que envía:
                // en ese caso no hay que volver a aplicarlo aquí (doble filtro).
                state.filterBurned = !!data.burned;
                $('#d-filter-select').value = data.filter;
                applyPreviewFilter();
            }
        });

        // Syncing panel when beauty is changed from the iPhone (on-device)
        state.socket.on('beauty-config', (data) => {
            if (typeof data.on === 'boolean') {
                state.beautyEnabled = data.on;
                const bBtn = $('#d-beauty-toggle');
                if (bBtn) bBtn.classList.toggle('active', data.on);
                $('#d-smooth').disabled = !data.on;
                $('#d-glow').disabled = !data.on;
                $('#d-sharp').disabled = !data.on;
                if (!data.on) stopPreviewLoop();
            }
            if (typeof data.smooth === 'number') {
                state.smooth = data.smooth;
                const s = $('#d-smooth');
                s.value = data.smooth;
                $('#d-smooth-val').textContent = data.smooth + '%';
                const smin = parseFloat(s.min) || 0;
                const smax = parseFloat(s.max) || 100;
                s.style.setProperty('--p', (Math.min(100, Math.max(0, (data.smooth - smin) / (smax - smin) * 100))) + '%');
            }
            if (typeof data.glow === 'number') {
                state.glow = data.glow;
                const g = $('#d-glow');
                g.value = data.glow;
                $('#d-glow-val').textContent = data.glow + '%';
                const gmin = parseFloat(g.min) || 0;
                const gmax = parseFloat(g.max) || 100;
                g.style.setProperty('--p', (Math.min(100, Math.max(0, (data.glow - gmin) / (gmax - gmin) * 100))) + '%');
            }
            if (typeof data.sharp === 'number') {
                state.sharp = data.sharp;
                const sh = $('#d-sharp');
                sh.value = data.sharp;
                $('#d-sharp-val').textContent = data.sharp + '%';
                const shmin = parseFloat(sh.min) || 0;
                const shmax = parseFloat(sh.max) || 100;
                sh.style.setProperty('--p', (Math.min(100, Math.max(0, (data.sharp - shmin) / (shmax - shmin) * 100))) + '%');
            }
        });

        // Device discovery (devices visible in this room / same network)
        state.socket.on('device-list', (data) => {
            state.devices = data.devices || [];
            renderDevices();
        });

        state.socket.on('device-selected', (data) => {
            if (state.activeDeviceId === data.deviceId) return;
            state.activeDeviceId = data.deviceId;
            renderDevices();
        });

        // Setup WebRTC signaling
        setupWebRTC();

        // UI Event listeners
        setupUIControls();
        restoreSettingsUI();

        // New room button
        $('#btn-new-room').addEventListener('click', createRoom);

        // Theme
        const savedTheme = localStorage.getItem('lensvia-theme') || 'dark';
        setTheme(savedTheme);

        // Window caption controls (embedded in the macOS-style header)
        initWindowControls();
    }

    // ─── Room Management ────────────────────────────────────
    // Refresca el QR con la IP ACTUAL del servidor (se recalcula en vivo en cada
    // petición). Así, si el PC cambia de red/IP, el QR mostrado se actualiza.
    // Se traen los DOS QR (App y Navegador web) y se muestra el del modo activo.
    async function refreshQr(room) {
        const r = room || state.roomId;
        if (!r) return;
        try {
            const lang = (window.LensviaI18n && window.LensviaI18n.getLang()) || 'es';
            const res = await fetch(`/api/qrcode/${r}?lang=${encodeURIComponent(lang)}`);
            const data = await res.json();
            state.qrApp = data.appQr; state.urlApp = data.appUrl;
            state.qrWeb = data.webQr; state.urlWeb = data.webUrl;
            if (data.key) state.roomKey = data.key;
            if (data.pin) {
                state.roomPin = data.pin;
                if (roomPinEl) roomPinEl.textContent = data.pin;
            }
            applyConnectMode(state.connectMode);
            updateObsUrl();
        } catch (err) {
            console.error('QR code error:', err);
        }
    }

    // URL de la fuente OBS: el visor limpio con la sala ya dentro. Antes no
    // existía ninguna forma de obtenerla (el menú de Electron abría /obs/ sin
    // sala y el visor respondía "No room specified").
    function updateObsUrl() {
        const el = $('#obs-url');
        if (!el) return;
        if (!state.roomId) {
            el.textContent = '---';
            return;
        }
        const url = `${location.origin}/obs/?room=${encodeURIComponent(state.roomId)}`
            + (state.roomKey ? `&key=${encodeURIComponent(state.roomKey)}` : '');
        el.textContent = url;
        el.title = url;
        // El menú de Electron abre esta misma URL.
        if (window.lensviaShell && window.lensviaShell.setObsUrl) {
            try { window.lensviaShell.setObsUrl(url); } catch (e) { /* noop */ }
        }
    }

    // Muestra el QR y la dirección según el modo elegido: 'app' o 'web'.
    function applyConnectMode(mode) {
        state.connectMode = mode;
        const isApp = mode === 'app';
        qrImage.src = isApp ? state.qrApp : state.qrWeb;
        qrImage.style.display = 'block';
        qrLoading.style.display = 'none';
        const url = isApp ? state.urlApp : state.urlWeb;
        mobileUrl.textContent = url || '---';
        $('#mode-app').classList.toggle('active', isApp);
        $('#mode-web').classList.toggle('active', !isApp);
        const title = document.getElementById('mode-title');
        if (title) {
            title.textContent = isApp
                ? t('connect.modeTitleApp')
                : t('connect.modeTitleWeb');
        }
    }

    function createRoom() {
        state.socket.emit('create-room', async (response) => {
            state.roomId = response.roomId;
            // Clave de la sala: autoriza al teléfono a entrar. Viaja dentro de
            // la URL del QR, así que solo entra quien tenga el QR.
            state.roomKey = response.key || '';
            state.roomPin = response.pin || '';
            roomCode.textContent = response.roomId;
            if (roomPinEl) roomPinEl.textContent = state.roomPin || '------';
            console.log('🏠 Room created:', response.roomId);

            // Fetch QR code
            await refreshQr(state.roomId);

            // Setup WebRTC for this room
            setupWebRTC();

            // Seed the device list (already connected phones in this room)
            state.devices = [];
            renderDevices();
            try {
                const devRes = await fetch(`/api/devices/${state.roomId}`);
                const devData = await devRes.json();
                state.devices = devData.devices || [];
                renderDevices();
            } catch (err) {
                console.error('Device list error:', err);
            }
        });
    }

    // Mantiene el QR siempre con la IP actual (por si cambia la red en medio de
    // la sesión). Cada 25s re-sincroniza el QR con el servidor.
    setInterval(() => refreshQr(), 25000);

    // ─── Device Discovery ────────────────────────────────────
    function renderDevices() {
        if (!deviceListEl) return;
        if (!state.devices.length) {
            deviceListEl.innerHTML = `<div class="device-empty">${t('devices.empty')}</div>`;
            return;
        }
        deviceListEl.innerHTML = '';
        state.devices.forEach(dev => {
            const item = document.createElement('div');
            item.className = 'device-item' + (state.activeDeviceId === dev.deviceId ? ' selected' : '');
            const bat = typeof dev.battery === 'number' ? t('devices.battery', { n: dev.battery }) : '';
            const badge = dev.streaming
                ? `<span class="device-badge streaming">${t('devices.inUse')}</span>`
                : `<span class="device-badge">${t('devices.connected')}</span>`;
            item.innerHTML =
                '<span class="device-icon">📱</span>' +
                '<div class="device-info">' +
                '<div class="device-name"></div>' +
                '<div class="device-meta"></div>' +
                '</div>' + badge;
            item.querySelector('.device-name').textContent = dev.name || 'iPhone';
            item.querySelector('.device-meta').textContent = (dev.model || '') + (dev.native ? t('devices.app') : t('devices.web')) + bat;
            item.addEventListener('click', () => {
                state.activeDeviceId = dev.deviceId;
                renderDevices();
                state.socket.emit('select-device', { deviceId: dev.deviceId });
                showToast(t('devices.using', { name: dev.name || t('devices.defaultName') }), 'success');
            });
            deviceListEl.appendChild(item);
        });
    }

    // ─── WebRTC ─────────────────────────────────────────────
    // Cierra y libera la conexión WebRTC actual (si existe).
    function closeRtc() {
        if (state.rtc) {
            state.rtc.close();
            state.rtc = null;
        }
    }

    function setupWebRTC() {
        // Clean previous connection
        if (state.rtc) {
            state.rtc.close();
        }

        if (!state.roomId) return;

        state.rtc = new LensviaRTC('desktop', state.socket, state.roomId);
        state.rtc.createPeerConnection();

        state.rtc.onRemoteStream = (stream) => {
            console.log('📺 Remote stream received');
            state.remoteStream = stream;
            remoteVideo.srcObject = stream;
            showVideoPanel(true);
            updateConnectionBadge('connected');
            startAudioMonitor();
            // La cámara virtual se enciende sola al conectar el teléfono.
            // Se puede apagar a mano con su botón cuando está activa.
            autoStartVirtualCamera();
        };

        function autoStartVirtualCamera() {
            if (state.vcamActive || !state.remoteStream) return;
            if (remoteVideo.videoWidth > 0) {
                toggleVirtualCamera();
                return;
            }
            const onMeta = () => {
                remoteVideo.removeEventListener('loadedmetadata', onMeta);
                if (!state.vcamActive && state.remoteStream) toggleVirtualCamera();
            };
            remoteVideo.addEventListener('loadedmetadata', onMeta);
        }

        state.rtc.onConnectionStateChange = (connState) => {
            if (connState === 'connected') {
                updateConnectionBadge('connected');
            } else if (connState === 'disconnected' || connState === 'failed') {
                updateConnectionBadge('disconnected');
                if (connState === 'failed') {
                    // Renegociación completa: RTC fresco que espera la
                    // nueva oferta del teléfono (él también re-oferta).
                    // Topado en el tiempo para no entrar en tormenta.
                    const now = Date.now();
                    if (state.lastRtcRebuild && now - state.lastRtcRebuild < 10000) return;
                    state.lastRtcRebuild = now;
                    const dead = state.rtc;
                    setTimeout(() => {
                        if (state.rtc === dead && state.socket && state.socket.connected && state.roomId) {
                            setupWebRTC();
                        }
                    }, 2500);
                }
            } else {
                updateConnectionBadge('connecting');
            }
        };

        state.rtc.onStats = (stats) => {
            updateStats(stats);
        };
    }

    // ─── Virtual Camera (Lensvia device) ────────────────
    // The desktop captures the remote stream, converts RGBA -> NV12
    // and feeds it to the server, which writes it to the DirectShow
    // filter's shared-memory queue. The device then appears as
    // "Lensvia" in Teams, Zoom, Meet, etc. — just like Camo.
    const VCAM_MAX_W = 1280;
    const VCAM_MAX_H = 720;
    const VCAM_FPS = 30;

    // El nombre real de la cámara virtual en Windows (el filtro de OBS se
    // llama "OBS Virtual Camera"): el panel lo muestra tal cual para que el
    // usuario elija el dispositivo correcto.
    function setVcamDeviceName(name) {
        if (!name) return;
        state.vcamDevice = name;
        const el = $('#vcam-device');
        if (el) el.textContent = name;
    }

    function vcamStatus(msg, type) {
        const el = $('#vcam-status');
        if (el) {
            el.textContent = msg;
            el.className = 'obs-status ' + (type || '');
        }
    }

    // Croma key: sustituye el verde de fondo por negro. La cámara virtual
    // entrega vídeo opaco (no admite alfa), así que "quitar" el verde se
    // resuelve pintando de negro: es el estándar para OBS/Teams.
    function isGreenPixel(r, g, b) {
        return g > 90 && (g - r) > 45 && (g - b) > 45;
    }

    // Aplica el croma sobre los píxeles de un canvas 2D.
    function applyChromaToCanvas(ctx, w, h) {
        const img = ctx.getImageData(0, 0, w, h);
        const d = img.data;
        let changed = 0;
        for (let i = 0; i < d.length; i += 4) {
            if (isGreenPixel(d[i], d[i + 1], d[i + 2])) {
                d[i] = 0; d[i + 1] = 0; d[i + 2] = 0;
                changed++;
            }
        }
        if (changed) ctx.putImageData(img, 0, 0);
        return changed;
    }

    function rgbaToNv12(src, w, h, chroma) {
        const total = (w * h * 3) / 2;
        const yuv = new Uint8Array(total);
        const yPlane = w * h;
        let o = 0;
        // Luma (BT.601 full-range integer math)
        for (let y = 0; y < h; y++) {
            const rowOff = y * w * 4;
            for (let x = 0; x < w; x++) {
                const i = rowOff + x * 4;
                let r = src[i], g = src[i + 1], b = src[i + 2];
                if (chroma && isGreenPixel(r, g, b)) { r = 0; g = 0; b = 0; }
                let yv = ((66 * r + 129 * g + 25 * b + 128) >> 8) + 16;
                yuv[o] = yv > 255 ? 255 : yv;
                o++;
            }
        }
        // Chroma (2x2 average, interleaved U/V)
        let p = yPlane;
        for (let y = 0; y < h; y += 2) {
            const rowA = y * w * 4;
            const rowB = (y + 1) * w * 4;
            for (let x = 0; x < w; x += 2) {
                let r = 0, g = 0, b = 0;
                const iA0 = rowA + x * 4, iA1 = iA0 + 4;
                const iB0 = rowB + x * 4, iB1 = iB0 + 4;
                r = src[iA0] + src[iA1] + src[iB0] + src[iB1];
                g = src[iA0 + 1] + src[iA1 + 1] + src[iB0 + 1] + src[iB1 + 1];
                b = src[iA0 + 2] + src[iA1 + 2] + src[iB0 + 2] + src[iB1 + 2];
                r >>= 2; g >>= 2; b >>= 2;
                yuv[p] = ((-38 * r - 74 * g + 112 * b + 128) >> 8) + 128;
                yuv[p + 1] = ((112 * r - 94 * g - 18 * b + 128) >> 8) + 128;
                p += 2;
            }
        }
        return yuv;
    }

    async function toggleVirtualCamera() {
        if (state.vcamActive) {
            state.vcamManualOff = true;
            stopVirtualCamera(true);
            return;
        }
        // Anti-carrera: el auto-arranque y el clic manual pueden llegar juntos
        if (state.vcamStarting) return;
        if (!state.remoteStream || !remoteVideo.videoWidth) {
            showToast(t('vcam.needPhone'), 'error');
            return;
        }

        const btn = $('#btn-vcam');
        state.vcamStarting = true;
        btn.disabled = true;
        try {
            // El filtro de cámara virtual que se usa es el de OBS Studio
            // (obs-virtualsource.dll). Si no está instalado, el vídeo se
            // escribe en la cola de memoria pero no aparece ninguna cámara
            // en el sistema: mejor avisar claro que decir "cámara activa".
            try {
                const st = await (await fetch('/api/virtualcam/status')).json();
                if (st && st.device) setVcamDeviceName(st.device);
                if (st && st.filterInstalled === false) {
                    vcamStatus(t('vcam.missingFilter'), 'error');
                    showToast(t('vcam.missingToast'), 'error');
                    state.vcamStarting = false;
                    btn.disabled = false;
                    return;
                }
            } catch (e) { /* si no se puede comprobar, se sigue */ }

            // Cap to 720p for performance; keep dimensions even (NV12 requirement)
            const srcW = remoteVideo.videoWidth;
            const srcH = remoteVideo.videoHeight;
            const scale = Math.min(1, VCAM_MAX_W / srcW, VCAM_MAX_H / srcH);
            const w = Math.max(2, Math.round((srcW * scale) / 2) * 2);
            const h = Math.max(2, Math.round((srcH * scale) / 2) * 2);

            vcamStatus(t('vcam.preparing'), 'working');

            const res = await fetch('/api/virtualcam', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ w, h, fps: VCAM_FPS })
            });
            const data = await res.json();
            if (!res.ok || !data.ok) {
                // Si el servidor dice que ya está activa, no es error:
                // se sincroniza el estado en silencio (sin advertencia).
                if (data && data.error && /ya est[aá] activa/i.test(data.error)) {
                    syncVcamActiveUI(w, h);
                    return;
                }
                throw new Error(data.error || t('vcam.startError'));
            }

            state.vcamActive = true;
            state.vcamManualOff = false;
            state.vcamErrCount = 0;
            state.vcamFps = VCAM_FPS;
            state.vcamW = w;
            state.vcamH = h;

            // Offscreen canvas for capture
            if (!state.vcamCanvas) {
                state.vcamCanvas = document.createElement('canvas');
                state.vcamCtx = state.vcamCanvas.getContext('2d');
            }
            state.vcamCanvas.width = w;
            state.vcamCanvas.height = h;

            startVcamLoop(w, h);

            syncVcamActiveUI(w, h);
            showToast(t('vcam.startedToast'), 'success');
        } catch (err) {
            console.error('Virtual camera error:', err);
            vcamStatus('❌ ' + err.message, 'error');
        } finally {
            state.vcamStarting = false;
            btn.disabled = false;
        }
    }

    function syncVcamActiveUI(w, h) {
        state.vcamActive = true;
        state.vcamEverStarted = true;
        state.vcamManualOff = false;
        state.vcamErrCount = 0;
        state.vcamW = w;
        state.vcamH = h;
        const btn = $('#btn-vcam');
        if (btn) {
            btn.textContent = t('vcam.stop');
            btn.classList.add('active');
            btn.disabled = false;
        }
        vcamStatus(
            t('vcam.active', {
                w: w,
                h: h,
                device: state.vcamDevice || t('vcam.deviceDefault')
            }),
            'success'
        );
    }

    function startVcamLoop(w, h) {
        if (state.vcamTimer) {
            clearInterval(state.vcamTimer);
            state.vcamTimer = null;
        }
        let emaMs = 20;
        const tick = () => {
            if (!state.vcamActive || !state.remoteStream) return;
            const t0 = performance.now();
            // Mismo compositor que la grabación: filtros, croma y overlays.
            // La cámara virtual NO se refleja (el espejo es solo del preview,
            // para no cambiar lo que ya ven los usuarios en Teams/Zoom).
            drawCompositedFrame(state.vcamCanvas, state.vcamCtx, w, h, { mirror: false });
            const img = state.vcamCtx.getImageData(0, 0, w, h);
            const nv12 = rgbaToNv12(img.data, w, h, false);
            const dt = performance.now() - t0;
            emaMs = emaMs * 0.85 + dt * 0.15;
            // Si la PC no alcanza el ritmo, baja los fps solo (mínimo 12)
            // en vez de saturar el hilo y tumbar la conexión.
            const interval = Math.max(16, Math.round(1000 / state.vcamFps));
            if (emaMs > interval * 0.85 && state.vcamFps > 12) {
                state.vcamFps = Math.max(12, state.vcamFps - 5);
                restartVcamTimer();
                return;
            }
            state.socket.emit('vcam-frame', nv12.buffer, (ack) => {
                if (ack && !ack.ok) {
                    onVcamFrameError();
                } else {
                    state.vcamErrCount = 0;
                }
            });
        };
        const restartVcamTimer = () => {
            if (state.vcamTimer) clearInterval(state.vcamTimer);
            state.vcamTimer = setInterval(tick, Math.max(16, Math.round(1000 / state.vcamFps)));
        };
        restartVcamTimer();
    }

    // Un frame rechazado no apaga todo a la primera: tras 5 fallos seguidos
    // se reintenta solo (salvo apagado manual) mientras haya stream.
    function onVcamFrameError() {
        if (!state.vcamActive || state.vcamManualOff) return;
        state.vcamErrCount++;
        if (state.vcamErrCount < 5) return;
        state.vcamErrCount = 0;
        const wasActive = state.vcamActive;
        state.vcamActive = false;
        if (state.vcamTimer) {
            clearInterval(state.vcamTimer);
            state.vcamTimer = null;
        }
        if (!state.remoteStream || !remoteVideo.videoWidth) {
            stopVirtualCamera(false);
            return;
        }
        vcamStatus(t('vcam.reconnecting'), 'working');
        setTimeout(() => {
            if (state.vcamManualOff || state.vcamActive || state.vcamStarting) return;
            if (!state.remoteStream || !remoteVideo.videoWidth) {
                if (wasActive) stopVirtualCamera(false);
                return;
            }
            toggleVirtualCamera();
        }, 1500);
    }

    function stopVirtualCamera(showMsg) {
        state.vcamActive = false;
        if (state.vcamTimer) {
            clearInterval(state.vcamTimer);
            state.vcamTimer = null;
        }
        fetch('/api/virtualcam/stop', { method: 'POST' }).catch(() => {});

        const btn = $('#btn-vcam');
        if (btn) {
            btn.textContent = t('vcam.start');
            btn.classList.remove('active');
        }
        vcamStatus(t('vcam.stopped', {
            device: state.vcamDevice || t('vcam.deviceDefault')
        }), '');
        if (showMsg) {
            showToast(t('vcam.stoppedToast'), 'error');
        }
    }

    // ─── Skin Smoothing ─────────────────────────────────────
    function smoothAlpha() {
        return 0.25 + (state.smooth / 100) * 0.5;
    }

    function emitBeautyConfig() {
        state.socket.emit('beauty-config', {
            on: state.beautyEnabled,
            smooth: state.smooth,
            glow: state.glow,
            sharp: state.sharp,
            faceMode: true
        });
    }

    // Filtro de SALIDA del programa: preset + brillo/contraste/saturación.
    // Se aplica igual al preview, a las capturas y a la cámara virtual,
    // sin tocar lo que envía el teléfono. Si el móvil ya hornéo el filtro en
    // el vídeo (filterBurned), se omite el preset para no aplicarlo dos veces;
    // los ajustes de brillo/contraste/saturación del PC se mantienen.
    function outputFilterCSS() {
        const parts = [];
        const def = LENSVIA.FILTERS[state.currentFilter];
        if (!state.filterBurned && def && def.css && def.css !== 'none') parts.push(def.css);
        if (state.brightness !== 0) parts.push(`brightness(${1 + state.brightness / 100})`);
        if (state.contrast !== 0) parts.push(`contrast(${1 + state.contrast / 100})`);
        if (state.saturation !== 0) parts.push(`saturate(${1 + state.saturation / 100})`);
        return parts.join(' ');
    }

    function applyPreviewFilter() {
        remoteVideo.style.filter = outputFilterCSS();
    }
    // ─── Face-Aware Smoothing ───────────────────────────────
    async function ensureFaceDetector() {
        if (state.landmarker) return true;
        if (state.faceLoading) return false;
        state.faceLoading = true;
        showToast(t('toast.faceLoading'), '');
        try {
            const vision = await import('./vendor/mediapipe/vision_bundle.mjs');
            const files = await vision.FilesetResolver.forVisionTasks('./vendor/mediapipe/wasm');
            state.landmarker = await vision.FaceLandmarker.createFromOptions(files, {
                baseOptions: {
                    modelAssetPath: './vendor/mediapipe/face_landmarker.task',
                    delegate: 'CPU'
                },
                runningMode: 'VIDEO',
                numFaces: 2
            });
            showToast(t('toast.faceReady'), 'success');
            return true;
        } catch (err) {
            console.error('Face detector load failed:', err);
            showToast(t('toast.faceError'), 'error');
            state.faceMode = true;
            applyPreviewFilter();
            return false;
        } finally {
            state.faceLoading = false;
        }
    }

    function convexHull(pts) {
        pts = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
        const lower = [];
        for (const p of pts) {
            while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
            lower.push(p);
        }
        const upper = [];
        for (let i = pts.length - 1; i >= 0; i--) {
            const p = pts[i];
            while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
            upper.push(p);
        }
        lower.pop();
        upper.pop();
        return lower.concat(upper);
    }

    function detectFaces(source) {
        const w = source.videoWidth || source.width;
        const h = source.videoHeight || source.height;
        if (!state.landmarker || !w || !h) return;
        const dw = 224;
        const dh = Math.max(30, Math.round(dw * h / w));
        if (!state.detCanvas) {
            state.detCanvas = document.createElement('canvas');
            state.detCtx = state.detCanvas.getContext('2d', { willReadFrequently: true });
        }
        if (state.detCanvas.width !== dw || state.detCanvas.height !== dh) {
            state.detCanvas.width = dw;
            state.detCanvas.height = dh;
        }
        state.detCtx.drawImage(source, 0, 0, dw, dh);
        try {
            const res = state.landmarker.detectForVideo(state.detCanvas, state.detTs += 33);
            const arr = res.faceLandmarks || [];
            if (arr.length) {
                const target = arr.map(lms => lms.map(p => ({ x: p.x, y: p.y })));
                state.landPrev = state.land || target;
                state.landTarget = target;
                state.land = null;
                state.lastHit = performance.now();
                state.landT0 = state.lastHit;
                state.faceLms = true;
            }
        } catch (err) {
            console.warn('detectForVideo error:', err);
        }
    }

    function getLands() {
        const now = performance.now();
        if (!state.landTarget) return null;
        if (now - state.lastHit > 130) {
            state.landTarget = null;
            state.landPrev = null;
            state.land = null;
            state.faceLms = false;
            return null;
        }
        // Near-instant tracking: very short snap so the mask glues to the face
        const prog = Math.min(1, (now - state.landT0) / state.landDur);
        const ease = 1 - Math.pow(1 - prog, 3);
        const t = state.landTarget, p = state.landPrev || t;
        const out = t.map((face, fi) => {
            const pf = p[fi] || face;
            return face.map((pt, i) => {
                const pp = pf[i] || pt;
                return { x: pp.x + (pt.x - pp.x) * ease, y: pp.y + (pt.y - pp.y) * ease };
            });
        });
        state.land = out;
        return out;
    }

    // Contorno completo del rostro (frente → sienes → mandíbula → barbilla) en orden.
    const FACE_OVAL_RING = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
    // Nariz: puente + alas + puntas (los orificios se extraen aparte).
    const NOSE_RING_IDX = [168, 6, 197, 195, 5, 4, 1, 19, 94, 2, 98, 327, 326, 328, 289, 298, 331, 309, 3, 51, 218, 219, 220, 115, 48, 64, 98, 2];
    const NOSTRIL_IDX = [2, 97, 98, 327, 326, 328, 129, 206, 209, 198, 217];
    // Ojos: contorno completo para tallar con borde suave.
    const EYE_LEFT_IDX = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246];
    const EYE_RIGHT_IDX = [362, 382, 381, 380, 374, 373, 390, 249, 263, 466, 388, 387, 386, 385, 384, 398];
    // Cejas: banda horizontal para tallar junto con el ojo dejando piel arriba.
    const BROW_LEFT_IDX = [55, 65, 52, 53, 46, 105, 66, 107];
    const BROW_RIGHT_IDX = [285, 295, 282, 283, 276, 334, 296, 336];
    // Boca: labios completos.
    const MOUTH_IDX = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95, 185, 40, 39, 37, 0, 267, 269, 270, 409, 415, 310, 311, 312, 13, 82, 81, 42, 183, 78];

    function expandPoly(pts, f) {
        let cx = 0, cy = 0;
        for (const p of pts) { cx += p[0]; cy += p[1]; }
        cx /= pts.length; cy /= pts.length;
        return pts.map(p => [cx + (p[0] - cx) * f, cy + (p[1] - cy) * f]);
    }

    function fillPoly(ctx, poly, sx, sy) {
        ctx.beginPath();
        for (let i = 0; i < poly.length; i++) {
            const px = poly[i][0] * sx, py = poly[i][1] * sy;
            if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
    }

    // --- Máscara facial: se construye con el contorno del rostro + rasgos ---

    function buildSmoothLayer(source, w, h) {
        const lands = getLands();
        if (!lands) return false;
        const sw = Math.max(64, Math.round(w / 4));
        const sh = Math.max(36, Math.round(h / 4));
        if (!state.smoothCanvas) {
            state.smoothCanvas = document.createElement('canvas');
            state.smoothCtx = state.smoothCanvas.getContext('2d');
        }
        if (state.smoothCanvas.width !== sw || state.smoothCanvas.height !== sh) {
            state.smoothCanvas.width = sw;
            state.smoothCanvas.height = sh;
        }
        if (!state.smoothLayer) {
            state.smoothLayer = document.createElement('canvas');
            state.smoothLayerCtx = state.smoothLayer.getContext('2d');
        }
        if (state.smoothLayer.width !== w || state.smoothLayer.height !== h) {
            state.smoothLayer.width = w;
            state.smoothLayer.height = h;
        }
        const mw = Math.round(w / 3), mh = Math.round(h / 3);
        if (!state.maskCanvas) {
            state.maskCanvas = document.createElement('canvas');
            state.maskCtx = state.maskCanvas.getContext('2d');
        }
        if (state.maskCanvas.width !== mw || state.maskCanvas.height !== mh) {
            state.maskCanvas.width = mw;
            state.maskCanvas.height = mh;
        }

        let sfilter = 'blur(' + Math.max(1, Math.round(w / 800)) + 'px)';
        const sctx = state.smoothCtx;
        sctx.filter = sfilter;
        sctx.drawImage(source, 0, 0, sw, sh);
        sctx.filter = 'none';

        const lctx = state.smoothLayerCtx;
        lctx.clearRect(0, 0, w, h);
        lctx.imageSmoothingEnabled = true;
        lctx.drawImage(state.smoothCanvas, 0, 0, w, h);

        // Máscara de "cara completa": contorno del rostro + rasgos con borde suave.
        const m = state.maskCtx;
        m.clearRect(0, 0, mw, mh);
        m.filter = 'none';
        m.fillStyle = '#fff';
        for (const lms of lands) {
            const ringPts = (idxs) => idxs.map(i => [lms[i].x * mw, lms[i].y * mh]);
            // Toda la cara (frente, mejillas, mandíbula): suavizado completo.
            fillPoly(m, expandPoly(convexHull(ringPts(FACE_OVAL_RING)), 1.04), mw, mh);
            // Rasgos a proteger con transición suave: cejas y ojos (duras),
            // boca (mediana) y nariz (muy leve).
            m.fillStyle = '#000';
            fillPoly(m, expandPoly(convexHull(ringPts(BROW_LEFT_IDX)), 1.3), mw, mh);
            fillPoly(m, expandPoly(convexHull(ringPts(BROW_RIGHT_IDX)), 1.3), mw, mh);
            fillPoly(m, expandPoly(convexHull(ringPts(EYE_LEFT_IDX)), 1.3), mw, mh);
            fillPoly(m, expandPoly(convexHull(ringPts(EYE_RIGHT_IDX)), 1.3), mw, mh);
            fillPoly(m, expandPoly(convexHull(ringPts(MOUTH_IDX)), 1.35), mw, mh);
            // Nariz: leve suavizado (gris) para que el puente y las alas se
            // noten filtradas pero sin el aspecto "parche" de las zonas duras.
            m.globalAlpha = 0.42;
            m.fillStyle = '#000';
            fillPoly(m, expandPoly(convexHull(ringPts(NOSE_RING_IDX)), 1.05), mw, mh);
            m.globalAlpha = 1;
            m.fillStyle = '#000';
            fillPoly(m, expandPoly(convexHull(ringPts(NOSTRIL_IDX)), 1.2), mw, mh);
        }
        m.fillStyle = '#fff';

        // Single-pass feather of the whole mask (suaviza los bordes de rasgos
        if (!state.maskBlur) {
            state.maskBlur = document.createElement('canvas');
            state.maskBlurCtx = state.maskBlur.getContext('2d');
        }
        if (state.maskBlur.width !== mw || state.maskBlur.height !== mh) {
            state.maskBlur.width = mw;
            state.maskBlur.height = mh;
        }
        const mb = state.maskBlurCtx;
        mb.clearRect(0, 0, mw, mh);
        mb.filter = 'blur(' + Math.max(3, Math.round(mh / 40)) + 'px)';
        mb.drawImage(state.maskCanvas, 0, 0);
        mb.filter = 'none';
        m.clearRect(0, 0, mw, mh);
        m.drawImage(state.maskBlur, 0, 0);

        lctx.globalCompositeOperation = 'destination-in';
        lctx.drawImage(state.maskCanvas, 0, 0, w, h);
        lctx.globalCompositeOperation = 'source-over';
        return true;
    }

    function paintSmooth(ctx) {
        ctx.save();
        ctx.globalAlpha = smoothAlpha();
        ctx.drawImage(state.smoothLayer, 0, 0);
        ctx.globalAlpha = 1;
        if (state.glow > 0) {
            ctx.globalCompositeOperation = 'screen';
            ctx.globalAlpha = 0.04 + (state.glow / 100) * 0.13;
            ctx.drawImage(state.smoothLayer, 0, 0);
        }
        ctx.globalCompositeOperation = 'soft-light';
        ctx.globalAlpha = 0.06;
        ctx.drawImage(state.smoothLayer, 0, 0);
        ctx.restore();
    }

    function drawFaceOverlay() {
        const vw = remoteVideo.videoWidth, vh = remoteVideo.videoHeight;
        const ov = $('#face-overlay');
        if (!vw || !vh || !state.beautyEnabled || state.smooth <= 0) {
            ov.style.display = 'none';
            return;
        }
        detectFaces(remoteVideo);
        const wrap = $('#video-wrapper');
        const r = wrap.getBoundingClientRect();
        const sc = Math.min(r.width / vw, r.height / vh);
        const dwid = Math.round(vw * sc), dhei = Math.round(vh * sc);
        ov.style.display = 'block';
        ov.style.left = ((r.width - dwid) / 2) + 'px';
        ov.style.top = ((r.height - dhei) / 2) + 'px';
        ov.style.width = dwid + 'px';
        ov.style.height = dhei + 'px';
        if (ov.width !== vw || ov.height !== vh) { ov.width = vw; ov.height = vh; }
        const octx = ov.getContext('2d');
        octx.clearRect(0, 0, vw, vh);
        if (state.faceLms && buildSmoothLayer(remoteVideo, vw, vh)) {
            paintSmooth(octx);
        }
    }

    function startPreviewLoop() {
        if (state.previewRAF || !state.beautyEnabled || state.smooth <= 0) return;
        ensureFaceDetector().then((ok) => {
            if (!ok) return;
            if (state.previewRAF) return;
            if (!state.beautyEnabled || state.smooth <= 0) return;
            const loop = () => {
                drawFaceOverlay();
                state.previewRAF = requestAnimationFrame(loop);
            };
            state.previewRAF = requestAnimationFrame(loop);
        });
    }

    function stopPreviewLoop() {
        if (state.previewRAF) {
            cancelAnimationFrame(state.previewRAF);
            state.previewRAF = null;
        }
        const ov = $('#face-overlay');
        if (ov) ov.style.display = 'none';
    }

    // ─── Audio del teléfono (monitor + volumen real) ────────
    // Ruta: micrófono → ganancia (volumen) → analizador → bocinas.
    // Si el AudioContext está suspendido (autoplay), el sonido sale por
    // el <video> hasta que el contexto corra; nunca hay silencio ni eco.
    const volToGain = (v) => clampNum(1 + v / 100, 0, 2);

    function applyAudioRoute() {
        const ctx = state.audioCtx, gain = state.audioGain;
        const stream = state.audioSrcStream || state.remoteStream;
        if (!ctx || !gain || !stream) return;
        if (ctx.state === 'running') {
            if (!state.audioDestOn) {
                try { gain.connect(ctx.destination); state.audioDestOn = true; } catch (e) {}
            }
            if (remoteVideo) remoteVideo.muted = true;
        } else {
            if (state.audioDestOn) {
                try { gain.disconnect(ctx.destination); } catch (e) {}
                state.audioDestOn = false;
            }
            if (remoteVideo) remoteVideo.muted = false;
            try { ctx.resume(); } catch (e) {}
        }
    }

    function clearAudioSourceNode() {
        if (state.audioSrcNode) {
            try { state.audioSrcNode.disconnect(); } catch (e) {}
            state.audioSrcNode = null;
        }
        state.audioSrcStream = null;
        if (state.localAudioStream) {
            state.localAudioStream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
            state.localAudioStream = null;
        }
    }

    // Resuelve el stream según la fuente elegida: teléfono, computadora
    // (loopback) o micrófono detectado.
    async function resolveAudioSourceStream() {
        const sel = state.audioSource || 'phone';
        if (sel === 'phone') return state.remoteStream || null;
        if (state.localAudioStream) return state.localAudioStream;
        try {
            let stream = null;
            if (sel === 'system') {
                if (!window.sysAudio) {
                    showToast(t('audio.toastSystemOnly'), 'error');
                    return null;
                }
                const screenId = await window.sysAudio.getScreenSourceId();
                if (!screenId) return null;
                stream = await navigator.mediaDevices.getUserMedia({
                    audio: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: screenId } },
                    video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: screenId, maxWidth: 640, maxHeight: 360 } }
                });
                stream.getVideoTracks().forEach(t => { try { t.stop(); } catch (e) {} });
            } else {
                stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: sel } } });
            }
            state.localAudioStream = stream;
            return stream;
        } catch (err) {
            console.warn('Audio source error:', err);
            showToast(t('audio.toastMicFail'), 'error');
            return null;
        }
    }

    async function startAudioMonitor() {
        if (state.audioRAF) return;
        if ((state.audioSource || 'phone') === 'phone' && !state.micOn) {
            stopAudioMonitor();
            if (audioBadge) audioBadge.textContent = t('audio.off');
            return;
        }
        const stream = await resolveAudioSourceStream();
        if (!stream) {
            stopAudioMonitor();
            return;
        }
        try {
            if (!state.audioCtx) {
                const AC = window.AudioContext || window.webkitAudioContext;
                state.audioCtx = new AC();
                state.audioCtx.onstatechange = () => applyAudioRoute();
            }
            if (state.audioCtx.state === 'suspended') state.audioCtx.resume();
            if (!state.audioAnalyser) {
                const gain = state.audioCtx.createGain();
                gain.gain.value = volToGain(state.audioVol);
                const analyser = state.audioCtx.createAnalyser();
                analyser.fftSize = 512;
                analyser.smoothingTimeConstant = 0.82;
                gain.connect(analyser);
                state.audioGain = gain;
                state.audioAnalyser = analyser;
            }
            if (state.audioSrcStream !== stream) {
                if (state.audioSrcNode) {
                    try { state.audioSrcNode.disconnect(); } catch (e) {}
                    state.audioSrcNode = null;
                }
                const src = state.audioCtx.createMediaStreamSource(stream);
                src.connect(state.audioGain);
                state.audioSrcNode = src;
                state.audioSrcStream = stream;
            }
            applyAudioRoute();
            const loop = () => {
                const analyser = state.audioAnalyser;
                if (!analyser || !audioCanvas) { state.audioRAF = null; return; }
                drawAudioVisualizer(analyser);
                state.audioRAF = requestAnimationFrame(loop);
            };
            state.audioRAF = requestAnimationFrame(loop);
            if (audioBadge) audioBadge.textContent = t('audio.live');
        } catch (err) {
            console.warn('Audio visualizer error:', err);
            if (audioBadge) audioBadge.textContent = t('audio.error');
        }
    }

    function stopAudioMonitor() {
        if (state.audioRAF) {
            cancelAnimationFrame(state.audioRAF);
            state.audioRAF = null;
        }
        if (state.audioGain && state.audioCtx && state.audioDestOn) {
            try { state.audioGain.disconnect(state.audioCtx.destination); } catch (e) {}
        }
        state.audioDestOn = false;
        if (remoteVideo) remoteVideo.muted = false;
        if (audioBadge) audioBadge.textContent = t('audio.noSignal');
        if (audioLevelText) audioLevelText.textContent = '--';
        if (audioPeakText) audioPeakText.textContent = '--';
        if (vuDb) vuDb.textContent = '-∞ dB';
        if (vuFill) vuFill.style.width = '0%';
        if (vuPeakEl) vuPeakEl.style.left = '0%';
        if (vuClip) vuClip.classList.remove('on');
        state.vuPeakHold = 0;
        if (audioCanvas) {
            const c = audioCanvas;
            const ctx = c.getContext('2d');
            ctx.clearRect(0, 0, c.width, c.height);
        }
    }

    function drawAudioVisualizer(analyser) {
        if (!audioCanvas) return;
        const dpr = window.devicePixelRatio || 1;
        const cssW = audioCanvas.clientWidth || 260;
        const cssH = audioCanvas.clientHeight || 90;
        const W = Math.round(cssW * dpr);
        const H = Math.round(cssH * dpr);
        if (audioCanvas.width !== W || audioCanvas.height !== H) {
            audioCanvas.width = W;
            audioCanvas.height = H;
        }
        const ctx = audioCanvas.getContext('2d');
        ctx.clearRect(0, 0, W, H);

        if (!state.remoteStream && !state.audioSrcStream) {
            ctx.fillStyle = 'rgba(127,127,127,0.55)';
            ctx.font = (Math.round(11 * dpr)) + 'px JetBrains Mono, monospace';
            ctx.textAlign = 'center';
            ctx.fillText('SIN SEÑAL', W / 2, H / 2);
            if (vuFill) vuFill.style.width = '0%';
            if (vuPeakEl) vuPeakEl.style.left = '0%';
            if (vuDb) vuDb.textContent = '-∞ dB';
            if (vuClip) vuClip.classList.remove('on');
            return;
        }

        const fft = analyser.frequencyBinCount;
        if (!state.audioTimeData || state.audioTimeData.length !== fft) {
            state.audioTimeData = new Uint8Array(fft);
        }
        const data = state.audioTimeData;
        analyser.getByteTimeDomainData(data);

        const sens = (state.audioVol || 0) / 100;
        const gain = 3.2 + (sens + 1) * 9;

        // Level meter + peak
        let peak = 0;
        for (let i = 0; i < fft; i++) {
            const v = (data[i] - 128) / 128;
            const a = Math.abs(v);
            if (a > peak) peak = a;
        }
        state.audioPeaks = state.audioPeaks || [];
        state.audioPeaks.push(peak);
        if (state.audioPeaks.length > 12) state.audioPeaks.shift();
        const smoothPeak = state.audioPeaks.reduce((s, v) => s + v, 0) / state.audioPeaks.length;

        if (audioLevelText) {
            audioLevelText.textContent = (smoothPeak * 100).toFixed(0) + '%';
            audioLevelText.style.color = smoothPeak > 0.85 ? '#ff453a' : (smoothPeak > 0.6 ? '#ff9f0a' : '#30d158');
        }
        if (audioPeakText) audioPeakText.textContent = smoothPeak > 0.02 ? (smoothPeak * 100).toFixed(0) + '%' : '--';

        // ── VU meter verde / amarillo / rojo ──
        (function updateVu(level) {
            const now = performance.now();
            // Pico con hold de 900ms y caída suave
            if (level >= (state.vuPeakHold || 0)) {
                state.vuPeakHold = level;
                state.vuPeakTime = now;
            } else if (now - (state.vuPeakTime || 0) > 900) {
                state.vuPeakHold = Math.max(level, (state.vuPeakHold || 0) - 0.012);
            }
            const pct = Math.min(100, Math.max(0, level * 100));
            const peakPct = Math.min(100, Math.max(0, (state.vuPeakHold || 0) * 100));
            if (vuFill) vuFill.style.width = pct.toFixed(1) + '%';
            if (vuPeakEl) vuPeakEl.style.left = 'calc(' + peakPct.toFixed(1) + '% - 1px)';
            if (vuDb) {
                const db = level > 0.001 ? (20 * Math.log10(level)).toFixed(1) : '-∞';
                vuDb.textContent = db + ' dB';
                vuDb.style.color = level > 0.85 ? '#ff453a' : (level > 0.6 ? '#ff9f0a' : '#30d158');
            }
            if (vuClip) {
                if (level >= 0.98) state.clipUntil = now + 1500;
                vuClip.classList.toggle('on', now < (state.clipUntil || 0));
            }
        })(smoothPeak);

        // ── Espectro de frecuencias redondeado con tapas de pico ──
        // Buffers reutilizados entre frames (cero asignaciones = más fluido).
        const BARS = 56;
        if (!state.audioFreqData || state.audioFreqData.length !== fft) {
            state.audioFreqData = new Uint8Array(fft);
            state.audioBarPeaks = new Float32Array(BARS);
        }
        const freq = state.audioFreqData;
        analyser.getByteFrequencyData(freq);

        // Gradiente vertical cacheado (verde abajo -> amarillo -> rojo arriba)
        const gradKey = W + 'x' + H;
        if (state.audioGradKey !== gradKey) {
            const g = ctx.createLinearGradient(0, H, 0, 0);
            g.addColorStop(0, '#30d158');
            g.addColorStop(0.55, '#ff9f0a');
            g.addColorStop(1, '#ff453a');
            state.audioGrad = g;
            state.audioGradKey = gradKey;
        }
        const slot = W / BARS;
        const bw = Math.max(1, Math.floor(slot * 0.62));
        const rTop = Math.max(1, Math.min(4 * dpr, bw / 2));
        const peaks = state.audioBarPeaks;
        const binsPerBar = fft / BARS;
        const boost = 1.1 + gain * 0.06;
        const capH = Math.max(1, Math.round(1.5 * dpr));
        ctx.fillStyle = state.audioGrad;
        for (let i = 0; i < BARS; i++) {
            const start = Math.floor(i * binsPerBar);
            const end = Math.max(start + 1, Math.floor((i + 1) * binsPerBar));
            let sum = 0;
            for (let k = start; k < end && k < fft; k++) sum += freq[k];
            const v = (sum / (end - start)) / 255;
            const bh = Math.round(Math.min(1, v * boost) * H);
            peaks[i] = Math.max(bh, peaks[i] - H * 0.02);
            const x = Math.round(i * slot + (slot - bw) / 2);
            if (bh > 0) {
                if (ctx.roundRect) {
                    ctx.beginPath();
                    ctx.roundRect(x, H - bh, bw, bh, [rTop, rTop, 0, 0]);
                    ctx.fill();
                } else {
                    ctx.fillRect(x, H - bh, bw, bh);
                }
            }
            // Tapa de pico blanca con caída suave
            if (peaks[i] > 2) {
                ctx.fillStyle = 'rgba(255,255,255,0.85)';
                ctx.fillRect(x, Math.max(0, Math.round(H - peaks[i]) - 1), bw, capH);
                ctx.fillStyle = state.audioGrad;
            }
        }
    }

    async function populateAudioSources() {
        const sel = $('#d-audio-source');
        if (!sel) return;
        const cur = state.audioSource || 'phone';
        sel.innerHTML = '';
        const addOpt = (value, label) => {
            const o = document.createElement('option');
            o.value = value;
            o.textContent = label;
            sel.appendChild(o);
        };
        addOpt('phone', t('audio.phone'));
        if (window.sysAudio) addOpt('system', t('audio.computer'));
        try {
            try {
                const tmp = await navigator.mediaDevices.getUserMedia({ audio: true });
                tmp.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
            } catch (e) {}
            const devs = await navigator.mediaDevices.enumerateDevices();
            devs.filter(d => d.kind === 'audioinput').forEach((d, i) => {
                if (d.deviceId) addOpt(d.deviceId, (d.label || t('audio.micDefault', { n: i + 1 })));
            });
        } catch (e) {}
        sel.value = cur;
        if (sel.value !== cur) {
            state.audioSource = 'phone';
            sel.value = 'phone';
        }
    }

    async function switchAudioSource(value) {
        state.audioSource = value;
        saveSettings();
        stopAudioMonitor();
        clearAudioSourceNode();
        await startAudioMonitor();
        if (!state.audioRAF && value !== 'phone') {
            const sel = $('#d-audio-source');
            state.audioSource = 'phone';
            if (sel) sel.value = 'phone';
            await startAudioMonitor();
        }
    }

    function initAudioControls() {
        populateAudioSources();
        try {
            if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
                navigator.mediaDevices.addEventListener('devicechange', () => populateAudioSources());
            }
        } catch (e) {}
        const srcSel = $('#d-audio-source');
        if (srcSel) {
            srcSel.addEventListener('change', (e) => switchAudioSource(e.target.value));
            // Restaurar la fuente de audio guardada (antes se perdía al reiniciar).
            const savedSource = loadSettings().audioSource;
            if (savedSource && savedSource !== 'phone') {
                const exists = Array.from(srcSel.options || []).some((o) => o.value === savedSource);
                if (exists) switchAudioSource(savedSource);
            }
        }
        const sens = $('#audio-sens');
        if (sens) {
            const parsed = parseInt(sens.value);
            state.audioVol = isNaN(parsed) ? 0 : parsed;
            $('#audio-sens-val').textContent = (state.audioVol > 0 ? '+' : '') + state.audioVol + '%';
            fillSlider(sens);
            sens.addEventListener('input', () => {
                state.audioVol = parseInt(sens.value) || 0;
                $('#audio-sens-val').textContent = (state.audioVol > 0 ? '+' : '') + state.audioVol + '%';
                fillSlider(sens);
                if (state.audioGain && state.audioCtx) {
                    state.audioGain.gain.setTargetAtTime(volToGain(state.audioVol), state.audioCtx.currentTime, 0.03);
                    state.audioCtx.resume().catch(() => {});
                }
                applyAudioRoute();
            });
        }
    }

    function teardownAudioMonitor() {
        stopAudioMonitor();
        if (state.audioAnalyser) state.audioAnalyser = null;
        if (state.audioGain) state.audioGain = null;
    }

    // Slider fill: pinta el relleno vía custom properties.
    // Los .pill son bipolares: el relleno parte del centro (neutro) y
    // crece a la derecha (subir) o a la izquierda (bajar).
    // (Nivel IIFE: lo usan setupUIControls e initAudioControls.)
    function fillSlider(el) {
        if (!el || !el.style) return;
        const min = parseFloat(el.min) || 0;
        const max = parseFloat(el.max) || 100;
        const val = parseFloat(el.value) || 0;
        const pct = clampNum((val - min) / (max - min) * 100, 0, 100);
        el.style.setProperty('--p', pct + '%');
        if (el.classList && el.classList.contains('pill')) {
            const neutral = parseFloat(el.dataset.neutral ?? 100);
            const cpct = clampNum((neutral - min) / (max - min) * 100, 0, 100);
            // Si el neutro está en un extremo (0-100%), el relleno va
            // desde la orilla y la marca central se esconde fuera.
            el.style.setProperty('--c', (cpct <= 0 || cpct >= 100) ? '-10%' : cpct + '%');
            el.style.setProperty('--from', Math.min(pct, cpct) + '%');
            el.style.setProperty('--to', Math.max(pct, cpct) + '%');
        }
    }

    // ─── UI Controls ────────────────────────────────────────
    // Beauty on/off (compartido por el panel y el botón rápido del visor).
    function setBeautyEnabled(on) {
        state.beautyEnabled = on;
        const btn = $('#d-beauty-toggle');
        if (btn) btn.classList.toggle('active', on);
        const s = $('#d-smooth');
        const g = $('#d-glow');
        const sh = $('#d-sharp');
        if (s) s.disabled = !on;
        if (g) g.disabled = !on;
        if (sh) sh.disabled = !on;
        const qb = $('#btn-beauty-quick');
        if (qb) qb.classList.toggle('active', on);
        // El filtro siempre lo procesa el iPhone (dest fijo en 'phone'):
        // solo se manda la config y el iPhone aplica el filtro on-device.
        emitBeautyConfig();
        saveSettings();
    }

    // Restaura en la interfaz los ajustes guardados.
    function restoreSettingsUI() {
        const s = loadSettings();
        // Resolución y fps también deben volver al estado antes de que
        // setBeautyEnabled() guarde: si no, saveSettings() los borraba y el
        // PC dejaba de enviarlos al móvil al conectarse.
        if (s.resolution) {
            state.resolution = s.resolution;
            document.querySelectorAll('#d-res-group button').forEach(b => {
                b.classList.toggle('active', b.dataset.value === s.resolution);
            });
        }
        if (s.fps) {
            state.fps = Number(s.fps);
            document.querySelectorAll('#d-fps-group button').forEach(b => {
                b.classList.toggle('active', parseInt(b.dataset.value, 10) === Number(s.fps));
            });
        }
        const setSlider = (id, valId, key, value, suffix) => {
            if (value === undefined || value === null) return;
            const el = $(id);
            if (!el) return;
            el.value = value;
            state[key] = value;
            const v = $(valId);
            if (v) v.textContent = value + (suffix || '%');
            fillSlider(el);
        };
        setSlider('#d-smooth', '#d-smooth-val', 'smooth', s.smooth);
        setSlider('#d-glow', '#d-glow-val', 'glow', s.glow);
        setSlider('#d-sharp', '#d-sharp-val', 'sharp', s.sharp);
        if (s.filter) {
            const sel = $('#d-filter-select');
            if (sel) {
                sel.value = s.filter;
                state.currentFilter = s.filter;
                applyPreviewFilter();
            }
        }
        if (s.beautyOn !== undefined) setBeautyEnabled(!!s.beautyOn);
    }

    function setupUIControls() {

        // Theme toggle
        $('#btn-theme').addEventListener('click', () => {
            setTheme(state.theme === 'dark' ? 'light' : 'dark');
        });

        // Copy buttons
        $('#btn-copy-code').addEventListener('click', () => {
            // Se copia "CODIGO PIN": el PIN es corto y se puede teclear en el
            // iPhone. El QR sigue llevando el secreto completo.
            const code = roomCode.textContent || '';
            const secret = state.roomPin || state.roomKey || '';
            const full = secret ? `${code} ${secret}` : code;
            copyToClipboard(full);
            showToast(t('toast.codeCopied'), 'success');
        });

        $('#btn-copy-url').addEventListener('click', () => {
            copyToClipboard(mobileUrl.textContent);
            showToast(t('toast.urlCopied'), 'success');
        });

        // Fuente OBS: URL del visor limpio (sin interfaz) para pegar en OBS
        // como fuente de navegador. Necesita OBS 28+ y la CA de Lensvia
        // instalada en Windows (el certificado es autofirmado).
        const obsUrlEl = $('#obs-url');
        const btnCopyObs = $('#btn-copy-obs');
        const btnOpenObs = $('#btn-open-obs');
        if (btnCopyObs) {
            btnCopyObs.addEventListener('click', () => {
                copyToClipboard(obsUrlEl ? obsUrlEl.textContent : '');
                showToast(t('toast.obsCopied'), 'success');
            });
        }
        if (btnOpenObs) {
            btnOpenObs.addEventListener('click', async () => {
                const url = obsUrlEl ? obsUrlEl.textContent : '';
                if (!url || url === '---') {
                    showToast(t('toast.noRoom'), 'error');
                    return;
                }
                if (window.lensviaShell && window.lensviaShell.openLocal) {
                    const ok = await window.lensviaShell.openLocal(url);
                    if (!ok) showToast(t('toast.obsOpenFail'), 'error');
                } else {
                    window.open(url, '_blank');
                }
            });
        }

        // Conectar por web / por app: eligir qué QR mostrar
        $('#mode-app').addEventListener('click', () => applyConnectMode('app'));
        $('#mode-web').addEventListener('click', () => applyConnectMode('web'));

        // Virtual camera toggle
        $('#btn-vcam').addEventListener('click', toggleVirtualCamera);

        // Video controls
        $('#btn-fullscreen').addEventListener('click', toggleFullscreen);
        $('#btn-pip').addEventListener('click', togglePiP);
        $('#btn-mirror-h').addEventListener('click', () => toggleMirror('h'));
        $('#btn-mirror-v').addEventListener('click', () => toggleMirror('v'));
        $('#btn-screenshot').addEventListener('click', takeScreenshot);
        $('#btn-record').addEventListener('click', toggleRecording);
        $('#btn-grid').addEventListener('click', toggleGrid);

        // Camera remote controls
        $('#d-btn-switch').addEventListener('click', () => {
            state.socket.emit('camera-switch');
        });

        $('#d-btn-flash').addEventListener('click', () => {
            state.flashOn = !state.flashOn;
            state.socket.emit('flash-toggle');
            const btn = $('#d-btn-flash');
            btn.classList.toggle('flash-on', state.flashOn);
            btn.innerHTML = state.flashOn ? '<span>💡</span>' : '<span>⚡</span>';
        });

        $('#d-btn-mic').addEventListener('click', () => {
            state.micOn = !state.micOn;
            state.socket.emit('mic-toggle');
            applyMicState(state.micOn);
        });

        // Resolution buttons
        document.querySelectorAll('#d-res-group button').forEach(btn => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('#d-res-group button').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                state.resolution = btn.dataset.value;
                saveSettings();
                state.socket.emit('resolution-change', { value: btn.dataset.value });
            });
        });

        // FPS buttons
        document.querySelectorAll('#d-fps-group button').forEach(btn => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('#d-fps-group button').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                state.fps = parseInt(btn.dataset.value);
                saveSettings();
                state.socket.emit('fps-change', { value: parseInt(btn.dataset.value) });
            });
        });

        // Orientation buttons
        document.querySelectorAll('#d-orientation-group button').forEach(btn => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('#d-orientation-group button').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                state.socket.emit('orientation-change', { value: btn.dataset.value });
            });
        });

        // Filter select
        $('#d-filter-select').addEventListener('change', (e) => {
            const filterName = e.target.value;
            state.socket.emit('filter-change', { filter: filterName });
            const filterDef = LENSVIA.FILTERS[filterName];
            if (filterDef) {
                state.currentFilter = filterName;
                // El móvil avisará con filter-change { burned } cuando lo
                // hornee; mientras tanto se muestra con CSS local.
                state.filterBurned = false;
                applyPreviewFilter();
            }
            saveSettings();
        });

        // Sliders de salida (-100 neutro 0 +100): ajustan la imagen AQUÍ
        // en el programa (preview + capturas + cámara virtual), no en el teléfono.
        const fmtDelta = (v) => (v > 0 ? '+' : '') + v + '%';
        const initOutSlider = (id, valId, key) => {
            const slider = $(id);
            if (!slider) return;
            const parsed = parseInt(slider.value);
            state[key] = isNaN(parsed) ? 0 : parsed;
            $(valId).textContent = fmtDelta(state[key]);
            fillSlider(slider);
            slider.addEventListener('input', (e) => {
                const val = parseInt(e.target.value) || 0;
                $(valId).textContent = fmtDelta(val);
                fillSlider(e.target);
                state[key] = val;
                applyPreviewFilter();
            });
        };
        initOutSlider('#d-brightness', '#d-brightness-val', 'brightness');
        initOutSlider('#d-contrast', '#d-contrast-val', 'contrast');
        initOutSlider('#d-saturation', '#d-saturation-val', 'saturation');
        document.querySelectorAll('input[type="range"]').forEach(fillSlider);

        // Skin smoothing
        $('#d-smooth').addEventListener('input', (e) => {
            const val = parseInt(e.target.value);
            $('#d-smooth-val').textContent = val + '%';
            fillSlider(e.target);
            state.smooth = val;
            applyPreviewFilter();
            if (state.smooth > 0 && state.beautyEnabled) startPreviewLoop();
            if (state.smooth === 0) stopPreviewLoop();
            if (state.dest === 'phone') emitBeautyConfig();
            saveSettings();
        });

        // Skin brightening
        $('#d-glow').addEventListener('input', (e) => {
            const val = parseInt(e.target.value);
            $('#d-glow-val').textContent = val + '%';
            fillSlider(e.target);
            state.glow = val;
            applyPreviewFilter();
            if (state.dest === 'phone') emitBeautyConfig();
            saveSettings();
        });

        // Skin sharpness (fine detail, restores texture over the smoothing)
        $('#d-sharp').addEventListener('input', (e) => {
            const val = parseInt(e.target.value);
            $('#d-sharp-val').textContent = val + '%';
            fillSlider(e.target);
            state.sharp = val;
            if (state.dest === 'phone') emitBeautyConfig();
            saveSettings();
        });

        // Beauty on/off: botón que se presiona para prender/apagar
        $('#d-beauty-toggle').addEventListener('click', () => {
            setBeautyEnabled(!state.beautyEnabled);
            showToast(state.beautyEnabled ? t('beauty.on') : t('beauty.off'), '');
        });

        // Quick beauty toggle in the video toolbar
        const qbBtn = $('#btn-beauty-quick');
        if (qbBtn) {
            qbBtn.addEventListener('click', () => {
                setBeautyEnabled(!state.beautyEnabled);
                showToast(state.beautyEnabled ? t('beauty.pcOn') : t('beauty.pcOff'), '');
            });
            // Reflect availability when the stream connects
            state.socket.on('peer-joined', (data) => {
                if (data.role === 'mobile') qbBtn.style.display = 'inline-flex';
            });
            state.socket.on('peer-left', (data) => {
                if (data.role === 'mobile') qbBtn.style.display = 'none';
            });
        }

        // El filtro de belleza siempre lo procesa el iPhone (on-device, dest fijo
        // en 'phone'): no hay selector de destino.

        // Overlays
        $('#d-overlay-text').addEventListener('input', (e) => {
            const text = e.target.value;
            const overlay = $('#overlay-text');
            if (text) {
                overlay.textContent = text;
                overlay.style.display = 'block';
            } else {
                overlay.style.display = 'none';
            }
        });

        $('#d-overlay-timestamp').addEventListener('change', (e) => {
            const overlay = $('#overlay-timestamp');
            if (e.target.checked) {
                overlay.style.display = 'block';
                state.timestampInterval = setInterval(() => {
                    overlay.textContent = new Date().toLocaleString();
                }, 1000);
                overlay.textContent = new Date().toLocaleString();
            } else {
                overlay.style.display = 'none';
                if (state.timestampInterval) {
                    clearInterval(state.timestampInterval);
                }
            }
        });

        $('#d-chroma-key').addEventListener('change', (e) => {
            state.chromaKey = e.target.checked;
            remoteVideo.classList.toggle('chroma-key', state.chromaKey);
            const badge = $('#chroma-badge');
            if (badge) badge.style.display = state.chromaKey ? 'block' : 'none';
            if (state.chromaKey) {
                showToast(t('overlays.chromaToast'), '');
            }
        });

        // Audio panel controls (volumen)
        initAudioControls();
    }

    // ─── Video Controls ─────────────────────────────────────
    function toggleFullscreen() {
        const wrapper = $('#video-wrapper');
        if (!document.fullscreenElement) {
            wrapper.requestFullscreen().catch(err => console.warn(err));
            $('#btn-fullscreen').classList.add('active');
        } else {
            document.exitFullscreen();
            $('#btn-fullscreen').classList.remove('active');
        }
    }

    document.addEventListener('fullscreenchange', () => {
        if (!document.fullscreenElement) {
            $('#btn-fullscreen').classList.remove('active');
        }
    });

    async function togglePiP() {
        try {
            if (document.pictureInPictureElement) {
                await document.exitPictureInPicture();
                $('#btn-pip').classList.remove('active');
            } else {
                await remoteVideo.requestPictureInPicture();
                $('#btn-pip').classList.add('active');
            }
        } catch (err) {
            console.warn('PiP error:', err);
            showToast(t('toast.pipUnavailable'), 'error');
        }
    }

    function toggleMirror(axis) {
        const ov = $('#face-overlay');
        if (axis === 'h') {
            state.mirrorH = !state.mirrorH;
            remoteVideo.classList.toggle('mirror-h', state.mirrorH);
            if (ov) ov.classList.toggle('mirror-h', state.mirrorH);
            $('#btn-mirror-h').classList.toggle('active', state.mirrorH);
        } else {
            state.mirrorV = !state.mirrorV;
            remoteVideo.classList.toggle('mirror-v', state.mirrorV);
            if (ov) ov.classList.toggle('mirror-v', state.mirrorV);
            $('#btn-mirror-v').classList.toggle('active', state.mirrorV);
        }
    }

    function toggleGrid() {
        state.gridVisible = !state.gridVisible;
        $('#grid-overlay').style.display = state.gridVisible ? 'block' : 'none';
        $('#btn-grid').classList.toggle('active', state.gridVisible);
    }

    // ─── Screenshot ─────────────────────────────────────────
    function takeScreenshot() {
        if (!state.remoteStream) return;

        const canvas = document.createElement('canvas');
        canvas.width = remoteVideo.videoWidth;
        canvas.height = remoteVideo.videoHeight;
        const ctx = canvas.getContext('2d');

        // Se captura lo mismo que se ve: espejo, filtros, croma y overlays.
        drawCompositedFrame(canvas, ctx, canvas.width, canvas.height);

        // Download
        const link = document.createElement('a');
        link.download = `lensvia-${Date.now()}.png`;
        link.href = canvas.toDataURL('image/png');
        link.click();

        showToast(t('toast.screenshotSaved'), 'success');

        // Flash effect
        const flash = document.createElement('div');
        flash.style.cssText = `
            position: fixed; top: 0; left: 0; right: 0; bottom: 0;
            background: white; z-index: 9999; pointer-events: none;
            animation: screenshot-flash 0.3s ease-out forwards;
        `;
        document.body.appendChild(flash);
        setTimeout(() => flash.remove(), 300);
    }

    // Add screenshot flash animation
    const flashStyle = document.createElement('style');
    flashStyle.textContent = `
        @keyframes screenshot-flash {
            0% { opacity: 0.8; }
            100% { opacity: 0; }
        }
    `;
    document.head.appendChild(flashStyle);

    // ─── Recording ──────────────────────────────────────────
    // Dibuja un frame "compuesto" (lo que se ve en el panel) en un canvas:
    // espejo, filtros, croma y overlays de texto. Se usa para la grabación
    // y para la cámara virtual, así el vídeo guardado coincide con lo que
    // ve el usuario (antes se grababa el stream en crudo).
    function drawCompositedFrame(canvas, ctx, w, h, opts) {
        const o = opts || {};
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, w, h);
        if (o.mirror !== false) {
            if (state.mirrorH) { ctx.translate(w, 0); ctx.scale(-1, 1); }
            if (state.mirrorV) { ctx.translate(0, h); ctx.scale(1, -1); }
        }

        ctx.filter = outputFilterCSS() || 'none';
        try { ctx.drawImage(remoteVideo, 0, 0, w, h); } catch (e) { /* frame no listo */ }
        ctx.filter = 'none';
        ctx.setTransform(1, 0, 0, 1, 0, 0);

        if (state.chromaKey) {
            applyChromaToCanvas(ctx, w, h);
        }

        // Belleza de la PC (si el destino no es el propio móvil).
        if (state.dest !== 'phone' && state.beautyEnabled && state.smooth > 0) {
            detectFaces(canvas);
            if (state.faceLms && buildSmoothLayer(canvas, w, h)) {
                paintSmooth(ctx);
            }
        }

        // Overlays de texto y fecha/hora (antes solo existían en el DOM del
        // panel: no salían en la grabación).
        if (o.overlays !== false) drawOverlayText(ctx, w, h);
        ctx.restore();
    }

    function drawOverlayText(ctx, w, h) {
        const textEl = $('#overlay-text');
        const tsEl = $('#overlay-timestamp');
        const draw = (el, align) => {
            if (!el || el.style.display === 'none') return;
            const txt = (el.textContent || '').trim();
            if (!txt) return;
            const size = Math.max(14, Math.round(h / 28));
            ctx.save();
            ctx.font = `600 ${size}px Inter, system-ui, sans-serif`;
            ctx.textBaseline = 'top';
            ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
            const pad = Math.round(size * 0.35);
            const metrics = ctx.measureText(txt);
            const x = align === 'right' ? w - metrics.width - size * 2 : size;
            const y = size;
            ctx.fillRect(x - pad, y - pad, metrics.width + pad * 2, size + pad * 2);
            ctx.fillStyle = '#fff';
            ctx.fillText(txt, x, y);
            ctx.restore();
        };
        draw(textEl, 'left');
        draw(tsEl, 'right');
    }

    function toggleRecording() {
        if (state.recording) {
            stopRecording();
        } else {
            startRecording();
        }
    }

    function startRecording() {
        if (!state.remoteStream) return;

        state.recordedChunks = [];

        const options = { mimeType: 'video/webm;codecs=vp9,opus' };
        if (!MediaRecorder.isTypeSupported(options.mimeType)) {
            options.mimeType = 'video/webm;codecs=vp8,opus';
        }
        if (!MediaRecorder.isTypeSupported(options.mimeType)) {
            options.mimeType = 'video/webm';
        }

        // Canvas de composición: lo que se graba es lo que se ve.
        const srcW = remoteVideo.videoWidth || 1280;
        const srcH = remoteVideo.videoHeight || 720;
        if (srcH > srcW) {
            showToast(t('toast.recordLandscape'), 'error');
            return;
        }
        const canvas = document.createElement('canvas');
        canvas.width = srcW;
        canvas.height = srcH;
        const ctx = canvas.getContext('2d');
        const fps = 30;
        let stream;
        try {
            stream = canvas.captureStream(fps);
        } catch (e) {
            showToast(t('toast.recordError'), 'error');
            return;
        }
        // El audio sigue viniendo del móvil (el canvas no lleva sonido).
        for (const track of state.remoteStream.getAudioTracks()) {
            try { stream.addTrack(track); } catch (e) { /* noop */ }
        }

        try {
            state.mediaRecorder = new MediaRecorder(stream, options);
        } catch (e) {
            showToast(t('toast.recordError'), 'error');
            return;
        }

        state.recordCanvas = canvas;
        state.recordCtx = ctx;
        state.recordW = srcW;
        state.recordH = srcH;

        state.mediaRecorder.ondataavailable = (event) => {
            if (event.data.size > 0) {
                state.recordedChunks.push(event.data);
            }
        };

        state.mediaRecorder.onstop = () => {
            if (state.recordRaf) {
                cancelAnimationFrame(state.recordRaf);
                state.recordRaf = null;
            }
            state.recordCanvas = null;
            state.recordCtx = null;
            const blob = new Blob(state.recordedChunks, { type: 'video/webm' });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.download = `lensvia-${Date.now()}.webm`;
            link.href = url;
            link.click();
            // Revocar demasiado pronto cancela la descarga: se espera.
            setTimeout(() => URL.revokeObjectURL(url), 30000);
            showToast(t('toast.recordSaved'), 'success');
        };

        const draw = () => {
            if (!state.recording || !state.recordCtx) return;
            drawCompositedFrame(state.recordCanvas, state.recordCtx, state.recordW, state.recordH);
            state.recordRaf = requestAnimationFrame(draw);
        };

        state.mediaRecorder.start(1000); // Collect data every second
        state.recording = true;
        state.recordStartTime = Date.now();
        state.recordRaf = requestAnimationFrame(draw);

        // UI
        recordingIndicator.style.display = 'flex';
        $('#btn-record').classList.add('active');
        $('#btn-record').innerHTML = '⏹️';

        // Timer
        state.recordTimerInterval = setInterval(() => {
            const elapsed = Math.floor((Date.now() - state.recordStartTime) / 1000);
            const min = String(Math.floor(elapsed / 60)).padStart(2, '0');
            const sec = String(elapsed % 60).padStart(2, '0');
            recTimer.textContent = `${min}:${sec}`;
        }, 1000);
    }

    function stopRecording() {
        if (state.mediaRecorder && state.mediaRecorder.state !== 'inactive') {
            state.mediaRecorder.stop();
        }

        state.recording = false;
        recordingIndicator.style.display = 'none';
        $('#btn-record').classList.remove('active');
        $('#btn-record').innerHTML = '⏺️';

        if (state.recordTimerInterval) {
            clearInterval(state.recordTimerInterval);
        }
    }

    // ─── Stats & Status Updates ─────────────────────────────
    function updateStats(stats) {
        if (!stats) return;

        const resolution = stats.video.width
            ? `${stats.video.width}×${stats.video.height}`
            : '--';
        const fps = stats.video.fps ? Math.round(stats.video.fps) : '--';
        const bitrate = stats.video.bitrate
            ? (stats.video.bitrate > 1000
                ? (stats.video.bitrate / 1000).toFixed(1) + ' Mbps'
                : stats.video.bitrate + ' kbps')
            : '--';
        const latency = stats.connection.rtt ? stats.connection.rtt + ' ms' : '--';

        $('#d-stat-resolution').textContent = resolution;
        $('#d-stat-fps').textContent = fps;
        $('#d-stat-bitrate').textContent = bitrate;
        $('#d-stat-latency').textContent = latency;

        const connType = stats.connection.candidateType;
        if (connType) {
            const typeMap = {
                'host': 'LAN',
                'srflx': 'Internet',
                'relay': 'TURN Relay',
                'prflx': 'P2P'
            };
            $('#d-stat-connection').textContent = typeMap[connType] || connType;
        }
    }

    function updateBattery(data) {
        if (!data) return;
        const icon = data.charging ? '🔌' : (data.level > 20 ? '🔋' : '🪫');
        $('#d-stat-battery').textContent = `${icon} ${data.level}%`;
    }

    function updateCapabilities(caps) {
        console.log('📱 Camera capabilities:', caps);
    }

    // ─── Ajustes persistentes ───────────────────────────────
    // Antes solo se guardaba el tema: al reiniciar la app se perdían la
    // resolución, los fps, el filtro, la belleza y la fuente de audio.
    const SETTINGS_KEY = 'lensvia-settings';

    function saveSettings() {
        try {
            localStorage.setItem(SETTINGS_KEY, JSON.stringify({
                resolution: state.resolution || '',
                fps: state.fps || 0,
                filter: state.currentFilter || '',
                theme: state.theme || 'dark',
                smooth: state.smooth || 0,
                glow: state.glow || 0,
                sharp: state.sharp || 0,
                beautyOn: !!state.beautyEnabled,
                audioSource: state.audioSource || 'phone',
                micOn: state.micOn !== false
            }));
        } catch (e) { /* sin localStorage */ }
    }

    function loadSettings() {
        try {
            const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') || {};
            // 65/35/40 era el look antiguo por defecto del panel. Se pasa al
            // mismo look natural que el filtro de captura (55/25/0) sin tocar
            // los ajustes personalizados.
            if (s.smooth === 65 && s.glow === 35 && s.sharp === 40) {
                s.smooth = 55; s.glow = 25; s.sharp = 0;
                try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch (e) { /* noop */ }
            }
            return s;
        } catch (e) {
            return {};
        }
    }

    // Aplica en el móvil los ajustes guardados (al conectarse).
    function applySavedSettingsToPhone() {
        const s = loadSettings();
        if (!state.socket || !state.socket.connected) return;
        if (s.resolution) state.socket.emit('resolution-change', { value: s.resolution });
        if (s.fps) state.socket.emit('fps-change', { value: s.fps });
        if (s.filter) state.socket.emit('filter-change', { filter: s.filter });
        if (s.beautyOn !== undefined) {
            state.beautyConfig = state.beautyConfig || {};
            state.beautyConfig.on = !!s.beautyOn;
            if (s.smooth !== undefined) state.beautyConfig.smooth = s.smooth;
            if (s.glow !== undefined) state.beautyConfig.glow = s.glow;
            if (s.sharp !== undefined) state.beautyConfig.sharp = s.sharp;
            emitBeautyConfig();
        }
    }

    // El micrófono puede apagarse desde el teléfono: el botón y el badge se
    // sincronizan, pero la selección de fuente de audio del PC es independiente.
    function applyMicState(enabled) {
        state.micOn = !!enabled;
        const btn = $('#d-btn-mic');
        if (btn) {
            btn.classList.toggle('active', state.micOn);
            btn.innerHTML = state.micOn ? '<span>🎤</span>' : '<span>🔇</span>';
            btn.title = state.micOn ? t('camera.mic') : t('camera.micOff');
        }

        const usaTelefono = (state.audioSource || 'phone') === 'phone';

        if (!state.micOn && usaTelefono) {
            teardownAudioMonitor();
            if (audioBadge) audioBadge.textContent = t('audio.off');
        } else if (state.micOn && usaTelefono && state.remoteStream) {
            startAudioMonitor();
        }
    }

    function updateCameraStatus(status) {
        if (status.micOn !== undefined) {
            applyMicState(status.micOn);
        }

        if (status.flash !== undefined) {
            state.flashOn = status.flash;
            const btn = $('#d-btn-flash');
            btn.classList.toggle('flash-on', state.flashOn);
            btn.innerHTML = state.flashOn ? '<span>💡</span>' : '<span>⚡</span>';
        }

        if (status.resolution) {
            state.resolution = status.resolution;
            document.querySelectorAll('#d-res-group button').forEach(b => {
                b.classList.toggle('active', b.dataset.value === status.resolution);
            });
            saveSettings();
        }

        if (status.fps) {
            state.fps = status.fps;
            document.querySelectorAll('#d-fps-group button').forEach(b => {
                b.classList.toggle('active', parseInt(b.dataset.value) === status.fps);
            });
            saveSettings();
        }

        if (status.orientation) {
            document.querySelectorAll('#d-orientation-group button').forEach(b => {
                b.classList.toggle('active', b.dataset.value === status.orientation);
            });
        }

        // El móvil avisa del formato que realmente está mandando: la ventana se
        // pone vertical/horizontal aunque el <video> no haya avisado del cambio.
        if (status.width && status.height) setVideoFormat(status.width, status.height);

        // Si se pidió una orientación y el teléfono entregó otra, se avisa en
        // vez de fallar en silencio: hay cámaras que no pueden girar el sensor.
        if (status.orientation && status.orientation !== 'auto' && status.realOrientation
            && status.realOrientation !== status.orientation) {
            showToast(t('toast.rotateFail', {
                orientation: status.orientation === 'portrait'
                    ? t('camera.portrait').toLowerCase()
                    : t('camera.landscape').toLowerCase()
            }), 'error');
        }
    }

    // ─── Formato real del video recibido ───────────────────────────────
    // La fuente de verdad es lo que LLEGA, no lo que se pidió: se lee del
    // propio <video>. Si el teléfono manda vertical (porque lo giraron, o
    // porque se puso de pie), la ventana se pone vertical sola.
    function applyIncomingFormat() {
        const v = document.getElementById('remote-video');
        if (!v) return;
        setVideoFormat(v.videoWidth, v.videoHeight);
    }

    // Aplica el formato que llega, venga del <video> o del aviso del teléfono.
    // (El aviso del móvil es la red de seguridad: si el navegador no dispara el
    // evento 'resize' al cambiar la resolución, el PC se entera igual por aquí.)
    function setVideoFormat(w, h) {
        if (!w || !h) return;
        const vertical = h > w;
        const aspect = w / h;   // la proporción real de lo que llega
        if (state.videoVertical === vertical && state.videoAspect === aspect) return;
        state.videoVertical = vertical;
        state.videoAspect = aspect;
        resizeVideoPanel(aspect);
    }

    // Pone la ventana de video en la proporción real de lo que llega (16:9,
    // 9:16, 4:3...) sin deformar. En horizontal conserva el ÁREA para que
    // volver desde vertical recupere el tamaño anterior. En vertical conserva
    // la ALTURA del horizontal y se ancla arriba: conservar el área lo hacía
    // demasiado alto y tapaba los paneles de abajo.
    // Caja canónica horizontal: es la referencia que se restaura al volver
    // desde vertical. Solo se actualiza con acciones del usuario (mover o
    // redimensionar) y al aplicar el acomodo predeterminado; los cambios
    // automáticos de orientación NO la sobrescriben. Así una secuencia de
    // eventos transitorios no puede achicar la ventana vuelta tras vuelta.
    function captureVideoLandscapeBox() {
        const vp = videoPanel;
        if (!vp) return null;
        const w = parseFloat(vp.style.width) || vp.offsetWidth || 0;
        const h = parseFloat(vp.style.height) || vp.offsetHeight || 0;
        if (!(w > 0) || !(h > 0) || w < h) return state.videoLandscapeBox;
        state.videoLandscapeBox = {
            w,
            h,
            left: parseFloat(vp.style.left) || 0,
            top: parseFloat(vp.style.top) || 0
        };
        return state.videoLandscapeBox;
    }

    function resizeVideoPanel(aspect) {
        const main = document.getElementById('main').getBoundingClientRect();
        const vp = videoPanel;
        if (!vp || vp.style.display === 'none') return;
        const maxW = Math.max(120, main.width - 16);
        const maxH = Math.max(90, main.height - 16);
        const curW = parseFloat(vp.style.width) || vp.offsetWidth || 640;
        const curH = parseFloat(vp.style.height) || vp.offsetHeight || 360;
        const curLeft = parseFloat(vp.style.left) || 0;
        const curTop = parseFloat(vp.style.top) || 0;
        const vertical = aspect < 1;

        if (!state.videoLandscapeBox && curW >= curH) {
            state.videoLandscapeBox = { w: curW, h: curH, left: curLeft, top: curTop };
        }
        const box = state.videoLandscapeBox;

        if (vertical) {
            const baseH = box ? box.h : curH;
            const maxPortraitH = Math.max(120, Math.min(maxH, Math.round(main.height * 0.75)));
            let h = Math.min(Math.round(baseH), maxPortraitH);
            let w = Math.round(h * aspect);
            const fit = Math.min(1, maxW / w, (main.height - 14) / h);
            w = Math.round(w * fit);
            h = Math.round(h * fit);
            const cx = box ? box.left + box.w / 2 : curLeft + curW / 2;
            vp.style.width = w + 'px';
            vp.style.height = h + 'px';
            vp.style.left = clampNum(Math.round(cx - w / 2), 4, Math.max(4, main.width - w - 4)) + 'px';
            vp.style.top = '10px';
            return;
        }

        const base = box || { w: curW, h: curH, left: curLeft, top: curTop };
        const area = Math.max(1, base.w * base.h);
        let w = Math.sqrt(area * aspect);
        let h = Math.sqrt(area / aspect);
        const scale = Math.min(1, maxW / w, maxH / h);
        w = Math.round(w * scale);
        h = Math.round(h * scale);
        const cx = base.left + base.w / 2;
        const cy = base.top + base.h / 2;
        const left = clampNum(Math.round(cx - w / 2), 4, Math.max(4, main.width - w - 4));
        const top = clampNum(Math.round(cy - h / 2), 4, Math.max(4, main.height - h - 4));
        vp.style.width = w + 'px';
        vp.style.height = h + 'px';
        vp.style.left = left + 'px';
        vp.style.top = top + 'px';
    }

    function initIncomingFormatWatch() {
        const v = document.getElementById('remote-video');
        if (!v) return;
        v.addEventListener('loadedmetadata', applyIncomingFormat);
        v.addEventListener('resize', applyIncomingFormat);
    }

    // ─── Idioma ─────────────────────────────────────────────
    function initI18n() {
        const i18n = window.LensviaI18n;
        if (!i18n) return;
        i18n.init();
        state.lang = i18n.getLang();
        document.title = i18n.t('app.title');
        initLangMenu();
        renderVcamDesc();
        document.addEventListener('lensvia:langchange', () => {
            state.lang = i18n.getLang();
            document.title = i18n.t('app.title');
            updateLangButton();
            refreshDynamicI18n();
        });
    }

    function initLangMenu() {
        const btn = $('#btn-lang');
        const dropdown = $('#lang-dropdown');
        if (!btn || !dropdown) return;
        buildLangOptions();
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const willOpen = dropdown.hidden;
            dropdown.hidden = !willOpen;
            btn.setAttribute('aria-expanded', String(willOpen));
            if (willOpen) {
                const active = dropdown.querySelector('[aria-selected="true"]');
                if (active) active.focus();
            }
        });
        document.addEventListener('click', (e) => {
            if (!dropdown.hidden && !e.target.closest('#lang-menu')) closeLangMenu();
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && !dropdown.hidden) {
                closeLangMenu();
                btn.focus();
            }
        });
        updateLangButton();
    }

    function closeLangMenu() {
        const dropdown = $('#lang-dropdown');
        const btn = $('#btn-lang');
        if (dropdown) dropdown.hidden = true;
        if (btn) btn.setAttribute('aria-expanded', 'false');
    }

    function buildLangOptions() {
        const dropdown = $('#lang-dropdown');
        const i18n = window.LensviaI18n;
        if (!dropdown || !i18n) return;
        dropdown.innerHTML = '';
        i18n.LANGUAGES.forEach((lang) => {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'lang-option';
            item.setAttribute('role', 'option');
            item.dataset.lang = lang.code;
            item.setAttribute('aria-selected', String(lang.code === i18n.getLang()));
            item.innerHTML = '<span class="lang-native"></span><span class="lang-check" aria-hidden="true">✓</span>';
            item.querySelector('.lang-native').textContent = lang.label;
            item.addEventListener('click', () => {
                i18n.setLang(lang.code, { manual: true });
                closeLangMenu();
            });
            dropdown.appendChild(item);
        });
    }

    function updateLangButton() {
        const code = $('#lang-code');
        const i18n = window.LensviaI18n;
        if (code && i18n) code.textContent = i18n.getBadge();
        const dropdown = $('#lang-dropdown');
        if (dropdown && i18n) {
            dropdown.querySelectorAll('.lang-option').forEach(el => {
                el.setAttribute('aria-selected', String(el.dataset.lang === i18n.getLang()));
            });
        }
    }

    function renderVcamDesc() {
        const el = $('#vcam-desc');
        if (!el || !window.LensviaI18n) return;
        el.innerHTML = t('vcam.descHtml', { device: state.vcamDevice || t('vcam.deviceDefault') });
    }

    // Al cambiar de idioma hay que repintar lo que no vive en atributos
    // data-i18n: estado de conexión, lista de dispositivos, QR, etc.
    function refreshDynamicI18n() {
        updateConnectionBadge(state.connectionStatus);
        renderDevices();
        applyConnectMode(state.connectMode);
        updateObsUrl();
        populateAudioSources();
        renderVcamDesc();

        if (state.vcamActive) {
            vcamStatus(t('vcam.active', {
                w: state.vcamW,
                h: state.vcamH,
                device: state.vcamDevice || t('vcam.deviceDefault')
            }), 'success');
        } else if (state.vcamEverStarted) {
            vcamStatus(t('vcam.stopped', {
                device: state.vcamDevice || t('vcam.deviceDefault')
            }), '');
        } else {
            vcamStatus(t('vcam.statusDefault'), '');
        }
        const vcamBtn = $('#btn-vcam');
        if (vcamBtn) vcamBtn.textContent = state.vcamActive ? t('vcam.stop') : t('vcam.start');

        const micBtn = $('#d-btn-mic');
        if (micBtn) micBtn.title = state.micOn ? t('camera.mic') : t('camera.micOff');

        const focusBtn = $('#btn-focus-connect');
        const mainEl = document.getElementById('main');
        if (focusBtn && mainEl) {
            focusBtn.title = mainEl.classList.contains('solo-conectar')
                ? t('header.showPanels')
                : t('header.hidePanels');
        }

        const btnMax = $('#btn-win-max');
        if (btnMax) {
            btnMax.title = document.body.classList.contains('is-maximized')
                ? t('common.restore')
                : t('common.maximize');
        }

        // El QR lleva el idioma en la URL: se regenera al instante.
        refreshQr();
    }

    // ─── Theme ──────────────────────────────────────────────
    function setTheme(theme) {
        state.theme = theme;
        document.documentElement.setAttribute('data-theme', theme);
        localStorage.setItem('lensvia-theme', theme);
        saveSettings();
        $('#btn-theme').textContent = theme === 'dark' ? '🌙' : '☀️';
    }

    // ─── Modo "solo conectar" ────────────────────────────────────────
    // Oculta todas las ventanas menos "Conectar teléfono" y deja esa ocupando
    // casi toda la ventana. NO toca el layout guardado (el CSS usa !important
    // para ganarle a los estilos en línea), así que al salir cada ventana
    // vuelve exactamente donde estaba.
    function setSoloConectar(on) {
        const mainEl = document.getElementById('main');
        if (!mainEl) return;
        mainEl.classList.toggle('solo-conectar', on);
        const focusBtn = document.getElementById('btn-focus-connect');
        if (focusBtn) {
            focusBtn.textContent = on ? '👁' : '🙈';
            focusBtn.title = on
                ? t('header.showPanels')
                : t('header.hidePanels');
        }
    }

    // ─── UI Helpers ─────────────────────────────────────────
    function showVideoPanel(show) {
        // Al conectar se cambia el panel grande (de conectar a video). El modo
        // "solo" no se toca: el CSS deja grande el que esté visible, así que
        // funciona igual antes y después de conectar.
        connectPanel.style.display = show ? 'none' : 'block';
        // El panel de video usa flex para que la barra y el área del video
        // quepan dentro; con display:block la barra inferior se salía y
        // quedaba recortada por el overflow del panel.
        videoPanel.style.display = show ? 'flex' : 'none';
        if (show && !state.videoLandscapeBox) captureVideoLandscapeBox();
        saveLayout();
        if (show && state.videoAspect) {
            requestAnimationFrame(() => resizeVideoPanel(state.videoAspect));
        }
    }

    function updateConnectionBadge(status) {
        state.connectionStatus = status;
        connectionBadge.className = 'badge ' + status;
        const labels = {
            connected: t('conn.connected'),
            connecting: t('conn.connecting'),
            disconnected: t('conn.disconnected')
        };
        connectionText.textContent = labels[status] || status;
    }

    function copyToClipboard(text) {
        navigator.clipboard.writeText(text).catch(() => {
            // Fallback
            const textarea = document.createElement('textarea');
            textarea.value = text;
            document.body.appendChild(textarea);
            textarea.select();
            document.execCommand('copy');
            textarea.remove();
        });
    }

    function showToast(message, type) {
        // Remove existing toast
        const existing = document.querySelector('.toast');
        if (existing) existing.remove();

        const toast = document.createElement('div');
        toast.className = `toast ${type || ''}`;
        toast.textContent = message;
        document.body.appendChild(toast);

        requestAnimationFrame(() => {
            toast.classList.add('show');
        });

        setTimeout(() => {
            toast.classList.remove('show');
            setTimeout(() => toast.remove(), 300);
        }, 3000);
    }

    // ─── Keyboard Shortcuts ─────────────────────────────────
    document.addEventListener('keydown', (e) => {
        // ESC siempre deselecciona las ventanas
        if (e.key === 'Escape') {
            clearWinSelection();
            return;
        }
        // Only when not typing in an input
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
        // Con Ctrl/Cmd pulsado los atajos NO deben capturar la tecla: si no,
        // Ctrl+R (recargar), Ctrl+P (imprimir), Ctrl+F (buscar) y Ctrl+G
        // (encontrar otra vez) dejaban de funcionar en la app.
        if (e.ctrlKey || e.metaKey || e.altKey) return;

        switch (e.key) {
            case 'f':
            case 'F':
                e.preventDefault();
                toggleFullscreen();
                break;
            case 'p':
            case 'P':
                e.preventDefault();
                togglePiP();
                break;
            case 's':
            case 'S':
                e.preventDefault();
                takeScreenshot();
                break;
            case 'r':
            case 'R':
                e.preventDefault();
                toggleRecording();
                break;
            case 'g':
            case 'G':
                e.preventDefault();
                toggleGrid();
                break;
            case 'm':
            case 'M':
                e.preventDefault();
                toggleMirror('h');
                break;
        }
    });

    // ─── Start ──────────────────────────────────────────────
    // ─── Window Management ─────────────────────────────────
    const LAYOUT_KEY = 'lensvia-layout';
    const LAYOUT_VER_KEY = 'lensvia-layout-v';
    const LAYOUT_VER = 7;
    const CONNECT_PANEL_TOP = 10;

    function getWindowArea() {
        const main = document.getElementById('main');
        if (main) {
            const r = main.getBoundingClientRect();
            return { w: r.width, h: r.height };
        }
        const header = document.getElementById('header');
        const hh = header ? header.offsetHeight : 0;
        return { w: window.innerWidth, h: window.innerHeight - hh };
    }

    function clampNum(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

    function applyRect(el, r, rect) {
        const isVideo = el.id === 'video-panel';
        const minW = isVideo ? 360 : 240;
        const minH = isVideo ? 200 : 90;
        const maxW = isVideo ? Math.max(minW, Math.floor(rect.width / 2)) : Math.max(minW, rect.width - 16);
        const maxH = isVideo ? Math.max(minH, Math.floor(rect.height / 2)) : Math.max(minH, rect.height - 16);
        const w = clampNum(r.w, minW, maxW);
        const hExplicit = !!r.h;
        let h;
        if (hExplicit) {
            h = clampNum(r.h, minH, maxH);
        } else if (isVideo) {
            h = Math.round(w * 9 / 16);
        } else {
            h = el.offsetHeight || 60;
        }
        const x = clampNum(r.x, 8, Math.max(8, rect.width - w - 8));
        const y = clampNum(r.y, 8, Math.max(8, rect.height - h - 8));
        el.style.left = x + 'px';
        el.style.top = y + 'px';
        el.style.width = w + 'px';
        if (hExplicit) el.style.height = h + 'px';
        else el.style.height = '';
    }

    function defaultLayout() {
        const area = getWindowArea();
        const pad = 8;
        const gap = 8;
        const cols = 5;
        const panelW = clampNum(Math.floor((area.w - pad * 2 - gap * (cols - 1)) / cols), 200, 500);
        const colX = (i) => Math.round(pad + i * (panelW + gap));
        const assign = (id, x, y, w, h) => {
            const el = document.getElementById(id);
            if (!el) return;
            el.style.left = Math.round(x) + 'px';
            el.style.top = Math.round(y) + 'px';
            el.style.width = Math.round(w) + 'px';
            if (h) el.style.height = Math.round(h) + 'px';
            else el.style.height = '';
        };

        // Conectar: ventana ANCHA en horizontal, centrada arriba.
        const cp = document.getElementById('connect-panel');
        const cwMax = Math.max(240, area.w - pad * 2);
        const cw = Math.min(520, cwMax);
        const cLeft = Math.max(8, Math.round((area.w - cw) / 2));
        const cTop = CONNECT_PANEL_TOP;
        if (cp) {
            cp.style.width = cw + 'px';
            cp.style.left = cLeft + 'px';
            cp.style.top = cTop + 'px';
            cp.style.height = '';
        }

        // Dispositivos (red): arriba a la izquierda, junto al video.
        const devices = document.getElementById('devices-panel');
        if (devices) {
            devices.style.width = '402px';
            devices.style.left = pad + 'px';
            devices.style.top = pad + 'px';
            devices.style.height = '';
        }

        // Fila inferior de 5 columnas:
        // [Cámara + Monitoreo] [Imagen] [Belleza] [Audio del teléfono] [VCam + Overlays]
        const colIds = ['camera-ctrl-panel', 'image-ctrl-panel', 'beauty-panel', 'audio-panel', 'vcam-panel', 'stats-panel', 'overlay-panel'];
        for (const id of colIds) {
            const el = document.getElementById(id);
            if (!el) continue;
            el.style.width = panelW + 'px';
            el.style.height = '';
        }
        const hOf = (id) => {
            const el = document.getElementById(id);
            return el ? (el.offsetHeight || 0) : 0;
        };
        const cameraH = hOf('camera-ctrl-panel');
        const statsH = hOf('stats-panel');
        const vcamH = hOf('vcam-panel');
        const overlayH = hOf('overlay-panel');
        const audioH = hOf('audio-panel');
        const colSpan = Math.max(cameraH + gap + statsH, audioH, vcamH + gap + overlayH);

        let rowTop = Math.min(655, area.h - pad - colSpan);
        rowTop = clampNum(rowTop, 0, Math.max(0, area.h - pad - 280));

        // Video: centrado arriba; su borde inferior toca justo la fila inferior.
        let vpH = Math.max(200, rowTop - cTop - gap);
        let vpw = Math.round(vpH * 16 / 9);
        if (vpw > area.w - pad * 2) {
            vpw = area.w - pad * 2;
            vpH = Math.round(vpw * 9 / 16);
        }
        const vLeft = Math.max(8, Math.round((area.w - vpw) / 2));
        assign('video-panel', vLeft, cTop, vpw, vpH);

        assign('camera-ctrl-panel', colX(0), rowTop, panelW, null);
        assign('stats-panel', colX(0), rowTop + cameraH + gap, panelW, null);
        assign('image-ctrl-panel', colX(1), rowTop, panelW, area.h - pad - rowTop);
        assign('beauty-panel', colX(2), rowTop, panelW, area.h - pad - rowTop);
        // Audio y Overlays: largos hasta abajo
        assign('audio-panel', colX(3), rowTop, panelW, area.h - pad - rowTop);
        assign('vcam-panel', colX(4), rowTop, panelW, null);
        const ovTop = rowTop + vcamH + gap;
        assign('overlay-panel', colX(4), ovTop, panelW, area.h - pad - ovTop);
    }

    function saveLayout() {
        const area = getWindowArea();
        // Nunca guardar un layout medido antes de que #main tenga tamaño:
        // dejaría una base 0x0 y el arranque quedaría descuadrado.
        if (!(area.w > 80 && area.h > 80)) return;
        const out = {};
        // Todo lo visible = canónico * escala única actual: al guardar se
        // divide por esa misma escala y lo guardado siempre es canónico.
        // Así el ciclo guardar→cargar es exacto y reversible.
        const base = state.layoutBase;
        if (base && base.w) {
            out._ref = { w: base.w, h: base.h };
            const area = getWindowArea();
            state.lastAreaW = area.w; state.lastAreaH = area.h;
            const s = currentLayoutScale() || 1;
            document.querySelectorAll('.win').forEach(el => {
                const w = parseFloat(el.style.width) || 0;
                if (!w) return;
                const h = el.style.height ? (parseFloat(el.style.height) || 0) : null;
                out[el.id] = {
                    x: (parseFloat(el.style.left) || 0) / s,
                    y: (parseFloat(el.style.top) || 0) / s,
                    w: w / s,
                    h: h ? h / s : null
                };
            });
        } else {
            // Sin base definida (primer arranque o reset): se toma el área actual
            // como referencia.
            const area = getWindowArea();
            state.layoutBase = { w: area.w, h: area.h };
            state.lastAreaW = area.w; state.lastAreaH = area.h;
            out._ref = { w: area.w, h: area.h };
            document.querySelectorAll('.win').forEach(el => {
                const w = parseFloat(el.style.width) || 0;
                if (!w) return;
                out[el.id] = {
                    x: parseFloat(el.style.left) || 0,
                    y: parseFloat(el.style.top) || 0,
                    w: w,
                    h: el.style.height ? (parseFloat(el.style.height) || 0) : null
                };
            });
        }
        try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(out)); } catch (e) {}
        try { localStorage.setItem(LAYOUT_VER_KEY, String(LAYOUT_VER)); } catch (e) {}
    }

    function loadLayout() {
        // Migración por renombre PhoneCam → Lensvia: conserva la posición y
        // el tamaño que ya tenías guardados con las claves anteriores.
        // Se aplica una sola vez; después manda tu layout actual.
        try {
            if (!localStorage.getItem('lensvia-migrated-from-phonecam')) {
                const oldL = localStorage.getItem('phonecam-layout');
                if (oldL) {
                    localStorage.setItem(LAYOUT_KEY, oldL);
                    const oldV = localStorage.getItem('phonecam-layout-v');
                    if (oldV) localStorage.setItem(LAYOUT_VER_KEY, oldV);
                }
                const oldT = localStorage.getItem('phonecam-theme');
                if (oldT && !localStorage.getItem('lensvia-theme')) {
                    localStorage.setItem('lensvia-theme', oldT);
                }
                localStorage.setItem('lensvia-migrated-from-phonecam', '1');
            }
        } catch (e) {}
        let saved = null;
        try { saved = JSON.parse(localStorage.getItem(LAYOUT_KEY) || 'null'); } catch (e) {}
        // Conserva el layout previo antes de cualquier migración de versión para
        // que un cambio de versión no mueva video ni "conectar teléfono" (ni el resto).
        const prevSaved = saved;
        let useSaved = !!saved;
        if (useSaved) {
            try { useSaved = localStorage.getItem(LAYOUT_VER_KEY) === String(LAYOUT_VER); } catch (e) { useSaved = false; }
            if (!useSaved) {
                try { localStorage.removeItem(LAYOUT_KEY); } catch (e) {}
                saved = null;
            }
        }
        const rrect = () => document.getElementById('main').getBoundingClientRect();
        // Escala ÚNICA (uniforme, sin deformar): lo guardado es canónico y se
        // multiplica por el factor actual. Igual que al guardar: reversible.
        const ref = saved && saved._ref;
        // La base de escala queda fija según el layout guardado; a partir de aquí
        // el resto de redimensiones se anclan a esta composición.
        if (ref && ref.w) state.layoutBase = { w: ref.w, h: ref.h };
        const s = currentLayoutScale();
        const applySavedRect = (el, r) => {
            if (!el || !r || !r.w) return;
            const rect = rrect();
            const rw = r.w * s, rh = r.h * s, rx = r.x * s, ry = r.y * s;
            // Sin piso de ancho: el guardado manda. Solo se acota la posición
            // para que nada quede fuera de la ventana.
            const fitX = (v, w) => clampNum(v, 4, Math.max(4, rect.width - w - 4));
            const fitY = (v, h) => clampNum(v, 4, Math.max(4, rect.height - (h || 40) - 4));
            if (el.id === 'connect-panel') {
                el.style.width = rw + 'px';
                el.style.height = r.h ? rh + 'px' : '';
            } else if (el.id === 'video-panel') {
                el.style.width = rw + 'px';
                el.style.height = r.h ? rh + 'px' : '';
            } else if (el.id === 'audio-panel' || el.id === 'overlay-panel') {
                // Estos dos siempre llegan hasta abajo, salvo que el usuario
                // les haya dado un alto manual (ese sí se respeta).
                el.style.width = rw + 'px';
                el.style.left = fitX(rx, rw) + 'px';
                el.style.top = fitY(ry, rh) + 'px';
                el.style.height = r.h ? rh + 'px' : (() => {
                    const top = parseFloat(el.style.top) || 4;
                    return Math.max(40, rect.height - top - 4) + 'px';
                })();
                return;
            } else {
                el.style.width = rw + 'px';
                el.style.height = r.h ? rh + 'px' : '';
            }
            el.style.left = fitX(rx, rw) + 'px';
            el.style.top = fitY(ry, rh) + 'px';
        };
        defaultLayout();
        // Reaplica el layout previo sobre el nuevo default en migraciones,
        // para que nada se mueva al cambiar la versión... salvo "conectar
        // teléfono", que estrena el diseño ancho y horizontal.
        if (prevSaved && !useSaved) {
            document.querySelectorAll('.win').forEach(el => {
                if (el.id === 'connect-panel') return;
                applySavedRect(el, prevSaved[el.id]);
            });
            saveLayout();
            return;
        }
        if (!useSaved) {
            centerConnectPanelIfUnsaved();
            saveLayout();
            return;
        }
        document.querySelectorAll('.win').forEach(el => {
            const r = saved && saved[el.id];
            if (!r || !r.w) return;
            applySavedRect(el, r);
        });
        centerConnectPanelIfUnsaved();
        saveLayout();
    }

    function centerConnectPanelIfUnsaved() {
        const cp = document.getElementById('connect-panel');
        const saved = (() => { try { return JSON.parse(localStorage.getItem('lensvia-layout') || 'null'); } catch (e) { return null; } })();
        const sr = saved && saved['connect-panel'];
        if (cp && sr && sr.w) return;
        centerConnectPanel();
    }

    function centerConnectPanel() {
        const cp = document.getElementById('connect-panel');
        if (!cp || cp.style.display === 'none') return;
        const main = document.getElementById('main').getBoundingClientRect();
        if (!(main.width > 80) || !(main.height > 80)) return;
        // Se centra horizontalmente y se ancla arriba (no verticalmente),
        // para no tapar los paneles inferiores al arrancar o restaurar.
        // El contenido de adentro se encoge por zoom, así que sigue usable.
        const w = parseFloat(cp.style.width) || cp.offsetWidth || 300;
        const maxH = Math.max(80, main.height - 16);
        const naturalH = cp.scrollHeight || cp.offsetHeight || 420;
        const h = Math.min(naturalH, maxH);
        if (naturalH > maxH) {
            cp.style.maxHeight = maxH + 'px';
            cp.style.overflowY = 'auto';
        } else {
            cp.style.maxHeight = '';
            cp.style.overflowY = '';
        }
        cp.style.left = Math.max(8, Math.round((main.width - w) / 2)) + 'px';
        cp.style.top = Math.max(8, Math.min(CONNECT_PANEL_TOP, main.height - h - 8)) + 'px';
    }

    // Reactive tiling: on drop the windows auto-arrange into two columns
    // (video on one side, control panels stacked on the other), always inside #main.
    function autoArrange(animated) {
        const mainEl = document.getElementById('main');
        const rect = mainEl.getBoundingClientRect();
        const pad = 8;
        const wins = Array.from(document.querySelectorAll('.win')).filter(el => {
            if (!el.id || el.id === 'connect-panel') return false;
            if (el.style.display === 'none') return false;
            if (!el.offsetWidth && !el.offsetHeight) return false;
            return true;
        });
        if (wins.length) {
            if (animated) {
                mainEl.classList.add('arranging');
                setTimeout(() => mainEl.classList.remove('arranging'), 240);
            }
            const videoEl = document.getElementById('video-panel');
            const videoOn = videoEl && wins.indexOf(videoEl) !== -1;

            const place = (el, x, y, w) => {
                el.style.left = Math.round(x) + 'px';
                el.style.top = Math.round(y) + 'px';
                if (w) el.style.width = Math.round(w) + 'px';
            };

            let vw = 0, vh = 0, colX = pad, colBand = rect.width - pad * 2;
            if (videoOn) {
                vw = clampNum(parseFloat(videoEl.style.width) || Math.min(800, rect.width - pad * 2 - 320), 360, Math.max(360, Math.min(Math.floor(rect.width / 2) - pad, rect.width - pad * 2 - 240)));
                vh = clampNum(parseFloat(videoEl.style.height) || (vw * 9 / 16), 120, Math.max(120, Math.min(Math.floor(rect.height / 2) - pad, rect.height - pad * 2)));
                videoEl.style.height = vh + 'px';
                const videoRight = (parseFloat(videoEl.style.left) || pad) > (rect.width - vw) / 2;
                if (videoRight) {
                    colX = pad;
                    colBand = rect.width - pad * 2 - vw - pad;
                    place(videoEl, rect.width - pad - vw, pad, vw);
                } else {
                    colX = pad + vw + pad;
                    colBand = rect.width - pad * 2 - vw - pad;
                    place(videoEl, pad, pad, vw);
                }
            }

            const items = [];
            wins.sort((a, b) => {
                const ay = parseFloat(a.style.top) || 0, by = parseFloat(b.style.top) || 0;
                const ax = parseFloat(a.style.left) || 0, bx = parseFloat(b.style.left) || 0;
                return ay - by || ax - bx;
            });
            for (const el of wins) {
                if (el === videoEl) continue;
                const lo = Math.min(240, Math.max(120, colBand));
                const w = clampNum(parseFloat(el.style.width) || 260, lo, Math.max(lo, colBand));
                el.style.width = w + 'px';
                el.style.height = '';
                items.push({ el, w, h: el.offsetHeight || 90 });
            }

            // Pack the panels into columns that always fit inside the container:
            // one column at natural width when it fits vertically, otherwise
            // narrower columns (min 260px after CSS min-width), but never wider
            // than the space at hand.
            const availH = rect.height - pad * 2;
            const measure = (it, w) => {
                if (it.w !== w || !it.h) {
                    it.el.style.width = w + 'px';
                    it.h = it.el.offsetHeight || 90;
                    it.w = w;
                }
            };
            const colTotalW = (cols) =>
                cols.reduce((s, col) => s + Math.max(...col.items.map(i => i.w)), 0) + (cols.length - 1) * pad;
            const packItems = (band) => {
                let best = null;
                for (let c = 1; c <= items.length; c++) {
                    const colW = clampNum(Math.floor((band - (c - 1) * pad) / c), 260, 480);
                    if (c * colW + (c - 1) * pad > band) break;
                    for (const it of items) measure(it, colW);
                    const colsTry = [];
                    for (let i = 0; i < c; i++) colsTry.push({ items: [], h: 0 });
                    let overflow = false;
                    for (const it of items) {
                        let k = colsTry.findIndex(col => col.h + it.h + pad <= availH);
                        if (k === -1) { k = 0; overflow = true; }
                        colsTry[k].items.push(it);
                        colsTry[k].h += it.h + pad;
                    }
                    best = { cols: colsTry, colW };
                    if (!overflow) return best;
                }
                return best;
            };
            // Band-filling variant: stops when a panel no longer fits, so the
            // remainder can flow into the next free band.
            const packItemsBand = (list, band, capH) => {
                let best = null;
                for (let c = 1; c <= list.length; c++) {
                    const colW = clampNum(Math.floor((band - (c - 1) * pad) / c), 260, 480);
                    if (c * colW + (c - 1) * pad > band) break;
                    for (const it of list) measure(it, colW);
                    const colsTry = [];
                    for (let i = 0; i < c; i++) colsTry.push({ items: [], h: 0 });
                    let used = 0;
                    for (const it of list) {
                        const k = colsTry.findIndex(col => col.h + it.h + pad <= capH);
                        if (k === -1) break;
                        colsTry[k].items.push(it);
                        colsTry[k].h += it.h + pad;
                        used++;
                    }
                    best = { cols: colsTry, colW, used };
                    if (used === list.length) break;
                }
                if (best) for (const it of list) measure(it, best.colW);
                return best;
            };
            const placeCols = (cols, x0, y0) => {
                let x = x0;
                for (const col of cols) {
                    const cw = Math.max(...col.items.map(i => i.w));
                    let y = y0 || pad;
                    for (const it of col.items) {
                        place(it.el, x, y, it.w);
                        y += it.h + pad;
                    }
                    x += cw + pad;
                }
            };

            if (videoOn) {
                let pack = packItems(colBand);
                if (pack) {
                    // If several columns are needed but they don't fit horizontally,
                    // shrink the video to make room, then re-pack.
                    if (pack.cols.length > 1 && colTotalW(pack.cols) > colBand) {
                        const vw2 = clampNum(vw - (colTotalW(pack.cols) - colBand), 360, vw);
                        const newBand = rect.width - pad * 2 - vw2 - pad;
                        if (newBand > pad) {
                            const re = packItems(newBand);
                            if (re && colTotalW(re.cols) <= newBand) {
                                vw = vw2;
                                const videoRight = (parseFloat(videoEl.style.left) || pad) > (rect.width - vw) / 2;
                                colX = videoRight ? pad : pad + vw + pad;
                                videoEl.style.height = Math.round(clampNum(vw * 9 / 16, 120, Math.max(120, Math.min(Math.floor(rect.height / 2) - pad, rect.height - pad * 2)))) + 'px';
                                if (videoRight) place(videoEl, rect.width - pad - vw, pad, vw);
                                else place(videoEl, pad, pad, vw);
                                pack = re;
                            }
                        }
                    }
                    placeCols(pack.cols, colX);
                }
            } else {
                // The connect panel floats wherever it is: pack the control panels
                // into the free bands on either side of it (and below it when the
                // window is narrow) instead of overlapping it.
                const cp = document.getElementById('connect-panel');
                const cpOn = cp && cp.style.display !== 'none' && cp.offsetWidth;
                let allPlaced = false;
                if (cpOn) {
                    const cr = cp.getBoundingClientRect();
                    const cpl = cr.left - rect.left, cpr = cr.right - rect.left;
                    const cpb = cr.bottom - rect.top;
                    const bands = [];
                    if (cpl - pad * 2 >= 80) bands.push({ x: pad, y: pad, w: cpl - pad * 2, h: rect.height - pad * 2 });
                    if (rect.width - cpr - pad * 2 >= 80) bands.push({ x: cpr + pad, y: pad, w: rect.width - cpr - pad * 2, h: rect.height - pad * 2 });
                    const depth = rect.height - cpb - pad * 2;
                    if (depth >= 80) bands.push({ x: pad, y: cpb + pad, w: rect.width - pad * 2, h: depth });
                    bands.sort((a, b) => b.w - a.w || b.h - a.h);
                    let remaining = items.slice();
                    for (const band of bands) {
                        if (!remaining.length) break;
                        const pack = packItemsBand(remaining, band.w, band.h);
                        if (!pack || !pack.used) continue;
                        placeCols(pack.cols, band.x, band.y);
                        remaining = remaining.slice(pack.used);
                    }
                    if (!remaining.length) allPlaced = true;
                }
                if (!allPlaced) {
                    // Not enough room to keep the floating panel clear: dock it
                    // top-center and tile the controls below (the area scrolls).
                    if (cpOn) {
                        const dockW = cp.offsetWidth || 300;
                        place(cp, Math.max(8, Math.round((rect.width - dockW) / 2)), pad, dockW);
                        const pack = packItemsBand(items, rect.width - pad * 2, rect.height - pad * 2);
                        if (pack && pack.used) placeCols(pack.cols, pad, pad + (cp.offsetHeight || 420) + pad);
                    } else {
                        const pack = packItems(colBand);
                        if (pack) placeCols(pack.cols, pad);
                    }
                }
            }
        }
    }

    function raiseWin(el) {
        document.querySelectorAll('.win').forEach(w => w.classList.remove('z-top'));
        el.classList.add('z-top');
    }

    // Quita la selección de todas las ventanas (clic en el fondo o tecla ESC)
    function clearWinSelection() {
        document.querySelectorAll('.win.z-top').forEach(w => w.classList.remove('z-top'));
    }

    function initWinDeselect() {
        const main = document.getElementById('main');
        if (main) {
            main.addEventListener('pointerdown', (e) => {
                if (e.target.closest('.win')) return;
                clearWinSelection();
            });
        }
    }

    // Free-placement collision resolution: keeps the user's positions, but any
    // overlapping window is pushed gently out of the way (always inside #main).
    function resolveOverlaps(animated) {
        const mainEl = document.getElementById('main');
        const rect = mainEl.getBoundingClientRect();
        const pad = 8;
        const els = Array.from(document.querySelectorAll('.win')).filter(el => {
            if (el.style.display === 'none') return false;
            if (!el.offsetWidth && !el.offsetHeight) return false;
            return true;
        });
        if (els.length < 2) return;
        const boxes = els.map(el => {
            const r = el.getBoundingClientRect();
            return { el, x: r.left - rect.left, y: r.top - rect.top, w: el.offsetWidth, h: el.offsetHeight };
        });
        for (const b of boxes) {
            b.x = clampNum(b.x, pad, Math.max(pad, rect.width - b.w - pad));
            b.y = clampNum(b.y, pad, Math.max(pad, rect.height - b.h - pad));
        }
        const pushOut = (mover, fixed) => {
            const ox = Math.min(mover.x + mover.w, fixed.x + fixed.w) - Math.max(mover.x, fixed.x);
            const oy = Math.min(mover.y + mover.h, fixed.y + fixed.h) - Math.max(mover.y, fixed.y);
            if (ox <= 0 || oy <= 0) return false;
            const dx = (ox < oy) ? ox : 0;
            const dy = dx === 0 ? oy : 0;
            const acx = fixed.x + fixed.w / 2, bcx = mover.x + mover.w / 2;
            const acy = fixed.y + fixed.h / 2, bcy = mover.y + mover.h / 2;
            let nx = mover.x, ny = mover.y;
            if (dx) nx = mover.x + (bcx >= acx ? dx : -dx);
            else ny = mover.y + (bcy >= acy ? dy : -dy);
            nx = clampNum(nx, pad, Math.max(pad, rect.width - mover.w - pad));
            ny = clampNum(ny, pad, Math.max(pad, rect.height - mover.h - pad));
            if (nx !== mover.x || ny !== mover.y) {
                mover.x = nx;
                mover.y = ny;
                return true;
            }
            return false;
        };
        for (let pass = 0; pass < 10; pass++) {
            let moved = false;
            for (let i = 0; i < boxes.length; i++) {
                for (let j = i + 1; j < boxes.length; j++) {
                    const a = boxes[i], b = boxes[j];
                    if (Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) <= 0) continue;
                    if (Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) <= 0) continue;
                    let mover = (pass % 2 === 0) ? b : a;
                    if (a.el.id === 'connect-panel') mover = b;
                    else if (b.el.id === 'connect-panel') mover = a;
                    if (pushOut(mover, mover === a ? b : a)) moved = true;
                }
            }
            if (!moved) break;
        }
        if (animated) {
            mainEl.classList.add('arranging');
            setTimeout(() => mainEl.classList.remove('arranging'), 340);
        }
        for (const b of boxes) {
            b.el.style.left = Math.round(b.x) + 'px';
            b.el.style.top = Math.round(b.y) + 'px';
        }
    }

// Magnetic snapping: near edges (or the center) of the app area or of sibling
// windows, the dragged window snaps to alignment (like macOS window movement).
// `sibs` son rects pre-calculados al iniciar el drag: NO se lee el DOM aquí
// para no forzar reflows en cada pixel del movimiento.
function snapDrag(x, y, w, h, main, sibs) {
        const T = 16;
        let sx = x, sy = y;
        const edgeX = [8, main.width - w - 8, Math.round((main.width - w) / 2)];
        for (const ex of edgeX) if (Math.abs(ex - x) <= T) { sx = ex; break; }
        const edgeY = [8, main.height - h - 8, Math.round((main.height - h) / 2)];
        for (const ey of edgeY) if (Math.abs(ey - y) <= T) { sy = ey; break; }
        for (const ob of sibs) {
            const ol = ob.l, ot = ob.t;
            const vertHit = y < ot + ob.h + T && y + h > ot - T;
            if (vertHit) {
                const tx = [ol - w - 8, ol, ol + ob.w + 8, ol + Math.round((ob.w - w) / 2)];
                for (const t of tx) if (Math.abs(t - x) <= T) { sx = t; break; }
            }
            const horizHit = x < ol + ob.w + T && x + w > ol - T;
            if (horizHit) {
                const ty = [ot - h - 8, ot, ot + ob.h + 8, ot + Math.round((ob.h - h) / 2)];
                for (const t of ty) if (Math.abs(t - y) <= T) { sy = t; break; }
            }
        }
        sx = clampNum(sx, 8, Math.max(8, main.width - w - 8));
        sy = clampNum(sy, 8, Math.max(8, main.height - h - 8));
        return { x: sx, y: sy };
    }

    function bindWindowDrag(el) {
        const handle = el.querySelector('.ctrl-header, .window-bar');
        if (!handle) return;
        handle.addEventListener('pointerdown', (e) => {
            if (e.target.closest('button, select, input, textarea, a, label')) return;
            e.preventDefault();
            state.layoutTouched = true;
            document.getElementById('main').classList.remove('arranging');
            raiseWin(el);
            const rect = el.getBoundingClientRect();
            const mainEl = document.getElementById('main');
            const mainRect = mainEl.getBoundingClientRect();
            const dx = e.clientX - rect.left;
            const dy = e.clientY - rect.top;
            let moved = false;
            try { handle.setPointerCapture(e.pointerId); } catch (err) {}
            document.body.classList.add('dragging');
            el.classList.add('win-dragging');
            // Medidas fijas al iniciar: los vecinos no se mueven durante el drag,
            // así no se toca el DOM (cero reflows) hasta soltar.
            const dragW = el.offsetWidth, dragH = el.offsetHeight;
            const sibs = [];
            document.querySelectorAll('.win').forEach(ob => {
                if (ob === el || !ob.id || ob.style.display === 'none' || !ob.offsetWidth) return;
                const r = ob.getBoundingClientRect();
                sibs.push({ l: r.left - mainRect.left, t: r.top - mainRect.top, w: r.width, h: r.height });
            });
            let rafId = 0;
            let lastEv = null;
            const applyMove = () => {
                rafId = 0;
                const ev = lastEv;
                if (!ev) return;
                if (Math.abs(ev.clientX - e.clientX) > 4 || Math.abs(ev.clientY - e.clientY) > 4) moved = true;
                if (!moved) return;
                const bx = clampNum(ev.clientX - dx - mainRect.left, 8, mainRect.width - dragW - 8);
                const by = clampNum(ev.clientY - dy - mainRect.top, 8, mainRect.height - dragH - 8);
                const s = snapDrag(bx, by, dragW, dragH, mainRect, sibs);
                el.style.left = s.x + 'px';
                el.style.top = s.y + 'px';
            };
            const onMove = (ev) => {
                lastEv = ev;
                if (!rafId) rafId = requestAnimationFrame(applyMove);
            };
            const onUp = () => {
                if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
                lastEv = null;
                document.body.classList.remove('dragging');
                el.classList.remove('win-dragging');
                window.removeEventListener('pointermove', onMove);
                window.removeEventListener('pointerup', onUp);
                try { handle.releasePointerCapture(e.pointerId); } catch (err) {}
                if (moved) {
                    resolveOverlaps(true);
                    saveLayout();
                    if (el.id === 'video-panel') captureVideoLandscapeBox();
                }
            };
            window.addEventListener('pointermove', onMove);
            window.addEventListener('pointerup', onUp);
        });
    }

    function bindWindowResize(el) {
        const resizer = el.querySelector('.win-resizer');
        if (!resizer) return;
        resizer.addEventListener('pointerdown', (e) => {
            e.preventDefault();
            e.stopPropagation();
            state.layoutTouched = true;
            document.getElementById('main').classList.remove('arranging');
            raiseWin(el);
            const startW = el.offsetWidth;
            const startH = el.offsetHeight;
            const left = parseFloat(el.style.left) || 0;
            const top = parseFloat(el.style.top) || 0;
            const minW = el.id === 'video-panel' ? 360 : 240;
            const minH = el.id === 'video-panel' ? 200 : 90;
            const px = e.clientX, py = e.clientY;
            const isVideo = el.id === 'video-panel';
            const mainRect = document.getElementById('main').getBoundingClientRect();
            const maxW = isVideo
                ? Math.max(minW, Math.floor(mainRect.width / 2))
                : mainRect.width - left - 8;
            const maxH = isVideo
                ? Math.max(minH, Math.floor(mainRect.height / 2))
                : mainRect.height - top - 8;
            try { resizer.setPointerCapture(e.pointerId); } catch (err) {}
            document.body.classList.add('resizing');
            el.classList.add('win-resizing');
            const onMove = (ev) => {
                const w = clampNum(startW + (ev.clientX - px), minW, maxW);
                const h = clampNum(startH + (ev.clientY - py), minH, maxH);
                el.style.width = w + 'px';
                el.style.height = h + 'px';
            };
            const onUp = () => {
                window.removeEventListener('pointermove', onMove);
                window.removeEventListener('pointerup', onUp);
                try { resizer.releasePointerCapture(e.pointerId); } catch (err) {}
                document.body.classList.remove('resizing');
                el.classList.remove('win-resizing');
                resolveOverlaps(true);
                saveLayout();
                if (isVideo) captureVideoLandscapeBox();
            };
            window.addEventListener('pointermove', onMove);
            window.addEventListener('pointerup', onUp);
        });
    }

    function initWindowControls() {
        const wc = window.winControls || null;
        if (!wc) {
            console.error('[winControls] preload no disponible');
            showToast(t('toast.winControls'), 'error');
        }
        const btnMin = document.getElementById('btn-win-min');
        const btnMax = document.getElementById('btn-win-max');
        const btnClose = document.getElementById('btn-win-close');
        const MAX_GLYPH = '<svg width="10" height="10" viewBox="0 0 10 10"><rect x="0.5" y="0.5" width="9" height="9" fill="none" stroke="currentColor"/></svg>';
        const RESTORE_GLYPH = '<svg width="10" height="10" viewBox="0 0 10 10"><rect x="0.5" y="0.5" width="9" height="9" fill="none" stroke="currentColor"/><rect x="2" y="2" width="7" height="7" fill="rgba(127,127,127,0.35)" stroke="currentColor"/></svg>';
        const applyMaxState = (maximized) => {
            if (btnMax) {
                btnMax.innerHTML = maximized ? RESTORE_GLYPH : MAX_GLYPH;
                btnMax.title = maximized ? t('common.restore') : t('common.maximize');
            }
            document.body.classList.toggle('is-maximized', !!maximized);
        };
        if (btnMin) {
            btnMin.addEventListener('click', (e) => { e.preventDefault(); if (wc) wc.minimize(); });
        }
        if (btnMax) {
            btnMax.addEventListener('click', (e) => { e.preventDefault(); if (wc) wc.toggleMaximize(); });
        }
        if (btnClose) {
            btnClose.addEventListener('click', (e) => { e.preventDefault(); if (wc) wc.close(); else window.close(); });
        }
        if (wc && wc.onMaximized) wc.onMaximized(applyMaxState);
        const header = document.getElementById('header');
        if (header) {
            header.addEventListener('dblclick', (e) => {
                if (e.target.closest('button, a, input, select, textarea, label')) return;
                if (wc) wc.toggleMaximize();
            });
        }
    }

    // Escala única de layout: cajas Y contenido usan el MISMO factor fresco
    // (área actual vs base de diseño), calculado desde lo GUARDADO (canónico),
    // nunca incremental. Así es 100% reversible: al volver al tamaño original,
    // vuelve la escala original exacta.
    function currentLayoutScale() {
        const main = document.getElementById('main');
        if (!main) return 1;
        const r = main.getBoundingClientRect();
        const base = state.layoutBase;
        if (!base || !(base.w > 0) || !(base.h > 0) || !(r.width > 0) || !(r.height > 0)) return 1;
        return clampNum(Math.min(r.width / base.w, r.height / base.h), 0.06, 1.2);
    }

    function readSavedLayout() {
        try { return JSON.parse(localStorage.getItem(LAYOUT_KEY) || 'null'); } catch (e) { return null; }
    }

    // Zoom proporcional del contenido interior con la MISMA escala de las cajas.
    function refreshProportionalZoom() {
        const main = document.getElementById('main');
        if (!main) return;
        main.style.setProperty('--wzoom', currentLayoutScale().toFixed(3));
    }

    // Vuelve al acomodo de fábrica. Se usa al arrancar (para que la app no
    // herede un layout raro de una sesión anterior) y con el botón de restaurar.
    function resetLayoutToDefault() {
        const main = document.getElementById('main');
        if (!main) return false;
        const r = main.getBoundingClientRect();
        if (!(r.width > 80) || !(r.height > 80)) return false;
        try { localStorage.removeItem(LAYOUT_KEY); } catch (e) {}
        try { localStorage.removeItem(LAYOUT_VER_KEY); } catch (e) {}
        state.layoutBase = null;
        state.videoVertical = null;
        state.videoAspect = null;
        state.videoLandscapeBox = null;
        defaultLayout();
        captureVideoLandscapeBox();
        centerConnectPanel();
        saveLayout();
        refreshProportionalZoom();
        return true;
    }

    // Espera a que #main tenga tamaño real antes de aplicar el acomodo. En
    // algunos arranques el primer frame aún mide 0x0 y el layout salía chueco.
    function applyDefaultLayoutOnStart(attempt) {
        const n = attempt || 0;
        if (resetLayoutToDefault()) {
            // El QR y el contenido del panel terminan de cargar después: se
            // vuelve a colocar arriba para que no quede descolocado.
            setTimeout(() => {
                if (!state.layoutTouched && connectPanel && connectPanel.style.display !== 'none') {
                    centerConnectPanel();
                    saveLayout();
                }
            }, 450);
            return;
        }
        if (n < 120) requestAnimationFrame(() => applyDefaultLayoutOnStart(n + 1));
    }

    function initWindows() {
        // Cada arranque empieza con el acomodo predeterminado; no se restaura
        // el layout de la sesión anterior.
        applyDefaultLayoutOnStart();
        initIncomingFormatWatch();
        document.querySelectorAll('.win').forEach(el => {
            bindWindowDrag(el);
            bindWindowResize(el);
        });
        initWinDeselect();
        // Redimensionado proporcional y REVERSIBLE: cada ventana se recalcula
        // desde lo guardado (canónico) con la escala única actual, así al
        // volver al tamaño original todo vuelve exacto. Sin mínimos de ancho:
        // si la ventana principal se hace más angosta, TODO se encoge igual,
        // proporcionalmente (nada se queda bloqueado).
        window.addEventListener('resize', () => {
            const cr = document.getElementById('main').getBoundingClientRect();
            const s = currentLayoutScale();
            const saved = readSavedLayout();
            const canon = (el) => {
                if (saved && saved[el.id] && saved[el.id].w) {
                    const r = saved[el.id];
                    return { x: r.x || 0, y: r.y || 0, w: r.w, h: r.h || 0 };
                }
                return {
                    x: parseFloat(el.style.left) || 8,
                    y: parseFloat(el.style.top) || 8,
                    w: parseFloat(el.style.width) || el.offsetWidth || 240,
                    h: el.style.height ? (parseFloat(el.style.height) || 0) : 0
                };
            };
            document.querySelectorAll('.win').forEach(el => {
                if (el.style.display === 'none') return;
                // Si está oculto solo por CSS (modo "solo conectar"), tampoco se
                // toca ni se guarda: así el layout canónico de esos paneles no se
                // corrompe mientras están ocultos.
                if (!el.offsetParent && el.style.position !== 'fixed') return;
                const c = canon(el);
                const nw = Math.max(24, c.w * s);
                const nh = c.h ? Math.max(20, c.h * s) : 0;
                const nx = clampNum(c.x * s, 4, Math.max(4, cr.width - nw - 4));
                const ny = clampNum(c.y * s, 4, Math.max(4, cr.height - (nh || 40) - 4));
                el.style.left = nx + 'px';
                el.style.top = ny + 'px';
                el.style.width = nw + 'px';
                if (c.h && nh) el.style.height = nh + 'px';
            });
            state.lastAreaW = cr.width; state.lastAreaH = cr.height;
            saveLayout();
            captureVideoLandscapeBox();
            if (state.videoAspect && state.videoVertical) {
                requestAnimationFrame(() => resizeVideoPanel(state.videoAspect));
            }
            refreshProportionalZoom();
        });
        // Guardar la posición/tamaño de las ventanas al cerrar, para que se
        // conserven exactamente como quedaron (estado "restaurar").
        window.addEventListener('beforeunload', saveLayout);
        // ─── Modo "solo conectar" ──────────────────────────────────
        // El botón alterna entre ocultar todo (🙈) y mostrar todo (👁).
        const mainEl = document.getElementById('main');
        const focusBtn = document.getElementById('btn-focus-connect');
        if (focusBtn && mainEl) {
            focusBtn.addEventListener('click', () => {
                setSoloConectar(!mainEl.classList.contains('solo-conectar'));
            });
        }

        const resetBtn = document.getElementById('btn-reset-layout');
        if (resetBtn) resetBtn.addEventListener('click', () => {
            setSoloConectar(false);
            state.layoutTouched = false;
            applyDefaultLayoutOnStart();
        });
    }

    document.addEventListener('DOMContentLoaded', init);

})();
