// Alerts in the app's own dialog (components/AlertHost) instead of Android's
// system one: which buttons run on a press, Back and an outside tap, the look
// of each button, and the system dialog while no host is mounted.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const system = vi.hoisted(() => ({ alert: vi.fn() }));
vi.mock('react-native', () => ({ Alert: { alert: system.alert } }));

import { Alert } from 'react-native';
import {
  alertButtonVariants, alertButtonsStacked, dismissAlert, mountAlertHost, pressAlertButton, showAlert, useAlertHostStore,
} from '../alert-host';

const top = () => useAlertHostStore.getState().stack.at(-1)!;

beforeEach(() => {
  useAlertHostStore.setState({ stack: [] });
  system.alert.mockClear();
});

describe('Alert.alert', () => {
  it('shows the system dialog until the host is mounted, and the host after', () => {
    // Read before mounting: the system dialog Alert.alert stood for.
    const unmount = mountAlertHost(() => 'OK');
    Alert.alert('Title', 'Text');
    expect(system.alert).not.toHaveBeenCalled();
    expect(top()).toMatchObject({ title: 'Title', message: 'Text', buttons: [{ text: 'OK', style: 'default' }] });
    unmount();
    Alert.alert('Again');
    expect(system.alert).toHaveBeenCalledWith('Again', undefined, undefined, undefined);
    expect(useAlertHostStore.getState().stack).toHaveLength(1);
  });

  it('names a lone button in the app language', () => {
    const unmount = mountAlertHost(() => 'D’accord');
    Alert.alert('Titre');
    expect(top().buttons).toEqual([{ text: 'D’accord', style: 'default', onPress: undefined }]);
    unmount();
  });
});

describe('a hosted alert', () => {
  it('closes before the pressed button runs, and shows the one under it', () => {
    showAlert('First');
    const order: string[] = [];
    showAlert('Second', undefined, [{ text: 'Go', onPress: () => order.push(`pressed, ${useAlertHostStore.getState().stack.length} left`) }]);
    pressAlertButton(top().id, 0);
    expect(order).toEqual(['pressed, 1 left']);
    expect(top().title).toBe('First');
  });

  it('runs Cancel on Back, and ignores an outside tap, unless it is cancelable', () => {
    const cancel = vi.fn();
    const discard = vi.fn();
    showAlert('Save or discard draft?', undefined, [
      { text: 'Cancel', style: 'cancel', onPress: cancel },
      { text: 'Discard', style: 'destructive', onPress: discard },
    ]);
    dismissAlert(top().id, 'outside');
    expect(useAlertHostStore.getState().stack).toHaveLength(1);
    dismissAlert(top().id, 'back');
    expect(cancel).toHaveBeenCalledOnce();
    expect(discard).not.toHaveBeenCalled();
    expect(useAlertHostStore.getState().stack).toHaveLength(0);
  });

  it('stays on Back without a Cancel button', () => {
    showAlert('Failed to save', 'The server refused it.', [{ text: 'Retry' }]);
    dismissAlert(top().id, 'back');
    expect(useAlertHostStore.getState().stack).toHaveLength(1);
  });

  it('closes a cancelable alert on Back or an outside tap, with its onDismiss', () => {
    const onDismiss = vi.fn();
    const ok = vi.fn();
    showAlert('Info', undefined, [{ text: 'OK', onPress: ok }], { cancelable: true, onDismiss });
    dismissAlert(top().id, 'outside');
    expect(onDismiss).toHaveBeenCalledOnce();
    expect(ok).not.toHaveBeenCalled();
    expect(useAlertHostStore.getState().stack).toHaveLength(0);
  });
});

describe('the buttons', () => {
  it('fill the main action only', () => {
    expect(alertButtonVariants([{ style: 'cancel' }, { style: 'destructive' }, { style: 'default' }]))
      .toEqual(['outline', 'destructiveOutline', 'default']);
    expect(alertButtonVariants([{ style: 'cancel' }, { style: 'destructive' }])).toEqual(['outline', 'destructive']);
    expect(alertButtonVariants([{ style: 'default' }])).toEqual(['default']);
    expect(alertButtonVariants([{ style: 'cancel' }])).toEqual(['default']);
    expect(alertButtonVariants([{ style: 'cancel' }, { style: 'cancel' }])).toEqual(['outline', 'outline']);
  });

  it('sit side by side when two short ones fit, else one per row', () => {
    expect(alertButtonsStacked([{ text: 'Cancel' }, { text: 'Delete' }])).toBe(false);
    expect(alertButtonsStacked([{ text: 'Cancel' }, { text: 'Discard' }, { text: 'Save draft' }])).toBe(true);
    expect(alertButtonsStacked([{ text: 'Not now' }, { text: 'Open the notification settings' }])).toBe(true);
  });
});

describe('the app', () => {
  it('mounts the host beside App', () => {
    const index = fs.readFileSync(path.resolve(__dirname, '../../../index.ts'), 'utf8');
    expect(index).toMatch(/createElement\(App\), createElement\(AlertHost\)/);
  });
});
