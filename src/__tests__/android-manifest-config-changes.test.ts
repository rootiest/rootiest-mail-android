import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('Android MainActivity configChanges (#230)', () => {
  it('handles fontScale without density so density changes resize the Fabric viewport cleanly', () => {
    const manifest = fs.readFileSync(
      path.resolve(__dirname, '..', '..', 'android/app/src/main/AndroidManifest.xml'),
      'utf8',
    );
    const activity = manifest.match(/<activity[^>]*android:name="\.MainActivity"[^>]*>/);
    expect(activity).not.toBeNull();
    const configChanges = activity![0].match(/android:configChanges="([^"]+)"/);
    expect(configChanges).not.toBeNull();
    const values = configChanges![1].split('|');
    expect(values).toContain('fontScale');
    expect(values).not.toContain('density');
  });

  it('re-measures bottom tab labels on live fontScale changes and leaves the bar room to grow', () => {
    const app = fs.readFileSync(path.resolve(__dirname, '..', '..', 'App.tsx'), 'utf8');
    expect(app).toMatch(/const \{ fontScale \} = useWindowDimensions\(\);/);
    // The app's own bar (navigation/PagerTabs) grows with its labels.
    const bar = fs.readFileSync(path.resolve(__dirname, '..', 'navigation/PagerTabs.tsx'), 'utf8');
    expect(bar).toMatch(/const \{ fontScale \} = useWindowDimensions\(\);/);
    expect(bar).toMatch(/key=\{Math\.round\(fontScale \* 100\)\}\s+maxFontSizeMultiplier=\{1\.35\}\s+style=\{\[styles\.label,/);
    expect(bar).toMatch(/item: \{[^}]*minHeight: 64/);
  });
});
