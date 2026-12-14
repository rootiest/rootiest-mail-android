// How the member's key is kept, chosen first in Set up encryption
// (components/settings/SetupEncryptionSheet.tsx): the ways in the order they
// are suggested, each with what it is, what it's good for and what to keep
// in mind. The webmail's set up lists the same
// (rootiest-encryption-plugin src/rootiest/ui/SetupEncryption.tsx).

/** How the key is kept, in the order the ways are suggested ('self' where the server keeps no backups). */
export type KeyChoice = 'server' | 'self' | 'managed' | 'import';

export type Translate = (key: string, fallback: string, vars?: Record<string, string | number>) => string;

/** What each way is, what it's good for and what to keep in mind. The webmail's set up says the same. */
export function choiceText(choice: KeyChoice, t: Translate): { label: string; about: string; pro: string; con: string } {
  switch (choice) {
    case 'server': return {
      label: t('encryption.mode_server', 'Keep your key on the Rootiest server, locked with your recovery phrase'),
      about: t('encryption.mode_server_text', 'Your key is made here and a locked copy is kept on the Rootiest server. Only your recovery phrase opens it.'),
      pro: t('encryption.mode_server_pro', 'Only you can read your encrypted mail, not even Rootiest Solutions. Your key comes back on any device with your phrase, with no file to keep track of.'),
      con: t('encryption.mode_server_con', 'You write down a recovery phrase of twelve words. If you lose it, nobody can get your key back, and mail encrypted to it can\'t be read.'),
    };
    case 'self': return {
      label: t('encryption.mode_self', 'Keep your key yourself, with your recovery phrase'),
      about: t('encryption.mode_self_text', 'Your key is made here, and its backup file is locked with your recovery phrase.'),
      pro: t('encryption.mode_self_pro', 'Only you can read your encrypted mail, not even Rootiest Solutions.'),
      con: t('encryption.mode_self_con', 'You keep the recovery phrase and the backup file safe. If you lose either, nobody can get your key back.'),
    };
    case 'managed': return {
      label: t('encryption.mode_managed', 'Let Rootiest Solutions manage your key'),
      about: t('encryption.mode_managed_about', 'Your key is kept on the Rootiest server, and you unlock it by signing in to RootiestID.'),
      pro: t('encryption.mode_managed_pro', 'Nothing to write down or lose: you get your key on any device by signing in.'),
      con: t('encryption.mode_managed_con', 'Rootiest Solutions could read your encrypted mail, and so could anyone who took over our server. Encrypting your stored mail, drafts and calendar events isn\'t offered with it.'),
    };
    case 'import': return {
      label: t('encryption.mode_import', 'Use a key you already have'),
      about: t('encryption.mode_import_text', 'Import the OpenPGP key you use in another mail app, from a key file with its private part.'),
      pro: t('encryption.mode_import_pro', 'People who already have your key can keep writing to you, and you use the same key everywhere.'),
      con: t('encryption.mode_import_con', 'Its backup is up to you: the Rootiest server keeps backups only of keys made here with a recovery phrase.'),
    };
  }
}


/**
 * The ways offered, suggested first: the member's own key with its copy on
 * the server ('self' where the server keeps no backups), a managed key where
 * the key service offers them, and an import where the screen can take one.
 */
export function keyChoices({ serverBackups, managedOffered, canImport }: { serverBackups: boolean; managedOffered: boolean; canImport: boolean }): KeyChoice[] {
  return [
    serverBackups ? 'server' : 'self',
    ...(managedOffered ? ['managed' as const] : []),
    ...(canImport ? ['import' as const] : []),
  ];
}
