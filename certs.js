/**
 * certs.js — CA local + certificado del servidor firmado por ella.
 *
 * Por qué: la cámara del móvil (getUserMedia) solo funciona en un origen
 * HTTPS de confianza. Un certificado autofirmado "suelto" NO sirve en iOS:
 * el navegador lo marca como no seguro y bloquea la cámara. La solución es
 * una CA propia + un perfil .mobileconfig que el iPhone instala (Ajustes >
 * General > VPN y gestión de dispositivos).
 *
 * Antes esto solo existía como script de desarrollo (`npm run generate-ca`),
 * así que quien instalaba el .exe se quedaba sin CA y el flujo web del móvil
 * no arrancaba. Ahora la app crea la CA en su carpeta de datos la primera
 * vez y regenera el certificado del servidor cuando cambia la IP de la red
 * (la CA no cambia, así que el perfil instalado en el móvil sigue valiendo).
 *
 * Las claves se generan con el módulo nativo de Node (rápido) y el
 * certificado se firma con node-forge.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const forge = require('node-forge');

// Carpeta donde viven la CA y el certificado. En la app empaquetada se
// apunta a userData (Program Files no siempre es escribible).
//
// Importante: es SIEMPRE la misma carpeta (una sola CA por usuario de
// Windows), tanto la app instalada como el desarrollo. Si cada versión
// usara la suya, el iPhone tendría que confiar en varias CAs y bastaría con
// reinstalar la app para que volviera el aviso de "sitio no seguro".
function getCertsDir() {
    if (process.env.LENSVIA_CERT_DIR) return process.env.LENSVIA_CERT_DIR;
    const os = require('os');
    const home = os.homedir();
    if (process.platform === 'win32') {
        const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
        return path.join(appData, 'Lensvia', 'certs');
    }
    return path.join(home, '.lensvia', 'certs');
}

function ensureDir(dir) {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    return dir;
}

function generateKeyPair() {
    // PKCS#1 ("BEGIN RSA PRIVATE KEY") porque es el formato que forge
    //entiende sin más conversiones; SPKI para la clave pública.
    return crypto.generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs1', format: 'pem' }
    });
}

function buildCert({ name, publicKeyPem, privateKeyPem, signerPrivateKeyPem, issuerCert, isCA, sans }) {
    const cert = forge.pki.createCertificate();
    cert.publicKey = forge.pki.publicKeyFromPem(publicKeyPem);
    cert.serialNumber = forge.util.bytesToHex(forge.random.getBytesSync(16)).slice(0, 32);

    const now = new Date();
    cert.validity.notBefore = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    cert.validity.notAfter = new Date(now.getTime() + (isCA ? 3650 : 825) * 24 * 60 * 60 * 1000);

    const attrs = [
        { name: 'commonName', value: name },
        { name: 'organizationName', value: 'Lensvia' }
    ];
    cert.setSubject(attrs);
    cert.setIssuer(isCA ? attrs : issuerCert.subject.attributes);

    if (isCA) {
        cert.setExtensions([
            { name: 'basicConstraints', cA: true },
            { name: 'keyUsage', keyCertSign: true, cRLSign: true, digitalSignature: true },
            { name: 'subjectKeyIdentifier' }
        ]);
    } else {
        cert.setExtensions([
            { name: 'basicConstraints', cA: false },
            { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
            { name: 'extKeyUsage', serverAuth: true },
            { name: 'subjectAltName', altNames: sans },
            { name: 'subjectKeyIdentifier' }
        ]);
    }

    // OJO: la firma la hace la clave de la CA (signerPrivateKeyPem), no la
    // propia del certificado. Firmar con la clave propia hace que la cadena
    // no verifique ("Encryption block is invalid").
    const signer = signerPrivateKeyPem || privateKeyPem;
    cert.sign(forge.pki.privateKeyFromPem(signer), forge.md.sha256.create());
    return cert;
}

// SAN: localhost + loopback + todas las IP locales actuales. Se incluyen
// todas para que el certificado siga sirviendo si el PC tiene más de una
// interfaz (WiFi + Ethernet + VPN).
function sanList(ips) {
    const alt = [
        { type: 2, value: 'localhost' },
        { type: 7, ip: '127.0.0.1' }
    ];
    for (const ip of ips) {
        if (ip && ip !== '127.0.0.1' && !alt.some((a) => a.ip === ip)) {
            alt.push({ type: 7, ip });
        }
    }
    return alt;
}

// Crea la CA si no existe. Devuelve el certificado y la clave (PEM).
function ensureCa(dir) {
    ensureDir(dir);
    const caKeyPath = path.join(dir, 'ca.key');
    const caCrtPath = path.join(dir, 'ca.crt');

    if (fs.existsSync(caKeyPath) && fs.existsSync(caCrtPath)) {
        try {
            const caCert = forge.pki.certificateFromPem(fs.readFileSync(caCrtPath, 'utf8'));
            const privateKeyPem = fs.readFileSync(caKeyPath, 'utf8');
            return { caCert, privateKeyPem, caCrtPem: fs.readFileSync(caCrtPath, 'utf8'), created: false };
        } catch (e) {
            console.warn('[certs] la CA guardada no se pudo leer, se regenera:', e.message);
        }
    }

    const { publicKey, privateKey } = generateKeyPair();
    const caCert = buildCert({
        name: 'Lensvia Root CA',
        publicKeyPem: publicKey,
        privateKeyPem: privateKey,
        isCA: true
    });
    const caCrtPem = forge.pki.certificateToPem(caCert);
    fs.writeFileSync(caKeyPath, privateKey, { mode: 0o600 });
    fs.writeFileSync(caCrtPath, caCrtPem);
    console.log('[certs] CA creada en', dir);
    return { caCert, privateKeyPem: privateKey, caCrtPem, created: true };
}

// ¿El certificado cubre ya esa IP?
function certCoversIp(cert, ip) {
    try {
        const ext = cert.getExtension('subjectAltName');
        if (!ext || !ext.altNames) return false;
        return ext.altNames.some((a) => a.ip === ip || a.value === ip);
    } catch (e) {
        return false;
    }
}

// Firma un certificado del servidor con la CA. Si ya existe uno válido
// (firmado por esta CA, vigente y que cubre la IP) se reutiliza.
function ensureServerCert(dir, ca, ips) {
    ensureDir(dir);
    const keyPath = path.join(dir, 'server.key');
    const crtPath = path.join(dir, 'server.cert');
    const mainIp = ips[0];

    if (fs.existsSync(keyPath) && fs.existsSync(crtPath)) {
        try {
            const cert = forge.pki.certificateFromPem(fs.readFileSync(crtPath, 'utf8'));
            const keyPem = fs.readFileSync(keyPath, 'utf8');
            const firmadoPorLaCA = ca.caCert.verify(cert);
            const vigente = cert.validity.notAfter.getTime() > Date.now();
            const cubre = ips.every((ip) => certCoversIp(cert, ip));
            // Certificados de versiones antiguas (p. ej. "PhoneCam Pro Server")
            // se rehacen para que el nombre sea coherente.
            const cn = cert.subject.getField('CN') ? cert.subject.getField('CN').value : '';
            const nombreOk = cn === 'Lensvia Server';
            if (firmadoPorLaCA && vigente && cubre && nombreOk) {
                return { keyPem, certPem: fs.readFileSync(crtPath, 'utf8'), reused: true };
            }
        } catch (e) {
            console.warn('[certs] el certificado guardado no se pudo leer, se regenera:', e.message);
        }
    }

    const { publicKey, privateKey } = generateKeyPair();
    const cert = buildCert({
        name: 'Lensvia Server',
        publicKeyPem: publicKey,
        privateKeyPem: privateKey,
        signerPrivateKeyPem: ca.privateKeyPem,
        issuerCert: ca.caCert,
        isCA: false,
        sans: sanList(ips)
    });
    const certPem = forge.pki.certificateToPem(cert);
    fs.writeFileSync(keyPath, privateKey, { mode: 0o600 });
    fs.writeFileSync(crtPath, certPem);
    console.log('[certs] certificado del servidor firmado por la CA (IP: ' + ips.join(', ') + ')');
    return { keyPem: privateKey, certPem, reused: false };
}

// Perfil de configuración para iOS: permite instalar la CA en el iPhone.
function buildMobileConfig(caCert) {
    const derBytes = forge.asn1.toDer(forge.pki.certificateToAsn1(caCert)).getBytes();
    const derB64 = Buffer.from(derBytes, 'binary').toString('base64');
    const stamp = Date.now().toString(16).toUpperCase().padStart(12, '0').slice(-12);

    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>PayloadContent</key>
    <array>
        <dict>
            <key>PayloadCertificateFileName</key>
            <string>Lensvia-CA.crt</string>
            <key>PayloadContent</key>
            <data>${derB64}</data>
            <key>PayloadDescription</key>
            <string>Confia en el servidor local de Lensvia</string>
            <key>PayloadDisplayName</key>
            <string>Lensvia Root CA</string>
            <key>PayloadIdentifier</key>
            <string>com.lensvia.app.ca</string>
            <key>PayloadType</key>
            <string>com.apple.security.root</string>
            <key>PayloadUUID</key>
            <string>3C5F9A2E-8B44-4D1A-9C3E-${stamp}</string>
            <key>PayloadVersion</key>
            <integer>1</integer>
        </dict>
    </array>
    <key>PayloadDescription</key>
    <string>Certificado raiz de Lensvia para usar tu iPhone como webcam en tu red local.</string>
    <key>PayloadDisplayName</key>
    <string>Lensvia - Confianza de red local</string>
    <key>PayloadIdentifier</key>
    <string>com.lensvia.app.profile</string>
    <key>PayloadRemovalDisallowed</key>
    <false/>
    <key>PayloadType</key>
    <string>Configuration</string>
    <key>PayloadUUID</key>
    <string>8D7E4B21-6F93-4C2A-B8E5-${stamp.split('').reverse().join('')}</string>
    <key>PayloadVersion</key>
    <integer>1</integer>
</dict>
</plist>`;
}

module.exports = {
    getCertsDir,
    ensureCa,
    ensureServerCert,
    buildMobileConfig,
    certCoversIp,
    localIps
};

// Todas las IPv4 no internas de la máquina (para los SAN).
function localIps() {
    const os = require('os');
    const out = [];
    for (const name of Object.keys(os.networkInterfaces())) {
        for (const iface of os.networkInterfaces()[name] || []) {
            if (iface.family === 'IPv4' && !iface.internal) out.push(iface.address);
        }
    }
    return out;
}
