/**
 * MA-AUTH-06 (Android): keep figures out of the recent-apps preview without
 * blocking screenshots.
 *
 * Android 13+ (API 33) has Activity.setRecentsScreenshotEnabled(false), which
 * replaces the recents thumbnail with a blank one but leaves screenshots
 * alone (unlike FLAG_SECURE, which blocks both and is used only when the
 * hospital's setting asks for it). Older Android versions rely on the in-app
 * PrivacyCover drawn when the app leaves the foreground.
 *
 * Applies to development and store builds (prebuild); Expo Go cannot change
 * its own MainActivity.
 */
const { withMainActivity } = require('expo/config-plugins');

const MARKER = 'setRecentsScreenshotEnabled(false)';
const LINE = '    if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false) // Medvel: hide figures in recent apps';

function addRecentsPrivacy(src) {
  if (src.includes(MARKER)) return src;
  const anchor = /super\.onCreate\([^)]*\)\s*\n/;
  if (!anchor.test(src)) {
    throw new Error('withAndroidRecentsPrivacy: could not find super.onCreate(...) in MainActivity');
  }
  let out = src.replace(anchor, (m) => `${m}${LINE}\n`);
  if (!/^import android\.os\.Build$/m.test(out)) {
    out = out.replace(/^(package [^\n]+\n)/, '$1\nimport android.os.Build\n');
  }
  return out;
}

const withAndroidRecentsPrivacy = (config) =>
  withMainActivity(config, (cfg) => {
    if (cfg.modResults.language !== 'kt') {
      throw new Error('withAndroidRecentsPrivacy: only Kotlin MainActivity is supported');
    }
    cfg.modResults.contents = addRecentsPrivacy(cfg.modResults.contents);
    return cfg;
  });

module.exports = withAndroidRecentsPrivacy;
module.exports.addRecentsPrivacy = addRecentsPrivacy;
