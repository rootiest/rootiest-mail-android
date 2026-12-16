/**
 * Which team mailbox an account is, if any. Ported from the webmail's
 * lib/team-mailboxes/team.ts and policy.ts.
 *
 * A team mailbox is a JMAP account that the server confirms as a group
 * (Principal/get type "group") and for which the organisation policy turns
 * the feature on (`organisation.teamMailboxes.enabled`). The user's own
 * account and a mailbox one person shared with another never are.
 *
 * Ids repeat across accounts and logins, so a team is always the pair
 * (login, JMAP account).
 */

import { resolvePolicy, type OrgPolicy } from '../org-policy';

export interface TeamRef {
  /** `${loginId}|${accountId}` */
  key: string;
  /** The login the team is reached through (TeamClient.loginId). */
  loginId: string;
  /** The group's JMAP account id (= its principal id on Stalwart). */
  accountId: string;
  /** The group's address (the session's account name). */
  groupAddress: string;
}

export function teamKey(loginId: string, accountId: string): string {
  return `${loginId}|${accountId}`;
}

/**
 * Whether notes and assignment are on for one group. Resolved for that group
 * alone: the user's address (so domain scopes apply) and only this group,
 * never all of the user's groups. A scope that names one group must not turn
 * the feature on in another just because the same person belongs to both.
 */
export function teamMailboxesOn(
  policy: OrgPolicy | null | undefined,
  userEmail: string | null | undefined,
  groupAddress: string | null | undefined,
): boolean {
  if (!policy || !groupAddress) return false;
  const subject = { email: (userEmail ?? '').trim().toLowerCase(), groups: [groupAddress.trim().toLowerCase()] };
  const section = resolvePolicy(policy, subject).organisation?.teamMailboxes;
  return (section as { enabled?: unknown } | undefined)?.enabled === true;
}
