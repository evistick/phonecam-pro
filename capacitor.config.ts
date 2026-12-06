import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.lensvia.app',
  appName: 'Lensvia',
  webDir: 'public/native',
  backgroundColor: '#000000',
  ios: {
    // El WebView debe ocupar TODA la pantalla (debajo de la isla dinámica y
    // del indicador de inicio). Los márgenes seguros los pone el CSS con
    // env(safe-area-inset-*); si aquí se usa 'always' se suman dos veces y
    // deja franjas negras arriba y la barra flotante demasiado alta.
    contentInset: 'never',
    allowsLinkPreview: false,
    preferredContentMode: 'mobile'
  }
};

export default config;