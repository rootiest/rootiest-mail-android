import React from 'react';
import { AppState } from 'react-native';
import { useAuthStore } from '../../stores/auth-store';
import { useLocaleStore } from '../../stores/locale-store';
import { useSettingsStore } from '../../stores/settings-store';
import { flushWaitingSeen } from '../../stores/team-mailbox-store';
import { useToastStore } from '../../stores/toast-store';
import { displayName } from '../../lib/team-mailboxes/conversation';
import { mentionToldKey, messageOfNote, watchMentions, type MentionTeam, type MentionWatch } from '../../lib/team-mailboxes/mention-watcher';
import type { NoteEntry } from '../../lib/team-mailboxes/note-format';
import { isMessageMuted } from '../../lib/notification-mutes';
import { markMentionsTold, setMentionTeams } from '../../lib/push-notifications';
import { useTeams } from './use-team';

export interface MentionTarget {
  emailId: string;
  threadId: string;
  subject?: string;
  accountId: string;
  jmapAccountId: string;
}

/**
 * Tells the user when someone mentions them in a team note: a toast while
 * the app is open, and for the rest it names the teams to the native push
 * handling, which shows a notification. Mounted with the signed-in UI;
 * renders nothing.
 */
export function TeamMentionHost({ onOpen }: { onOpen: (target: MentionTarget) => void }) {
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  const t = useLocaleStore((s) => s.t);
  const wanted = useSettingsStore((s) => s.mentionNotificationsEnabled);
  const [foregrounds, countForeground] = React.useReducer((n: number) => n + 1, 0);
  const teams = useTeams(foregrounds);

  // The same teams come as new lists; their keys decide.
  const signature = teams?.map((team) => team.ref.key).join('\n');

  React.useEffect(() => {
    if (activeAccountId && teams) {
      void setMentionTeams(activeAccountId, teams.map((team) => team.ref.accountId)).catch(() => undefined);
    }
    // Again with `t`: the native side gets its texts in the app's language.
  }, [activeAccountId, signature, t]);

  const latest = React.useRef({ t, onOpen });
  latest.current = { t, onOpen };
  const watch = React.useRef<MentionWatch | null>(null);
  React.useEffect(() => {
    if (!wanted || !activeAccountId || !teams || teams.length === 0) return undefined;
    const tell = async (team: MentionTeam, note: NoteEntry) => {
      const message = await messageOfNote(team, note).catch(() => undefined);
      const { t: tr } = latest.current;
      const subject = note.subject?.trim() ?? '';
      // No notification for it when the app goes away after this.
      markMentionsTold(activeAccountId, [mentionToldKey(note)]);
      const { mentionsRespectMute, notificationMutes } = useSettingsStore.getState();
      if (mentionsRespectMute && isMessageMuted(notificationMutes, team.ref.accountId, message?.mailboxIds ?? [])) return;
      const open = () => {
        if (!message) return;
        const emailId = message.id;
        latest.current.onOpen({
          emailId, threadId: note.threadId ?? emailId, subject: subject || undefined,
          accountId: activeAccountId, jmapAccountId: team.ref.accountId,
        });
      };
      useToastStore.getState().addToast({
        type: 'info',
        title: subject
          ? tr('team_mailboxes.mentioned_you', '{name} mentioned you in “{subject}”', { name: displayName(note.author), subject })
          : tr('team_mailboxes.mentioned_you_hidden', 'You were mentioned in a team mailbox'),
        action: { label: tr('team_mailboxes.show', 'Show'), onPress: open },
      });
    };
    const started = watchMentions(teams, (team, note) => { void tell(team, note); }, () => AppState.currentState === 'background');
    watch.current = started;
    return () => {
      started.stop();
      watch.current = null;
    };
  }, [activeAccountId, signature, wanted]);

  React.useEffect(() => {
    let away = AppState.currentState === 'background';
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        away = true;
        flushWaitingSeen();
      } else if (state === 'active' && away) {
        away = false;
        watch.current?.restart();
        countForeground();
      }
    });
    return () => sub.remove();
  }, []);

  return null;
}
