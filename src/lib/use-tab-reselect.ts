import { useEffect, useRef } from 'react';
import { useNavigation } from '@react-navigation/native';

/**
 * Runs `onReselect` when the tab this screen is in is tapped while it is
 * already the current tab (navigation/PagerTabs emits `tabPress` for it):
 * the tab goes back to its top, as Android's own apps do on a second tap.
 * A first tap from another tab only switches, keeping the tab where it was.
 */
export function useTabReselect(onReselect: () => void): void {
  const navigation = useNavigation();
  const handler = useRef(onReselect);
  handler.current = onReselect;
  useEffect(() => {
    // Only the tab navigator sends tabPress; elsewhere this never fires.
    const unsubscribe = navigation.addListener('tabPress' as never, () => {
      if (navigation.isFocused()) handler.current();
    });
    return unsubscribe;
  }, [navigation]);
}
