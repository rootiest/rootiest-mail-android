// Which of the signed-in login's shared accounts the server confirms as
// groups, the only ones that can be team mailboxes (lib/team-mailboxes).

import { create } from 'zustand';
import { groupAccounts } from '../api/bulwark-metadata';
import { currentTeamLogin } from '../api/team-notes';

/** "No groups" is also what a failed look says, so it is asked again after this long. */
const EMPTY_RETRY_MS = 60_000;

interface TeamGroupsState {
  /** Per login (currentTeamLogin): the group accounts' ids. */
  groups: Record<string, readonly string[]>;
}

export const useTeamGroupsStore = create<TeamGroupsState>()(() => ({ groups: {} }));

const running = new Map<string, Promise<void>>();
const emptyAt = new Map<string, number>();

/** Asks once per login; a login switched away from meanwhile keeps nothing. */
export function confirmTeamGroups(): Promise<void> {
  const login = currentTeamLogin();
  if (!login || useTeamGroupsStore.getState().groups[login]) return Promise.resolve();
  if (Date.now() - (emptyAt.get(login) ?? -EMPTY_RETRY_MS) < EMPTY_RETRY_MS) return Promise.resolve();
  const current = running.get(login);
  if (current) return current;
  const run = groupAccounts().then((groups) => {
    if (currentTeamLogin() !== login) return;
    if (groups.length === 0) emptyAt.set(login, Date.now());
    else useTeamGroupsStore.setState((s) => ({ groups: { ...s.groups, [login]: groups.map((g) => g.id) } }));
  }).finally(() => running.delete(login));
  running.set(login, run);
  return run;
}

export function resetTeamGroups(): void {
  running.clear();
  emptyAt.clear();
  useTeamGroupsStore.setState({ groups: {} });
}
