import { create } from 'zustand';

/**
 * Whether the app is unlocked and uncovered, as components/AppLockGate has it.
 * False until the gate knows, and while it is not on screen (signed out).
 */
export const useAppLockState = create<{ open: boolean }>(() => ({ open: false }));

export function setAppLockOpen(open: boolean): void {
  if (useAppLockState.getState().open !== open) useAppLockState.setState({ open });
}
