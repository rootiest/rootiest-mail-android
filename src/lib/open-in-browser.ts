import { NativeModules } from 'react-native';

/**
 * Open a web address in the browser, also one Android would open in this app
 * (Linking.openURL lets Android choose, which brings the webmail's links
 * straight back). Native side: android/.../BulwarkBrowserModule.kt. False
 * when there is no browser.
 */
export async function openInBrowser(url: string): Promise<boolean> {
  const native = NativeModules?.BulwarkBrowser as { open(url: string): Promise<boolean> } | undefined;
  try {
    return (await native?.open(url)) === true;
  } catch {
    return false;
  }
}
