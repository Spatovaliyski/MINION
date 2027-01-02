# Backlog

Chosen on 30 December 2026. The numbers are those of the comparison with agent-orchestrator. Order: 1, 4, 5, 8, 3, then 2, 6, 7.

Each item gets its own branch from `main`. Merge it before starting the next one, because several of them change `packages/contracts`.

## 1. Desktop app for Windows and macOS

Branch `desktop-app`. Size: large. How to build and use it: `docs/desktop.md`.

Built:

- [x] A window that starts MINION itself, with the same data as `pnpm start`
- [x] Closing the window keeps the agents running; a tray icon opens it again or quits
- [x] Start when you sign in to the computer (off by default)
- [x] Connect to MINION on another computer, without starting a second one here
- [x] `pnpm desktop:build` makes an installer on the system it runs on

To try. So far it ran on Windows with simulated agents, unpacked and not installed:

- [ ] Install it on Windows and use it with your own projects
- [ ] The tray menu and "Start when I sign in"
- [ ] Switching from this computer to another one, with its question about the agents
- [ ] Connect from a second computer
- [ ] Build and try it on the Mac

## 4. Reasoning effort per role

Branch `effort-per-role`. Size: medium. Starts in `packages/contracts`.

Each account of a role gets an effort next to its model. Claude and Codex receive it. "Usual" leaves it to the provider. Done when a test shows that both receive what was chosen.

- [x] Built. Tried with simulated agents, and with the installed Codex against a pretend model
- [ ] Seen with real accounts: the levels each model offers, and Claude Code's own default on a resumed chat

## 5. How full a chat is

Branch `context-meter`. Size: medium. Starts in `packages/contracts`.

The Manager chat and role chats show how much of the model's room is used, with a button for a new chat. First step: check that both providers report it. If one doesn't, say so in the chat instead of guessing.

Both report it: Claude per request, with the model's context window in the result of a turn; Codex in `thread/tokenUsage/updated`, last request and `modelContextWindow`.

- [x] Built. Tried with simulated agents, and Codex's numbers with the installed Codex against a pretend model
- [ ] Seen with real accounts: Claude Code's numbers, so far only read from the types of its SDK, and that its window is found for the models you use
- [ ] Seen with a real Codex account: the number after Codex has summed up a long chat

## 8. Mark a spot in your app and send it to an agent

Branch `preview-annotate`. Size: large. Needs item 1.

- [ ] 8a. Attach pictures to a message or a task (built, to try)
- [ ] 8b. A preview window in the desktop app, where a click marks a spot and sends a picture of it with your note (built, to try)

A browser tab can't read another app's page, so 8b is for the desktop app only.

8a. How it behaves is in `docs/PLAN.md`, section 5. Claude receives pictures as image blocks, Codex as image items with the data in them. For 8b, `sendMessage` and `createTask` take `pictures`, a list of files in base64, so the desktop app's main process needs no upload of its own.

Built:

- [x] Attach, preview, remove and see them, in the Manager chat, role chats and the new-task form
- [x] Tried in the demo with simulated agents: paste, drop and pick (made by script in the browser), a phone-sized window, and a task
- [x] Tried with the installed Codex against a pretend model: a picture reaches the model, once

To try:

- [ ] A real Claude account: the agent describes a picture you attached. So far only read from the types of its SDK
- [ ] A real Codex account: the same
- [ ] With real agents, a picture that the provider refuses (broken or odd): after two tries it should be left out and you should be told. This only happens when the provider's error names an image or a picture
- [ ] Paste a screenshot with your own keyboard, and drag a file from the Explorer
- [ ] From your phone: take or choose a photo and send it
- [ ] In the desktop app: paste, drop, pick and open one large

8b. How it behaves is in `docs/PLAN.md`, section 5, and how to use it in `docs/desktop.md`. The preview never sends: a mark goes into the message box of the chat it was opened from, as an attached picture with your note, and you send it there.

Built:

- [x] A preview window with its own storage and no way into MINION, opened from the message box of the Manager or a role
- [x] The mark is drawn on a screenshot in MINION's own window, never on your page
- [x] The address is remembered for each project
- [x] Tried on Windows with the unpacked app, simulated agents and a small local page, driven by script through Chromium's debugging port: open, mark, see it in the message box, send, close and open again. The page got no permissions, downloads, new windows, files or MINION

To try:

- [ ] Use it by hand with your own app running: the window's size and look, and clicking the spot with your own mouse
- [ ] An app that needs a sign-in: it is kept until you quit MINION
- [ ] An app behind https with a certificate of its own: expected not to open
- [ ] From a second computer that shows this MINION: the preview opens from that computer, so `localhost` means that one
- [ ] The installed app, after `pnpm desktop:build`
- [ ] On the Mac
- [ ] With real agents: that the agent finds the spot you ringed

## 3. Token totals per goal and project

Branch `token-totals`. Size: medium.

A goal and a project show their tokens, split into Manager, review and workers. Uses what is stored per turn. Agents get no extra text.

How it behaves is in `docs/PLAN.md`, section 5.

- [x] Built. A goal's line is below its message in the Manager chat, a project's on its Project page
- [x] Tried with simulated agents: the tests, and by hand in the demo, also in a phone-sized window

To try:

- [ ] Real accounts: the numbers against what Claude and Codex say you used. Claude's leave out calls on the side, so expect them to be a little lower
- [ ] A turn that you stop, or that hits a limit: the total says "incomplete" where the provider named no tokens, and may miss some where it named only part
- [ ] With a real Manager: that a goal begins at the message you would call its start
- [ ] A project from before the update: its total has the old turns, and goals begin with your next one

## 2. Notifications

Branch `notifications`. Size: small on the computer, medium on a phone.

A system notification when something needs you and when a goal is done. Phone push comes after that.

How it behaves is in `docs/PLAN.md`, section 5, and `docs/desktop.md`.

Built, for the computer:

- [x] Notifications from the desktop app, also with its window closed to the tray or showing another computer's MINION, and from a browser tab after you turn them on in Settings
- [x] One for each thing, none again after a reload, none for what you are looking at, several together as one, a press opens the place (an old one only brings up the window), and only the kind of thing and the project's name in the text
- [x] Tried with simulated agents: the tests; in the demo in a browser, with the browser's notification replaced by a recorder; and the unpacked desktop app on Windows with a hidden window and the system's notification replaced

To try. No real notification has been seen on any system yet:

- [ ] The installed app on Windows: it appears under MINION's name, and pressing it brings up the window from the tray, also when pressed later in the notification list (after a restart of MINION without the place)
- [ ] A browser tab: the browser asks, shows it, and a press brings you to the place
- [ ] A second computer that shows this MINION
- [ ] On the Mac
- [ ] With real accounts: a sign-out and a usage limit are each told once

Not built: phone push.

## 6. Keyboard shortcuts and command search

Branch `shortcuts`. Size: medium.

Includes a key that jumps to the next thing that needs you.

How it behaves is in `docs/PLAN.md`, section 4.

Built:

- [x] Ctrl+K (Cmd+K on a Mac): a search over every page, project, role, open task, and "New task", "Write to the Manager" and "Add project"
- [x] N goes to the next thing that needs you, the same list as the "Needs you" strip. A card of that list gets the focus, not its buttons
- [x] ? lists the keys, also from the keyboard button beside Settings in the side bar
- [x] The desktop app's menus take none of these keys
- [x] Tried with simulated agents: the tests, and in the demo at 1440x900

To try:

- [ ] Ctrl+K, N and ? with your own keyboard and layouts, in the desktop app and in your browser
- [ ] N with several things waiting: Escape closes what it opened, and N goes on to the next
- [ ] On the Mac: Cmd+K
- [ ] On your phone: nothing new in the way

## 7. Add a project by cloning or from a plain folder

Branch `add-project`. Size: small. How it behaves is in `docs/PLAN.md`, section 5.

Built:

- [x] Clone from an https or SSH address into a folder you pick, with a waiting state, a progress bar, a button to stop, and nothing left behind after a failure
- [x] A folder without a repository becomes one with a first commit, after you have seen what goes in and what stays out

Tried with simulated agents, on Windows:

- [x] Both ways in tests, with a real Git, a small server on this PC and no sign-in

To try:

- [ ] Clone a private repository of your own over https, with the sign-in Git has saved
- [ ] The same over SSH, with a key in the agent
- [ ] A large repository from GitHub: the bar and "Stop" during the clone
- [ ] A folder of your own without Git: read the list before you agree
- [ ] Both on the Mac

## 9. Team map shows who reports to whom

Size: small. After item 7.

The team map draws the hierarchy: the Manager at the top, lines down to the roles it leads, and apart from them the roles that report to you.

- [x] Built, with "You" above both. Tried in the demo with simulated agents, at 1440, 1100 and 375 wide, in both themes
- [ ] To try: the map and the board in your own window with your projects, on your phone, and at the Windows display scaling you use

## Asked for on 2026-12-30, built beside item 3

## 10. A new look that uses the full width

Branch `new-look`. Settings, project settings, Team and the other configuration pages use the whole area between the side bars, with sections set apart by lines and space in place of boxes inside boxes.

- [x] Built
- [ ] Look at it in your own window with your projects, on your phone, and at the Windows display scaling you use

## 11. Styled dropdowns and animation

Branch `motion`. Dropdown lists look like the rest of the app and their arrow has room. Pages, dialogs, lists and controls move gently, on Windows and in the browser, and not at all where the system asks for less motion.

- [x] Built. Tried in the demo, in a wide and a phone-sized window
- [ ] To try: how it moves in your desktop window and on your phone. With "Animation effects" off in Windows, nothing moves

## 12. No separate menu bar on Windows

Branch `app-menu`. The MINION, Edit and View menu leaves the window. What it did is inside the app, and the window's title area belongs to the page.

- [x] Built. Tried on Windows with the unpacked app and simulated agents
- [ ] To try by hand: drag and snap the window, the menu behind the MINION name, copy and paste with the keys, the question before quitting while you view another computer, the installed app, and the title area on the Mac

## 13. A better role editor

Branch `role-editor`. Editing or adding a role opens a wide window in place of the narrow drawer: what the role is at the left, its accounts and below them its rules at the right, one row for each account, and Save always in reach. On a phone it is one column.

- [x] Built
- [ ] Try it in your own window with your accounts, their real model names, at your Windows display scaling, and on your phone

## 14. The redesign from the handoff

One look for every page: a shared title and left edge, groups of rows, one way to show a state and an account, and setup in four steps. Item 15 replaces the setup.

- [x] Built
- [ ] To try: the desktop window, Windows display scaling, a real phone and a walk-through by keyboard

## 15. A first start without steps

Branch `first-start`. Pick agents, install them and Git with one button, sign in at the end. One page to open a project, with the system's window to choose a folder. The agents' own logos in color. How it behaves is in `docs/PLAN.md`, section 5, and `docs/agent-programs.md`.

- [x] Built
- [ ] To try on a Windows without Git: MINION's own copy, from the download to a finished task
- [ ] To try on a Mac without Git: Apple's window, also when it is closed
- [ ] To try on a Mac: the logo beside the window buttons, and in full screen
- [ ] To try: signing in to real accounts from the first start

## 16. The rework: a team that talks, decides and keeps moving

Branch `rework`. Size: very large. What and why: `docs/rework.md`. How each thing behaves: section 5 of `docs/PLAN.md`.

- [x] Built. Tried with simulated agents, in the browser and in the built app on Windows

To try:

- [ ] A message during a turn with real accounts, and one real goal from start to end
- [ ] What it costs in tokens, compared with the stored numbers from before
- [ ] Browser tab, terminal, editor and looking at a page on a Mac
- [ ] The side panel on a phone
- [ ] Videos with real accounts: whether agents look closer by themselves, and what it costs

Left open: making, renaming and deleting files in the Files tab, and agents that click in the Browser tab.

## Also open, not among the eight

- A first run with real Claude and Codex accounts. Nothing has run with a signed-in account.
- Pairing another computer over Tailscale: the code works for 60 seconds, which is made for scanning, not for copying a link to another computer.
- Keep the computer awake while remote access is on. Today it stays awake only while agents run.
