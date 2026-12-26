// A widget sends its taps to "<application id>.WIDGET_CLICK"
// (react-native-android-widget), so each receiver names the id of the build
// it is in: org.bulwarkmail.mobile, or dev.rootiest.mail.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const manifest = fs.readFileSync(path.resolve(__dirname, '../../../android/app/src/main/AndroidManifest.xml'), 'utf8');

describe('widget taps', () => {
  it('reach the receivers of every build', () => {
    const actions = manifest.match(/android:name="[^"]*WIDGET_CLICK"/g) ?? [];
    expect(actions.length).toBeGreaterThan(30);
    expect([...new Set(actions)]).toEqual(['android:name="${applicationId}.WIDGET_CLICK"']);
  });
});
