/**
 * Lensvia — Beauty pipeline v2 (WebGL2) — "look TikTok"
 *
 * Objetivo: suavizado de piel con preservación de bordes y textura, máscara
 * estable en el tiempo y 60 fps reales, sin halos ni ruido alrededor.
 *
 * Diferencias clave frente a v1 (canvas 2D + gaussiano):
 *  - Máscara de piel de landmarks (óvalo facial menos ojos/cejas/boca) + score
 *    de piel suave por color (smoothstep), no un umbral binario.
 *  - La malla se interpola a ritmo de render y la máscara se mezcla
 *    temporalmente (EMA): no parpadea ni se queda atrás al girar la cara.
 *  - Separación en dos bandas a 1/4 de resolución: 'fine' (poros/grano) se
 *    conserva entre el 27 % y el 100 % y 'mid' (manchas/tono irregular) se
 *    difumina hasta un 5 % según el ajuste. Los bordes de los rasgos y del
 *    pelo se detectan sobre el frame original y se restauran para que nada
 *    quede plano.
 *  - Ruido de croma eliminado: el croma sale del suavizado y se restaura
 *    entre un 45 % y el 100 % del original según el ajuste.
 *  - Los medios tonos de la piel suben ligeramente (como el Smooth de
 *    TikTok) dentro de la máscara.
 *  - "Blanquear piel" aclara la luminancia dentro de la máscara y baja un
 *    poco la saturación del rostro, con dithering para evitar bandas.
 *  - La detección corre a 15-33 fps en un Web Worker (MediaPipe bloquea el
 *    hilo que lo llama; en el worker el render sigue a 60 fps) con respaldo
 *    en el hilo principal; el render va a 60 y el detector usa el frame crudo
 *    (no el retocado) para no realimentarse.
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

    // Mismos indices que el filtro de captura (y mismos colores) para que el
    // directo al PC se vea igual que la foto/video.
    const FILTER_INDEX = {
        none: 0, grayscale: 1, sepia: 2, vintage: 3, contrast: 4,
        invert: 5, warm: 6, cool: 7, saturate: 8
    };

    const GRADE_GLSL = [
        'uniform int uFilter;',
        'uniform vec3 uGrade;',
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
        'vec3 applyGrade(vec3 c) {',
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
        '  c *= uGrade.x;',
        '  c = (c - 0.5) * uGrade.y + 0.5;',
        '  c = saturateColor(c, uGrade.z);',
        '  return c;',
        '}'
    ].join('\n');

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
        gen: 0,
        raf: 0,
        params: { smooth: 40, glow: 40, sharp: 0, faceMode: true, filter: 'none', brightness: 100, contrast: 100, saturation: 100 },
        detReqPending: false,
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
        maskTmpTex: null,
        maskTmpFbo: null,
        maskBlurTex: null,
        maskBlurFbo: null,
        maskInit: false,
        maskEmaT: 0,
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
        detWorker: null,
        detWorkerReady: false,
        detWorkerFailed: false,
        detBusy: false,
        detSentAt: 0,
        detFrameId: 0,
        detCanvas: null,
        detCtx: null,
        detTs: 0,
        lastDet: 0,
        detectInterval: 33,
        detMs: 0,
        lm: null,
        lmTarget: null,
        lmHit: 0,
        lmStepT: 0,
        lastMaskBuild: 0,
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

    const FS_COPY = FS_HEAD + '\n' + GRADE_GLSL + '\n' + [
        'uniform sampler2D uTex;',
        'void main() {',
        '  vec3 c = texture(uTex, vUv).rgb;',
        '  outColor = vec4(clamp(applyGrade(c), 0.0, 1.0), 1.0);',
        '}'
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
        'uniform float uBlend;',
        'void main() {',
        '  float n = texture(uNew, vUv).a;',
        '  float p = texture(uPrev, vUv).a;',
        '  float m = mix(p, n, uBlend);',
        '  outColor = vec4(m, m, m, m);',
        '}'
    ].join('\n');

    const FS_FINAL = FS_HEAD + '\n' + GRADE_GLSL + '\n' + [
        'uniform sampler2D uVideo;',
        'uniform sampler2D uFine;',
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
        '  vec3 f = texture(uFine, vUv).rgb;',
        '  vec3 l = texture(uSmooth, vUv).rgb;',
        '  vec3 sy = toYCC(s);',
        '  vec3 fy = toYCC(f);',
        '  vec3 ly = toYCC(l);',
        // Piel probable por color: bandas anchas. Un umbral estrecho hacía
        // que brillos de nariz/frente y sombras se quedaran sin suavizar y
        // se viera el contorno de la máscara.
        '  float skinCb = smoothstep(0.22, 0.30, sy.y) * (1.0 - smoothstep(0.57, 0.65, sy.y));',
        '  float skinCr = smoothstep(0.475, 0.52, sy.z) * (1.0 - smoothstep(0.69, 0.76, sy.z));',
        '  float skinY = smoothstep(0.015, 0.06, sy.x) * (1.0 - smoothstep(0.975, 1.0, sy.x));',
        '  float skin = skinCb * skinCr * skinY;',
        // Los brillos especulares son casi neutros: siguen siendo piel.
        '  skin = max(skin, smoothstep(0.82, 0.96, sy.x) * 0.85);',
        '  float mask = texture(uMask, vUv).a;',
        // Suelo bajo: el pelo que cae dentro del óvalo (flequillo, patillas)
        // apenas se toca; la piel real recibe el suavizado completo.
        '  float m = clamp(mask * mix(0.12, 1.0, skin), 0.0, 1.0);',
        // Preservación de estructura: la nariz, la línea de los labios y la
        // mandíbula son bordes de luminancia. Ahí se devuelve el detalle. Se
        // calcula sobre el frame original: los bordes de la imagen suavizada
        // son demasiado anchos y no protegían el contorno del pelo.
        '  float edgeK = smoothstep(0.010, 0.055, length(vec2(dFdx(sy.x), dFdy(sy.x))));',
        // Separación en dos bandas: 'fine' son poros/grano (se conservan) y
        // 'mid' son manchas/tono irregular (se difuminan). Esto imita el
        // suavizado de TikTok: piel uniforme sin perder textura. A 55 el
        // resultado queda entre el 25 % y el 50 % de TikTok.
        '  float fine = sy.x - fy.x;',
        '  float mid = fy.x - ly.x;',
        '  float keepFine = 1.0 - 0.73 * uSmoothK;',
        '  float keepMid = max(0.05, 1.0 - 1.55 * uSmoothK);',
        '  keepFine = mix(keepFine, 1.0, edgeK * 0.5);',
        '  keepMid = mix(keepMid, 1.0, edgeK * 0.9);',
        '  float outY = ly.x + mid * keepMid + fine * keepFine;',
        // TikTok sube ligeramente los medios tonos de la piel. Va dentro de
        // la máscara para no alterar el fondo y se mezcla con el mismo
        // difuminado, sin costura en la mandíbula.
        '  outY += uSmoothK * 0.07 * smoothstep(0.15, 0.75, outY) * m;',
        // Blanqueamiento: aclara la piel dentro de la máscara y reduce un poco
        // el croma (rojez) para un tono más limpio, sin tocar el fondo.
        '  float whiten = uGlowK * m;',
        '  outY += (1.0 - outY) * 0.40 * smoothstep(0.05, 0.90, outY) * whiten;',
        // Nitidez: solo fuera de la piel, para no amplificar el ruido del rostro.
        '  outY += fine * uSharpK * 0.35 * (1.0 - m);',
        '  float chromaMix = mix(1.0 - 0.55 * uSmoothK, 1.0, edgeK * 0.85);',
        '  vec2 chroma = mix(ly.yz, sy.yz, chromaMix);',
        '  chroma = mix(chroma, vec2(0.5), whiten * 0.14);',
        '  vec3 res = toRGB(vec3(outY, chroma));',
        '  float hi = smoothstep(0.72, 0.99, outY);',
        '  res += uGlowK * 0.012 * hi * vec3(1.0, 0.998, 0.99);',
        '  res = mix(s, res, m);',
        '  res = applyGrade(res);',
        '  res += (hash(gl_FragCoord.xy) - 0.5) / 255.0;',
        '  outColor = vec4(clamp(res, 0.0, 1.0), 1.0);',
        '}'
    ].join('\n');

    // ─── Utilidades DOM / vídeo ────────────────────────────
    let domSlot;
    function attachToDom(el) {
        // El canvas de salida y el <video> fuente deben estar en el documento:
        // en WKWebView, canvas.captureStream() sobre un canvas fuera del DOM
        // emite fotogramas irregulares o a 30 fps. Van fuera de pantalla, sin
        // display:none ni opacity:0, para que WebKit los procese cada frame.
        if (!domSlot) {
            domSlot = document.createElement('div');
            domSlot.setAttribute('aria-hidden', 'true');
            domSlot.style.cssText = 'position:fixed;left:-9999px;top:0;width:4px;height:4px;overflow:hidden;pointer-events:none;z-index:-1;';
            (document.body || document.documentElement).appendChild(domSlot);
        }
        if (el && !el.parentNode) domSlot.appendChild(el);
        if (b.canvas && !b.canvas.parentNode) {
            b.canvas.style.cssText = 'display:block;width:4px;height:4px;';
            domSlot.appendChild(b.canvas);
        }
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
            powerPreference: 'high-performance'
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
        if (b.maskTmpTex) disposeTex(b.maskTmpTex);
        if (b.maskBlurTex) disposeTex(b.maskBlurTex);
        b.maskTex.forEach(disposeTex);
        b.maskFbo.forEach(disposeFbo);
        if (b.maskTmpFbo) disposeFbo(b.maskTmpFbo);
        if (b.maskBlurFbo) disposeFbo(b.maskBlurFbo);
        b.t = {}; b.f = {};
        b.videoTex = null; b.maskNewTex = null;
        b.maskTmpTex = null; b.maskBlurTex = null;
        b.maskTmpFbo = null; b.maskBlurFbo = null;
        b.maskTex = [null, null];
        b.maskFbo = [null, null];
        b.maskInit = false;
        b.maskEmaT = 0;
        b.lastMaskBuild = 0;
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
        b.maskW = Math.max(64, Math.round(W / 2));
        b.maskH = Math.max(36, Math.round(H / 2));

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
        b.maskTmpTex = newTex(b.maskW, b.maskH, gl.RGBA8, gl.UNSIGNED_BYTE);
        b.maskBlurTex = newTex(b.maskW, b.maskH, gl.RGBA8, gl.UNSIGNED_BYTE);
        b.maskFbo[0] = newFbo(b.maskTex[0]);
        b.maskFbo[1] = newFbo(b.maskTex[1]);
        b.maskTmpFbo = newFbo(b.maskTmpTex);
        b.maskBlurFbo = newFbo(b.maskBlurTex);
        b.maskCur = 0;
        b.maskInit = false;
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

    // Detector en worker: MediaPipe (detectForVideo) bloquea el hilo que lo
    // llama; en el worker el render WebGL del hilo principal sigue a 60 fps.
    // Si el worker no está disponible, se usa el detector del hilo principal.
    function startDetectorWorker() {
        if (b.detWorker) return Promise.resolve(b.detWorkerReady);
        if (b.detWorkerFailed) return Promise.resolve(false);
        if (typeof Worker === 'undefined' || typeof createImageBitmap === 'undefined') {
            return Promise.resolve(false);
        }
        return new Promise((resolve) => {
            let settled = false;
            let worker = null;
            const done = (ok, delegate) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (!ok) {
                    if (worker) { try { worker.terminate(); } catch (e) { /* noop */ } }
                    b.detWorker = null;
                    b.detWorkerReady = false;
                    resolve(false);
                    return;
                }
                b.detWorker = worker;
                b.detWorkerReady = true;
                b.detDelegate = 'worker-' + (delegate || 'GPU');
                b.detFails = 0;
                b.detBusy = false;
                resolve(true);
            };
            const timer = setTimeout(() => done(false), 15000);
            try {
                const base = new URL(b.vendorBase, location.href).href.replace(/\/?$/, '/');
                worker = new Worker(base + 'detect-worker.js');
            } catch (e) {
                console.warn('Beauty2 worker no disponible:', e);
                done(false);
                return;
            }
            worker.onerror = () => done(false);
            worker.onmessage = (ev) => {
                const m = ev.data || {};
                if (m.type === 'ready') {
                    worker.onmessage = (e) => onDetectorMessage(e);
                    worker.onerror = () => {
                        if (b.detWorker === worker) switchToMainDetector();
                    };
                    done(true, m.delegate);
                } else if (m.type === 'error') {
                    done(false);
                }
            };
            worker.postMessage({ type: 'init' });
        });
    }

    function switchToMainDetector() {
        if (b.detWorker) {
            try { b.detWorker.terminate(); } catch (e) { /* noop */ }
        }
        b.detWorker = null;
        b.detWorkerReady = false;
        b.detWorkerFailed = true;
        b.detBusy = false;
        b.loading = null;
        b.lastDet = performance.now() + 1500;
        ensureDetector();
    }

    function onDetectorMessage(ev) {
        const m = ev.data || {};
        if (m.type !== 'result' || m.id !== b.detFrameId) return;
        b.detBusy = false;
        const rtt = performance.now() - (b.detSentAt || performance.now());
        b.detMs = b.detMs ? b.detMs * 0.85 + rtt * 0.15 : rtt;
        if (rtt > 55) b.detectInterval = Math.min(70, b.detectInterval + 4);
        else if (rtt < 35) b.detectInterval = Math.max(30, b.detectInterval - 2);
        if (m.error) {
            b.detFails++;
            if (b.detFails >= 4) switchToMainDetector();
            return;
        }
        b.detFails = 0;
        if (m.lm && m.lm.length >= 6) {
            setTargetLmsFlat(m.lm);
        } else if (b.lm && performance.now() - b.lmHit > 280) {
            b.lm = null;
            b.lmTarget = null;
            b.faceSeen = false;
            b.maskDirty = true;
            resetMask();
        }
    }

    async function ensureDetector() {
        if (b.landmarker || b.detWorkerReady) return true;
        if (b.loading) return b.loading;
        b.loading = (async () => {
            if (await startDetectorWorker()) return true;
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
        const tgt = new Array(raw.length);
        for (let i = 0; i < raw.length; i++) tgt[i] = { x: raw[i].x, y: raw[i].y };
        applyTargetLms(tgt);
    }

    function setTargetLmsFlat(flat) {
        const n = flat.length >> 1;
        let tgt = b.lmTarget && b.lmTarget.length === n ? b.lmTarget : null;
        if (!tgt) tgt = new Array(n);
        for (let i = 0; i < n; i++) {
            const p = tgt[i];
            if (p) { p.x = flat[i * 2]; p.y = flat[i * 2 + 1]; }
            else tgt[i] = { x: flat[i * 2], y: flat[i * 2 + 1] };
        }
        applyTargetLms(tgt);
    }

    function applyTargetLms(tgt) {
        if (!b.lm || b.lm.length !== tgt.length) {
            b.lm = tgt.map(p => ({ x: p.x, y: p.y }));
            b.lmStepT = 0;
        }
        b.lmTarget = tgt;
        b.lmHit = performance.now();
        b.faceSeen = true;
        b.maskDirty = true;
    }

    // La detección corre a ~15-30 fps; el render a 60. Sin esto la máscara
    // avanzaba a saltos y se quedaba atrás al mover la cabeza (esquinas,
    // nariz y labios "no detectados"). Se interpola a ritmo de render.
    function advanceLms(now) {
        if (!b.lm || !b.lmTarget || b.lm.length !== b.lmTarget.length) return;
        const prev = b.lmStepT || now;
        const dt = Math.min(64, Math.max(6, now - prev));
        b.lmStepT = now;
        const a = 1 - Math.exp(-dt / 26);
        const p = b.lm;
        const t = b.lmTarget;
        let moved = 0;
        for (let i = 0; i < t.length; i++) {
            const dx = t[i].x - p[i].x;
            const dy = t[i].y - p[i].y;
            const d = Math.abs(dx) + Math.abs(dy);
            if (d > moved) moved = d;
            p[i].x += dx * a;
            p[i].y += dy * a;
        }
        if (moved > 0.0008) b.maskDirty = true;
    }

    function resetMask() {
        if (b.maskFbo[0]) clearFbo(b.maskFbo[0]);
        if (b.maskFbo[1]) clearFbo(b.maskFbo[1]);
        b.maskInit = false;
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
        tracePoly(ctx, expandPoly(hullOf(FACE_OVAL_RING, w, h), 1.02));

        // Excluir cejas y ojos. La boca se deja dentro: si se recorta, el
        // filtro deja un cerco sin suavizar en el filtrum y alrededor de los
        // labios que se lee como máscara.
        ctx.globalCompositeOperation = 'destination-out';
        for (const ring of [RING_LEFT_BROW, RING_RIGHT_BROW, RING_LEFT_EYE, RING_RIGHT_EYE]) {
            tracePoly(ctx, expandPoly(hullOf(ring, w, h), 1.05));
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

    // El borde se difumina a media resolución (barato) solo cuando la malla
    // cambia; la mezcla temporal corre cada frame para que el contorno se
    // mueva suave y no se note el escalón de la detección.
    function blurMask() {
        gaussPass(b.maskNewTex, b.maskTmpFbo, b.maskW, b.maskH, 1, 0, 1.8);
        gaussPass(b.maskTmpTex, b.maskBlurFbo, b.maskW, b.maskH, 0, 1, 1.8);
    }

    function blendMask(now) {
        const gl = b.gl;
        const next = 1 - b.maskCur;
        const pr = use(b.programs.mask);
        target(b.maskFbo[next], b.maskW, b.maskH);
        bindTex(0, b.maskBlurTex);
        bindTex(1, b.maskTex[b.maskCur]);
        gl.uniform1i(loc(pr, 'uNew'), 0);
        gl.uniform1i(loc(pr, 'uPrev'), 1);
        const dt = Math.min(64, Math.max(6, now - (b.maskEmaT || now)));
        b.maskEmaT = now;
        gl.uniform1f(loc(pr, 'uBlend'), b.maskInit ? 1 - Math.exp(-dt / 45) : 1.0);
        drawQuad();
        b.maskInit = true;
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

    function filterUniforms(pr, gl) {
        const num = (v, def) => {
            const n = Number(v);
            return isFinite(n) ? n : def;
        };
        const br = Math.max(0.05, Math.min(3, num(b.params.brightness, 100) / 100));
        const co = Math.max(0.05, Math.min(3, num(b.params.contrast, 100) / 100));
        const sa = Math.max(0, Math.min(3, num(b.params.saturation, 100) / 100));
        gl.uniform1i(loc(pr, 'uFilter'), FILTER_INDEX[b.params.filter] || 0);
        gl.uniform3f(loc(pr, 'uGrade'), br, co, sa);
    }

    function passThrough() {
        const gl = b.gl;
        const pr = use(b.programs.copy);
        target(null, b.W, b.H);
        bindTex(0, b.videoTex);
        gl.uniform1i(loc(pr, 'uTex'), 0);
        filterUniforms(pr, gl);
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
        const scale = 1.0 + smoothK * 1.1;
        smoothPair(b.t.P, b.f.Q, b.f.tmp, lw, lh, scale);
        smoothPair(b.t.Q, b.f.S, b.f.tmp, lw, lh, scale * 1.15);
        b.smoothTex = b.t.S;
    }

    function renderFinal(smoothK, glowK, sharpK) {
        const gl = b.gl;
        const pr = use(b.programs.final);
        target(null, b.W, b.H);
        bindTex(0, b.videoTex);
        bindTex(1, b.t.P || b.videoTex);
        bindTex(2, b.smoothTex || b.videoTex);
        bindTex(3, b.maskTex[b.maskCur]);
        gl.uniform1i(loc(pr, 'uVideo'), 0);
        gl.uniform1i(loc(pr, 'uFine'), 1);
        gl.uniform1i(loc(pr, 'uSmooth'), 2);
        gl.uniform1i(loc(pr, 'uMask'), 3);
        gl.uniform1f(loc(pr, 'uSmoothK'), smoothK);
        gl.uniform1f(loc(pr, 'uGlowK'), glowK);
        gl.uniform1f(loc(pr, 'uSharpK'), sharpK);
        filterUniforms(pr, gl);
        drawQuad();
    }

    function detect(now) {
        if (!b.params.faceMode) return;
        if (!b.landmarker && !b.detWorkerReady) return;
        if (now - b.lastDet < b.detectInterval) return;
        if (!b.src || !b.src.videoWidth) return;

        // Worker: se prepara el frame de 320 px y se envía sin esperar a
        // MediaPipe. Solo hay una detección en vuelo a la vez.
        if (b.detWorkerReady && b.detWorker) {
            if (b.detBusy) {
                if (now - b.detSentAt < 1500) return;
                b.detBusy = false;
            }
            b.lastDet = now;
            const dc = ensureDetCanvas();
            try {
                b.detCtx.drawImage(b.src, 0, 0, dc.width, dc.height);
            } catch (e) { return; }
            const id = ++b.detFrameId;
            b.detBusy = true;
            b.detSentAt = performance.now();
            createImageBitmap(dc).then((bmp) => {
                if (!b.detWorkerReady || !b.detWorker || id !== b.detFrameId) {
                    try { bmp.close(); } catch (e) { /* noop */ }
                    return;
                }
                try {
                    b.detWorker.postMessage({ type: 'frame', bitmap: bmp, id }, [bmp]);
                } catch (e) {
                    b.detBusy = false;
                    try { bmp.close(); } catch (e2) { /* noop */ }
                }
            }).catch(() => { b.detBusy = false; });
            return;
        }

        const dc = ensureDetCanvas();
        try {
            b.detCtx.drawImage(b.src, 0, 0, dc.width, dc.height);
        } catch (e) { return; }

        b.lastDet = now;
        const t0 = performance.now();
        try {
            b.detTs = Math.max(b.detTs + 1, now);
            const res = b.landmarker.detectForVideo(dc, b.detTs);
            const arr = (res && res.faceLandmarks) || [];
            if (arr.length) {
                setTargetLms(arr[0]);
            } else if (performance.now() - b.lmHit > 280) {
                b.lm = null;
                b.lmTarget = null;
                b.faceSeen = false;
                b.maskDirty = true;
                resetMask();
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
        // Adaptativo realista: MediaPipe suele tardar 10-25 ms. Con umbrales
        // de 9 ms la detección caía a 8 fps y la máscara iba con retraso.
        if (b.detMs > 26) b.detectInterval = Math.min(66, b.detectInterval + 5);
        else if (b.detMs < 15) b.detectInterval = Math.max(30, b.detectInterval - 3);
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

        advanceLms(t);
        uploadVideo();

        const smoothK = Math.max(0, Math.min(1, b.params.smooth / 100));
        const glowK = Math.max(0, Math.min(1, b.params.glow / 100));
        const sharpK = Math.max(0, Math.min(1, b.params.sharp / 100));
        const hasEffect = smoothK > 0 || glowK > 0 || sharpK > 0;
        const active = hasEffect && b.faceSeen && b.lm;

        if (!active) {
            if (b.maskInit) resetMask();
            passThrough();
            updateFps(t);
            detect(t);
            return;
        }

        if (smoothK > 0) renderSmooth(smoothK);

        // Reconstruir la máscara a ~30 fps (la malla se interpola cada frame)
        // y mezclarla temporalmente siempre: contorno suave y sin costura.
        if (b.maskDirty && t - b.lastMaskBuild >= 26) {
            b.lastMaskBuild = t;
            buildMaskCanvas();
            uploadMask();
            blurMask();
        }
        blendMask(t);
        renderFinal(smoothK, glowK, sharpK);
        updateFps(t);
        // La detección va después de dibujar: en el hilo principal es síncrona
        // y así no retrasa el fotograma que ya está listo para presentarse.
        detect(t);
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
            const gen = ++b.gen;
            b.params = {
                smooth: (opts.smooth === undefined ? 40 : opts.smooth),
                glow: (opts.glow === undefined ? 40 : opts.glow),
                sharp: (opts.sharp === undefined ? 0 : opts.sharp),
                faceMode: (opts.faceMode === undefined ? true : !!opts.faceMode),
                filter: opts.filter || 'none',
                brightness: (opts.brightness === undefined ? 100 : opts.brightness),
                contrast: (opts.contrast === undefined ? 100 : opts.contrast),
                saturation: (opts.saturation === undefined ? 100 : opts.saturation)
            };
            b.detReqPending = false;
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
            b.lmTarget = null;
            b.lmStepT = 0;
            b.faceSeen = false;
            b.maskDirty = true;
            b.lastMaskBuild = 0;
            b.maskEmaT = 0;
            b.lastDet = 0;
            b.detTs = 0;
            b.detBusy = false;
            b.detFrameId++;

            const hasBeauty = b.params.smooth > 0 || b.params.glow > 0 || b.params.sharp > 0;
            if (b.params.faceMode && hasBeauty) {
                if (opts.waitDetector === false) {
                    // En vivo el filtro/color debe salir ya: el motor arranca en
                    // pass-through y el detector se carga en segundo plano. Si
                    // falla, se avisa para apagar la belleza sin cortar el video.
                    b.detReqPending = true;
                    ensureDetector().then((ok) => {
                        b.detReqPending = false;
                        if (gen !== b.gen) return;
                        if (!ok && root.dispatchEvent) {
                            root.dispatchEvent(new CustomEvent('beauty-detector-unavailable'));
                        }
                    }).catch(() => { b.detReqPending = false; });
                } else {
                    const ok = await ensureDetector();
                    // Se cerró el motor o se pidió otro arranque mientras cargaba
                    // MediaPipe: este arranque viejo no debe reactivar nada.
                    if (gen !== b.gen) return null;
                    if (!ok) {
                        if (root.dispatchEvent) root.dispatchEvent(new CustomEvent('beauty-detector-unavailable'));
                        return null;
                    }
                }
            }
            if (gen !== b.gen) return null;

            // Dimensiona el canvas ANTES de captureStream: si el track de
            // salida nace con el canvas por defecto (300x150), Chrome puede
            // quedarse con ese tamaño y el video llega vacío al preview y al PC.
            const s = b.rawTrack && b.rawTrack.getSettings ? b.rawTrack.getSettings() : null;
            if (s && s.width && s.height) ensureSize(s.width, s.height);
            ensureOutStream(opts.fps || 60);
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
            if ('filter' in p) b.params.filter = p.filter || 'none';
            if ('brightness' in p) b.params.brightness = p.brightness;
            if ('contrast' in p) b.params.contrast = p.contrast;
            if ('saturation' in p) b.params.saturation = p.saturation;
            const hasBeauty = b.params.smooth > 0 || b.params.glow > 0 || b.params.sharp > 0;
            if (b.active && b.params.faceMode && hasBeauty &&
                !b.landmarker && !b.detWorkerReady && !b.detReqPending) {
                b.detReqPending = true;
                ensureDetector().then((ok) => {
                    b.detReqPending = false;
                    if (!ok && root.dispatchEvent) {
                        root.dispatchEvent(new CustomEvent('beauty-detector-unavailable'));
                    }
                }).catch(() => { b.detReqPending = false; });
            }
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
            b.gen++;
            b.detReqPending = false;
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
            b.lmTarget = null;
            b.faceSeen = false;
            b.maskDirty = true;
            b.detBusy = false;
            b.detFrameId++;
            resetMask();
            // El landmarker se conserva para que el siguiente arranque no
            // espere a MediaPipe otra vez.
            return b.rawTrack;
        }
    };
})(window);
