import React from 'react';
import { currentTeamClient } from '../../api/team-notes';
import { MIN_DIRECTORY_SEARCH, ensureTeamNames, listDirectoryPeople, lookUpNames, mergeTeamPeople, registerSelf, searchDirectory, useTeamNamesStore, type TeamPeople, type TeamPerson } from '../../lib/team-mailboxes/names';
import { teamKey, teamMailboxesOn, type TeamRef } from '../../lib/team-mailboxes/team';
import type { TeamClient } from '../../lib/team-mailboxes/client';
import type { Mailbox } from '../../api/types';
import { useAccountStore } from '../../stores/account-store';
import { useEmailStore } from '../../stores/email-store';
import { usePolicyStore } from '../../stores/policy-store';
import { loadTeamPolicy, useTeamPolicyStore } from '../../stores/team-policy-store';
import { confirmTeamGroups, useTeamGroupsStore } from '../../stores/team-groups-store';
import { ensureTeamLoaded, registerMember, reloadTeam, syncTeam, useTeamMailboxStore } from '../../stores/team-mailbox-store';

export interface TeamContext {
  ref: TeamRef;
  client: TeamClient;
}

/**
 * The team mailbox a JMAP account is, or null: the user's own account, a
 * mailbox one person shared, and any account where the organisation has
 * notes off. Starts loading its notes once `active`.
 */
export function useTeam(accountId: string | undefined, active: boolean): TeamContext | null {
  const registryId = useAccountStore((s) => s.activeAccountId);
  const hasWebmail = useAccountStore((s) => !!s.accounts.find((a) => a.id === registryId)?.webmailUrl);
  const webmailPolicy = usePolicyStore((s) => (registryId ? s.byAccount[registryId]?.policy : undefined));
  // Signed in with RootiestID in the app: no webmail, so no policy there.
  const ownPolicies = useTeamPolicyStore((s) => s.policies);
  const groups = useTeamGroupsStore((s) => s.groups);
  const context = React.useMemo<TeamContext | null>(() => {
    // Also recomputed for another login: the client below is that one's.
    void registryId;
    const client = accountId ? currentTeamClient() : null;
    if (!client || !accountId || accountId === client.getAccountId()) return null;
    if (!groups[client.loginId]?.includes(accountId)) return null;
    const groupAddress = client.getAccountInfo(accountId)?.name.trim().toLowerCase();
    const policy = hasWebmail ? webmailPolicy : ownPolicies[client.loginId];
    if (!groupAddress || !teamMailboxesOn(policy, client.getUsername(), groupAddress)) return null;
    return { client, ref: { key: teamKey(client.loginId, accountId), loginId: client.loginId, accountId, groupAddress } };
  }, [registryId, accountId, hasWebmail, webmailPolicy, ownPolicies, groups]);

  React.useEffect(() => {
    if (!active || !accountId) return;
    const client = currentTeamClient();
    if (!client || client.getAccountId() === accountId) return;
    void confirmTeamGroups();
    if (!hasWebmail) void loadTeamPolicy();
  }, [active, accountId, registryId, hasWebmail]);

  React.useEffect(() => {
    if (!active || !context) return;
    const { ref, client } = context;
    const known = useTeamMailboxStore.getState().teams[ref.key];
    // Opened again: what others wrote since, also where no push told.
    if (known?.status === 'ready') syncTeam(ref.key);
    else if (known?.status === 'error' || known?.status === 'offline') void reloadTeam(ref.key);
    // The first visit puts the user on the team's names list, so the others
    // can pick them before anyone assigned them anything.
    void ensureTeamLoaded(ref, client).then(() => registerMember(ref.key));
    void registerSelf(ref, client);
  }, [active, context]);

  return context;
}

/**
 * Whether the user may change the message's keywords: not in an account
 * shared read-only, and not where its folder says no.
 */
export function maySetTeamKeywords(
  mailboxes: readonly Mailbox[],
  context: TeamContext,
  mailboxIds: Record<string, boolean> | undefined,
): boolean {
  const { accountId } = context.ref;
  if (context.client.getAccountInfo(accountId)?.isReadOnly !== false) return false;
  const folders = mailboxes.filter((m) => m.accountId === accountId && mailboxIds?.[m.originalId ?? m.id]);
  return folders.length === 0 || folders.some((m) => m.myRights?.maySetKeywords !== false);
}

export function useMaySetTeamKeywords(context: TeamContext | null, mailboxIds: Record<string, boolean> | undefined): boolean {
  const mailboxes = useEmailStore((s) => s.mailboxes);
  return !!context && maySetTeamKeywords(mailboxes, context, mailboxIds);
}

/** The people of a team mailbox (lib/team-mailboxes/names.ts mergeTeamPeople). */
export function useTeamPeople(context: TeamContext | null): TeamPeople {
  const key = context?.ref.key ?? '';
  const author = useTeamMailboxStore((s) => s.teams[key]?.author ?? null);
  const notes = useTeamMailboxStore((s) => s.teams[key]?.notes);
  const list = useTeamNamesStore((s) => s.lists[key]);
  const directory = useTeamNamesStore((s) => (context ? s.directory[context.ref.loginId] : undefined));
  React.useEffect(() => {
    if (context) void ensureTeamNames(context.ref, context.client);
  }, [context]);
  return React.useMemo(() => {
    let self = null;
    if (context) {
      const email = author?.email || context.client.getUsername().trim().toLowerCase();
      self = { id: context.client.getAccountId(), name: author?.name || email, email };
    }
    return mergeTeamPeople({ self, list, notes: notes ? Object.values(notes) : [], directory });
  }, [context, author, list, notes, directory]);
}

/** Asks the server once for the names of people nobody named yet. */
export function useNameLookup(context: TeamContext | null, people: TeamPeople, ids: readonly string[]): void {
  const unknown = ids.filter((id) => !people.byId(id)?.name && !people.byId(id)?.email).join(' ');
  React.useEffect(() => {
    if (context && unknown) lookUpNames(context.ref.loginId, context.client, unknown.split(' '));
  }, [context, unknown]);
}

const NOBODY: TeamPerson[] = [];

/** Everyone in the directory, for the @ list; read once `enabled` (an @ was typed). */
export function useDirectoryPeople(context: TeamContext | null, enabled: boolean): TeamPerson[] {
  const client = context?.client ?? null;
  const [found, setFound] = React.useState<{ client: TeamClient; list: TeamPerson[] } | null>(null);
  React.useEffect(() => {
    if (!enabled || !client || found?.client === client) return undefined;
    let live = true;
    void listDirectoryPeople(client).then((list) => { if (live) setFound({ client, list }); });
    return () => { live = false; };
  }, [enabled, client, found?.client]);
  return found && found.client === client ? found.list : NOBODY;
}

const SEARCH_DELAY_MS = 400;

/** Directory matches for what was typed in Assign to, from 3 characters. */
export function useDirectorySearch(context: TeamContext | null, text: string): { found: TeamPerson[]; searching: boolean } {
  const client = context?.client ?? null;
  const query = text.trim().toLowerCase();
  const [state, setState] = React.useState<{ query: string; found: TeamPerson[] }>({ query: '', found: NOBODY });
  const wanted = !!client && query.length >= MIN_DIRECTORY_SEARCH;
  React.useEffect(() => {
    if (!client || !wanted) return undefined;
    let live = true;
    const timer = setTimeout(() => {
      void searchDirectory(client, query).then((found) => { if (live) setState({ query, found }); });
    }, SEARCH_DELAY_MS);
    return () => { live = false; clearTimeout(timer); };
  }, [client, wanted, query]);
  return { found: wanted && state.query === query ? state.found : NOBODY, searching: wanted && state.query !== query };
}
