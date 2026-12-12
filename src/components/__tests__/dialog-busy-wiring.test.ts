import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// A password dialog whose action has started (opening a .p12 can hold the JS
// thread for a while) shows a spinner and what it is doing in place of its
// buttons, locks its field and ignores Back. No React Native renderer in the
// test env, so this checks the source.

const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, '..', '..', rel), 'utf8');

describe('Dialog busyText', () => {
  const src = read('components/Dialog.tsx');

  it('swaps the buttons for a spinner and the text', () => {
    expect(src).toMatch(/\{busy \? \(\s*<View style=\{styles\.busyRow\}[^>]*>\s*<ActivityIndicator[^>]*\/>\s*<Text style=\{styles\.busyText\}>\{busyText\}<\/Text>/);
    expect(src).toMatch(/\) : \(\s*<View style=\{styles\.footer\}>/);
  });

  it('locks the field and ignores Back and the back gesture', () => {
    expect(src).toMatch(/editable=\{!busy && input\.props\?\.editable !== false\}/);
    expect(src).toMatch(/onSubmitEditing=\{confirmDisabled \|\| busy \? undefined : onConfirm\}/);
    expect(src).toMatch(/const close = busy \? \(\) => \{\} : onCancel;/);
    expect(src).toMatch(/onRequestClose=\{close\}/);
    expect(src).toMatch(/active=\{shown && visible && !busy\}/);
  });
});

describe('encryption settings password dialogs', () => {
  const src = read('components/settings/EncryptionSettings.tsx');

  it('show what they are doing, drawn before the work starts', () => {
    expect(src.match(/busyText=\{secretWork\}/g)).toHaveLength(2);
    for (const key of ['p12_opening', 'passphrase_checking', 'backup_restoring']) expect(src).toContain(`t('encryption.${key}'`);
    expect(src.match(/await nextFrame\(\);/g)).toHaveLength(2);
    expect(src.match(/setSecretWork\(null\);/g)).toHaveLength(2);
  });
});
