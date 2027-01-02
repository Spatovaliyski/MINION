# The desktop app

A window around the same MINION that `pnpm start` runs: same page, same data in `~/.minion`. It can also show the MINION of another computer. Only one can run on a computer at a time, so stop `pnpm start` before opening the app.

## Build it

An installer is made on the system it is for. You need Git, pnpm and Node 24.16 or newer. On a Mac, take Node from nodejs.org: Homebrew's can't be packed into an app.

```
pnpm install
pnpm desktop:build
```

The installer is in `apps/desktop/release`. Without a paid certificate (`docs/releasing.md` says how to use one) it is not signed:

- Windows may show "Windows protected your PC". Choose More info, then Run anyway.
- A dmg built on your own Mac opens normally. One copied from elsewhere needs System Settings, Privacy & Security, Open Anyway.

`pnpm desktop` runs the app without making an installer.

The first start of a new version can change the format of your data. MINION keeps a copy from before; `docs/self-hosting.md` says how to go back to it. New versions and updates: `docs/releasing.md`.

## Use it in the browser

Click the MINION name, or the icon in the tray, and choose "Open in the browser". It is the same MINION, so the app has to keep running. Closing its window is fine, quitting is not.

## The window and its menu

On Windows and Linux there is no menu bar and no separate title bar: the top row of the page is the title bar, and the window buttons sit at its end. Drag the window by any part of that row that is not a control. Click the MINION name at its start, or the mark in a narrow window, to connect to another computer, go back to this one, open MINION in the browser, start at sign-in, check for updates, reload, zoom or quit. The usual keys still copy, paste, reload and zoom. The tray menu is as before. With a file in the Files tab that isn't saved, the app asks before it quits, restarts for an update or changes to another computer.

On a Mac the menu is in the system's menu bar too. The window buttons sit at the start of that row, then come the button for the side bar and the MINION name with its menu.

MINION also asks before it quits while an agent or a check runs, and says whether the work is for you or for a linked computer. It doesn't matter how you quit: by the keys, a menu, the tray or the Dock. A hidden window comes up for the question. It doesn't ask when nothing runs, when the computer shuts down, or after you agreed to restart for an update.

The first start goes straight to the MINION of this computer. Its page has a link to connect to another one, and so has the menu.

"Choose folder", where a project is added, opens the system's own window for it. It is there only while the window shows this computer's MINION: a browser never tells a page the path of a folder.

While the window shows another computer, its page can't change this computer's sign-in setting (use the tray), and the app asks you before it switches back to this computer or quits. If that computer runs an older MINION, the window keeps the usual title bar and menu bar.

## Notifications

The app shows a system notification when something needs you and when a goal is done, also while its window is closed to the tray or shows another computer. Press it to open the place. An old one, from before MINION was restarted or with more than 30 after it, brings up the window without the place. Switch them off in Settings, under Notifications. After you quit MINION there are none. While another computer can't be reached there are none either; the app keeps trying, at most five minutes apart.

On Windows a notification needs the app's id on a Start menu shortcut. The installer puts it there, from `appId` in `electron-builder.yml`, so keep it the same as `APP_ID` in `src/main.ts`. With `pnpm desktop`, without an installer, Windows may show none. If the installed app shows none, look under Settings, System, Notifications in Windows, and at "Do not disturb".

On a Mac this has not been tried.

## Helping a linked computer

Settings, Linked computers says what a computer does for another one. This is how the app behaves while it lends:

- **Awake.** With "keep awake" on, the computer stays awake while agents or checks run, and also while it only waits for work of a linked computer that is connected. While it only waits, a laptop does so only when plugged in. Keep the lid of a MacBook open: a closed lid can still send it to sleep.
- **Updates.** When a linked computer has a newer version, the app looks for it at once and shows a notification when it is ready. You still press "Relaunch to update" yourself. If the release has no file for this system yet, "Check for updates" says so, and the app looks again later.
- **Programs.** An app that is started from the Dock doesn't know what your terminal knows. So on a Mac, the app asks your shell for the folders of programs and for a short list of variables (`SHELL_NAMES` in `packages/platform/src/environment.ts`). Their values are never written to the log. If you install a program while MINION runs, it is found without a restart, except on Windows: when a setup or a check can't find a program, MINION asks the shell again, at most once a minute, and tries once more. On Windows, restart MINION after you install one.
- **A program is still missing.** The message at the task names the program and the computer. Install it there, then let the task go on.

On a Mac:

- The first time MINION looks for other computers, macOS asks whether it may find devices on your local network. Allow it. If you said no, turn MINION on in System Settings, Privacy & Security, Local Network.
- Linked computers see the name from System Settings, General, About. After you change it, restart MINION.
- If Git is too old, install the newest Command Line Tools in System Settings, General, Software Update.

## Mark a spot in your app

Start your app as you usually do, for example its dev server. Open the Browser tab of the side panel, or press the crosshair in the message box. Type the address, such as `localhost:5173`. MINION remembers it for the project.

Use your app there until you see what you mean. Press "Mark a spot", click the spot in the screenshot or move to it with the arrow keys, write a note and press "Add to message". Both are now in your message box in MINION. Check them, then send.

The Browser tab keeps what your app stores, such as a sign-in, only until you quit MINION. It can't use the camera or the microphone, download files or open other windows.

## Use it from another computer

Projects, accounts and agents stay on the first computer (here: the Windows PC). The other one only shows them, so the PC has to be on, awake and running MINION. In Windows, set sleep to "Never" while plugged in.

### At home and away: Tailscale

1. Install Tailscale on both computers and sign in with the same account.
2. On the PC, open Settings, then Phone, and turn it on.
3. Show the code and copy the pairing address. It works once, for one minute.
4. On the Mac, open MINION, choose "Connect to another computer" and paste it.

After that the Mac stays paired, at home and in another town.

### At home only, without Tailscale: home network

On the PC, open Settings, then Home network, and follow the steps there, including the certificate and the firewall. Then enter the address it shows in the app on the Mac.

### What the other computer can't do

As on a phone: add projects or accounts, change the approval mode, turn on automatic merging, pair devices, and change remote access.

Marking a spot works, but the preview opens from the computer you sit at. `localhost` there means that computer. To see an app that runs on the other one, type that computer's network name or address, if the app listens on the network.
