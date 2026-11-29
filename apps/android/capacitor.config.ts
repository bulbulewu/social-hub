import type { CapacitorConfig } from '@capacitor/cli';

// Capacitor config — Phase 4, Prompt 4.3. Wraps apps/web (built into
// ../web/dist). Push notifications need FCM: add the project's
// google-services.json to android/app/ (from your own Firebase project —
// none exists yet, so push is wired but not live). See docs/PROGRESS.md.
const config: CapacitorConfig = {
  appId: 'com.socialhub.app',
  appName: 'Social Hub',
  webDir: '../web/dist',
  android: {
    allowMixedContent: false,
  },
  plugins: {
    PushNotifications: {
      presentationOptions: ['badge', 'sound', 'alert'],
    },
    LocalNotifications: {
      smallIcon: 'ic_stat_icon_config_sample',
      iconColor: '#2563eb',
      sound: 'beep.wav',
    },
    Camera: {
      permissions: ['camera', 'photos'],
    },
  },
};

export default config;
