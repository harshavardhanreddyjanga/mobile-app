/**
 * Build-time checks on top of app.json.
 *
 * Android and iOS release builds refuse plain http:// connections. The API
 * address must therefore use https for production. Plain http is allowed, on
 * purpose, only in non-production builds pointed at a test server (e.g. the API
 * on a computer in the same Wi-Fi): then cleartext traffic is enabled for that
 * build and the app knows it (extra.allowHttp).
 */
const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? '').trim();
const PROFILE = process.env.EAS_BUILD_PROFILE ?? '';
const isHttp = /^http:\/\//i.test(API_URL);

module.exports = ({ config }) => {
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
