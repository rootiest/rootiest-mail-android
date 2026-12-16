import { beforeEach, describe, expect, it, vi } from 'vitest';

const { client, fetchOrgPolicy, brand } = vi.hoisted(() => ({
  client: {
    serverUrl: 'https://mail.rootiest.dev', username: 'a@example.org', connectedAccountId: 'me', accountId: 'me',
    usesBearerAuth: true, authHeader: 'Bearer token', ensureFreshToken: vi.fn(async () => {}),
  },
  fetchOrgPolicy: vi.fn(),
  brand: { isRootiest: true },
}));
vi.mock('../../api/jmap-client', () => ({ jmapClient: client }));
vi.mock('../policy-store', () => ({ fetchOrgPolicy }));
vi.mock('../../lib/rootiest', async (real) => ({ ...(await real<object>()), get isRootiest() { return brand.isRootiest; } }));

import { currentTeamLogin } from '../../api/team-notes';
import { loadTeamPolicy, resetTeamPolicies, useTeamPolicyStore } from '../team-policy-store';

const policy = { organisation: { teamMailboxes: { enabled: true } } };
const known = () => useTeamPolicyStore.getState().policies;

beforeEach(() => {
  resetTeamPolicies();
  fetchOrgPolicy.mockReset().mockResolvedValue({ policy, partial: false });
  Object.assign(client, { serverUrl: 'https://mail.rootiest.dev', username: 'a@example.org', usesBearerAuth: true });
  brand.isRootiest = true;
});

describe('the policy for team notes without a webmail sign-in', () => {
  it('is asked of Rootiest\'s webmail with the account\'s token, once', async () => {
    await Promise.all([loadTeamPolicy(), loadTeamPolicy()]);
    await loadTeamPolicy();
    expect(fetchOrgPolicy.mock.calls).toEqual([
      ['https://webmail.rootiest.dev', { authorization: 'Bearer token', serverUrl: 'https://mail.rootiest.dev' }],
    ]);
    expect(known()).toEqual({ [currentTeamLogin()!]: policy });
  });

  it('never sends a token for an account elsewhere, a password, or in another build', async () => {
    client.serverUrl = 'https://mail.example.org';
    await loadTeamPolicy();
    client.serverUrl = 'https://mail.rootiest.dev';
    client.usesBearerAuth = false;
    await loadTeamPolicy();
    client.usesBearerAuth = true;
    brand.isRootiest = false;
    await loadTeamPolicy();
    expect(fetchOrgPolicy).not.toHaveBeenCalled();
  });

  it('keeps nothing from the public part or a failed try, and tries again later', async () => {
    vi.useFakeTimers();
    fetchOrgPolicy.mockResolvedValueOnce({ policy: {}, partial: true }).mockResolvedValueOnce(null);
    await loadTeamPolicy();
    await loadTeamPolicy();
    expect(fetchOrgPolicy).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(61_000);
    await loadTeamPolicy();
    expect(known()).toEqual({});
    vi.advanceTimersByTime(61_000);
    await loadTeamPolicy();
    expect(Object.values(known())).toEqual([policy]);
    vi.useRealTimers();
  });

  it('drops an answer that arrives after signing out', async () => {
    const asked = loadTeamPolicy();
    resetTeamPolicies();
    await asked;
    expect(known()).toEqual({});
  });
});
