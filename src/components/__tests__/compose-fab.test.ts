// The compose button reads "New Email" at the top of the mail list and folds
// to its icon while the list is scrolled (components/ExtendingFab).
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const SRC = path.resolve(__dirname, '../..');
const screen = fs.readFileSync(path.join(SRC, 'screens/EmailListScreen.tsx'), 'utf8');
const button = fs.readFileSync(path.join(SRC, 'components/ComposeFab.tsx'), 'utf8');

describe('the compose button', () => {
  it('extends at the top of the list, and when the list is empty', () => {
    expect(screen).toContain('extended={listAtTop || visibleEmails.length === 0}');
    expect(button).toContain("label={t('email_list.new_email', 'New Email')}");
    expect(screen).toContain('const atTop = e.nativeEvent.contentOffset.y <= LIST_TOP_SLACK;');
  });

  it('extends again for another folder, search or filter', () => {
    expect(screen).toContain('React.useEffect(() => { setListAtTop(true); }, [viewKey]);');
  });

  it('keeps the mouse hover working as the list scrolls', () => {
    expect(screen).toContain('hoverOnScroll?.();');
    // After the hover props, so its own onScroll is the one the list gets.
    expect(screen.indexOf('{...rowHoverListProps}')).toBeLessThan(screen.indexOf('onScroll={onListScroll}'));
  });

  it('keeps its name for TalkBack while folded', () => {
    expect(button).toContain("accessibilityLabel={t('sidebar.mobile.compose', 'Compose')}");
  });
});
