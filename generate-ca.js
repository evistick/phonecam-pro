/**
 * generate-ca.js — Genera (o reutiliza) la CA de Lensvia y el perfil para iOS.
 *
 * Por qué: iOS solo concede la cámara (getUserMedia) y WebRTC en páginas HTTPS
 * cuyo certificado confíe el dispositivo. Un certificado autofirmado "suelto"
 * no se puede confiar en iOS; instalando esta CA (una sola vez) el HTTPS del
 * PC local pasa a ser de confianza para Safari, la app nativa y OBS.
 *
 * IMPORTANTE: no se destruye la CA existente. Si ya hay una CA en la carpeta
 * de certificados (la que el iPhone ya tiene instalada), se reutiliza: solo se
 * rehace el certificado del servidor si no cubre la IP actual. Regenerar la CA
 * obligaría a reinstalar el perfil en el móvil.
 *
 * La app ya hace esto sola al arrancar; este script es para dejar el
 * certificado listo antes o para revisar la CA.
 *
 * Usa: node generate-ca.js
 */

const fs = require('fs');
const path = require('path');
const { getCertsDir, ensureCa, ensureServerCert, buildMobileConfig, localIps } = require('./certs');

const certDir = getCertsDir();
const ips = localIps();

console.log('🔐 Certificados de Lensvia');
console.log(`   Carpeta: ${certDir}`);

const ca = ensureCa(certDir);
const leaf = ensureServerCert(certDir, ca, ips.length ? ips : ['127.0.0.1']);

// El perfil se regenera siempre (su UUID lleva la hora) y se deja también en
// la raíz del proyecto, que es donde estaba antes.
const profile = buildMobileConfig(ca.caCert);
const profilePath = path.join(__dirname, 'Lensvia-Trust.mobileconfig');
fs.writeFileSync(profilePath, profile);

console.log(ca.created
    ? '✅ CA creada (instala el perfil en el iPhone)'
    : '✅ CA existente reutilizada (no hace falta reinstalar el perfil)');
console.log(`   CA:         ${path.join(certDir, 'ca.crt')}`);
console.log(`   Servidor:   ${path.join(certDir, 'server.cert')}`);
console.log(`   Clave:      ${path.join(certDir, 'server.key')}`);
console.log(`   Perfil:     ${profilePath}`);
console.log('');
console.log('📲 Instalación en el iPhone (una sola vez):');
console.log('1. En el panel de Lensvia pulsa el botón 📱 y escanea el QR con el iPhone');
console.log('   (o abre el archivo .mobileconfig en el iPhone)');
console.log('2. Ajustes > General > Gestión de VPN y dispositivos > Instalar perfil');
console.log('3. Ajustes > General > Información > Ajustes de confianza de certificados');
console.log('   > Activa "Lensvia Root CA"');
console.log('');
