# Links to the webmail

On a phone with Rootiest Mail, a tap on a link to `https://webmail.rootiest.dev` opens the message, folder, event or
contact in the app instead of the browser. It uses
[Android App Links](https://developer.android.com/training/app-links), in the `rootiest` build only.

## What opens in the app

Each address works with and without a language in front (`/de/...`, `/zh-TW/...`).

| Address | Opens |
|---|---|
| `/mail/message/<id>` | the message |
| `/mail/folder/<id or role>` | the folder |
| `/calendar`, `/calendar/<view>`, `/calendar/<date>`, `/calendar/<view>/<date>` | the calendar, at that view and day |
| `/calendar/event/<id>` | the event |
| `/contacts`, `/contacts/<id>` | the contacts, or the contact |
| `/files`, `/files/<folder>/...` | the files, with `?preview=<file>` and `?shared=<owner>:<id>` |
| `/settings`, `/settings/<page>` | the settings, if the app has that page |
| `/compose` | a draft filled in from `to`, `cc`, `bcc`, `subject` and `body`; it's never sent on its own |

`?account=<id>` names the shared mailbox a message, folder, event or contact is in. Other parameters are ignored.

Everything else stays in the browser: `/`, `/mail` on its own, signing in, `/api`, the admin pages, plugin pages and
downloads.

An address below one of these that the app has no screen for (`/contacts/new`, `/settings/plugins`) reaches the app
first, since Android's patterns can't tell it apart. The app sends it on to the browser.

## Which account

A link doesn't say which of the app's accounts it belongs to. The app looks in the accounts of that webmail, the active
one first, and switches to the one that has the item. It never looks in an account on another server.

- **No account has the item:** a message says so and offers **Open in browser**.
- **No account of that webmail is signed in:** the same, asking to sign in to it.
- **The active account can't be reached:** the app says it couldn't open the link and offers the browser. It doesn't
  look further, because ids are only unique within an account.
- **Calendar, files, settings and compose links** name no item to look for, so they open in the active account, or in
  the first account of that webmail.

## Signed out or locked

The link waits until the app is signed in and unlocked, and nothing shows before that. A newer link replaces one that's
still waiting. A link that's waiting is forgotten when Android ends the app.

## `assetlinks.json`

Android gives the app these links only after it has read
`https://webmail.rootiest.dev/.well-known/assetlinks.json`. The file to serve there is
[`docs/webmail-assetlinks.json`](webmail-assetlinks.json):

- It must answer with status 200 and `Content-Type: application/json`, without a redirect or a sign-in.
- The fingerprint is the SHA-256 of the release certificate, the one `scripts/release.sh` checks (`CERT`).
- One fingerprint covers Obtainium and Google Play: Play signs this app with the same release key
  (see [Google Play](../README.md#google-play)), not with a key of its own.
- A debug build is signed with another key, so its links aren't verified.

To compare with Play, open Play Console and look under the app signing settings for the SHA-256 of the **app signing
key certificate**. It must be the one in the file.

## Checking it

With the phone connected and the app installed from a release:

```sh
adb shell pm get-app-links dev.rootiest.mail
```

`webmail.rootiest.dev: verified` means it works. `1024` or another number means that Android couldn't read or match the
file. After fixing it, ask Android to check again and wait about 20 seconds:

```sh
adb shell pm verify-app-links --re-verify dev.rootiest.mail
```

To open a link as a tap would:

```sh
adb shell am start -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d "https://webmail.rootiest.dev/calendar"
```

These commands need Android 12 or newer.

## Turning it off

In Android's settings, go to **Apps › Rootiest Mail › Open by default** and turn off **Open supported links**. The
names differ a little between phones. Links then open in the browser again.

## In the code

- `android/app/src/rootiest/AndroidManifest.xml` has the filter, and `android/app/rootiest.gradle` its host
  (`webmailHost`). `WEBMAIL_LINKS` in `src/lib/rootiest.ts` is the same host for JS; a test compares the two.
- `src/navigation/webmail-link.ts` checks a link and turns it into the `DeepLink` every other link becomes.
- `src/navigation/open-webmail-link.ts` finds the account. `App.tsx` runs it once the app is signed in and unlocked.
- `src/lib/open-in-browser.ts` opens the browser with an intent only browsers match, so the link doesn't come back.
