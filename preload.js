const { contextBridge, ipcRenderer } = require('electron');

// Controles de ventana: se exponen primero y nunca pueden fallar.
contextBridge.exposeInMainWorld('winControls', {
    minimize: () => ipcRenderer.send('win-minimize'),
    toggleMaximize: () => ipcRenderer.send('win-maximize-toggle'),
    close: () => ipcRenderer.send('win-close'),
    onMaximized: (cb) => {
        // Se devuelve la función para desuscribirse: antes cada llamada
        // acumulaba un listener y en sesiones largas filtraban memoria.
        const handler = (_event, maximized) => cb(maximized);
        ipcRenderer.on('win-maximized-changed', handler);
        return () => ipcRenderer.removeListener('win-maximized-changed', handler);
    }
});

// Audio de la computadora (loopback): devuelve el sourceId de pantalla para
// capturarlo con getUserMedia desde la vista.
// La consulta se hace en el proceso principal (main.js) y llega por IPC, en
// lugar de usar desktopCapturer aquí: el preload corre en modo sandbox y desde
// ahí ese módulo no está disponible.
contextBridge.exposeInMainWorld('sysAudio', {
    getScreenSourceId: () => ipcRenderer.invoke('sys-audio-source-id')
});

// Abrir el visor de OBS (o la web móvil) en el navegador del sistema.
// El proceso principal valida que la URL sea del servidor local: nunca se
// abre nada externo enviado por la vista.
contextBridge.exposeInMainWorld('lensviaShell', {
    openLocal: (url) => ipcRenderer.invoke('open-local-url', url),
    setObsUrl: (url) => ipcRenderer.send('obs-url-changed', url)
});
