const { contextBridge, ipcRenderer } = require('electron');

// Controles de ventana: se exponen primero y nunca pueden fallar.
contextBridge.exposeInMainWorld('winControls', {
    minimize: () => ipcRenderer.send('win-minimize'),
    toggleMaximize: () => ipcRenderer.send('win-maximize-toggle'),
    close: () => ipcRenderer.send('win-close'),
    onMaximized: (cb) => {
        ipcRenderer.on('win-maximized-changed', (_event, maximized) => cb(maximized));
    }
});

// Audio de la computadora (loopback): devuelve el sourceId de pantalla
// para capturarlo con getUserMedia desde la vista.
// Aislado en try/catch y con require perezoso: si esto falla, los
// controles de ventana de arriba siguen funcionando igual.
try {
    const { desktopCapturer } = require('electron');
    contextBridge.exposeInMainWorld('sysAudio', {
        getScreenSourceId: async () => {
            const sources = await desktopCapturer.getSources({ types: ['screen'] });
            return sources.length ? sources[0].id : null;
        }
    });
} catch (err) {
    console.error('[preload] sysAudio no disponible:', err);
}