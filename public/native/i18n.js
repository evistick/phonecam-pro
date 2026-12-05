/**
 * i18n.js - Motor de idiomas de Lensvia
 *
 * Un solo archivo con el motor y los diccionarios: la app nativa de iOS
 * empaqueta `public/native` como bundle local (Capacitor), así que necesita
 * su propia copia de este archivo junto a constants.js y webrtc.js.
 *
 * Uso:
 *   LensviaI18n.init();                 // detecta sistema / localStorage
 *   LensviaI18n.t('connect.title');     // traduce
 *   LensviaI18n.setLang('en');          // cambia y guarda
 *   LensviaI18n.applyI18n(document);    // aplica data-i18n al DOM
 *
 * Atributos soportados en el HTML:
 *   data-i18n             -> textContent
 *   data-i18n-html        -> innerHTML (sin variables)
 *   data-i18n-title       -> title
 *   data-i18n-placeholder -> placeholder
 *   data-i18n-aria        -> aria-label
 */
(function (global) {
    'use strict';

    const STORAGE_KEY = 'lensvia-lang';
    // El QR del PC manda la primera vez, pero una vez que la persona elige
    // idioma a mano, esa elección gana sobre el ?lang= de recargas posteriores.
    const MANUAL_KEY = 'lensvia-lang-manual';
    const DEFAULT_LANG = 'es';
    const FALLBACK_LANG = 'en';

    const LANGUAGES = [
        { code: 'es', label: 'Español', badge: 'ES' },
        { code: 'en', label: 'English', badge: 'EN' },
        { code: 'zh-CN', label: '中文（简体）', badge: '中' },
        { code: 'pt-BR', label: 'Português (Brasil)', badge: 'PT' },
        { code: 'ja', label: '日本語', badge: 'JA' }
    ];
    const SUPPORTED = LANGUAGES.map(l => l.code);

    const MESSAGES = {
        es: {
            'app.title': 'Lensvia — Panel de Control',

            'common.restore': 'Restaurar',
            'common.maximize': 'Maximizar',
            'common.minimize': 'Minimizar',
            'common.close': 'Cerrar',

            'header.hidePanels': 'Ocultar los paneles (dejar conectar o video a pantalla completa)',
            'header.showPanels': 'Mostrar todas las ventanas',
            'header.resetLayout': 'Restaurar posición de ventanas',
            'header.theme': 'Cambiar tema',
            'header.lang': 'Idioma',

            'connect.windowTitle': '📡 Conectar teléfono',
            'connect.generating': 'Generando código...',
            'connect.qrAlt': 'Código QR',
            'connect.title': 'Conecta tu teléfono',
            'connect.desc': 'Escanea el QR con tu teléfono para empezar',
            'connect.modeApp': 'Conectar con la App',
            'connect.modeWeb': 'Navegador web',
            'connect.modeTitleApp': 'Escanea con la App de Lensvia',
            'connect.modeTitleWeb': 'Escanea y se abrirá el navegador con la cámara web',
            'connect.roomCode': 'Código de sala',
            'connect.copyCode': 'Copiar código',
            'connect.mobileUrl': 'Dirección móvil',
            'connect.copyUrl': 'Copiar dirección',
            'connect.obsSource': 'Fuente OBS',
            'connect.copyObs': 'Copiar URL de OBS',
            'connect.openObs': 'Abrir el visor de OBS',
            'connect.newRoom': 'Generar nuevo código',

            'video.title': '🎥 Video',
            'video.fullscreen': 'Pantalla completa',
            'video.pip': 'Picture-in-Picture',
            'video.mirrorH': 'Espejo horizontal',
            'video.mirrorV': 'Espejo vertical',
            'video.beautyPc': 'Belleza (PC)',
            'video.screenshot': 'Captura de pantalla',
            'video.record': 'Grabar',
            'video.grid': 'Guías de composición',
            'video.chromaBadge': '🎯 Croma key',

            'devices.title': '📱 Dispositivos en la red',
            'devices.desc': 'Teléfonos conectados a esta sala por la red local.',
            'devices.searching': 'Buscando dispositivos...',
            'devices.empty': 'Sin dispositivos todavía. Escanea el QR con tu teléfono.',
            'devices.inUse': '● EN USO',
            'devices.connected': 'Conectado',
            'devices.battery': ' · Batería {n}%',
            'devices.using': '📱 Usando {name} como cámara',
            'devices.defaultName': 'tu teléfono',
            'devices.app': '· App',
            'devices.web': '· Web',

            'audio.title': '🎧 Audio',
            'audio.noSignal': 'Sin señal',
            'audio.gain': 'Ganancia',
            'audio.clip': 'CLIP',
            'audio.level': 'Nivel:',
            'audio.peak': 'Pico:',
            'audio.mic': 'Micrófono',
            'audio.volume': 'Volumen',
            'audio.phone': '📱 Teléfono',
            'audio.computer': 'Computadora',
            'audio.off': '🔇 APAGADO',
            'audio.live': '📡 EN VIVO',
            'audio.error': '⛔ ERROR',
            'audio.micDefault': 'Micrófono {n}',
            'audio.toastSystemOnly': 'Audio de computadora solo disponible en la app',
            'audio.toastMicFail': 'No se pudo usar ese micrófono',

            'stats.title': '📊 Monitor de Rendimiento',
            'stats.resolution': 'Resolución',
            'stats.fps': 'FPS',
            'stats.bitrate': 'Bitrate',
            'stats.latency': 'Latencia',
            'stats.battery': 'Batería',
            'stats.connection': 'Conexión',

            'camera.title': '📱 Control de Cámara',
            'camera.switch': 'Cambiar cámara',
            'camera.flash': 'Flash',
            'camera.mic': 'Micrófono',
            'camera.micOff': 'Micrófono apagado en el teléfono',
            'camera.resolution': 'Resolución',
            'camera.orientation': 'Orientación',
            'camera.auto': 'Auto',
            'camera.portrait': 'Vertical',
            'camera.landscape': 'Horizontal',

            'image.title': '🖼️ Imagen',
            'image.filter': 'Filtro',
            'image.brightness': 'Brillo',
            'image.contrast': 'Contraste',
            'image.saturation': 'Saturación',

            'filters.none': 'Normal',
            'filters.grayscale': 'Blanco y Negro',
            'filters.sepia': 'Sepia',
            'filters.vintage': 'Vintage',
            'filters.contrast': 'Alto Contraste',
            'filters.invert': 'Negativo',
            'filters.warm': 'Cálido',
            'filters.cool': 'Frío',
            'filters.saturate': 'Saturado',

            'beauty.title': '✨ Belleza',
            'beauty.toggle': 'Filtro de belleza',
            'beauty.smooth': 'Suavizar piel',
            'beauty.glow': 'Blanquear piel',
            'beauty.sharp': 'Nitidez',
            'beauty.on': '✨ Belleza activada',
            'beauty.off': '✨ Belleza desactivada',
            'beauty.pcOn': '✨ Belleza del PC activada',
            'beauty.pcOff': 'Belleza del PC desactivada',

            'overlays.title': '🎨 Overlays',
            'overlays.text': 'Texto Overlay',
            'overlays.placeholder': 'Escribe un texto...',
            'overlays.timestamp': 'Mostrar fecha/hora',
            'overlays.chroma': 'Chroma Key (green screen)',
            'overlays.chromaToast': '🎯 Croma key: el verde se pinta de negro en la cámara virtual y las capturas',

            'vcam.title': '🎥 Cámara Virtual',
            'vcam.descHtml': 'Tu teléfono aparece como <strong id="vcam-device">{device}</strong> en Teams, Zoom y Meet.',
            'vcam.deviceDefault': 'OBS Virtual Camera',
            'vcam.start': '🎥 Activar cámara virtual',
            'vcam.stop': '⏹️ Detener cámara virtual',
            'vcam.statusDefault': 'Selecciona "Lensvia" en tu app de videollamada.',
            'vcam.missingFilter': 'Falta la cámara virtual: instala OBS Studio (Lensvia usa su "Cámara Virtual").',
            'vcam.missingToast': '⚠️ No se encuentra la cámara virtual de OBS',
            'vcam.preparing': 'Preparando cámara virtual...',
            'vcam.active': '✅ Cámara virtual activa ({w}x{h}). Selecciona "{device}" en Teams/Zoom/Meet.',
            'vcam.reconnecting': 'Reconectando cámara virtual...',
            'vcam.stopped': 'Cámara virtual detenida. Selecciona "{device}" en tu app de videollamada.',
            'vcam.startedToast': '🎥 Cámara virtual iniciada',
            'vcam.stoppedToast': '⏹️ Cámara virtual detenida',
            'vcam.needPhone': '📱 Conecta tu teléfono primero',
            'vcam.startError': 'Error al iniciar la cámara virtual',

            'toast.codeCopied': '📋 Código copiado',
            'toast.urlCopied': '📋 URL copiada',
            'toast.obsCopied': '📋 URL de OBS copiada',
            'toast.noRoom': '⚠️ Todavía no hay sala',
            'toast.obsOpenFail': '⚠️ No se pudo abrir el visor',
            'toast.phoneConnected': '📱 Teléfono conectado, iniciando stream...',
            'toast.phoneDisconnected': '📱 Teléfono desconectado. Si se agotó la batería o quedó en segundo plano, abre de nuevo la app del móvil.',
            'toast.pipUnavailable': 'Picture-in-Picture no disponible',
            'toast.screenshotSaved': '📷 Captura guardada',
            'toast.recordLandscape': '🎬 Para grabar, pon el teléfono en horizontal',
            'toast.recordError': 'Error al iniciar grabación',
            'toast.recordSaved': '🎬 Grabación guardada',
            'toast.faceLoading': '⏳ Cargando detector facial…',
            'toast.faceReady': '✅ Detector facial listo',
            'toast.faceError': '❌ No se pudo cargar el detector facial',
            'toast.winControls': '⚠️ Controles de ventana no disponibles: reinicia la app',
            'toast.rotateFail': '⚠️ Este teléfono no pudo girar la cámara a {orientation}',

            'conn.connected': 'Conectado',
            'conn.connecting': 'Conectando...',
            'conn.disconnected': 'Sin conexión'
        },

        en: {
            'app.title': 'Lensvia — Control Panel',

            'common.restore': 'Restore',
            'common.maximize': 'Maximize',
            'common.minimize': 'Minimize',
            'common.close': 'Close',

            'header.hidePanels': 'Hide panels (leave connect or video fullscreen)',
            'header.showPanels': 'Show all windows',
            'header.resetLayout': 'Reset window positions',
            'header.theme': 'Switch theme',
            'header.lang': 'Language',

            'connect.windowTitle': '📡 Connect phone',
            'connect.generating': 'Generating code...',
            'connect.qrAlt': 'QR code',
            'connect.title': 'Connect your phone',
            'connect.desc': 'Scan the QR with your phone to start',
            'connect.modeApp': 'Connect with the App',
            'connect.modeWeb': 'Web browser',
            'connect.modeTitleApp': 'Scan with the Lensvia App',
            'connect.modeTitleWeb': 'Scan and the browser will open with the camera',
            'connect.roomCode': 'Room code',
            'connect.copyCode': 'Copy code',
            'connect.mobileUrl': 'Mobile address',
            'connect.copyUrl': 'Copy address',
            'connect.obsSource': 'OBS source',
            'connect.copyObs': 'Copy OBS URL',
            'connect.openObs': 'Open the OBS viewer',
            'connect.newRoom': 'Generate new code',

            'video.title': '🎥 Video',
            'video.fullscreen': 'Fullscreen',
            'video.pip': 'Picture-in-Picture',
            'video.mirrorH': 'Mirror horizontally',
            'video.mirrorV': 'Mirror vertically',
            'video.beautyPc': 'Beauty (PC)',
            'video.screenshot': 'Screenshot',
            'video.record': 'Record',
            'video.grid': 'Composition guides',
            'video.chromaBadge': '🎯 Chroma key',

            'devices.title': '📱 Devices on the network',
            'devices.desc': 'Phones connected to this room on the local network.',
            'devices.searching': 'Searching for devices...',
            'devices.empty': 'No devices yet. Scan the QR with your phone.',
            'devices.inUse': '● IN USE',
            'devices.connected': 'Connected',
            'devices.battery': ' · Battery {n}%',
            'devices.using': '📱 Using {name} as camera',
            'devices.defaultName': 'your phone',
            'devices.app': '· App',
            'devices.web': '· Web',

            'audio.title': '🎧 Audio',
            'audio.noSignal': 'No signal',
            'audio.gain': 'Gain',
            'audio.clip': 'CLIP',
            'audio.level': 'Level:',
            'audio.peak': 'Peak:',
            'audio.mic': 'Microphone',
            'audio.volume': 'Volume',
            'audio.phone': '📱 Phone',
            'audio.computer': 'Computer',
            'audio.off': '🔇 MUTED',
            'audio.live': '📡 LIVE',
            'audio.error': '⛔ ERROR',
            'audio.micDefault': 'Microphone {n}',
            'audio.toastSystemOnly': 'Computer audio is only available in the app',
            'audio.toastMicFail': 'Could not use that microphone',

            'stats.title': '📊 Performance Monitor',
            'stats.resolution': 'Resolution',
            'stats.fps': 'FPS',
            'stats.bitrate': 'Bitrate',
            'stats.latency': 'Latency',
            'stats.battery': 'Battery',
            'stats.connection': 'Connection',

            'camera.title': '📱 Camera Control',
            'camera.switch': 'Switch camera',
            'camera.flash': 'Flash',
            'camera.mic': 'Microphone',
            'camera.micOff': 'Microphone muted on the phone',
            'camera.resolution': 'Resolution',
            'camera.orientation': 'Orientation',
            'camera.auto': 'Auto',
            'camera.portrait': 'Portrait',
            'camera.landscape': 'Landscape',

            'image.title': '🖼️ Image',
            'image.filter': 'Filter',
            'image.brightness': 'Brightness',
            'image.contrast': 'Contrast',
            'image.saturation': 'Saturation',

            'filters.none': 'Normal',
            'filters.grayscale': 'Black & White',
            'filters.sepia': 'Sepia',
            'filters.vintage': 'Vintage',
            'filters.contrast': 'High Contrast',
            'filters.invert': 'Negative',
            'filters.warm': 'Warm',
            'filters.cool': 'Cool',
            'filters.saturate': 'Saturated',

            'beauty.title': '✨ Beauty',
            'beauty.toggle': 'Beauty filter',
            'beauty.smooth': 'Smooth skin',
            'beauty.glow': 'Brighten skin',
            'beauty.sharp': 'Sharpness',
            'beauty.on': '✨ Beauty on',
            'beauty.off': '✨ Beauty off',
            'beauty.pcOn': '✨ PC beauty on',
            'beauty.pcOff': 'PC beauty off',

            'overlays.title': '🎨 Overlays',
            'overlays.text': 'Overlay text',
            'overlays.placeholder': 'Type some text...',
            'overlays.timestamp': 'Show date/time',
            'overlays.chroma': 'Chroma Key (green screen)',
            'overlays.chromaToast': '🎯 Chroma key: green is painted black in the virtual camera and screenshots',

            'vcam.title': '🎥 Virtual Camera',
            'vcam.descHtml': 'Your phone appears as <strong id="vcam-device">{device}</strong> in Teams, Zoom and Meet.',
            'vcam.deviceDefault': 'OBS Virtual Camera',
            'vcam.start': '🎥 Start virtual camera',
            'vcam.stop': '⏹️ Stop virtual camera',
            'vcam.statusDefault': 'Select "Lensvia" in your video call app.',
            'vcam.missingFilter': 'Virtual camera missing: install OBS Studio (Lensvia uses its "Virtual Camera").',
            'vcam.missingToast': '⚠️ OBS virtual camera not found',
            'vcam.preparing': 'Preparing virtual camera...',
            'vcam.active': '✅ Virtual camera active ({w}x{h}). Select "{device}" in Teams/Zoom/Meet.',
            'vcam.reconnecting': 'Reconnecting virtual camera...',
            'vcam.stopped': 'Virtual camera stopped. Select "{device}" in your video call app.',
            'vcam.startedToast': '🎥 Virtual camera started',
            'vcam.stoppedToast': '⏹️ Virtual camera stopped',
            'vcam.needPhone': '📱 Connect your phone first',
            'vcam.startError': 'Failed to start the virtual camera',

            'toast.codeCopied': '📋 Code copied',
            'toast.urlCopied': '📋 URL copied',
            'toast.obsCopied': '📋 OBS URL copied',
            'toast.noRoom': '⚠️ No room yet',
            'toast.obsOpenFail': '⚠️ Could not open the viewer',
            'toast.phoneConnected': '📱 Phone connected, starting stream...',
            'toast.phoneDisconnected': '📱 Phone disconnected. If the battery ran out or it went to the background, open the mobile app again.',
            'toast.pipUnavailable': 'Picture-in-Picture not available',
            'toast.screenshotSaved': '📷 Screenshot saved',
            'toast.recordLandscape': '🎬 To record, turn the phone to landscape',
            'toast.recordError': 'Failed to start recording',
            'toast.recordSaved': '🎬 Recording saved',
            'toast.faceLoading': '⏳ Loading face detector…',
            'toast.faceReady': '✅ Face detector ready',
            'toast.faceError': '❌ Could not load the face detector',
            'toast.winControls': '⚠️ Window controls unavailable: restart the app',
            'toast.rotateFail': '⚠️ This phone could not rotate the camera to {orientation}',

            'conn.connected': 'Connected',
            'conn.connecting': 'Connecting...',
            'conn.disconnected': 'Disconnected'
        },

        'zh-CN': {
            'app.title': 'Lensvia — 控制面板',

            'common.restore': '还原',
            'common.maximize': '最大化',
            'common.minimize': '最小化',
            'common.close': '关闭',

            'header.hidePanels': '隐藏面板（让连接或视频全屏显示）',
            'header.showPanels': '显示所有窗口',
            'header.resetLayout': '恢复窗口位置',
            'header.theme': '切换主题',
            'header.lang': '语言',

            'connect.windowTitle': '📡 连接手机',
            'connect.generating': '正在生成二维码…',
            'connect.qrAlt': '二维码',
            'connect.title': '连接你的手机',
            'connect.desc': '用手机扫描二维码即可开始',
            'connect.modeApp': '使用 App 连接',
            'connect.modeWeb': '网页浏览器',
            'connect.modeTitleApp': '使用 Lensvia App 扫描',
            'connect.modeTitleWeb': '扫描后将在浏览器中打开摄像头',
            'connect.roomCode': '房间代码',
            'connect.copyCode': '复制代码',
            'connect.mobileUrl': '手机地址',
            'connect.copyUrl': '复制地址',
            'connect.obsSource': 'OBS 源',
            'connect.copyObs': '复制 OBS 链接',
            'connect.openObs': '打开 OBS 预览',
            'connect.newRoom': '生成新代码',

            'video.title': '🎥 视频',
            'video.fullscreen': '全屏',
            'video.pip': '画中画',
            'video.mirrorH': '水平镜像',
            'video.mirrorV': '垂直镜像',
            'video.beautyPc': '美颜（电脑）',
            'video.screenshot': '截图',
            'video.record': '录制',
            'video.grid': '构图参考线',
            'video.chromaBadge': '🎯 绿幕抠像',

            'devices.title': '📱 网络中的设备',
            'devices.desc': '通过局域网连接到本房间的手机。',
            'devices.searching': '正在搜索设备…',
            'devices.empty': '暂无设备。用手机扫描二维码。',
            'devices.inUse': '● 使用中',
            'devices.connected': '已连接',
            'devices.battery': ' · 电池 {n}%',
            'devices.using': '📱 正在使用 {name} 作为摄像头',
            'devices.defaultName': '你的手机',
            'devices.app': '· App',
            'devices.web': '· 网页',

            'audio.title': '🎧 音频',
            'audio.noSignal': '无信号',
            'audio.gain': '增益',
            'audio.clip': 'CLIP',
            'audio.level': '电平：',
            'audio.peak': '峰值：',
            'audio.mic': '麦克风',
            'audio.volume': '音量',
            'audio.phone': '📱 手机',
            'audio.computer': '电脑',
            'audio.off': '🔇 已关闭',
            'audio.live': '📡 直播中',
            'audio.error': '⛔ 错误',
            'audio.micDefault': '麦克风 {n}',
            'audio.toastSystemOnly': '电脑音频仅在 App 中可用',
            'audio.toastMicFail': '无法使用该麦克风',

            'stats.title': '📊 性能监视器',
            'stats.resolution': '分辨率',
            'stats.fps': '帧率',
            'stats.bitrate': '码率',
            'stats.latency': '延迟',
            'stats.battery': '电池',
            'stats.connection': '连接',

            'camera.title': '📱 摄像头控制',
            'camera.switch': '切换摄像头',
            'camera.flash': '闪光灯',
            'camera.mic': '麦克风',
            'camera.micOff': '手机上的麦克风已关闭',
            'camera.resolution': '分辨率',
            'camera.orientation': '方向',
            'camera.auto': '自动',
            'camera.portrait': '竖屏',
            'camera.landscape': '横屏',

            'image.title': '🖼️ 图像',
            'image.filter': '滤镜',
            'image.brightness': '亮度',
            'image.contrast': '对比度',
            'image.saturation': '饱和度',

            'filters.none': '正常',
            'filters.grayscale': '黑白',
            'filters.sepia': '复古褐',
            'filters.vintage': '怀旧',
            'filters.contrast': '高对比度',
            'filters.invert': '负片',
            'filters.warm': '暖色',
            'filters.cool': '冷色',
            'filters.saturate': '高饱和',

            'beauty.title': '✨ 美颜',
            'beauty.toggle': '美颜滤镜',
            'beauty.smooth': '磨皮',
            'beauty.glow': '美白',
            'beauty.sharp': '锐化',
            'beauty.on': '✨ 美颜已开启',
            'beauty.off': '✨ 美颜已关闭',
            'beauty.pcOn': '✨ 电脑美颜已开启',
            'beauty.pcOff': '电脑美颜已关闭',

            'overlays.title': '🎨 叠加层',
            'overlays.text': '叠加文字',
            'overlays.placeholder': '输入文字…',
            'overlays.timestamp': '显示日期/时间',
            'overlays.chroma': '绿幕抠像（green screen）',
            'overlays.chromaToast': '🎯 绿幕抠像：虚拟摄像头和截图中绿色会变成黑色',

            'vcam.title': '🎥 虚拟摄像头',
            'vcam.descHtml': '你的手机在 Teams、Zoom 和 Meet 中显示为 <strong id="vcam-device">{device}</strong>。',
            'vcam.deviceDefault': 'OBS Virtual Camera',
            'vcam.start': '🎥 开启虚拟摄像头',
            'vcam.stop': '⏹️ 停止虚拟摄像头',
            'vcam.statusDefault': '在视频通话应用中选择“Lensvia”。',
            'vcam.missingFilter': '缺少虚拟摄像头：请安装 OBS Studio（Lensvia 使用其“虚拟摄像头”）。',
            'vcam.missingToast': '⚠️ 未找到 OBS 虚拟摄像头',
            'vcam.preparing': '正在准备虚拟摄像头…',
            'vcam.active': '✅ 虚拟摄像头已开启（{w}x{h}）。请在 Teams/Zoom/Meet 中选择“{device}”。',
            'vcam.reconnecting': '正在重新连接虚拟摄像头…',
            'vcam.stopped': '虚拟摄像头已停止。请在视频通话应用中选择“{device}”。',
            'vcam.startedToast': '🎥 虚拟摄像头已开启',
            'vcam.stoppedToast': '⏹️ 虚拟摄像头已停止',
            'vcam.needPhone': '📱 请先连接手机',
            'vcam.startError': '启动虚拟摄像头失败',

            'toast.codeCopied': '📋 代码已复制',
            'toast.urlCopied': '📋 链接已复制',
            'toast.obsCopied': '📋 OBS 链接已复制',
            'toast.noRoom': '⚠️ 还没有房间',
            'toast.obsOpenFail': '⚠️ 无法打开预览',
            'toast.phoneConnected': '📱 手机已连接，正在开始推流…',
            'toast.phoneDisconnected': '📱 手机已断开。如果电量耗尽或应用进入后台，请重新打开手机 App。',
            'toast.pipUnavailable': '画中画不可用',
            'toast.screenshotSaved': '📷 截图已保存',
            'toast.recordLandscape': '🎬 录制前请将手机横过来',
            'toast.recordError': '开始录制失败',
            'toast.recordSaved': '🎬 录像已保存',
            'toast.faceLoading': '⏳ 正在加载人脸检测…',
            'toast.faceReady': '✅ 人脸检测已就绪',
            'toast.faceError': '❌ 无法加载人脸检测',
            'toast.winControls': '⚠️ 窗口控制不可用：请重启应用',
            'toast.rotateFail': '⚠️ 该手机无法将摄像头旋转为{orientation}',

            'conn.connected': '已连接',
            'conn.connecting': '正在连接…',
            'conn.disconnected': '未连接'
        },

        'pt-BR': {
            'app.title': 'Lensvia — Painel de Controle',

            'common.restore': 'Restaurar',
            'common.maximize': 'Maximizar',
            'common.minimize': 'Minimizar',
            'common.close': 'Fechar',

            'header.hidePanels': 'Ocultar os painéis (deixar conectar ou vídeo em tela cheia)',
            'header.showPanels': 'Mostrar todas as janelas',
            'header.resetLayout': 'Restaurar posição das janelas',
            'header.theme': 'Trocar tema',
            'header.lang': 'Idioma',

            'connect.windowTitle': '📡 Conectar celular',
            'connect.generating': 'Gerando código...',
            'connect.qrAlt': 'Código QR',
            'connect.title': 'Conecte seu celular',
            'connect.desc': 'Escaneie o QR com o celular para começar',
            'connect.modeApp': 'Conectar com o App',
            'connect.modeWeb': 'Navegador web',
            'connect.modeTitleApp': 'Escaneie com o App Lensvia',
            'connect.modeTitleWeb': 'Escaneie e o navegador abrirá com a câmera',
            'connect.roomCode': 'Código da sala',
            'connect.copyCode': 'Copiar código',
            'connect.mobileUrl': 'Endereço do celular',
            'connect.copyUrl': 'Copiar endereço',
            'connect.obsSource': 'Fonte do OBS',
            'connect.copyObs': 'Copiar URL do OBS',
            'connect.openObs': 'Abrir o visualizador do OBS',
            'connect.newRoom': 'Gerar novo código',

            'video.title': '🎥 Vídeo',
            'video.fullscreen': 'Tela cheia',
            'video.pip': 'Picture-in-Picture',
            'video.mirrorH': 'Espelhar horizontalmente',
            'video.mirrorV': 'Espelhar verticalmente',
            'video.beautyPc': 'Beleza (PC)',
            'video.screenshot': 'Captura de tela',
            'video.record': 'Gravar',
            'video.grid': 'Guias de composição',
            'video.chromaBadge': '🎯 Chroma key',

            'devices.title': '📱 Dispositivos na rede',
            'devices.desc': 'Celulares conectados a esta sala pela rede local.',
            'devices.searching': 'Procurando dispositivos...',
            'devices.empty': 'Nenhum dispositivo ainda. Escaneie o QR com o celular.',
            'devices.inUse': '● EM USO',
            'devices.connected': 'Conectado',
            'devices.battery': ' · Bateria {n}%',
            'devices.using': '📱 Usando {name} como câmera',
            'devices.defaultName': 'seu celular',
            'devices.app': '· App',
            'devices.web': '· Web',

            'audio.title': '🎧 Áudio',
            'audio.noSignal': 'Sem sinal',
            'audio.gain': 'Ganho',
            'audio.clip': 'CLIP',
            'audio.level': 'Nível:',
            'audio.peak': 'Pico:',
            'audio.mic': 'Microfone',
            'audio.volume': 'Volume',
            'audio.phone': '📱 Celular',
            'audio.computer': 'Computador',
            'audio.off': '🔇 DESLIGADO',
            'audio.live': '📡 AO VIVO',
            'audio.error': '⛔ ERRO',
            'audio.micDefault': 'Microfone {n}',
            'audio.toastSystemOnly': 'Áudio do computador só está disponível no app',
            'audio.toastMicFail': 'Não foi possível usar esse microfone',

            'stats.title': '📊 Monitor de Desempenho',
            'stats.resolution': 'Resolução',
            'stats.fps': 'FPS',
            'stats.bitrate': 'Bitrate',
            'stats.latency': 'Latência',
            'stats.battery': 'Bateria',
            'stats.connection': 'Conexão',

            'camera.title': '📱 Controle da Câmera',
            'camera.switch': 'Trocar câmera',
            'camera.flash': 'Flash',
            'camera.mic': 'Microfone',
            'camera.micOff': 'Microfone desligado no celular',
            'camera.resolution': 'Resolução',
            'camera.orientation': 'Orientação',
            'camera.auto': 'Auto',
            'camera.portrait': 'Retrato',
            'camera.landscape': 'Paisagem',

            'image.title': '🖼️ Imagem',
            'image.filter': 'Filtro',
            'image.brightness': 'Brilho',
            'image.contrast': 'Contraste',
            'image.saturation': 'Saturação',

            'filters.none': 'Normal',
            'filters.grayscale': 'Preto e branco',
            'filters.sepia': 'Sépia',
            'filters.vintage': 'Vintage',
            'filters.contrast': 'Alto contraste',
            'filters.invert': 'Negativo',
            'filters.warm': 'Quente',
            'filters.cool': 'Frio',
            'filters.saturate': 'Saturado',

            'beauty.title': '✨ Beleza',
            'beauty.toggle': 'Filtro de beleza',
            'beauty.smooth': 'Suavizar pele',
            'beauty.glow': 'Clarear pele',
            'beauty.sharp': 'Nitidez',
            'beauty.on': '✨ Beleza ativada',
            'beauty.off': '✨ Beleza desativada',
            'beauty.pcOn': '✨ Beleza do PC ativada',
            'beauty.pcOff': 'Beleza do PC desativada',

            'overlays.title': '🎨 Overlays',
            'overlays.text': 'Texto do overlay',
            'overlays.placeholder': 'Digite um texto...',
            'overlays.timestamp': 'Mostrar data/hora',
            'overlays.chroma': 'Chroma Key (green screen)',
            'overlays.chromaToast': '🎯 Chroma key: o verde vira preto na câmera virtual e nas capturas',

            'vcam.title': '🎥 Câmera Virtual',
            'vcam.descHtml': 'Seu celular aparece como <strong id="vcam-device">{device}</strong> no Teams, Zoom e Meet.',
            'vcam.deviceDefault': 'OBS Virtual Camera',
            'vcam.start': '🎥 Ativar câmera virtual',
            'vcam.stop': '⏹️ Parar câmera virtual',
            'vcam.statusDefault': 'Selecione "Lensvia" no seu app de videochamada.',
            'vcam.missingFilter': 'Falta a câmera virtual: instale o OBS Studio (o Lensvia usa a "Câmera Virtual" dele).',
            'vcam.missingToast': '⚠️ Câmera virtual do OBS não encontrada',
            'vcam.preparing': 'Preparando câmera virtual...',
            'vcam.active': '✅ Câmera virtual ativa ({w}x{h}). Selecione "{device}" no Teams/Zoom/Meet.',
            'vcam.reconnecting': 'Reconectando câmera virtual...',
            'vcam.stopped': 'Câmera virtual parada. Selecione "{device}" no seu app de videochamada.',
            'vcam.startedToast': '🎥 Câmera virtual iniciada',
            'vcam.stoppedToast': '⏹️ Câmera virtual parada',
            'vcam.needPhone': '📱 Conecte seu celular primeiro',
            'vcam.startError': 'Falha ao iniciar a câmera virtual',

            'toast.codeCopied': '📋 Código copiado',
            'toast.urlCopied': '📋 URL copiada',
            'toast.obsCopied': '📋 URL do OBS copiada',
            'toast.noRoom': '⚠️ Ainda não há sala',
            'toast.obsOpenFail': '⚠️ Não foi possível abrir o visualizador',
            'toast.phoneConnected': '📱 Celular conectado, iniciando stream...',
            'toast.phoneDisconnected': '📱 Celular desconectado. Se a bateria acabou ou ele foi para segundo plano, abra o app novamente.',
            'toast.pipUnavailable': 'Picture-in-Picture indisponível',
            'toast.screenshotSaved': '📷 Captura salva',
            'toast.recordLandscape': '🎬 Para gravar, coloque o celular na horizontal',
            'toast.recordError': 'Falha ao iniciar a gravação',
            'toast.recordSaved': '🎬 Gravação salva',
            'toast.faceLoading': '⏳ Carregando detector facial…',
            'toast.faceReady': '✅ Detector facial pronto',
            'toast.faceError': '❌ Não foi possível carregar o detector facial',
            'toast.winControls': '⚠️ Controles da janela indisponíveis: reinicie o app',
            'toast.rotateFail': '⚠️ Este celular não conseguiu girar a câmera para {orientation}',

            'conn.connected': 'Conectado',
            'conn.connecting': 'Conectando...',
            'conn.disconnected': 'Sem conexão'
        },

        ja: {
            'app.title': 'Lensvia — コントロールパネル',

            'common.restore': '元に戻す',
            'common.maximize': '最大化',
            'common.minimize': '最小化',
            'common.close': '閉じる',

            'header.hidePanels': 'パネルを隠す（接続または映像を全画面表示）',
            'header.showPanels': 'すべてのウィンドウを表示',
            'header.resetLayout': 'ウィンドウ位置をリセット',
            'header.theme': 'テーマを切り替え',
            'header.lang': '言語',

            'connect.windowTitle': '📡 スマホを接続',
            'connect.generating': 'コードを生成中…',
            'connect.qrAlt': 'QRコード',
            'connect.title': 'スマホを接続',
            'connect.desc': 'スマホでQRコードをスキャンして開始',
            'connect.modeApp': 'アプリで接続',
            'connect.modeWeb': 'ウェブブラウザ',
            'connect.modeTitleApp': 'Lensviaアプリでスキャン',
            'connect.modeTitleWeb': 'スキャンするとブラウザでカメラが開きます',
            'connect.roomCode': 'ルームコード',
            'connect.copyCode': 'コードをコピー',
            'connect.mobileUrl': 'モバイルアドレス',
            'connect.copyUrl': 'アドレスをコピー',
            'connect.obsSource': 'OBSソース',
            'connect.copyObs': 'OBS URLをコピー',
            'connect.openObs': 'OBSビューアを開く',
            'connect.newRoom': '新しいコードを生成',

            'video.title': '🎥 ビデオ',
            'video.fullscreen': '全画面',
            'video.pip': 'ピクチャーインピクチャー',
            'video.mirrorH': '左右反転',
            'video.mirrorV': '上下反転',
            'video.beautyPc': '美肌（PC）',
            'video.screenshot': 'スクリーンショット',
            'video.record': '録画',
            'video.grid': '構図ガイド',
            'video.chromaBadge': '🎯 クロマキー',

            'devices.title': '📱 ネットワーク上のデバイス',
            'devices.desc': 'ローカルネットワークでこのルームに接続中のスマホ。',
            'devices.searching': 'デバイスを検索中…',
            'devices.empty': 'デバイスがありません。スマホでQRコードをスキャンしてください。',
            'devices.inUse': '● 使用中',
            'devices.connected': '接続済み',
            'devices.battery': ' · バッテリー {n}%',
            'devices.using': '📱 {name} をカメラとして使用中',
            'devices.defaultName': 'スマホ',
            'devices.app': '· アプリ',
            'devices.web': '· ウェブ',

            'audio.title': '🎧 オーディオ',
            'audio.noSignal': '信号なし',
            'audio.gain': 'ゲイン',
            'audio.clip': 'CLIP',
            'audio.level': 'レベル：',
            'audio.peak': 'ピーク：',
            'audio.mic': 'マイク',
            'audio.volume': '音量',
            'audio.phone': '📱 スマホ',
            'audio.computer': 'パソコン',
            'audio.off': '🔇 オフ',
            'audio.live': '📡 ライブ',
            'audio.error': '⛔ エラー',
            'audio.micDefault': 'マイク {n}',
            'audio.toastSystemOnly': 'パソコンの音声はアプリでのみ利用できます',
            'audio.toastMicFail': 'そのマイクを使用できませんでした',

            'stats.title': '📊 パフォーマンスモニター',
            'stats.resolution': '解像度',
            'stats.fps': 'FPS',
            'stats.bitrate': 'ビットレート',
            'stats.latency': '遅延',
            'stats.battery': 'バッテリー',
            'stats.connection': '接続',

            'camera.title': '📱 カメラ操作',
            'camera.switch': 'カメラ切替',
            'camera.flash': 'フラッシュ',
            'camera.mic': 'マイク',
            'camera.micOff': 'スマホのマイクはオフです',
            'camera.resolution': '解像度',
            'camera.orientation': '向き',
            'camera.auto': '自動',
            'camera.portrait': '縦',
            'camera.landscape': '横',

            'image.title': '🖼️ 画像',
            'image.filter': 'フィルター',
            'image.brightness': '明るさ',
            'image.contrast': 'コントラスト',
            'image.saturation': '彩度',

            'filters.none': '標準',
            'filters.grayscale': 'モノクロ',
            'filters.sepia': 'セピア',
            'filters.vintage': 'ヴィンテージ',
            'filters.contrast': 'ハイコントラスト',
            'filters.invert': 'ネガ',
            'filters.warm': '暖色',
            'filters.cool': '寒色',
            'filters.saturate': '彩度高',

            'beauty.title': '✨ 美肌',
            'beauty.toggle': '美肌フィルター',
            'beauty.smooth': '肌をなめらかに',
            'beauty.glow': '肌を明るく',
            'beauty.sharp': 'シャープネス',
            'beauty.on': '✨ 美肌オン',
            'beauty.off': '✨ 美肌オフ',
            'beauty.pcOn': '✨ PC美肌オン',
            'beauty.pcOff': 'PC美肌オフ',

            'overlays.title': '🎨 オーバーレイ',
            'overlays.text': 'テキスト',
            'overlays.placeholder': 'テキストを入力…',
            'overlays.timestamp': '日時を表示',
            'overlays.chroma': 'クロマキー（グリーンバック）',
            'overlays.chromaToast': '🎯 クロマキー：バーチャルカメラとスクリーンショットでは緑が黒になります',

            'vcam.title': '🎥 バーチャルカメラ',
            'vcam.descHtml': 'スマホは Teams、Zoom、Meet で <strong id="vcam-device">{device}</strong> として表示されます。',
            'vcam.deviceDefault': 'OBS Virtual Camera',
            'vcam.start': '🎥 バーチャルカメラを開始',
            'vcam.stop': '⏹️ バーチャルカメラを停止',
            'vcam.statusDefault': 'ビデオ通話アプリで「Lensvia」を選択してください。',
            'vcam.missingFilter': 'バーチャルカメラがありません：OBS Studio をインストールしてください（Lensvia はその「バーチャルカメラ」を使います）。',
            'vcam.missingToast': '⚠️ OBS のバーチャルカメラが見つかりません',
            'vcam.preparing': 'バーチャルカメラを準備中…',
            'vcam.active': '✅ バーチャルカメラ有効（{w}x{h}）。Teams/Zoom/Meet で「{device}」を選択してください。',
            'vcam.reconnecting': 'バーチャルカメラを再接続中…',
            'vcam.stopped': 'バーチャルカメラを停止しました。ビデオ通話アプリで「{device}」を選択してください。',
            'vcam.startedToast': '🎥 バーチャルカメラを開始しました',
            'vcam.stoppedToast': '⏹️ バーチャルカメラを停止しました',
            'vcam.needPhone': '📱 先にスマホを接続してください',
            'vcam.startError': 'バーチャルカメラの起動に失敗しました',

            'toast.codeCopied': '📋 コードをコピーしました',
            'toast.urlCopied': '📋 URLをコピーしました',
            'toast.obsCopied': '📋 OBS URLをコピーしました',
            'toast.noRoom': '⚠️ まだルームがありません',
            'toast.obsOpenFail': '⚠️ ビューアを開けませんでした',
            'toast.phoneConnected': '📱 スマホを接続しました。ストリームを開始します…',
            'toast.phoneDisconnected': '📱 スマホの接続が切れました。バッテリー切れやバックグラウンド移行の場合は、スマホのアプリを開き直してください。',
            'toast.pipUnavailable': 'ピクチャーインピクチャーは利用できません',
            'toast.screenshotSaved': '📷 スクリーンショットを保存しました',
            'toast.recordLandscape': '🎬 録画するにはスマホを横向きにしてください',
            'toast.recordError': '録画を開始できませんでした',
            'toast.recordSaved': '🎬 録画を保存しました',
            'toast.faceLoading': '⏳ 顔検出を読み込み中…',
            'toast.faceReady': '✅ 顔検出の準備ができました',
            'toast.faceError': '❌ 顔検出を読み込めませんでした',
            'toast.winControls': '⚠️ ウィンドウ操作が利用できません：アプリを再起動してください',
            'toast.rotateFail': '⚠️ このスマホはカメラを{orientation}に回転できませんでした',

            'conn.connected': '接続済み',
            'conn.connecting': '接続中…',
            'conn.disconnected': '未接続'
        }
    };

    // ─── Textos de la app móvil y de la app nativa (iOS) ────
    // Van aparte para que el escritorio no cargue claves que no usa.
    Object.assign(MESSAGES.es, {
        'mobile.title': 'Lensvia — Cámara',

        'trust.title': 'Confía en tu PC',
        'trust.lead': 'Para que Safari permita la cámara, el iPhone tiene que conocer el certificado de tu PC. Es un minuto y solo una vez por PC.',
        'trust.step1': 'Instala el perfil',
        'trust.step1desc': 'Pulsa el botón y acepta la descarga.',
        'trust.install': '⬇️ Instalar perfil',
        'trust.step2': 'Activa la confianza',
        'trust.step2descHtml': '<em>Ajustes › General › VPN y gestión de dispositivos</em> → instala el perfil.<br>Luego <em>Ajustes › General › Información › Ajustes de confianza de certificados</em> → activa <strong>Lensvia Root CA</strong>.',
        'trust.open': '✅ Ya lo hice → abrir la cámara',
        'trust.checking': 'Comprobando el certificado…',
        'trust.checkingRoom': 'Sala {room}. Comprobando el certificado…',
        'trust.notTrusted': 'El certificado todavía no es de confianza: completa los dos pasos de arriba.',

        'mobile.waitingPc': 'Esperando la cámara del PC',
        'mobile.openHint': 'Abre este enlace escaneando el QR de la pantalla del PC',
        'mobile.reconnectPrev': 'Reconectando a la sesión anterior...',
        'mobile.scanQr': 'Escanea el QR del PC para abrir la cámara',
        'mobile.connecting': 'Conectando...',
        'mobile.connectingIp': 'Conectando... verifica la IP, sigo reintentando',
        'mobile.wrongCode': 'Código incorrecto. Vuelve a escanear el QR del PC.',
        'mobile.roomNotFound': 'Sala no encontrada. Vuelve a escanear el QR del PC.',
        'mobile.connectedStarting': 'Conectado, iniciando cámara...',
        'mobile.serverError': 'Error de conexión al servidor',
        'mobile.serverDisconnected': 'Desconectado del servidor',
        'mobile.reconnecting': 'Reconectando...',
        'mobile.roomGone': 'La sala ya no existe. Vuelve a escanear el QR del PC.',
        'mobile.disconnectedRescan': 'Desconectado. Vuelve a escanear el QR del PC.',
        'mobile.noCameraApi': 'Este navegador no da acceso a la cámara. Usa la app de Lensvia.',
        'mobile.cameraFail': 'No se pudo abrir la cámara. Revisa los permisos del navegador.',

        'ctrl.camera': 'Cámara',
        'ctrl.flash': 'Flash',
        'ctrl.mic': 'Mic',
        'ctrl.stats': 'Stats',
        'ctrl.statsTitle': 'Estadísticas',
        'ctrl.beauty': 'Belleza',
        'ctrl.beautyTitle': 'Belleza (activar/desactivar)',
        'ctrl.screen': 'Pantalla',
        'ctrl.screenExit': 'Salir',
        'ctrl.black': 'Negra',
        'ctrl.blackoutTitle': 'Pantalla negra (sigue transmitiendo)',
        'ctrl.show': 'Ver',
        'ctrl.settings': 'Ajustes',

        'settings.title': 'Ajustes de Cámara',
        'settings.language': 'Idioma',
        'settings.beautyDevice': 'Belleza (procesada en el iPhone)',
        'settings.beautyOn': 'Activado',
        'settings.beautyOff': 'Desactivado',
        'settings.zoom': 'Zoom',
        'settings.exposure': 'Exposición',
        'settings.brightness': 'Brillo',
        'settings.contrast': 'Contraste',
        'settings.saturation': 'Saturación',
        'settings.orientation': 'Orientación',
        'settings.micGain': 'Ganancia Mic',
        'settings.disconnect': 'Desconectar',
        'settings.resolutionSent': 'Resolución enviada al PC',

        'blackout.tap': 'Toque para reactivar',
        'toast.noFlash': 'Este dispositivo no tiene flash controlable',
        'toast.fullscreenUnsupported': 'Tu navegador no permite pantalla completa',
        'toast.fullscreenFail': 'No se pudo activar pantalla completa',
        'toast.beautyUnavailable': 'La belleza no está disponible en este navegador',
        'beauty.error': 'Error belleza',
        'filters.bwShort': 'B&N',
        'filters.contrastShort': 'Contraste',

        'native.subtitle': 'Conecta tu iPhone al PC',
        'native.hint': 'La sala se detecta sola al conectar',
        'native.ipLabel': 'IP de tu PC',
        'native.connect': 'Conectar',
        'native.connectingPc': 'Conectando a tu PC...',
        'native.enterIp': 'Ingresa la IP de tu PC',
        'native.roomUpdated': 'Sala actualizada, iniciando cámara...',
        'native.wrongCode': 'Código incorrecto. Revisa la sala en el PC.',
        'native.roomNotFound': 'Sala no encontrada. Revisa la sala en el PC.',
        'native.searchingRoom': 'Buscando la sala del PC...',
        'native.noRoomOpen': 'No hay ninguna sala abierta. Abre Lensvia en el PC y vuelve a entrar.',
        'native.roomFound': 'Sala encontrada, iniciando cámara...',
        'native.roomGone': 'La sala ya no existe. Abre Lensvia en el PC y vuelve a entrar.',
        'native.permissionDenied': 'Permiso denegado. Actívalo en Ajustes › Lensvia › Cámara y micrófono y vuelve a conectar.',
        'native.cameraError': 'Error al acceder a la cámara: {msg}',
        'native.disconnected': 'Desconectado'
    });

    Object.assign(MESSAGES.en, {
        'mobile.title': 'Lensvia — Camera',

        'trust.title': 'Trust your PC',
        'trust.lead': 'For Safari to allow the camera, the iPhone must know your PC certificate. It takes a minute and only once per PC.',
        'trust.step1': 'Install the profile',
        'trust.step1desc': 'Tap the button and accept the download.',
        'trust.install': '⬇️ Install profile',
        'trust.step2': 'Enable trust',
        'trust.step2descHtml': '<em>Settings › General › VPN &amp; Device Management</em> → install the profile.<br>Then <em>Settings › General › About › Certificate Trust Settings</em> → enable <strong>Lensvia Root CA</strong>.',
        'trust.open': '✅ Done → open the camera',
        'trust.checking': 'Checking the certificate…',
        'trust.checkingRoom': 'Room {room}. Checking the certificate…',
        'trust.notTrusted': 'The certificate is not trusted yet: complete the two steps above.',

        'mobile.waitingPc': 'Waiting for the PC camera',
        'mobile.openHint': 'Open this link by scanning the QR on the PC screen',
        'mobile.reconnectPrev': 'Reconnecting to the previous session...',
        'mobile.scanQr': 'Scan the PC QR to open the camera',
        'mobile.connecting': 'Connecting...',
        'mobile.connectingIp': 'Connecting... check the IP, still retrying',
        'mobile.wrongCode': 'Wrong code. Scan the PC QR again.',
        'mobile.roomNotFound': 'Room not found. Scan the PC QR again.',
        'mobile.connectedStarting': 'Connected, starting camera...',
        'mobile.serverError': 'Could not connect to the server',
        'mobile.serverDisconnected': 'Disconnected from the server',
        'mobile.reconnecting': 'Reconnecting...',
        'mobile.roomGone': 'The room no longer exists. Scan the PC QR again.',
        'mobile.disconnectedRescan': 'Disconnected. Scan the PC QR again.',
        'mobile.noCameraApi': 'This browser does not allow camera access. Use the Lensvia app.',
        'mobile.cameraFail': 'Could not open the camera. Check the browser permissions.',

        'ctrl.camera': 'Camera',
        'ctrl.flash': 'Flash',
        'ctrl.mic': 'Mic',
        'ctrl.stats': 'Stats',
        'ctrl.statsTitle': 'Statistics',
        'ctrl.beauty': 'Beauty',
        'ctrl.beautyTitle': 'Beauty (on/off)',
        'ctrl.screen': 'Screen',
        'ctrl.screenExit': 'Exit',
        'ctrl.black': 'Black',
        'ctrl.blackoutTitle': 'Black screen (still streaming)',
        'ctrl.show': 'Show',
        'ctrl.settings': 'Settings',

        'settings.title': 'Camera Settings',
        'settings.language': 'Language',
        'settings.beautyDevice': 'Beauty (processed on the iPhone)',
        'settings.beautyOn': 'On',
        'settings.beautyOff': 'Off',
        'settings.zoom': 'Zoom',
        'settings.exposure': 'Exposure',
        'settings.brightness': 'Brightness',
        'settings.contrast': 'Contrast',
        'settings.saturation': 'Saturation',
        'settings.orientation': 'Orientation',
        'settings.micGain': 'Mic gain',
        'settings.disconnect': 'Disconnect',
        'settings.resolutionSent': 'Resolution sent to the PC',

        'blackout.tap': 'Tap to wake up',
        'toast.noFlash': 'This device has no controllable flash',
        'toast.fullscreenUnsupported': 'Your browser does not allow fullscreen',
        'toast.fullscreenFail': 'Could not enable fullscreen',
        'toast.beautyUnavailable': 'Beauty is not available in this browser',
        'beauty.error': 'Beauty error',
        'filters.bwShort': 'B&W',
        'filters.contrastShort': 'Contrast',

        'native.subtitle': 'Connect your iPhone to the PC',
        'native.hint': 'The room is detected automatically on connect',
        'native.ipLabel': 'Your PC IP',
        'native.connect': 'Connect',
        'native.connectingPc': 'Connecting to your PC...',
        'native.enterIp': 'Enter your PC IP',
        'native.roomUpdated': 'Room updated, starting camera...',
        'native.wrongCode': 'Wrong code. Check the room on the PC.',
        'native.roomNotFound': 'Room not found. Check the room on the PC.',
        'native.searchingRoom': 'Looking for the PC room...',
        'native.noRoomOpen': 'No room is open. Open Lensvia on the PC and try again.',
        'native.roomFound': 'Room found, starting camera...',
        'native.roomGone': 'The room no longer exists. Open Lensvia on the PC and try again.',
        'native.permissionDenied': 'Permission denied. Enable it in Settings › Lensvia › Camera and Microphone and reconnect.',
        'native.cameraError': 'Could not access the camera: {msg}',
        'native.disconnected': 'Disconnected'
    });

    Object.assign(MESSAGES['zh-CN'], {
        'mobile.title': 'Lensvia — 相机',

        'trust.title': '信任你的电脑',
        'trust.lead': '为了让 Safari 允许使用相机，iPhone 需要信任你电脑的证书。只需一分钟，每台电脑一次。',
        'trust.step1': '安装描述文件',
        'trust.step1desc': '点击按钮并接受下载。',
        'trust.install': '⬇️ 安装描述文件',
        'trust.step2': '启用信任',
        'trust.step2descHtml': '<em>设置 › 通用 › VPN 与设备管理</em> → 安装描述文件。<br>然后 <em>设置 › 通用 › 关于本机 › 证书信任设置</em> → 启用 <strong>Lensvia Root CA</strong>。',
        'trust.open': '✅ 已完成 → 打开相机',
        'trust.checking': '正在检查证书…',
        'trust.checkingRoom': '房间 {room}。正在检查证书…',
        'trust.notTrusted': '证书尚未受信任：请完成上面两个步骤。',

        'mobile.waitingPc': '正在等待电脑相机',
        'mobile.openHint': '扫描电脑屏幕上的二维码打开此链接',
        'mobile.reconnectPrev': '正在重新连接上次会话…',
        'mobile.scanQr': '扫描电脑上的二维码以打开相机',
        'mobile.connecting': '正在连接…',
        'mobile.connectingIp': '正在连接…请检查 IP，继续重试',
        'mobile.wrongCode': '代码错误。请重新扫描电脑上的二维码。',
        'mobile.roomNotFound': '未找到房间。请重新扫描电脑上的二维码。',
        'mobile.connectedStarting': '已连接，正在启动相机…',
        'mobile.serverError': '无法连接到服务器',
        'mobile.serverDisconnected': '已与服务器断开连接',
        'mobile.reconnecting': '正在重新连接…',
        'mobile.roomGone': '房间已不存在。请重新扫描电脑上的二维码。',
        'mobile.disconnectedRescan': '已断开。请重新扫描电脑上的二维码。',
        'mobile.noCameraApi': '此浏览器无法访问相机。请使用 Lensvia 应用。',
        'mobile.cameraFail': '无法打开相机。请检查浏览器权限。',

        'ctrl.camera': '相机',
        'ctrl.flash': '闪光灯',
        'ctrl.mic': '麦克风',
        'ctrl.stats': '统计',
        'ctrl.statsTitle': '统计信息',
        'ctrl.beauty': '美颜',
        'ctrl.beautyTitle': '美颜（开/关）',
        'ctrl.screen': '全屏',
        'ctrl.screenExit': '退出',
        'ctrl.black': '黑屏',
        'ctrl.blackoutTitle': '黑屏（仍在传输）',
        'ctrl.show': '显示',
        'ctrl.settings': '设置',

        'settings.title': '相机设置',
        'settings.language': '语言',
        'settings.beautyDevice': '美颜（在 iPhone 上处理）',
        'settings.beautyOn': '已开启',
        'settings.beautyOff': '已关闭',
        'settings.zoom': '变焦',
        'settings.exposure': '曝光',
        'settings.brightness': '亮度',
        'settings.contrast': '对比度',
        'settings.saturation': '饱和度',
        'settings.orientation': '方向',
        'settings.micGain': '麦克风增益',
        'settings.disconnect': '断开连接',
        'settings.resolutionSent': '发送到电脑的分辨率',

        'blackout.tap': '轻触以唤醒',
        'toast.noFlash': '此设备没有可控闪光灯',
        'toast.fullscreenUnsupported': '你的浏览器不支持全屏',
        'toast.fullscreenFail': '无法启用全屏',
        'toast.beautyUnavailable': '此浏览器不支持美颜',
        'beauty.error': '美颜错误',
        'filters.bwShort': '黑白',
        'filters.contrastShort': '对比',

        'native.subtitle': '将 iPhone 连接到电脑',
        'native.hint': '连接时会自动检测房间',
        'native.ipLabel': '电脑 IP',
        'native.connect': '连接',
        'native.connectingPc': '正在连接你的电脑…',
        'native.enterIp': '请输入电脑 IP',
        'native.roomUpdated': '房间已更新，正在启动相机…',
        'native.wrongCode': '代码错误。请在电脑上检查房间。',
        'native.roomNotFound': '未找到房间。请在电脑上检查房间。',
        'native.searchingRoom': '正在查找电脑房间…',
        'native.noRoomOpen': '没有打开的房间。请在电脑上打开 Lensvia 后重试。',
        'native.roomFound': '已找到房间，正在启动相机…',
        'native.roomGone': '房间已不存在。请在电脑上打开 Lensvia 后重试。',
        'native.permissionDenied': '权限被拒绝。请在 设置 › Lensvia › 相机与麦克风 中启用后重新连接。',
        'native.cameraError': '无法访问相机：{msg}',
        'native.disconnected': '已断开'
    });

    Object.assign(MESSAGES['pt-BR'], {
        'mobile.title': 'Lensvia — Câmera',

        'trust.title': 'Confie no seu PC',
        'trust.lead': 'Para o Safari liberar a câmera, o iPhone precisa conhecer o certificado do seu PC. Leva um minuto e é só uma vez por PC.',
        'trust.step1': 'Instale o perfil',
        'trust.step1desc': 'Toque no botão e aceite o download.',
        'trust.install': '⬇️ Instalar perfil',
        'trust.step2': 'Ative a confiança',
        'trust.step2descHtml': '<em>Ajustes › Geral › VPN e Gerenciamento de Dispositivos</em> → instale o perfil.<br>Depois <em>Ajustes › Geral › Sobre › Ajustes de Confiança de Certificados</em> → ative <strong>Lensvia Root CA</strong>.',
        'trust.open': '✅ Já fiz → abrir a câmera',
        'trust.checking': 'Verificando o certificado…',
        'trust.checkingRoom': 'Sala {room}. Verificando o certificado…',
        'trust.notTrusted': 'O certificado ainda não é confiável: conclua os dois passos acima.',

        'mobile.waitingPc': 'Aguardando a câmera do PC',
        'mobile.openHint': 'Abra este link escaneando o QR na tela do PC',
        'mobile.reconnectPrev': 'Reconectando à sessão anterior...',
        'mobile.scanQr': 'Escaneie o QR do PC para abrir a câmera',
        'mobile.connecting': 'Conectando...',
        'mobile.connectingIp': 'Conectando... verifique o IP, continuo tentando',
        'mobile.wrongCode': 'Código incorreto. Escaneie o QR do PC novamente.',
        'mobile.roomNotFound': 'Sala não encontrada. Escaneie o QR do PC novamente.',
        'mobile.connectedStarting': 'Conectado, iniciando câmera...',
        'mobile.serverError': 'Falha ao conectar ao servidor',
        'mobile.serverDisconnected': 'Desconectado do servidor',
        'mobile.reconnecting': 'Reconectando...',
        'mobile.roomGone': 'A sala não existe mais. Escaneie o QR do PC novamente.',
        'mobile.disconnectedRescan': 'Desconectado. Escaneie o QR do PC novamente.',
        'mobile.noCameraApi': 'Este navegador não dá acesso à câmera. Use o app Lensvia.',
        'mobile.cameraFail': 'Não foi possível abrir a câmera. Verifique as permissões do navegador.',

        'ctrl.camera': 'Câmera',
        'ctrl.flash': 'Flash',
        'ctrl.mic': 'Mic',
        'ctrl.stats': 'Stats',
        'ctrl.statsTitle': 'Estatísticas',
        'ctrl.beauty': 'Beleza',
        'ctrl.beautyTitle': 'Beleza (ativar/desativar)',
        'ctrl.screen': 'Tela',
        'ctrl.screenExit': 'Sair',
        'ctrl.black': 'Preta',
        'ctrl.blackoutTitle': 'Tela preta (continua transmitindo)',
        'ctrl.show': 'Ver',
        'ctrl.settings': 'Ajustes',

        'settings.title': 'Ajustes da Câmera',
        'settings.language': 'Idioma',
        'settings.beautyDevice': 'Beleza (processada no iPhone)',
        'settings.beautyOn': 'Ativado',
        'settings.beautyOff': 'Desativado',
        'settings.zoom': 'Zoom',
        'settings.exposure': 'Exposição',
        'settings.brightness': 'Brilho',
        'settings.contrast': 'Contraste',
        'settings.saturation': 'Saturação',
        'settings.orientation': 'Orientação',
        'settings.micGain': 'Ganho do mic',
        'settings.disconnect': 'Desconectar',
        'settings.resolutionSent': 'Resolução enviada ao PC',

        'blackout.tap': 'Toque para reativar',
        'toast.noFlash': 'Este dispositivo não tem flash controlável',
        'toast.fullscreenUnsupported': 'Seu navegador não permite tela cheia',
        'toast.fullscreenFail': 'Não foi possível ativar a tela cheia',
        'toast.beautyUnavailable': 'A beleza não está disponível neste navegador',
        'beauty.error': 'Erro de beleza',
        'filters.bwShort': 'P&B',
        'filters.contrastShort': 'Contraste',

        'native.subtitle': 'Conecte seu iPhone ao PC',
        'native.hint': 'A sala é detectada automaticamente ao conectar',
        'native.ipLabel': 'IP do seu PC',
        'native.connect': 'Conectar',
        'native.connectingPc': 'Conectando ao seu PC...',
        'native.enterIp': 'Digite o IP do seu PC',
        'native.roomUpdated': 'Sala atualizada, iniciando câmera...',
        'native.wrongCode': 'Código incorreto. Verifique a sala no PC.',
        'native.roomNotFound': 'Sala não encontrada. Verifique a sala no PC.',
        'native.searchingRoom': 'Procurando a sala do PC...',
        'native.noRoomOpen': 'Nenhuma sala aberta. Abra o Lensvia no PC e tente novamente.',
        'native.roomFound': 'Sala encontrada, iniciando câmera...',
        'native.roomGone': 'A sala não existe mais. Abra o Lensvia no PC e tente novamente.',
        'native.permissionDenied': 'Permissão negada. Ative em Ajustes › Lensvia › Câmera e Microfone e conecte novamente.',
        'native.cameraError': 'Falha ao acessar a câmera: {msg}',
        'native.disconnected': 'Desconectado'
    });

    Object.assign(MESSAGES.ja, {
        'mobile.title': 'Lensvia — カメラ',

        'trust.title': 'PCを信頼する',
        'trust.lead': 'Safariでカメラを使えるようにするには、iPhoneがPCの証明書を信頼する必要があります。1分ほどで、PCごとに1回だけです。',
        'trust.step1': 'プロファイルをインストール',
        'trust.step1desc': 'ボタンを押してダウンロードを許可します。',
        'trust.install': '⬇️ プロファイルをインストール',
        'trust.step2': '信頼を有効にする',
        'trust.step2descHtml': '<em>設定 › 一般 › VPNとデバイス管理</em> → プロファイルをインストール。<br>次に <em>設定 › 一般 › 情報 › 証明書信頼設定</em> → <strong>Lensvia Root CA</strong> を有効にします。',
        'trust.open': '✅ 完了 → カメラを開く',
        'trust.checking': '証明書を確認中…',
        'trust.checkingRoom': 'ルーム {room}。証明書を確認中…',
        'trust.notTrusted': '証明書はまだ信頼されていません：上の2つの手順を完了してください。',

        'mobile.waitingPc': 'PCのカメラを待機中',
        'mobile.openHint': 'PC画面のQRコードをスキャンしてこのリンクを開きます',
        'mobile.reconnectPrev': '前回のセッションに再接続中…',
        'mobile.scanQr': 'PCのQRコードをスキャンしてカメラを開きます',
        'mobile.connecting': '接続中…',
        'mobile.connectingIp': '接続中…IPを確認してください。再試行を続けます',
        'mobile.wrongCode': 'コードが正しくありません。PCのQRコードを再スキャンしてください。',
        'mobile.roomNotFound': 'ルームが見つかりません。PCのQRコードを再スキャンしてください。',
        'mobile.connectedStarting': '接続しました。カメラを起動中…',
        'mobile.serverError': 'サーバーに接続できません',
        'mobile.serverDisconnected': 'サーバーから切断されました',
        'mobile.reconnecting': '再接続中…',
        'mobile.roomGone': 'ルームはもう存在しません。PCのQRコードを再スキャンしてください。',
        'mobile.disconnectedRescan': '切断されました。PCのQRコードを再スキャンしてください。',
        'mobile.noCameraApi': 'このブラウザはカメラにアクセスできません。Lensviaアプリを使用してください。',
        'mobile.cameraFail': 'カメラを開けませんでした。ブラウザの権限を確認してください。',

        'ctrl.camera': 'カメラ',
        'ctrl.flash': 'フラッシュ',
        'ctrl.mic': 'マイク',
        'ctrl.stats': '統計',
        'ctrl.statsTitle': '統計情報',
        'ctrl.beauty': '美肌',
        'ctrl.beautyTitle': '美肌（オン/オフ）',
        'ctrl.screen': '全画面',
        'ctrl.screenExit': '終了',
        'ctrl.black': '黒画面',
        'ctrl.blackoutTitle': '黒画面（配信は継続）',
        'ctrl.show': '表示',
        'ctrl.settings': '設定',

        'settings.title': 'カメラ設定',
        'settings.language': '言語',
        'settings.beautyDevice': '美肌（iPhoneで処理）',
        'settings.beautyOn': 'オン',
        'settings.beautyOff': 'オフ',
        'settings.zoom': 'ズーム',
        'settings.exposure': '露出',
        'settings.brightness': '明るさ',
        'settings.contrast': 'コントラスト',
        'settings.saturation': '彩度',
        'settings.orientation': '向き',
        'settings.micGain': 'マイクゲイン',
        'settings.disconnect': '切断',
        'settings.resolutionSent': 'PCに送信する解像度',

        'blackout.tap': 'タップで復帰',
        'toast.noFlash': 'このデバイスには制御可能なフラッシュがありません',
        'toast.fullscreenUnsupported': 'このブラウザは全画面表示に対応していません',
        'toast.fullscreenFail': '全画面表示を有効にできませんでした',
        'toast.beautyUnavailable': 'このブラウザでは美肌を利用できません',
        'beauty.error': '美肌エラー',
        'filters.bwShort': 'モノクロ',
        'filters.contrastShort': 'コントラスト',

        'native.subtitle': 'iPhoneをPCに接続',
        'native.hint': '接続時にルームを自動検出します',
        'native.ipLabel': 'PCのIP',
        'native.connect': '接続',
        'native.connectingPc': 'PCに接続中…',
        'native.enterIp': 'PCのIPを入力してください',
        'native.roomUpdated': 'ルームを更新しました。カメラを起動中…',
        'native.wrongCode': 'コードが正しくありません。PCのルームを確認してください。',
        'native.roomNotFound': 'ルームが見つかりません。PCのルームを確認してください。',
        'native.searchingRoom': 'PCのルームを検索中…',
        'native.noRoomOpen': '開いているルームがありません。PCでLensviaを開いて再試行してください。',
        'native.roomFound': 'ルームが見つかりました。カメラを起動中…',
        'native.roomGone': 'ルームはもう存在しません。PCでLensviaを開いて再試行してください。',
        'native.permissionDenied': '権限が拒否されました。設定 › Lensvia › カメラとマイク で有効にして再接続してください。',
        'native.cameraError': 'カメラにアクセスできません：{msg}',
        'native.disconnected': '未接続'
    });

    let currentLang = null;

    function normalizeLang(code) {
        if (!code) return null;
        const raw = String(code).replace('_', '-').toLowerCase();
        if (raw === 'zh' || raw.startsWith('zh-')) return 'zh-CN';
        if (raw === 'pt' || raw.startsWith('pt-')) return 'pt-BR';
        if (raw === 'es' || raw.startsWith('es-')) return 'es';
        if (raw === 'en' || raw.startsWith('en-')) return 'en';
        if (raw === 'ja' || raw.startsWith('ja-')) return 'ja';
        return null;
    }

    function detectLang() {
        const list = (navigator.languages && navigator.languages.length)
            ? navigator.languages
            : [navigator.language || ''];
        for (const item of list) {
            const code = normalizeLang(item);
            if (code) return code;
        }
        return FALLBACK_LANG;
    }

    function readStoredLang() {
        try {
            return normalizeLang(localStorage.getItem(STORAGE_KEY));
        } catch (e) {
            return null;
        }
    }

    function t(key, vars) {
        const lang = currentLang || DEFAULT_LANG;
        const dict = MESSAGES[lang] || MESSAGES[DEFAULT_LANG];
        let text = dict[key];
        if (text === undefined) {
            text = MESSAGES[DEFAULT_LANG][key];
            if (text === undefined) {
                if (global.LENSVIA_I18N_DEBUG) console.warn('[i18n] Falta la clave:', key);
                return key;
            }
        }
        if (!vars) return text;
        return text.replace(/\{(\w+)\}/g, (match, name) => (
            vars[name] !== undefined && vars[name] !== null ? String(vars[name]) : match
        ));
    }

    function applyI18n(root) {
        const scope = root || document;
        scope.querySelectorAll('[data-i18n]').forEach(el => {
            el.textContent = t(el.dataset.i18n);
        });
        scope.querySelectorAll('[data-i18n-html]').forEach(el => {
            el.innerHTML = t(el.dataset.i18nHtml);
        });
        scope.querySelectorAll('[data-i18n-title]').forEach(el => {
            el.title = t(el.dataset.i18nTitle);
        });
        scope.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
            el.placeholder = t(el.dataset.i18nPlaceholder);
        });
        scope.querySelectorAll('[data-i18n-aria]').forEach(el => {
            el.setAttribute('aria-label', t(el.dataset.i18nAria));
        });
        scope.querySelectorAll('[data-i18n-alt]').forEach(el => {
            el.setAttribute('alt', t(el.dataset.i18nAlt));
        });
    }

    function setLang(code, options) {
        const opts = options || {};
        const next = normalizeLang(code) || DEFAULT_LANG;
        currentLang = next;
        document.documentElement.setAttribute('lang', next);
        if (opts.persist !== false) {
            try {
                localStorage.setItem(STORAGE_KEY, next);
                if (opts.manual) localStorage.setItem(MANUAL_KEY, '1');
                else localStorage.removeItem(MANUAL_KEY);
            } catch (e) { /* sin localStorage */ }
        }
        applyI18n(document);
        if (global.LensviaI18n.onChange) {
            try { global.LensviaI18n.onChange(next); } catch (e) { console.warn('[i18n] onChange:', e); }
        }
        document.dispatchEvent(new CustomEvent('lensvia:langchange', { detail: { lang: next } }));
        return next;
    }

    function init() {
        const initial = readStoredLang() || detectLang();
        return setLang(initial, { persist: false });
    }

    function getLang() {
        return currentLang || DEFAULT_LANG;
    }

    function getBadge(code) {
        const lang = code || getLang();
        const entry = LANGUAGES.find(l => l.code === lang);
        return entry ? entry.badge : lang.toUpperCase();
    }

    function hasStoredLang() {
        try { return !!normalizeLang(localStorage.getItem(STORAGE_KEY)); } catch (e) { return false; }
    }

    function isManualLang() {
        try { return localStorage.getItem(MANUAL_KEY) === '1'; } catch (e) { return false; }
    }

    global.LensviaI18n = {
        LANGUAGES,
        SUPPORTED,
        DEFAULT_LANG,
        FALLBACK_LANG,
        detectLang,
        normalizeLang,
        getLang,
        getBadge,
        hasStoredLang,
        isManualLang,
        setLang,
        t,
        applyI18n,
        init
    };
    // Alias corto para el código de la app.
    global.t = t;
})(window);
