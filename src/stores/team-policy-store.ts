// The organisation policy team notes follow, for accounts signed in with
// RootiestID in the app. Those name no webmail, so policy-store has nothing
// for them; Rootiest's webmail answers their token all the same. Only the
// team notes read this: the other organisation rules stay policy-store's.

import { create } from 'zustand';
import { jmapClient } from '../api/jmap-client';
import { currentTeamLogin } from '../api/team-notes';
import type { OrgPolicy } from '../lib/org-policy';
import { isRootiest, ROOTIEST_SERVER_URL, ROOTIEST_WEBMAIL_URL } from '../lib/rootiest';

/** Asked again when a message is opened after this long, so switching notes off arrives. */
const FRESH_MS = 60 * 60_000;
/** The same after a failed try. */
const RETRY_MS = 60_000;

interface TeamPolicyState {
  /** Per login (currentTeamLogin). */
  policies: Record<string, OrgPolicy>;
}

export const useTeamPolicyStore = create<TeamPolicyState>()(() => ({ policies: {} }));

const running = new Map<string, Promise<void>>();
const askAfter = new Map<string, number>();
/** Moves on when everything is forgotten: an answer on its way then isn't kept. */
let generation = 0;

function onRootiestServer(): boolean {
  try {
    return isRootiest && new URL(jmapClient.serverUrl ?? '').origin === new URL(ROOTIEST_SERVER_URL).origin;
  } catch {
    return false;
  }
}

/** Fetches the policy for the login signed in now; what is known stays when that fails. */
export function loadTeamPolicy(): Promise<void> {
  const login = currentTeamLogin();
  // The token goes to Rootiest's webmail only for an account on Rootiest's server.
  if (!login || !onRootiestServer() || !jmapClient.usesBearerAuth) return Promise.resolve();
  const current = running.get(login);
  if (current) return current;
  if (Date.now() < (askAfter.get(login) ?? 0)) return Promise.resolve();
  const started = generation;
  const run = (async () => {
    let next = RETRY_MS;
    try {
      await jmapClient.ensureFreshToken();
      if (currentTeamLogin() !== login) return;
      // Loaded here: policy-store imports auth-store, which clears this store.
      const { fetchOrgPolicy } = await import('./policy-store');
      const fetched = await fetchOrgPolicy(ROOTIEST_WEBMAIL_URL, { authorization: jmapClient.authHeader, serverUrl: ROOTIEST_SERVER_URL });
      // The public part, for a token that was refused, doesn't say.
      if (!fetched || fetched.partial || generation !== started) return;
      next = FRESH_MS;
      useTeamPolicyStore.setState((s) => ({ policies: { ...s.policies, [login]: fetched.policy } }));
    } catch {
      // No token to be had: tried again later.
    } finally {
      if (generation === started) {
        running.delete(login);
        askAfter.set(login, Date.now() + next);
      }
    }
  })();
  running.set(login, run);
  return run;
}

export function resetTeamPolicies(): void {
  generation += 1;
  running.clear();
  askAfter.clear();
  useTeamPolicyStore.setState({ policies: {} });
}
