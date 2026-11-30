// A side drawer dragged to the left and let go (components/SideDrawer):
// closed by a fling or when less than half of it shows, sprung back open
// otherwise.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { drawerCloses } from '../drawer-motion';

describe('a dragged drawer on release', () => {
  it('closes when flung to the left, wherever it is', () => {
    expect(drawerCloses(0.9, -800)).toBe(true);
  });

  it('stays open when flung back to the right', () => {
    expect(drawerCloses(0.2, 800)).toBe(false);
  });

  it('otherwise closes when less than half of it shows', () => {
    expect(drawerCloses(0.4, -100)).toBe(true);
    expect(drawerCloses(0.6, -100)).toBe(false);
  });
});

describe('the drawers', () => {
  const SRC = path.resolve(__dirname, '../..');
  const drawer = fs.readFileSync(path.join(SRC, 'components/SideDrawer.tsx'), 'utf8');

  it('keep their window until they have slid out', () => {
    // The window closed with `visible`, before the slide out could show.
    expect(drawer).toContain('visible={mounted}');
    expect(drawer).toMatch(/withTiming\(0, \{ duration, easing: EXIT \}, \(finished\) => \{\n\s+if \(finished\) runOnJS\(unmount\)\(\);/);
  });

  it('all use it', () => {
    for (const file of ['components/SidebarDrawer.tsx', 'components/calendar/CalendarSidebarDrawer.tsx', 'components/contacts/ContactsSidebarDrawer.tsx']) {
      const source = fs.readFileSync(path.join(SRC, file), 'utf8');
      expect(source, file).toContain('<SideDrawer');
      expect(source, file).not.toContain('slideX');
    }
  });
});
