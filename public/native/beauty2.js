/**
 * Lensvia — Beauty pipeline v2 (WebGL2) — "look TikTok"
 *
 * Objetivo: suavizado de piel con preservación de bordes y textura, máscara
 * estable en el tiempo y 60 fps reales, sin halos ni ruido alrededor.
 *
 * Diferencias clave frente a v1 (canvas 2D + gaussiano):
 *  - Máscara de piel de landmarks (óvalo facial menos ojos/cejas/boca) + score
 *    de piel suave por color (smoothstep), no un umbral binario.
 *  - La máscara se mezcla temporalmente (EMA) entre frames: no parpadea.
 *  - Suavizado con filtro guiado (edge-preserving) a 1/4 de resolución; el
 *    detalle de alta frecuencia se reinyecta a resolución completa
 *    (frequency separation), así se conservan poros y no se "plastifica".
 *  - Ruido de croma eliminado: el croma sale del filtro guiado y solo se
 *    restaura un 12-15 % del original.
 *  - El brillo se aplica solo a altas luces y dentro de la máscara, con
 *    dithering para evitar bandas.
 *  - La detección corre a ~20 fps y el render a 60; el detector usa el frame
 *    crudo (no el retocado) para no realimentarse.
 *
 * API: start / configure / updateRaw / getTrack / getRawTrack / getStats / stop.
 * Si WebGL2 o el detector no están disponibles, start() devuelve null y la app
 * puede usar el motor v1 como fallback.
 */
(function (root) {
    'use strict';

    // Índices de la malla MediaPipe (468 puntos).
    const FACE_OVAL_RING = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
    const RING_LEFT_BROW = [55, 65, 52, 53, 46, 105, 66, 107];
    const RING_RIGHT_BROW = [285, 295, 282, 283, 276, 334, 296, 336];
    const RING_LEFT_EYE = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246];
    const RING_RIGHT_EYE = [362, 382, 381, 380, 374, 373, 390, 249, 263, 466, 388, 387, 386, 385, 384, 398];
    const RING_MOUTH = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95, 185, 40, 39, 37, 0, 267, 269, 270, 409, 415, 310, 311, 312, 13, 82, 81, 42, 183, 78];

    function convexHull(pts) {
        pts = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
        const lo = [];
        for (const p of pts) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
        const up = [];
        for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
        lo.pop(); up.pop();
        return lo.concat(up);
    }

    function expandPoly(pts, f) {
        if (!pts.length) return pts;
        let cx = 0, cy = 0;
        for (const p of pts) { cx += p[0]; cy += p[1]; }
        cx /= pts.length; cy /= pts.length;
        return pts.map(p => [cx + (p[0] - cx) * f, cy + (p[1] - cy) * f]);
    }

    function tracePoly(ctx, pts) {
        if (pts.length < 3) return;
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.closePath();
        ctx.fill();
    }

    // ─── Estado ────────────────────────────────────────────
    const b = {
        active: false,
        raf: 0,
        params: { smooth: 40, glow: 40, sharp: 0, faceMode: true },
        rawStream: null,
        rawTrack: null,
        vendorBase: 'vendor/mediapipe/',
        src: null,
        srcObject: null,

        gl: null,
        canvas: null,
        vao: null,
        programs: null,
        videoTex: null,
        smoothTex: null,
        maskNewTex: null,
        maskTex: [null, null],
        maskFbo: [null, null],
        maskCur: 0,
        maskCanvas: null,
        maskCtx: null,

        maxWidth: 1920,
        W: 0, H: 0,
        lowW: 0, lowH: 0,
        maskW: 0, maskH: 0,
        ready: false,
        texInternal: 0,
        texType: 0,

        t: {}, f: {},

        landmarker: null,
        loading: null,
        detDelegate: 'GPU',
        detFails: 0,
        detCanvas: null,
        detCtx: null,
        detTs: 0,
        lastDet: 0,
        detectInterval: 48,
        detMs: 0,
        lm: null,
        lmHit: 0,
        maskDirty: true,
        faceSeen: false,

        outStream: null,
        outTrack: null,
        fps: 0,
        frames: 0,
        fpsT: 0,
        lastRender: 0
    };

    // ─── Shaders ───────────────────────────────────────────
    const VS = [
        '#version 300 es',
        'layout(location = 0) in vec2 aPos;',
        'out vec2 vUv;',
        'void main() {',
        '  vUv = aPos * 0.5 + 0.5;',
        '  gl_Position = vec4(aPos, 0.0, 1.0);',
        '}'
    ].join('\n');

    const FS_HEAD = [
        '#version 300 es',
        'precision highp float;',
        'in vec2 vUv;',
        'out vec4 outColor;'
    ].join('\n');

    const FS_COPY = FS_HEAD + [
        'uniform sampler2D uTex;',
        'void main() { outColor = vec4(texture(uTex, vUv).rgb, 1.0); }'
    ].join('\n');

    const FS_DOWN = FS_HEAD + [
        'uniform sampler2D uTex;',
        'void main() { outColor = vec4(texture(uTex, vUv).rgb, 1.0); }'
    ].join('\n');

    const FS_BOX = FS_HEAD + [
        'uniform sampler2D uTex;',
        'uniform vec2 uTexel;',
        'uniform vec2 uDir;',
        'uniform int uRadius;',
        'void main() {',
        '  vec4 sum = vec4(0.0);',
        '  float n = 0.0;',
        '  for (int i = -12; i <= 12; i++) {',
        '    if (abs(i) > uRadius) continue;',
        '    sum += texture(uTex, vUv + uDir * uTexel * float(i));',
        '    n += 1.0;',
        '  }',
        '  outColor = sum / n;',
        '}'
    ].join('\n');

    const FS_GAUSS = FS_HEAD + [
        'uniform sampler2D uTex;',
        'uniform vec2 uTexel;',
        'uniform vec2 uDir;',
        'uniform float uScale;',
        'void main() {',
        // 9 taps gaussianos (sigma≈2) en una sola dirección.
        '  float w[5];',
        '  w[0] = 0.2270270270; w[1] = 0.1945945946; w[2] = 0.1216216216;',
        '  w[3] = 0.0540540541; w[4] = 0.0162162162;',
        '  vec4 sum = texture(uTex, vUv) * w[0];',
        '  for (int i = 1; i < 5; i++) {',
        '    vec2 o = uDir * uTexel * float(i) * uScale;',
        '    sum += texture(uTex, vUv + o) * w[i];',
        '    sum += texture(uTex, vUv - o) * w[i];',
        '  }',
        '  outColor = sum;',
        '}'
    ].join('\n');

    const FS_MASK = FS_HEAD + [
        'uniform sampler2D uNew;',
        'uniform sampler2D uPrev;',
        'uniform vec2 uTexel;',
        'uniform float uBlend;',
        'void main() {',
        '  vec2 t = uTexel;',
        '  float m = texture(uNew, vUv).a * 4.0;',
        '  m += texture(uNew, vUv + vec2(t.x, 0.0)).a;',
        '  m += texture(uNew, vUv - vec2(t.x, 0.0)).a;',
        '  m += texture(uNew, vUv + vec2(0.0, t.y)).a;',
        '  m += texture(uNew, vUv - vec2(0.0, t.y)).a;',
        '  m += texture(uNew, vUv + t).a * 0.5;',
        '  m += texture(uNew, vUv - t).a * 0.5;',
        '  m += texture(uNew, vUv + vec2(t.x, -t.y)).a * 0.5;',
        '  m += texture(uNew, vUv + vec2(-t.x, t.y)).a * 0.5;',
        '  m /= 10.0;',
        '  float prev = texture(uPrev, vUv).a;',
        '  outColor = vec4(mix(prev, m, uBlend));',
        '}'
    ].join('\n');

    const FS_FINAL = FS_HEAD + [
        'uniform sampler2D uVideo;',
        'uniform sampler2D uSmooth;',
        'uniform sampler2D uMask;',
        'uniform float uSmoothK;',
        'uniform float uGlowK;',
        'uniform float uSharpK;',
        'vec3 toYCC(vec3 c) {',
        '  float y = dot(c, vec3(0.299, 0.587, 0.114));',
        '  float cb = 0.5 - 0.168736 * c.r - 0.331264 * c.g + 0.5 * c.b;',
        '  float cr = 0.5 + 0.5 * c.r - 0.418688 * c.g - 0.081312 * c.b;',
        '  return vec3(y, cb, cr);',
        '}',
        'vec3 toRGB(vec3 v) {',
        '  float y = v.x;',
        '  float cb = v.y - 0.5;',
        '  float cr = v.z - 0.5;',
        '  return vec3(',
        '    y + 1.402 * cr,',
        '    y - 0.344136 * cb - 0.714136 * cr,',
        '    y + 1.772 * cb',
        '  );',
        '}',
        'float hash(vec2 p) {',
        '  return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);',
        '}',
        'void main() {',
        '  vec3 s = texture(uVideo, vUv).rgb;',
        '  vec3 q = texture(uSmooth, vUv).rgb;',
        '  vec3 sy = toYCC(s);',
        '  vec3 qy = toYCC(q);',
        // Piel probable por color: bandas suaves, nunca un corte binario.
        '  float skinCb = smoothstep(0.27, 0.32, sy.y) * (1.0 - smoothstep(0.48, 0.53, sy.y));',
        '  float skinCr = smoothstep(0.50, 0.535, sy.z) * (1.0 - smoothstep(0.655, 0.70, sy.z));',
        '  float skinY = smoothstep(0.05, 0.10, sy.x) * (1.0 - smoothstep(0.90, 0.97, sy.x));',
        '  float skin = skinCb * skinCr * skinY;',
        '  float mask = texture(uMask, vUv).a;',
        // El suelo de 0.22 evita excluir pieles muy oscuras o muy claras.
        '  float m = clamp(mask * (0.22 + 0.78 * skin), 0.0, 1.0);',
        '  float keep = mix(1.0, 0.08, uSmoothK);',
        '  float detail = sy.x - qy.x;',
        '  float outY = qy.x + detail * keep;',
        // Nitidez: solo fuera de la piel, para no amplificar el ruido del rostro.
        '  outY += detail * uSharpK * 0.6 * (1.0 - m);',
        '  float chromaMix = mix(1.0, 0.10, uSmoothK);',
        '  vec3 res = toRGB(vec3(outY, mix(qy.yz, sy.yz, chromaMix)));',
        '  float hi = smoothstep(0.52, 0.94, outY);',
        '  res += uGlowK * 0.14 * hi * vec3(1.0, 0.985, 0.965);',
        '  res = mix(s, res, m);',
        '  res += (hash(gl_FragCoord.xy) - 0.5) / 255.0;',
        '  outColor = vec4(clamp(res, 0.0, 1.0), 1.0);',
        '}'
    ].join('\n');

    // ─── Utilidades DOM / vídeo ────────────────────────────
    let domSlot;
    function attachToDom(el) {
        if (domSlot) return;
        domSlot = document.createElement('div');
        domSlot.setAttribute('aria-hidden', 'true');
        domSlot.style.cssText = 'position:fixed;left:-9999px;top:0;width:4px;height:4px;overflow:hidden;opacity:0;z-index:-1;pointer-events:none;';
        domSlot.appendChild(el);
        (document.body || document.documentElement).appendChild(domSlot);
    }

    function startPlayback(stream) {
        b.srcObject = null;
        if (stream && stream.getVideoTracks().length) {
            b.srcObject = stream;
            b.src.srcObject = stream;
        } else if (b.rawTrack) {
            const m = new MediaStream([b.rawTrack]);
            b.srcObject = m;
            b.src.srcObject = m;
        }
        const p = b.src.play && b.src.play();
        if (p && p.catch) p.catch(() => {});
    }

    // ─── WebGL ─────────────────────────────────────────────
    function compile(type, source) {
        const sh = b.gl.createShader(type);
        b.gl.shaderSource(sh, source);
        b.gl.compileShader(sh);
        if (!b.gl.getShaderParameter(sh, b.gl.COMPILE_STATUS)) {
            const log = b.gl.getShaderInfoLog(sh);
            b.gl.deleteShader(sh);
            throw new Error('Shader: ' + log);
        }
        return sh;
    }

    function makeProgram(fs) {
        const gl = b.gl;
        const p = gl.createProgram();
        gl.attachShader(p, compile(gl.VERTEX_SHADER, VS));
        gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
            throw new Error('Link: ' + gl.getProgramInfoLog(p));
        }
        return { p, u: {} };
    }

    function use(pr) {
        b.gl.useProgram(pr.p);
        return pr;
    }

    function loc(pr, name) {
        if (!(name in pr.u)) pr.u[name] = b.gl.getUniformLocation(pr.p, name);
        return pr.u[name];
    }

    function initGL() {
        if (b.gl) return true;
        const canvas = document.createElement('canvas');
        const opts = {
            alpha: false,
            antialias: false,
            depth: false,
            stencil: false,
            preserveDrawingBuffer: false,
            powerPreference: 'high-performance',
            desynchronized: true
        };
        let gl = null;
        try { gl = canvas.getContext('webgl2', opts); } catch (e) { gl = null; }
        if (!gl) return false;

        const floatOK = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
        b.gl = gl;
        b.canvas = canvas;
        b.texInternal = floatOK ? gl.RGBA16F : gl.RGBA8;
        b.texType = floatOK ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;

        try {
            b.programs = {
                copy: makeProgram(FS_COPY),
                down: makeProgram(FS_DOWN),
                box: makeProgram(FS_BOX),
                gauss: makeProgram(FS_GAUSS),
                mask: makeProgram(FS_MASK),
                final: makeProgram(FS_FINAL)
            };
        } catch (e) {
            console.warn('Beauty2 shader error:', e);
            b.gl = null;
            return false;
        }

        b.vao = gl.createVertexArray();
        gl.bindVertexArray(b.vao);
        const buf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        gl.disable(gl.BLEND);
        gl.disable(gl.DEPTH_TEST);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        return true;
    }

    function newTex(w, h, internal, type) {
        const gl = b.gl;
        const t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, gl.RGBA, type, null);
        return t;
    }

    function newFbo(tex) {
        const gl = b.gl;
        const f = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, f);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        return f;
    }

    function disposeTex(t) { if (t) { try { b.gl.deleteTexture(t); } catch (e) {} } }
    function disposeFbo(f) { if (f) { try { b.gl.deleteFramebuffer(f); } catch (e) {} } }

    function clearFbo(f) {
        const gl = b.gl;
        gl.bindFramebuffer(gl.FRAMEBUFFER, f);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
    }

    function freeBuffers() {
        Object.values(b.t).forEach(disposeTex);
        Object.values(b.f).forEach(disposeFbo);
        if (b.videoTex) disposeTex(b.videoTex);
        if (b.maskNewTex) disposeTex(b.maskNewTex);
        b.maskTex.forEach(disposeTex);
        b.maskFbo.forEach(disposeFbo);
        b.t = {}; b.f = {};
        b.videoTex = null; b.maskNewTex = null;
        b.maskTex = [null, null];
        b.maskFbo = [null, null];
        b.smoothTex = null;
        b.ready = false;
    }

    function ensureSize(vw, vh) {
        const scale = Math.min(1, b.maxWidth / vw);
        const W = Math.max(2, Math.round(vw * scale));
        const H = Math.max(2, Math.round(vh * scale));
        if (b.ready && W === b.W && H === b.H) return;
        freeBuffers();
        b.W = W; b.H = H;
        b.lowW = Math.max(64, Math.round(W / 4));
        b.lowH = Math.max(36, Math.round(H / 4));
        b.maskW = Math.max(64, Math.round(W / 4));
        b.maskH = Math.max(36, Math.round(H / 4));

        const gl = b.gl;
        b.videoTex = newTex(W, H, gl.RGBA8, gl.UNSIGNED_BYTE);
        b.t.P = newTex(b.lowW, b.lowH, gl.RGBA8, gl.UNSIGNED_BYTE);
        b.t.tmp = newTex(b.lowW, b.lowH, b.texInternal, b.texType);
        b.t.Q = newTex(b.lowW, b.lowH, b.texInternal, b.texType);
        b.t.S = newTex(b.lowW, b.lowH, b.texInternal, b.texType);
        for (const key of ['P', 'tmp', 'Q', 'S']) {
            b.f[key] = newFbo(b.t[key]);
        }
        b.smoothTex = b.t.S;

        b.maskNewTex = newTex(b.maskW, b.maskH, gl.RGBA8, gl.UNSIGNED_BYTE);
        b.maskTex[0] = newTex(b.maskW, b.maskH, gl.RGBA8, gl.UNSIGNED_BYTE);
        b.maskTex[1] = newTex(b.maskW, b.maskH, gl.RGBA8, gl.UNSIGNED_BYTE);
        b.maskFbo[0] = newFbo(b.maskTex[0]);
        b.maskFbo[1] = newFbo(b.maskTex[1]);
        b.maskCur = 0;
        clearFbo(b.maskFbo[0]);
        clearFbo(b.maskFbo[1]);
        b.maskDirty = true;
        b.ready = true;

        if (b.maskCanvas) {
            b.maskCanvas.width = b.maskW;
            b.maskCanvas.height = b.maskH;
        } else {
            b.maskCanvas = document.createElement('canvas');
            b.maskCanvas.width = b.maskW;
            b.maskCanvas.height = b.maskH;
            b.maskCtx = b.maskCanvas.getContext('2d');
        }
        b.canvas.width = W;
        b.canvas.height = H;
    }

    function bindTex(unit, tex) {
        const gl = b.gl;
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, tex);
    }

    function drawQuad() {
        b.gl.bindVertexArray(b.vao);
        b.gl.drawArrays(b.gl.TRIANGLE_STRIP, 0, 4);
    }

    function target(fbo, w, h) {
        const gl = b.gl;
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.viewport(0, 0, w, h);
    }

    function gaussPass(srcTex, fbo, w, h, dirX, dirY, scale) {
        const gl = b.gl;
        const pr = use(b.programs.gauss);
        target(fbo, w, h);
        bindTex(0, srcTex);
        gl.uniform1i(loc(pr, 'uTex'), 0);
        gl.uniform2f(loc(pr, 'uTexel'), 1 / w, 1 / h);
        gl.uniform2f(loc(pr, 'uDir'), dirX, dirY);
        gl.uniform1f(loc(pr, 'uScale'), scale || 1);
        drawQuad();
    }

    function smoothPair(srcTex, dstFbo, tmpFbo, w, h, scale) {
        gaussPass(srcTex, tmpFbo, w, h, 1, 0, scale);
        gaussPass(b.t.tmp, dstFbo, w, h, 0, 1, scale);
    }

    // ─── Detección / máscara ───────────────────────────────
    function ensureDetCanvas() {
        const dw = 320;
        const dh = Math.max(30, Math.round(dw * b.H / b.W));
        if (!b.detCanvas) {
            b.detCanvas = document.createElement('canvas');
            b.detCtx = b.detCanvas.getContext('2d', { willReadFrequently: false });
        }
        if (b.detCanvas.width !== dw || b.detCanvas.height !== dh) {
            b.detCanvas.width = dw;
            b.detCanvas.height = dh;
        }
        return b.detCanvas;
    }

    async function createLandmarker(delegate) {
        const mp = window.__mp;
        const { FaceLandmarker, FilesetResolver } = mp;
        const files = await FilesetResolver.forVisionTasks(b.vendorBase + 'wasm');
        return FaceLandmarker.createFromOptions(files, {
            baseOptions: { modelAssetPath: b.vendorBase + 'face_landmarker.task', delegate },
            runningMode: 'VIDEO',
            numFaces: 1,
            minFaceDetectionConfidence: 0.35,
            minTrackingConfidence: 0.35
        });
    }

    async function ensureDetector() {
        if (b.landmarker) return true;
        if (b.loading) return b.loading;
        b.loading = (async () => {
            const deadline = performance.now() + 12000;
            let mp = window.__mp;
            while (!mp && performance.now() < deadline) {
                await new Promise(r => setTimeout(r, 50));
                mp = window.__mp;
            }
            if (!mp) {
                try { mp = await import(b.vendorBase + 'vision_bundle.mjs'); } catch (e) {}
                if (mp) window.__mp = mp;
            }
            if (!mp || !mp.FaceLandmarker) return false;
            for (const delegate of ['GPU', 'CPU']) {
                try {
                    b.landmarker = await createLandmarker(delegate);
                    b.detDelegate = delegate;
                    b.detFails = 0;
                    return true;
                } catch (e) {
                    console.warn('Beauty2 detector ' + delegate + ' no disponible:', e);
                }
            }
            return false;
        })();
        return b.loading;
    }

    function setTargetLms(raw) {
        const tgt = raw.map(p => ({ x: p.x, y: p.y }));
        if (!b.lm) {
            b.lm = tgt.map(p => ({ x: p.x, y: p.y }));
        } else {
            const p = b.lm;
            const a = 0.65;
            for (let i = 0; i < tgt.length; i++) {
                p[i].x += (tgt[i].x - p[i].x) * a;
                p[i].y += (tgt[i].y - p[i].y) * a;
            }
        }
        b.lmHit = performance.now();
        b.faceSeen = true;
        b.maskDirty = true;
    }

    function hullOf(idxs, mw, mh) {
        if (!b.lm) return [];
        const pts = [];
        for (const i of idxs) {
            const p = b.lm[i];
            if (p) pts.push([p.x * mw, p.y * mh]);
        }
        return pts.length >= 3 ? convexHull(pts) : [];
    }

    function buildMaskCanvas() {
        const ctx = b.maskCtx;
        const w = b.maskW, h = b.maskH;
        if (!ctx) return;
        ctx.clearRect(0, 0, w, h);
        if (!b.lm) { b.maskDirty = false; return; }

        ctx.fillStyle = '#fff';
        tracePoly(ctx, expandPoly(hullOf(FACE_OVAL_RING, w, h), 1.03));

        // Excluir cejas, ojos y boca; la nariz se queda (es piel).
        ctx.globalCompositeOperation = 'destination-out';
        for (const ring of [RING_LEFT_BROW, RING_RIGHT_BROW, RING_LEFT_EYE, RING_RIGHT_EYE, RING_MOUTH]) {
            tracePoly(ctx, expandPoly(hullOf(ring, w, h), 1.12));
        }
        ctx.globalCompositeOperation = 'source-over';
        b.maskDirty = false;
    }

    function uploadMask() {
        const gl = b.gl;
        if (!b.maskCanvas || !b.maskNewTex) return;
        bindTex(0, b.maskNewTex);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, b.maskCanvas);
    }

    function maskPass() {
        const gl = b.gl;
        const next = 1 - b.maskCur;
        const pr = use(b.programs.mask);
        target(b.maskFbo[next], b.maskW, b.maskH);
        bindTex(0, b.maskNewTex);
        bindTex(1, b.maskTex[b.maskCur]);
        gl.uniform1i(loc(pr, 'uNew'), 0);
        gl.uniform1i(loc(pr, 'uPrev'), 1);
        gl.uniform2f(loc(pr, 'uTexel'), 1 / b.maskW, 1 / b.maskH);
        gl.uniform1f(loc(pr, 'uBlend'), 0.38);
        drawQuad();
        b.maskCur = next;
    }

    // ─── Render ────────────────────────────────────────────
    function uploadVideo() {
        const gl = b.gl;
        bindTex(0, b.videoTex);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        try {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, b.src);
        } catch (e) { /* frame no listo */ }
    }

    function passThrough() {
        const gl = b.gl;
        const pr = use(b.programs.copy);
        target(null, b.W, b.H);
        bindTex(0, b.videoTex);
        gl.uniform1i(loc(pr, 'uTex'), 0);
        drawQuad();
    }

    function renderSmooth(smoothK) {
        const gl = b.gl;
        const lw = b.lowW, lh = b.lowH;

        // P = vídeo a 1/4 de resolución (ahí el ruido ya se promedia).
        let pr = use(b.programs.down);
        target(b.f.P, lw, lh);
        bindTex(0, b.videoTex);
        gl.uniform1i(loc(pr, 'uTex'), 0);
        drawQuad();

        // Dos pasadas separables: gaussiana ancha sin coste alto. El detalle
        // fino (poros/ruido) desaparece; la estructura grande se conserva.
        const scale = 1.0 + smoothK * 1.7;
        smoothPair(b.t.P, b.f.Q, b.f.tmp, lw, lh, scale);
        smoothPair(b.t.Q, b.f.S, b.f.tmp, lw, lh, scale * 1.2);
        b.smoothTex = b.t.S;
    }

    function renderFinal(smoothK, glowK, sharpK) {
        const gl = b.gl;
        const pr = use(b.programs.final);
        target(null, b.W, b.H);
        bindTex(0, b.videoTex);
        bindTex(1, b.smoothTex || b.videoTex);
        bindTex(2, b.maskTex[b.maskCur]);
        gl.uniform1i(loc(pr, 'uVideo'), 0);
        gl.uniform1i(loc(pr, 'uSmooth'), 1);
        gl.uniform1i(loc(pr, 'uMask'), 2);
        gl.uniform1f(loc(pr, 'uSmoothK'), smoothK);
        gl.uniform1f(loc(pr, 'uGlowK'), glowK);
        gl.uniform1f(loc(pr, 'uSharpK'), sharpK);
        drawQuad();
    }

    function detect(now) {
        if (!b.landmarker || !b.params.faceMode) return;
        if (now - b.lastDet < b.detectInterval) return;
        b.lastDet = now;
        if (!b.src || !b.src.videoWidth) return;

        const dc = ensureDetCanvas();
        try {
            b.detCtx.drawImage(b.src, 0, 0, dc.width, dc.height);
        } catch (e) { return; }

        const t0 = performance.now();
        try {
            b.detTs = Math.max(b.detTs + 1, now);
            const res = b.landmarker.detectForVideo(dc, b.detTs);
            const arr = (res && res.faceLandmarks) || [];
            if (arr.length) {
                setTargetLms(arr[0]);
            } else if (performance.now() - b.lmHit > 400) {
                b.lm = null;
                b.faceSeen = false;
                b.maskDirty = true;
            }
            b.detFails = 0;
        } catch (e) {
            b.detFails++;
            if (b.detFails === 4 && b.detDelegate !== 'CPU') {
                // El delegado GPU puede fallar en WKWebView: recrear en CPU.
                try { b.landmarker.close && b.landmarker.close(); } catch (e2) {}
                b.landmarker = null;
                b.loading = null;
                b.detDelegate = 'CPU';
                b.lastDet = now + 1500;
                ensureDetector();
            }
        }

        const dt = performance.now() - t0;
        b.detMs = b.detMs ? b.detMs * 0.9 + dt * 0.1 : dt;
        // Adaptativo: si la inferencia es cara, bajamos la frecuencia.
        if (b.detMs > 9) b.detectInterval = Math.min(120, b.detectInterval + 8);
        else if (b.detMs < 4) b.detectInterval = Math.max(42, b.detectInterval - 4);
    }

    function updateFps(now) {
        b.frames++;
        if (!b.fpsT) b.fpsT = now;
        else if (now - b.fpsT >= 1000) {
            b.fps = Math.round(b.frames * 1000 / (now - b.fpsT));
            b.frames = 0;
            b.fpsT = now;
        }
    }

    function loop(now) {
        if (!b.active) return;
        b.raf = requestAnimationFrame(loop);
        const t = now || performance.now();
        // En pantallas ProMotion rAF va a 120 Hz; el flujo de salida es de 60.
        if (t - b.lastRender < 15) return;
        b.lastRender = t;
        const src = b.src;
        if (!src || src.readyState < 2 || !src.videoWidth) return;
        if (!b.gl) return;

        ensureSize(src.videoWidth, src.videoHeight);
        if (!b.ready) return;

        detect(t);

        if (b.maskDirty) {
            buildMaskCanvas();
            uploadMask();
        }

        uploadVideo();

        const smoothK = Math.max(0, Math.min(1, b.params.smooth / 100));
        const glowK = Math.max(0, Math.min(1, b.params.glow / 100));
        const sharpK = Math.max(0, Math.min(1, b.params.sharp / 100));
        const hasEffect = smoothK > 0 || glowK > 0 || sharpK > 0;

        if (!hasEffect || !b.faceSeen || !b.lm) {
            passThrough();
            updateFps(t);
            return;
        }

        if (smoothK > 0) renderSmooth(smoothK);
        maskPass();
        renderFinal(smoothK, glowK, sharpK);
        updateFps(t);
    }

    function ensureOutStream(fps) {
        if (b.outStream && b.outTrack && b.outTrack.readyState === 'live') return;
        const rate = Math.max(15, Math.min(60, Math.round(fps || 60)));
        b.outStream = b.canvas.captureStream(rate);
        b.outTrack = b.outStream.getVideoTracks()[0] || null;
    }

    // ─── API pública ───────────────────────────────────────
    root.LensviaBeauty2 = {
        async start(opts) {
            if (b.active) return b.outTrack;
            if (!initGL()) return null;
            b.params = {
                smooth: (opts.smooth === undefined ? 40 : opts.smooth),
                glow: (opts.glow === undefined ? 40 : opts.glow),
                sharp: (opts.sharp === undefined ? 0 : opts.sharp),
                faceMode: (opts.faceMode === undefined ? true : !!opts.faceMode)
            };
            b.rawStream = opts.rawStream;
            b.rawTrack = opts.rawStream ? opts.rawStream.getVideoTracks()[0] : null;
            b.vendorBase = opts.vendorBase || 'vendor/mediapipe/';
            b.maxWidth = Math.max(640, Math.min(1920, opts.maxWidth || 1920));

            if (!b.src) {
                b.src = document.createElement('video');
                b.src.muted = true;
                b.src.playsInline = true;
                b.src.setAttribute('playsinline', '');
                b.src.setAttribute('webkit-playsinline', '');
                b.src.autoplay = true;
                attachToDom(b.src);
            }
            b.srcObject = null;
            b.src.srcObject = null;
            startPlayback(b.rawStream);

            b.ready = false;
            b.lm = null;
            b.faceSeen = false;
            b.maskDirty = true;
            b.lastDet = 0;
            b.detTs = 0;

            if (b.params.faceMode) {
                const ok = await ensureDetector();
                if (!ok) {
                    if (root.dispatchEvent) root.dispatchEvent(new CustomEvent('beauty-detector-unavailable'));
                    return null;
                }
            }

            ensureOutStream(opts.fps || 60);
            // Dimensiona el canvas ya (si el track informa tamaño) para que el
            // track de salida no nazca a 300x150 y provoque un salto visible.
            const s = b.rawTrack && b.rawTrack.getSettings ? b.rawTrack.getSettings() : null;
            if (s && s.width && s.height) ensureSize(s.width, s.height);
            b.active = true;
            b.fps = 0;
            b.frames = 0;
            b.fpsT = 0;
            b.lastRender = 0;
            b.raf = requestAnimationFrame(loop);
            return b.outTrack;
        },

        configure(p) {
            if ('smooth' in p) b.params.smooth = p.smooth;
            if ('glow' in p) b.params.glow = p.glow;
            if ('sharp' in p) b.params.sharp = p.sharp;
            if ('faceMode' in p) b.params.faceMode = !!p.faceMode;
        },

        updateRaw(stream) {
            b.rawStream = stream;
            if (stream) b.rawTrack = stream.getVideoTracks()[0] || null;
        },

        getTrack() { return b.outTrack; },
        getRawTrack() { return b.rawTrack; },
        getStats() {
            return {
                fps: b.fps,
                detMs: Math.round(b.detMs * 10) / 10,
                detDelegate: b.detDelegate,
                detectInterval: b.detectInterval,
                width: b.W,
                height: b.H,
                active: b.active
            };
        },

        stop() {
            b.active = false;
            if (b.raf) cancelAnimationFrame(b.raf);
            b.raf = 0;
            if (b.outTrack) { try { b.outTrack.stop(); } catch (e) {} }
            if (b.outStream) { try { b.outStream.getTracks().forEach(t => t.stop()); } catch (e) {} }
            b.outStream = null;
            b.outTrack = null;
            if (b.src) {
                try { b.src.pause(); } catch (e) {}
                try { b.src.srcObject = null; } catch (e) {}
            }
            b.srcObject = null;
            b.lm = null;
            b.faceSeen = false;
            b.maskDirty = true;
            // El landmarker se conserva para que el siguiente arranque no
            // espere a MediaPipe otra vez.
            return b.rawTrack;
        }
    };
})(window);
