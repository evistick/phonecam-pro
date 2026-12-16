// Lensvia — Detección de landmarks de MediaPipe fuera del hilo principal.
// FaceLandmarker.detectForVideo() es síncrono y bloquea 10-25 ms el hilo que
// lo llama; por eso Beauty2 lo ejecuta aquí, en un worker, y el hilo principal
// solo dibuja el frame de 320 px y recibe 468 puntos (x, y).
let landmarker = null;
let delegate = '';
let lastTs = 0;

self.onmessage = async (ev) => {
    const m = ev.data || {};
    if (m.type === 'init') {
        try {
            // Worker clásico: MediaPipe carga su wasm con importScripts(),
            // que los module workers no permiten. El bundle ES se importa
            // dinámicamente (permitido en workers clásicos).
            const base = new URL('./', self.location.href).href;
            const mp = await import(new URL('./vision_bundle.mjs', self.location.href).href);
            const files = await mp.FilesetResolver.forVisionTasks(base + 'wasm');
            let lm = null;
            let detail = '';
            for (const d of ['GPU', 'CPU']) {
                try {
                    lm = await mp.FaceLandmarker.createFromOptions(files, {
                        baseOptions: {
                            modelAssetPath: base + 'face_landmarker.task',
                            delegate: d
                        },
                        runningMode: 'VIDEO',
                        numFaces: 1,
                        minFaceDetectionConfidence: 0.35,
                        minTrackingConfidence: 0.35
                    });
                    delegate = d;
                    break;
                } catch (e) {
                    detail += d + ':' + String((e && e.message) || e) + ' ';
                    lm = null;
                }
            }
            if (!lm) {
                self.postMessage({ type: 'error', error: 'no delegate ' + detail });
                return;
            }
            landmarker = lm;
            self.postMessage({ type: 'ready', delegate });
        } catch (e) {
            self.postMessage({ type: 'error', error: String((e && e.message) || e) });
        }
        return;
    }
    if (m.type === 'frame') {
        const bmp = m.bitmap;
        let out = null;
        let err = '';
        try {
            if (!landmarker) throw new Error('not ready');
            lastTs = Math.max(lastTs + 1, Math.round(performance.now()));
            const res = landmarker.detectForVideo(bmp, lastTs);
            const arr = (res && res.faceLandmarks) || [];
            if (arr.length && arr[0] && arr[0].length) {
                const lm = arr[0];
                out = new Float32Array(lm.length * 2);
                for (let i = 0; i < lm.length; i++) {
                    out[i * 2] = lm[i].x;
                    out[i * 2 + 1] = lm[i].y;
                }
            }
        } catch (e) {
            err = String((e && e.message) || e);
            out = null;
        }
        try { if (bmp && bmp.close) bmp.close(); } catch (e) { /* noop */ }
        self.postMessage(
            { type: 'result', id: m.id, lm: out, error: err },
            out ? [out.buffer] : []
        );
    }
};
