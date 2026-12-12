/**
 * Build-time checks on top of app.json.
 *
 * Android and iOS release builds refuse plain http:// connections. The API
 * address must therefore use https for production. Plain http is allowed, on
 * purpose, only in non-production builds pointed at a test server (e.g. the API
 * on a computer in the same Wi-Fi): then cleartext traffic is enabled for that
 * build and the app knows it (extra.allowHttp).
 *
 * Push alerts on Android need Firebase's google-services.json: put it at the
 * project root (not committed), or point GOOGLE_SERVICES_JSON at it (an EAS
 * file secret). Without it the app builds and works, but cannot get alerts
 * on the lock screen; they stay in Notifications.
 */
const fs = require('fs');
const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? '').trim();
const PROFILE = process.env.EAS_BUILD_PROFILE ?? '';
const isHttp = /^http:\/\//i.test(API_URL);

function withFirebase(config) {
  const file = process.env.GOOGLE_SERVICES_JSON || './google-services.json';
  if (!fs.existsSync(file)) return config;
  return { ...config, android: { ...config.android, googleServicesFile: file } };
}

module.exports = ({ config: base }) => {
  const config = withFirebase(base);
  if (isHttp && PROFILE === 'production') {
    throw new Error(
      `EXPO_PUBLIC_API_URL is "${API_URL}". Production builds need an https:// API address: phones block plain http in release builds.`,
    );
  }
  if (!isHttp) return { ...config, extra: { ...config.extra, allowHttp: false } };
  return {
    ...config,
    extra: { ...config.extra, allowHttp: true },
    ios: {
      ...config.ios,
      infoPlist: { ...config.ios?.infoPlist, NSAppTransportSecurity: { NSAllowsArbitraryLoads: true, NSAllowsLocalNetworking: true } },
    },
    plugins: [...(config.plugins ?? []), './plugins/withAndroidCleartextForTestServer.js'],
  };
};
