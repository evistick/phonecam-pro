/**
 * main.js — Lensvia Electron Desktop Application
 * Embeds the Node.js server and provides a native Windows desktop experience
 */

const { app, BrowserWindow, Menu, shell, dialog, ipcMain, desktopCapturer } = require('electron');
const path = require('path');

// La CA y el certificado del servidor viven en la carpeta de datos de la app
// (%APPDATA%\Lensvia\certs): el directorio de instalación suele ser de solo
// lectura (Program Files) y así la app instalada y el desarrollo comparten la
// MISMA CA, que es lo que hace que el iPhone solo tenga que confiar una vez.
process.env.LENSVIA_CERT_DIR = path.join(app.getPath('appData'), 'Lensvia', 'certs');

const { startServer, getPort, getProtocol, LOCAL_IP } = require('./server');

// Prevent Windows GPU process crashes on various hardware configurations.
// Nota: ya NO se usa 'no-sandbox' (el sandbox del sistema queda activo).
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-gpu-compositing');
app.commandLine.appendSwitch('disable-gpu-rasterization');

// ¿La URL apunta a esta misma máquina? Se usa para validar lo que se puede
// abrir desde el panel (nunca se abre una URL externa a mano alzada).
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '::1'];
function isLocalUrl(url) {
    try {
        const h = new URL(url).hostname;
        return LOCAL_HOSTS.includes(h) || /^192\.168\./.test(h) || /^10\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h);
    } catch (e) {
        return false;
    }
}

// Solo se acepta el certificado de la CA que genera el propio Lensvia para su
// servidor local. Antes se ignoraba el error de TODAS las URLs, lo que
// desactiva la protección TLS también frente a sitios externos.
app.on('certificate-error', (event, webContents, url, error, certificate, callback) => {
    if (isLocalUrl(url)) {
        event.preventDefault();
        callback(true);
        return;
    }
    callback(false);
});

let mainWindow = null;
let isAlwaysOnTop = false;
// URL del visor de OBS con la sala ya dentro. La vista la envía al crear la
// sala; el menú la usa para abrirla (antes abría /obs/ sin sala y el visor
// respondía "No room specified").
let obsUrl = null;

const iconPath = path.join(__dirname, 'assets', 'icon.png');

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1300,
        height: 850,
        minWidth: 960,
        minHeight: 620,
        frame: false,
        transparent: true,
        backgroundColor: '#00000000',
        hasShadow: true,
        roundedCorners: true,
        title: 'Lensvia',
        icon: iconPath,
        autoHideMenuBar: false,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            // webSecurity y allowRunningInsecureContent se quedan ACTIVOS: la
            // app carga su UI del servidor local, que no necesita desactivar
            // la seguridad web. Mantenerlos abiertos exponía el renderer a
            // cualquier contenido inyectado.
            webSecurity: true,
            allowRunningInsecureContent: false,
            spellcheck: false
        }
    });

    mainWindow.maximize();

    mainWindow.on('maximize', () => {
        mainWindow.webContents.send('win-maximized-changed', true);
    });
    mainWindow.on('unmaximize', () => {
        mainWindow.webContents.send('win-maximized-changed', false);
    });
    mainWindow.webContents.on('did-finish-load', () => {
        mainWindow.webContents.send('win-maximized-changed', mainWindow.isMaximized());
    });

    const protocol = getProtocol();
    const appUrl = `${protocol}://localhost:${getPort()}/desktop/`;

    mainWindow.loadURL(appUrl);

    // Permisos: solo los que Lensvia necesita de verdad, y solo desde su propio
    // servidor local. Antes se concedía CUALQUIER permiso (cámara, micro,
    // ubicación, portapapeles, notificaciones) a cualquier origen.
    const ALLOWED_PERMISSIONS = new Set([
        'media',              // cámara/micro
        'display-capture',    // captura de pantalla / audio del sistema
        'clipboard-sanitized-write',
        'fullscreen'
    ]);
    mainWindow.webContents.session.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
        const origin = (details && details.origin) || requestingOrigin;
        if (!ALLOWED_PERMISSIONS.has(permission)) return false;
        return !origin || isLocalUrl(origin);
    });
    mainWindow.webContents.session.setPermissionRequestHandler((wc, permission, callback, details) => {
        const origin = details && details.origin;
        const ok = ALLOWED_PERMISSIONS.has(permission) && (!origin || isLocalUrl(origin));
        if (!ok) console.warn(`[permiso] denegado: ${permission}`);
        callback(ok);
    });

    // Build Desktop Application Menu
    const menuTemplate = [
        {
            label: 'Lensvia',
            submenu: [
                {
                    label: '📱 Abrir versión Móvil en navegador',
                    click: () => {
                        shell.openExternal(`${protocol}://${LOCAL_IP}:${getPort()}/mobile/`);
                    }
                },
                {
                    label: '🎬 Abrir fuente OBS en navegador',
                    click: () => {
                        const url = obsUrl || `${protocol}://localhost:${getPort()}/obs/`;
                        shell.openExternal(url);
                    }
                },
                { type: 'separator' },
                {
                    label: '📌 Fijar ventana siempre visible (Always on Top)',
                    type: 'checkbox',
                    checked: isAlwaysOnTop,
                    click: (item) => {
                        isAlwaysOnTop = item.checked;
                        mainWindow.setAlwaysOnTop(isAlwaysOnTop);
                    }
                },
                { type: 'separator' },
                {
                    label: '❌ Salir',
                    accelerator: 'CmdOrCtrl+Q',
                    click: () => {
                        app.quit();
                    }
                }
            ]
        },
        {
            label: 'Ver',
            submenu: [
                { role: 'reload', label: '🔄 Recargar' },
                { role: 'forceReload', label: '⚡ Recargar forzado' },
                // Las herramientas de desarrollo solo se ofrecen cuando la app
                // se ejecuta empaquetada (para soporte). Durante el desarrollo
                // (npm run app) siguen accesibles con F12.
                ...(app.isPackaged ? [{ role: 'toggleDevTools', label: '🛠️ Herramientas de desarrollador' }] : []),
                { type: 'separator' },
                { role: 'resetZoom', label: '🔍 Tamaño normal' },
                { role: 'zoomIn', label: '🔍+ Aumentar zoom' },
                { role: 'zoomOut', label: '🔍- Reducir zoom' },
                { type: 'separator' },
                { role: 'togglefullscreen', label: '⛶ Pantalla completa' }
            ]
        },
        {
            label: 'Ayuda',
            submenu: [
                {
                    label: '📖 Ver Guía y Atajos',
                    click: () => {
                        dialog.showMessageBox(mainWindow, {
                            type: 'info',
                            title: 'Lensvia — Atajos y Ayuda',
                            message: 'Atajos de teclado en el visor:\n\n' +
                                '• F: Pantalla Completa\n' +
                                '• P: Picture-in-Picture\n' +
                                '• S: Captura de Pantalla instantánea (PNG)\n' +
                                '• R: Iniciar / Detener Grabación de Video\n' +
                                '• G: Mostrar / Ocultar Guías de Composición\n' +
                                '• M: Modo Espejo Horizontal\n\n' +
                                'Integración con OBS Studio:\n' +
                                '1. Añade una fuente tipo "Navegador" en OBS.\n' +
                                '2. Pega la URL generada en el panel de Lensvia.\n' +
                                '3. Haz clic en "Iniciar cámara virtual" en OBS.',
                            buttons: ['Entendido']
                        });
                    }
                },
                {
                    label: '🌐 Información de Red',
                    click: () => {
                        dialog.showMessageBox(mainWindow, {
                            type: 'info',
                            title: 'Información de Red',
                            message: `IP Local: ${LOCAL_IP}\nPuerto: ${getPort()}\nProtocolo: ${protocol.toUpperCase()}\n\nURL Móvil: ${protocol}://${LOCAL_IP}:${getPort()}/mobile/`,
                            buttons: ['Cerrar']
                        });
                    }
                }
            ]
        }
    ];

    const menu = Menu.buildFromTemplate(menuTemplate);
    Menu.setApplicationMenu(menu);

    mainWindow.on('closed', () => {
        mainWindow = null;
    });
}

// Single Instance Lock
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
    app.quit();
} else {
    app.on('second-instance', () => {
        if (mainWindow) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.focus();
        }
    });

    // App Lifecycle
    app.whenReady().then(() => {
        startServer(() => {
            createWindow();
        });

        app.on('activate', () => {
            if (BrowserWindow.getAllWindows().length === 0) {
                createWindow();
            }
        });
    });

    app.on('window-all-closed', () => {
        if (process.platform !== 'darwin') {
            app.quit();
        }
    });
}

// ─── Window controls (embedded Windows caption buttons) ──────
ipcMain.on('win-minimize', () => {
    if (mainWindow) mainWindow.minimize();
});

ipcMain.on('win-maximize-toggle', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) {
        mainWindow.unmaximize();
    } else {
        mainWindow.maximize();
    }
});

ipcMain.on('win-close', () => {
    if (mainWindow) mainWindow.close();
});

// Audio del sistema: el sourceId de la pantalla lo pide el renderer, pero la
// consulta a desktopCapturer se hace aquí (el preload va en modo sandbox).
ipcMain.handle('sys-audio-source-id', async () => {
    try {
        const sources = await desktopCapturer.getSources({ types: ['screen'] });
        return sources.length ? sources[0].id : null;
    } catch (err) {
        console.error('[sys-audio] no se pudo obtener la fuente:', err && err.message);
        return null;
    }
});

// La vista comunica la URL del visor de OBS para que el menú la abra.
ipcMain.on('obs-url-changed', (event, url) => {
    if (typeof url === 'string' && isLocalUrl(url)) obsUrl = url;
});

// Abrir una URL en el navegador del sistema: solo se permite la del servidor
// local de Lensvia, nunca direcciones externas.
ipcMain.handle('open-local-url', async (event, url) => {
    if (typeof url !== 'string' || !isLocalUrl(url)) {
        console.warn('[open-local-url] URL no local rechazada:', url);
        return false;
    }
    try {
        await shell.openExternal(url);
        return true;
    } catch (err) {
        console.error('[open-local-url] error:', err && err.message);
        return false;
    }
});
