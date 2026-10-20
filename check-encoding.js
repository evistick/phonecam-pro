// Busca caracteres no ASCII inesperados en el código fuente.
const fs = require('fs');

const files = [
    'server.js', 'main.js', 'certs.js', 'generate-ca.js', 'preload.js',
    'public/mobile/app.js', 'public/mobile/index.html', 'public/mobile/style.css',
    'public/desktop/index.html', 'public/desktop/app.js', 'public/desktop/style.css',
    'public/shared/webrtc.js', 'public/shared/vendor/mediapipe/boot.js'
];

// Permitidos: acentos del español, puntuación tipográfica habitual y emoji.
const ok = new Set(
    'áéíóúñüÁÉÍÓÚÑ¿¡°—–·”“’‘…€─'.split('')
        .concat(['✓', '✕', '⚠️', '✅', '⬇️', '🔐', '📱', '📸'])
        .concat(Array.from('🚀🎥💡🎛🔊🎤🖥📶⚡🔒🔑🟢🔴🟡⚪⚫➕➖🔄🗑💾📋🎯⚙️⏳📡📊🧭🛡🧪🛠📣🎬🖼⭐🌟✨🔥❄️🌊🎵🔈🔇⏱⏰📌📍🔗✏️🔍🔎📐📏🖌🎨🏷📦📫📨📩📤📥🔏🗝🔨🧰🧲🎁🎈🎉🎊🏆🥇🥈🥉🏅🎖🎗🎫🎟🎪🤹🎭🪄🪅🪆'))
);

let n = 0;
for (const f of files) {
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch (e) { continue; }
    text.split(/\r?\n/).forEach((line, i) => {
        const m = line.match(/[^\x00-\x7F]+/g);
        if (!m) return;
        for (const seg of m) {
            for (const ch of seg) {
                if (!ok.has(ch)) {
                    console.log(`RARO ${f}:${i + 1} U+${ch.codePointAt(0).toString(16).toUpperCase()} | ${line.trim().slice(0, 100)}`);
                    n++;
                }
            }
        }
    });
}
console.log(`caracteres raros: ${n}`);
