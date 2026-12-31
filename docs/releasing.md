# Releasing a version

0. For newer versions of Claude Code and Codex, run `pnpm pin-agents <Claude Code> <Codex>`, look at the change and commit it. MINION installs exactly those. Claude Code's has to belong to the Agent SDK in `packages/provider-claude`: 0.3.358 goes with 2.1.358.
1. Run `pnpm test`. GitHub only repeats the types, the package boundaries and the quick tests.
2. Run `pnpm bump patch` (or `minor`, `major`, or a version such as `1.2.3`). Commit the two files and push them to `main`.
3. Try the installer that `pnpm desktop:build` makes. After the next step it is too late for that.
4. Tag that commit and push the tag: `git tag v1.2.3`, then `git push origin v1.2.3`.
5. GitHub runs the checks, builds the installers for Windows and for Macs with Apple processors, and **publishes** them. Windows is out after about 10 minutes. The Mac app joins the same release when Apple has checked it, which takes minutes or, above all at first, hours. The apps find the version within four hours or at their next start.
6. Edit the notes of the release: people read them.

When a check or the Windows build fails, nothing is published. Start the workflow "Release" again under Actions, with the tag chosen in place of a branch. When only the Mac app fails, or Apple takes longer than six hours, open that run and choose "Re-run failed jobs". A tag that differs from the version in `apps/desktop/package.json`, or that is not on `main`, is refused.

A version that turns out bad can't be taken back from those who have it. Publish a higher one with the fix. An older version may refuse the data of the newer one.

## What an app does with it

| | Windows | Mac |
| --- | --- | --- |
| Finds it | A minute after the start, then every four hours, or with "Check for updates" in the menu | The same |
| Gets it | Downloads it in the background | A signed app: the same. Otherwise it shows a button that opens the download page |
| Installs it | "Relaunch to update". With agents at work it asks: now, when they are done, or not now. Quitting the app installs it too | A signed app: the same. Otherwise you replace the app yourself |

A Mac only lets an app replace itself when it is signed with a paid Apple certificate, and checks that the new version has the same one. When it refuses a download, for example because the app was opened from its dmg and not from Applications, the app falls back to the download page until its next start.

Whoever has an unsigned version replaces it by hand once. From the first signed one on, it goes by itself.

The apps look in the repository that `APP_REPOSITORY` in `packages/contracts/src/app.ts` and `electron-builder.yml` name. It has to be public: they have no sign-in. An app that is installed keeps looking in the repository it was built with. A release in any other one reaches nobody.

The Windows installer is not signed, so what protects people is your GitHub account. Whoever can publish a release there can put a program on their computers. A Mac with a signed app also refuses a version that is not signed by you.

## Signing for the Mac

GitHub signs the Mac app and has Apple check it ("notarize") when the repository has these five secrets, under Settings, Secrets and variables, Actions. With none of them it builds an unsigned app and warns. With only some of them it stops.

| Secret | What it is |
| --- | --- |
| `MAC_CERTIFICATE` | The certificate with its key, `minion.p12` below, as base64 text |
| `MAC_CERTIFICATE_PASSWORD` | The password you gave that file |
| `APPLE_API_KEY` | The whole text of the `.p8` file, with its first and last line |
| `APPLE_API_KEY_ID` | The Key ID beside that key |
| `APPLE_API_ISSUER` | The Issuer ID above the list of keys |

You need a paid membership of the Apple Developer Program, and to be its Account Holder. A Mac is not needed. Work in a folder outside the repository, and never commit any of these files.

**The certificate.** In Git Bash:

1. Make a key and a request: `openssl req -new -newkey rsa:2048 -nodes -keyout minion.key -out minion.csr -subj "//CN=MINION"`
2. At developer.apple.com, open Certificates, then add one of the kind "Developer ID Application" with the G2 intermediate. Upload `minion.csr` and download the certificate as `developerID_application.cer`.
3. Turn it into text: `openssl x509 -inform der -in developerID_application.cer -out minion.pem`
4. Put both into one file and choose a password: `openssl pkcs12 -export -inkey minion.key -in minion.pem -out minion.p12 -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1`. A Mac can't read the newer kind that openssl makes without the last options.
5. Copy it for the secret: `base64 -w0 minion.p12 | clip`

**The key for notarizing.** At appstoreconnect.apple.com, open Users and Access, Integrations, App Store Connect API, and make a team key with the role Developer. The `.p8` file can be downloaded only once.

Keep `minion.p12` and its password somewhere safe. The certificate has an end date, which `openssl x509 -in minion.pem -noout -enddate` shows. Make a new one before it. Apps signed until then keep working, and a new certificate of the same Apple team also updates them.

After the first signed release, change what `README.md` and `docs/desktop.md` say about opening and updating the Mac app.

To sign on your own Mac, set `CSC_NAME` to the name of the certificate in its keychain before `pnpm desktop:build`. For notarizing, also set `APPLE_API_KEY` (the path of the `.p8` file), `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`.
