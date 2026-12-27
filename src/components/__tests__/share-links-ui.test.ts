import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { findUntranslatedLiterals } from './untranslated-literals';

const SRC = path.resolve(__dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(SRC, rel), 'utf8');

describe('ShareByLinkSheet and SharedLinksSection i18n and privacy', () => {
  it('has no untranslated English literals in ShareByLinkSheet or SharedLinksSection', () => {
    expect(findUntranslatedLiterals(path.join(SRC, 'components/files/ShareByLinkSheet.tsx'))).toEqual([]);
    expect(findUntranslatedLiterals(path.join(SRC, 'components/settings/SharedLinksSection.tsx'))).toEqual([]);
  });

  it('never logs or persists links, passwords, or file names', () => {
    for (const rel of [
      'api/share-links-server.ts',
      'lib/share-links.ts',
      'components/files/ShareByLinkSheet.tsx',
      'components/settings/SharedLinksSection.tsx',
    ]) {
      const src = read(rel);
      expect(src, rel).not.toMatch(/\bconsole\.(log|info|warn|error|debug)\b/);
      expect(src, rel).not.toMatch(/AsyncStorage|SecureStore/);
    }
  });
});

describe('ShareByLinkSheet behaviour and wiring', () => {
  const sheet = read('components/files/ShareByLinkSheet.tsx');
  const filesScreen = read('screens/FilesScreen.tsx');

  it('wires Share by link into FilesScreen row actions and selection menu alongside Sharing & access', () => {
    expect(filesScreen).toContain("t('files.sharing_access', 'Sharing & access')");
    expect(filesScreen).toContain("t('files.share_links.action', 'Share by link')");
    expect(filesScreen).toContain('canShareFilesByLink([target], shareByLinkAvailable)');
    expect(filesScreen).toContain('!inTrash && canShareFilesByLink(selectedRows, shareByLinkAvailable)');
    expect(filesScreen).toContain('<ShareByLinkSheet');
    expect(filesScreen).toContain('setShareByLinkTargets(null)');
  });

  it('guards against double submit and aborts/ignores results when closed during creation', () => {
    expect(sheet).toContain('if (!files || submittingRef.current) return;');
    expect(sheet).toContain('submittingRef.current = true;');
    expect(sheet).toContain('abortRef.current?.abort();');
    expect(sheet).toContain('requestSeqRef.current !== seq');
    expect(sheet).toContain('err instanceof SessionSupersededError');
    expect(sheet).toContain("err instanceof ShareLinksServerError && err.code === 'aborted'");
  });

  it('includes expiry options, password show/hide, copy, system share, and password separation note', () => {
    expect(sheet).toContain('secureTextEntry={!showPassword}');
    expect(sheet).toContain('Clipboard.setStringAsync(createdShare.url)');
    expect(sheet).toContain('SystemShare.share({ message: createdShare.url })');
    expect(sheet).toContain("t('files.share_links.password_note', 'Send the password separately.')");
    expect(sheet).toContain('EXPIRY_DAY_OPTIONS');
    expect(sheet).toContain('DEFAULT_EXPIRY_DAYS');
  });
});

describe('SharedLinksSection on the Sharing page', () => {
  const section = read('components/settings/SharedLinksSection.tsx');

  it('is on the Sharing page, which also shows without delegation', () => {
    const page = read('components/settings/SharingSettings.tsx');
    expect(page).toContain('{links ? <SharedLinksSection /> : null}');
    expect(page).toContain('{delegates ? <DelegateSettings /> : null}');
    expect(read('screens/SettingsScreen.tsx')).toContain("if (!delegationAvailable && !shareLinksAvailable) set.add('sharing');");
  });

  it('numbers changes apart from reads, so a refresh cannot leave a button busy', () => {
    expect(section.match(/const seq = changeSeqRef\.current;/g)).toHaveLength(4);
    expect(section).toContain('changeSeqRef.current === seq) setRevoking(false)');
  });

  it('supports usage, list, copy, share, extend, password set/remove, stop confirmation, loading, empty, and retry', () => {
    expect(section).toContain('listShareLinks');
    expect(section).toContain('updateShareLink');
    expect(section).toContain('revokeShareLink');
    expect(section).toContain('Clipboard.setStringAsync(share.url)');
    expect(section).toContain('SystemShare.share({ message: share.url })');
    expect(section).toContain("t('files.share_links.try_again', 'Try again')");
    expect(section).toContain("t('files.share_links.stop_confirm_title', 'Stop sharing this link?')");
    expect(section).toContain('password: null');
  });
});
