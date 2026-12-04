// Importing mail files into a folder (lib/import-mail), from its menu in the sidebar.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ pick: vi.fn(), importEmails: vi.fn(), alert: vi.fn() }));
vi.mock('react-native', () => ({ Alert: { alert: h.alert } }));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: h.pick }));
vi.mock('../../stores/email-store', () => ({ useEmailStore: { getState: () => ({ importEmails: h.importEmails }) } }));
vi.mock('../../stores/locale-store', () => ({
  useLocaleStore: { getState: () => ({ t: (key: string) => key }) },
}));

import { importMailInto } from '../import-mail';

const picked = { canceled: false, assets: [{ uri: 'file:///a.eml', name: 'a.eml', mimeType: 'message/rfc822', size: 1 }] };

describe('importing mail into a folder', () => {
  beforeEach(() => { vi.clearAllMocks(); h.pick.mockResolvedValue(picked); });

  it('imports the picked files into the folder the menu belongs to', async () => {
    h.importEmails.mockResolvedValue({ imported: 1, failed: 0 });
    const setBusy = vi.fn();
    await importMailInto('archive', setBusy);
    expect(h.importEmails).toHaveBeenCalledWith([{ uri: 'file:///a.eml', name: 'a.eml', mimeType: 'message/rfc822' }], 'archive');
    expect(h.alert).toHaveBeenCalledWith('email_list.import.title', 'email_list.import.success');
    expect(setBusy.mock.calls).toEqual([[true], [false]]);
  });

  it('does nothing when no file is picked', async () => {
    const setBusy = vi.fn();
    h.pick.mockResolvedValue({ canceled: true, assets: null });
    await importMailInto('archive', setBusy);
    h.pick.mockRejectedValue(new Error('no picker'));
    await importMailInto('archive', setBusy);
    expect(h.importEmails).not.toHaveBeenCalled();
    expect(h.alert).not.toHaveBeenCalled();
    expect(setBusy).not.toHaveBeenCalled();
  });

  it('says when some, none or all failed', async () => {
    h.importEmails.mockResolvedValueOnce({ imported: 1, failed: 2 });
    await importMailInto('inbox', vi.fn());
    h.importEmails.mockResolvedValueOnce({ imported: 0, failed: 0 });
    await importMailInto('inbox', vi.fn());
    h.importEmails.mockRejectedValueOnce(new Error('Over quota'));
    await importMailInto('inbox', vi.fn());
    expect(h.alert.mock.calls.map((c) => c[1])).toEqual(['email_list.import.partial', 'email_list.import.none', 'Over quota']);
  });
});
