// When a dragged side drawer (components/SideDrawer) closes on release.

/** A fling to the left closes it; otherwise it closes when less than half of it is showing, unless flung back open. */
export function drawerCloses(progress: number, velocityX: number): boolean {
  'worklet';
  if (velocityX < -600) return true;
  if (velocityX > 600) return false;
  return progress < 0.5;
}
