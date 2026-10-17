import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.lensvia.app',
  appName: 'Lensvia',
  webDir: 'public/native',
  backgroundColor: '#000000',
  ios: {
    contentInset: 'always',
    allowsLinkPreview: false,
    preferredContentMode: 'mobile'
  }
};

export default config;