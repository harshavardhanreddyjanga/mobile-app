/**
 * Allows plain-http API calls on Android. Added by app.config.js only for
 * non-production builds whose API address is http:// (a test server).
 */
const { withAndroidManifest } = require('expo/config-plugins');

module.exports = function withAndroidCleartextForTestServer(config) {
  return withAndroidManifest(config, (cfg) => {
    const app = cfg.modResults.manifest.application?.[0];
    if (app) app.$['android:usesCleartextTraffic'] = 'true';
    return cfg;
  });
};
