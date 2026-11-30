// Alerts in the app's own look (components/AlertHost) instead of Android's
// system dialog, which draws in the old AppCompat style and ignores the app
// theme. `installAlertHost` routes every Alert.alert call here while the host
// is mounted; before that (or with no host) the system dialog still shows.

import { Alert, type AlertButton, type AlertOptions } from 'react-native';
import { create } from 'zustand';

export type AlertButtonStyle = 'default' | 'cancel' | 'destructive';

export interface HostedAlertButton {
  text: string;
  style: AlertButtonStyle;
  onPress?: () => void;
}

export interface HostedAlert {
  id: number;
  title: string;
  message?: string;
  buttons: HostedAlertButton[];
  /** Back and a tap outside close it (Android's `cancelable`). */
  cancelable: boolean;
  onDismiss?: () => void;
}

interface AlertHostState {
  /** Newest last: a second alert shows over the first, as the system dialogs do. */
  stack: HostedAlert[];
}

export const useAlertHostStore = create<AlertHostState>(() => ({ stack: [] }));

let nextId = 1;
let hosts = 0;
let systemAlert: typeof Alert.alert | null = null;
let okLabel = () => 'OK';

/** Show an alert in the host; the arguments are Alert.alert's. */
export function showAlert(
  title: string,
  message?: string,
  buttons?: AlertButton[],
  options?: AlertOptions,
  okText = 'OK',
): number {
  const list: HostedAlertButton[] = (buttons?.length ? buttons : [{ text: okText }]).map((b) => ({
    text: b.text ?? okText,
    style: b.style ?? 'default',
    onPress: b.onPress ? () => b.onPress?.() : undefined,
  }));
  const alert: HostedAlert = {
    id: nextId++,
    title: title ?? '',
    message: message || undefined,
    buttons: list,
    cancelable: options?.cancelable === true,
    onDismiss: options?.onDismiss,
  };
  useAlertHostStore.setState((s) => ({ stack: [...s.stack, alert] }));
  return alert.id;
}

function take(id: number): HostedAlert | undefined {
  const alert = useAlertHostStore.getState().stack.find((a) => a.id === id);
  if (alert) useAlertHostStore.setState((s) => ({ stack: s.stack.filter((a) => a.id !== id) }));
  return alert;
}

/** A button was pressed: the alert closes, then the button's action runs. */
export function pressAlertButton(id: number, index: number): void {
  const alert = take(id);
  alert?.buttons[index]?.onPress?.();
}

/**
 * Back or a tap outside. A cancelable alert closes; otherwise Back presses
 * its Cancel button when it has one (the choice that changes nothing), and
 * an outside tap does nothing.
 */
export function dismissAlert(id: number, via: 'back' | 'outside'): void {
  const alert = useAlertHostStore.getState().stack.find((a) => a.id === id);
  if (!alert) return;
  if (alert.cancelable) {
    take(id);
    alert.onDismiss?.();
    return;
  }
  if (via !== 'back') return;
  const cancel = alert.buttons.findIndex((b) => b.style === 'cancel');
  if (cancel >= 0) pressAlertButton(id, cancel);
}

export type AlertButtonVariant = 'default' | 'destructive' | 'outline' | 'destructiveOutline';

/**
 * How each button looks: the last one that is not Cancel is the main action,
 * filled (red when destructive); the others are outlined, so one filled
 * button says what the alert is for. A lone button is always filled.
 */
export function alertButtonVariants(buttons: Pick<HostedAlertButton, 'style'>[]): AlertButtonVariant[] {
  let main = -1;
  for (let i = buttons.length - 1; i >= 0; i--) {
    if (buttons[i].style !== 'cancel') { main = i; break; }
  }
  if (main < 0 && buttons.length === 1) main = 0;
  return buttons.map((b, i) => {
    if (i === main) return b.style === 'destructive' ? 'destructive' : 'default';
    return b.style === 'destructive' ? 'destructiveOutline' : 'outline';
  });
}

/**
 * Side by side when two short buttons fit; otherwise one per row at full
 * width, the main action on top and Cancel at the bottom.
 */
export function alertButtonsStacked(buttons: Pick<HostedAlertButton, 'text'>[]): boolean {
  if (buttons.length > 2) return true;
  return buttons.reduce((n, b) => n + b.text.length, 0) > 24;
}

/** Route Alert.alert to the host while one is mounted; returns the unmount. */
export function mountAlertHost(okText: () => string): () => void {
  okLabel = okText;
  if (!systemAlert) {
    systemAlert = Alert.alert.bind(Alert);
    Alert.alert = (title, message, buttons, options) => {
      if (hosts > 0) showAlert(title, message, buttons, options, okLabel());
      else systemAlert?.(title, message, buttons, options);
    };
  }
  hosts++;
  return () => {
    hosts = Math.max(0, hosts - 1);
  };
}
