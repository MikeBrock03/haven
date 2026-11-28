// Production iOS Native Wrapper Configuration (Capacitor)
// To build a native iOS App Store binary pointing at your private Haven server:
//   npm install @capacitor/core @capacitor/cli @capacitor/ios @capacitor/push-notifications
//   npx cap add ios && npx cap sync ios && npx cap open ios

const config = {
  appId: 'app.haven.private',
  appName: 'Haven',
  webDir: 'dist',
  ios: {
    contentInset: 'always',
    backgroundColor: '#F4F3EE',
    preferredContentMode: 'mobile',
  },
  plugins: {
    PushNotifications: {
      presentationOptions: ['badge', 'sound', 'alert'],
    },
  },
};

export default config;
