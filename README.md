# 📸 Lensvia

**Lensvia** convierte tu iPhone en una webcam HD profesional para tu PC: app nativa en el iPhone, panel de control en el escritorio y salida a OBS Studio como cámara virtual.

---

## ✨ Arquitectura (estilo Camo Studio)

```
iPhone (app nativa / Safari)           PC (servidor + Electron)
┌──────────────────────────┐          ┌───────────────────────────────┐
│  Cámara → WebRTC (1080p) │─────────▶│  Servidor HTTPS (Socket.IO)   │
│  Audio del micrófono     │  WiFi    │  Panel de control Electron    │
│  Filtros, zoom, flash    │ ◀────────│  Controles remotos            │
│  Bloqueo de orientación  │          │  OBS Browser Source           │
│  Pantalla negra          │          │  → Cámara virtual de OBS      │
└──────────────────────────┘          └───────────────────────────────┘
```

---

## 📱 App de iPhone (nativa, estilo Camo)

Dos formas de usar tu iPhone como cámara:

### Opción A — App nativa (Capacitor)
- La app es un proyecto iOS real en `ios/` (generado con Capacitor).
- **Se construye automáticamente en GitHub Actions** en un runner de macOS (sin necesitar Mac) y genera el archivo `.ipa`.
- El IPA se instala con **Sideloadly** o **AltStore** usando tu Apple ID.

### Opción B — Sin instalar nada (Safari)
1. Inicia el servidor en el PC.
2. En el panel del PC pulsa **📱 Confiar en el iPhone** (arriba a la derecha) y escanea el QR con el iPhone.
3. Instala el perfil que se descarga (ver "Certificados HTTPS" más abajo).
4. Escanea el QR de conexión y listo.
5. Puedes "Agregar a pantalla de inicio" (PWA) para que se vea como app.

---

## 🔐 Certificados HTTPS de confianza (requisito iOS)

iOS solo permite la cámara en páginas HTTPS **confiables**. Lensvia se encarga solo:
la primera vez que arranca crea **su propia CA** en la carpeta de datos de la app
(`%APPDATA%\Lensvia\certs`) y firma con ella el certificado del servidor. Si
cambias de red, el certificado se rehace (con la misma CA, así que el perfil
instalado en el iPhone sigue valiendo).

**Instalación en el iPhone (una sola vez):**
1. En el panel del PC pulsa **📱 Confiar en el iPhone** y escanea el QR con el iPhone.
2. Safari descarga el perfil: ábrelo y *Ajustes → General → VPN y gestión de dispositivos* → **Instalar perfil**.
3. *Ajustes → General → Información → Ajustes de confianza de certificados* → activa **Lensvia Root CA**.
4. A partir de ahí la cámara funciona en Safari y en OBS.

> La **app nativa de iOS no necesita este paso**: usa el puerto HTTP auxiliar
> (3001) y va sin TLS.

En desarrollo puedes regenerar los certificados a mano con `npm run generate-ca`
(crea la CA y el certificado en `certs/`).

---

## 🚀 Cómo iniciar el escritorio

1. `npm install` (la primera vez).
2. Doble clic en `Lensvia.vbs` (o `start.bat`, o `npm start`).
3. En el iPhone abre la app nativa o Safari y conéctate a la IP mostrada.
4. Escanea el QR con la app del iPhone.

---

## 🎥 Integración con OBS Studio (Cámara Virtual)

Hay dos formas, según lo que quieras:

**A) Fuente de navegador de OBS (la más simple)**
1. En el panel de Lensvia, copia la **URL de fuente OBS** (botón 📋 de la fila "Fuente OBS").
2. En OBS: *Fuentes → + → Navegador*.
3. Pega la URL, ancho `1920`, alto `1080`, FPS `60`.
4. En OBS: *Controles → Iniciar cámara virtual* y en Teams/Zoom selecciona **OBS Virtual Camera**.
   > Si el certificado no está instalado en **Windows**, el navegador de OBS
   > rechazará la página: instala la CA de Lensvia en Windows
   > (importa `certs/ca.crt` en *Certificados de usuario → Autoridades de
   > certificación raíz de confianza*).

**B) Cámara virtual propia de Lensvia (DirectShow)**
1. En el panel: *🎥 Activar cámara virtual*.
2. Tu teléfono aparece como **"Lensvia"** directamente en Teams/Zoom/Meet.

---

## 🎮 Controles estilo Camo

| Función | Móvil | Escritorio |
|:---|:---:|:---:|
| Cambiar cámara (frontal/trasera) | ✅ | ✅ |
| Resolución (480p / 720p / 1080p / 4K) | ✅ | ✅ |
| FPS (15 / 30 / 60) | ✅ | ✅ |
| Filtros (B&N, Sepia, Cálido, …) | ✅ | ✅ |
| Brillo / Contraste / Saturación | ✅ | ✅ |
| Flash / Linterna | ✅ | ✅ |
| Zoom | ✅ | — |
| **Bloqueo de orientación** (Vertical/Horizontal) | ✅ | ✅ |
| **Pantalla negra** (sigue transmitiendo) | ✅ | — |
| Micrófono + ganancia | ✅ | ✅ |
| Batería en vivo | ✅ | ✅ |

---

## ⌨️ Atajos de teclado (escritorio)

| Tecla | Acción |
|:---|:---|
| `F` | Pantalla completa |
| `P` | Picture-in-Picture |
| `S` | Captura de pantalla |
| `R` | Grabar video |
| `G` | Guías de composición |
| `M` | Espejo horizontal |

---

## 🔨 Construir el IPA (sin Mac)

El workflow `.github/workflows/build-ios.yml` compila la app en un runner de macOS:

1. Sube este proyecto a un repositorio de GitHub.
2. Abre *Actions → Build iPhone App (IPA) → Run workflow*.
3. Descarga el artifact `Lensvia-ipa`.
4. Instálalo en tu iPhone con **Sideloadly** o **AltStore** (firma con tu Apple ID).

> El IPA se genera sin firma para que lo firme Sideloadly/AltStore con tu Apple ID (validez de 7 días en cuenta gratuita).

---

## 📁 Estructura

```
phonecam-pro/
├── .github/workflows/build-ios.yml  # Build automático del IPA
├── ios/                             # Proyecto Xcode (Capacitor)
├── public/
│   ├── mobile/                      # Interfaz de cámara del iPhone (web)
│   ├── native/                      # Interfaz de cámara del iPhone (app)
│   ├── desktop/                     # Panel de control de PC
│   ├── obs/                         # Vista limpia para OBS
│   └── shared/                      # Módulos WebRTC y configuración
├── certs/                           # CA + certificado HTTPS (se generan solos)
├── certs.js                         # Genera la CA y firma el certificado
├── generate-ca.js                   # Genera CA, cert y perfil iOS (a mano)
├── capacitor.config.ts              # Configuración de la app nativa
├── server.js                        # Servidor HTTPS + WebRTC signaling
├── main.js                          # Electron (escritorio)
├── test-seguridad-salas.js          # Pruebas de seguridad (15)
└── package.json
```