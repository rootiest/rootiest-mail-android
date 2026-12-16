import React from 'react';
import { assigneesOf } from '../../lib/team-mailboxes/keywords';
import { reversePatch } from '../../lib/team-mailboxes/keywords';
import type { Person } from '../../lib/team-mailboxes/names';
import type { TeamMessage } from '../../lib/team-mailboxes/conversation';
import { showKeywordPatch } from '../../stores/email-store';
import { useLocaleStore } from '../../stores/locale-store';
import { markDone, reopen, setAssignees, unassignPerson, type AssignmentResult } from '../../stores/team-mailbox-store';
import { toast } from '../../stores/toast-store';
import { useMaySetTeamKeywords, type TeamContext } from './use-team';

type Translate = ReturnType<typeof useLocaleStore.getState>['t'];

/** What a change did, for its toast. */
export function assignmentText(r: AssignmentResult, t: Translate): string {
  const someone = t('team_assign.assigned_unknown', 'Assigned to a team member');
  if (r.kind === 'assigned' && (r.added?.length ?? 0) > 1) {
    const names = r.added!.map((p) => (p.me ? t('team_assign.you', 'You') : p.name)).filter(Boolean);
    return names.length === r.added!.length
      ? t('team_assign.assigned_to', 'Assigned to {name}', { name: names.join(', ') })
      : t('team_assign.assignees_changed', 'Assignees changed');
  }
  if (r.kind === 'assigned') {
    if (r.assignee?.me) return t('team_assign.assigned_to_you', 'Assigned to you');
    return r.assignee?.name ? t('team_assign.assigned_to', 'Assigned to {name}', { name: r.assignee.name }) : someone;
  }
  if (r.kind === 'unassigned') {
    return r.removed && !r.removed.me && r.removed.name
      ? t('team_assign.unassigned_person', '{name} is no longer assigned', { name: r.removed.name })
      : t('team_assign.no_longer_assigned', 'No longer assigned');
  }
  return r.kind === 'done' ? t('team_assign.marked_done', 'Marked done') : t('team_assign.reopened', 'Reopened');
}

/** Assigning a team's message and marking it done: each change shows at once and ends in a toast with Undo. */
export function useAssignment(context: TeamContext | null, message: TeamMessage | undefined) {
  const t = useLocaleStore((s) => s.t);
  const writable = useMaySetTeamKeywords(context, message?.mailboxIds);
  const busy = React.useRef(false);

  const run = async (change: (key: string, email: TeamMessage) => Promise<AssignmentResult>) => {
    // A second tap before the first one's answer would work from old keywords.
    if (!context || !message || !writable || busy.current) return;
    busy.current = true;
    const { key, accountId } = context.ref;
    const failed = () => { toast.error(t('team_assign.change_failed', "Couldn't change the message. Try again.")); };
    try {
      const result = await change(key, message);
      if (!result.changed) return;
      showKeywordPatch(message.id, result.patch, accountId);
      toast.success(assignmentText(result, t), {
        action: {
          label: t('team_mailboxes.undo', 'Undo'),
          onPress: () => {
            result.undo().then(() => showKeywordPatch(message.id, reversePatch(result.patch), accountId), failed);
          },
        },
      });
    } catch {
      failed();
    } finally {
      busy.current = false;
    }
  };

  return {
    writable,
    assignTo: (ids: string[], people: Record<string, Person>) => { void run((key, email) => setAssignees(key, email, ids, people)); },
    takeOff: (id: string) => { void run((key, email) => unassignPerson(key, email, id)); },
    setDone: (done: boolean) => { void run((key, email) => (done ? markDone(key, email) : reopen(key, email))); },
    /** The people a note mentions are assigned as well; the others keep it. */
    assignMentioned: (ids: readonly string[], people: Record<string, Person>) => {
      const current = assigneesOf(message?.keywords);
      const missing = ids.map((id) => id.toLowerCase()).filter((id) => !current.includes(id));
      if (missing.length > 0) void run((key, email) => setAssignees(key, email, [...current, ...missing], people));
    },
  };
}
