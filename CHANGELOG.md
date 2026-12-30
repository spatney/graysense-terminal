# Changelog

Each version's section is its release notes: on GitHub, and in Graysense's "What's new" when an
update is ready.

## 0.22.1 — 2026-12-29

- **Finished subagents make way for the ones at work.** While any are working, the finished ones in
  a session's **Subagents** panel are folded away, so the list stays short however many there have
  been. Click **Finished** to see them. They stay open while you read one and come back. Full app
  shares have this too.

## 0.22.0 — 2026-12-29

- **Ideas are grouped by project.** Fold away the projects you're not working on, and drop an idea
  in another group to move it there. The menu beside the search groups them by tag instead, or not
  at all.
- **Organize with Copilot.** A new button on the Missions page files missions under their project,
  tags them and points out the ones that look like the same work. It only fills in what's missing,
  and **Undo** takes it back.
- **Agents can add a bunch without making a mess.** You get one notification for all of them, and
  Copilot organizes them a little later, with the model Memory learns with (turn that off in
  **Settings > Agents**). A dot marks what's been added since you last looked.
- **Combine ideas that are the same work.** The result keeps all their notes. Copilot only suggests
  it: combining is always up to you, and can be undone.
- **Tags.** Short words like `#ci` say what a mission is about. Click one to see the others that
  have it, and change them where you read a mission.
- **Check what's still needed.** In the menu beside **Organize**, have an agent compare a project's
  missions with its code to find the ones that are done, outdated or there twice. You see what it's
  asked before it starts.
- **Agents can use your board.** They can look up what's on it, and they ask before they change it.
  They can't write over what you wrote since they read it.
- **More room for ideas.** Columns with nothing in them make way, and cards sit side by side when
  there's space.
- **Missions from incognito sessions stay on your PC.** They no longer sync. What was synced of them
  before is removed from your repository, unless you've changed it on another PC since.
- **Launch says when a folder is missing.** If a mission's folder isn't there, on a drive that's
  unplugged, say, you're told, instead of the agent starting in an empty one.

## 0.21.0 — 2026-12-28

- **Read missions without editing them.** Click a mission, or press Enter on it, and it opens beside
  the board (in place of the list in a narrow window) with its notes formatted: bold, code, lists
  and links, and checklists you can tick. Alt+Up and Alt+Down go to the ones before and after it,
  and Esc goes back.
- **Edit where you read.** Press E or the pencil to change the title and notes at full size. It's
  saved as you write, and Esc puts back what it said before.
- **Cards you can scan.** They show formatted text instead of raw Markdown, the folder a mission is
  for and how far its checklist has got.
- **Suggestions know their project.** A mission an agent adds is filed under the folder it works
  in and links to the session it came from, so **Launch** starts in the right place. For older ones
  without a folder, Launch asks where to start and puts the folders they mention first.
- **Look it over before it's sent.** The menu beside **Launch** opens a mission as a draft in a new
  session's message box, so you can change it or pick a model first.
- **Find them and put them in order.** Search missions with Ctrl+F or from Ctrl+K, show only one
  folder's, and drag cards up and down to put what matters first.
- **Menus give the keyboard back.** Close a menu and typing goes on where you were.

## 0.20.0 — 2026-12-28

- **Long sessions stay responsive.** In a turn that had gone on for hours, Graysense could fall
  further and further behind until it seemed to hang, most of all with **Find in conversation**
  open or after you scrolled up in the steps. Updates now wait until the window has shown the
  last one, so they don't pile up in front of your clicks and typing.
- **Lighter while agents work.** Following a long reply, keeping **Find in conversation** open and
  the labels that move while an agent works all take much less processor time.
- **Go through your messages.** Press Alt+Up and Alt+Down in a chat to step through what you
  asked, however much the agent did in between.
- **Long work logs open at their latest steps.** A turn with more than 200 steps shows the most
  recent ones, and the earlier ones a few hundred at a time or all at once. Earlier messages you
  loaded are put away again once you're back at the latest.
- **Matches stay highlighted** in a reply that's still being written.
- **Folders out of reach don't hold things up.** A folder on a network drive that's offline, or a
  file you attached from one, no longer keeps the rest of Graysense waiting while Windows looks
  for it.
- **Easier to find out what went wrong.** If the window stops responding, the log says how much it
  had to show, never what was said. **System stats** also shows how long updates take to reach
  the screen.

## 0.19.1 — 2026-12-27

- **Remote access lets go when you're done.** When you stop sharing or disconnect from another
  PC, Graysense now closes its connection to the relay instead of holding it until you quit.
  That leaves room for more people to share at once.

## 0.19.0 — 2026-12-27

- **Run commands from a reply.** Choose **Run in terminal** (▷) on a block of PowerShell, Bash or
  Command Prompt commands, or on the command in one of the agent's steps, and it runs in the
  session's terminal. If you're using that terminal, the command gets another one, so nothing
  you have running is disturbed. In PowerShell and Bash, several lines run as one command, so
  Ctrl+C stops them all. Full app shares have this too.

## 0.18.1 — 2026-12-24

- **Stopping a command isn't a failure.** Press Ctrl+C in a terminal and Graysense no longer
  says the command failed.
- **Fix with Copilot keeps out of your way.** When a command really does fail, you get a small
  button in the terminal's header instead of a box over your output. It goes away when you run
  something else.

## 0.18.0 — 2026-12-23

- **Get back to your PC without the QR code.** Turn on **Keep this link on this device** when
  you connect in Graysense Remote, and your phone reconnects after you close the page or restart
  it, for as long as your PC keeps sharing. It holds on to the link if your PC sleeps or drops
  offline. It's off by default and only for devices that are yours. **Disconnect** stops the
  automatic reconnect without losing the link; turn the option off or sign out to remove it.
- **Cleared chats get a new title.** After you clear a chat, it's named after the next message
  you send instead of keeping the old title. Forks and compared copies do the same. A name you
  gave it stays.

## 0.17.0 — 2026-12-23

- **See what subagents do.** Work an agent hands to others now shows as a card for each, with
  what it's doing, its model and how long it has taken. Open one, or **Subagents** in the
  session's header, to read its task, steps and answer, live or long after. Go through them with
  Alt+Up and Alt+Down, or stop one without stopping the rest. Full app shares have this too.
- **Match your device's light or dark mode.** The new **System** theme is the default and
  switches when your device does. If you were using Graphite, Graysense moves you to System
  once; choose **Keep Graphite** to go back.
- **Opens where you left it.** The window returns to the same place and size, maximized or not,
  and side panels you left open come back with their sessions.
- **Asks before closing on work.** Graysense tells you when an agent hasn't finished or a
  terminal is still running a command. Agents pick up where they left off next time.
- **Replies stay in view.** Fixed long replies running ahead of the view instead of being
  followed, and message boxes and labels shifting as sessions and icons load.
- **A tidier message box.** Its controls are lined up and labelled more clearly, and stay on
  one line on a phone.
- **Easier to recover from problems.** Logs from the last five runs are kept, Graysense says
  when it didn't close properly, and a problem in one session no longer stops the others.
- **Safer by default.** Graysense's window can only load its own files. MCP Apps reach only
  the domains their server declares. Middle-clicking a link opens it in your browser.

## 0.16.0 — 2026-12-23

- **Start typing right away.** A new folder session opens with the message box
  centered and the Git folder choices already in place. Messages appear as you
  send them, including over Remote. If sending fails, you get your text back.
- **Keep your place in a reply.** Scroll up even a little to pause following.
  **New activity** takes you back to the latest reply. Finished sections and
  code blocks stay in place, and work logs stay open while you inspect them.
- **Pick up where you left off.** Return to your draft cursor, the folder you
  were browsing and the last file you selected in Files or Changes.
- **Smoother resizing.** Drag the sidebar, Files panel or terminal divider.
  Double-click to reset it, or focus it and use the arrow keys and Home.
- **Quieter startup and live updates.** Background views load one at a time,
  quick operations skip the spinner, and changing model and usage labels have
  room to grow. Turn on **Settings > Appearance > System stats** and hover over
  the stats to see input latency, frame timing and unexpected layout shifts.

## 0.15.2 — 2026-12-22

- **Reconnect on refresh.** If your PC is still sharing, refreshing the same
  Remote tab or Home Screen window reconnects without another QR scan or pasted
  link, even if your phone dropped the connection. Commands are never resent.
  Choose **Disconnect** to stop reconnecting.

## 0.15.1 — 2026-12-20

- **Stay signed in to Remote access on your PC.** Sign in with Google once after
  updating and Graysense remembers your account across restarts. Quitting still
  stops sharing. On a shared PC, choose **Remote access > Sign out** to forget
  your account.

## 0.15.0 — 2026-12-20

- **Read and edit files in Graysense.** Open a file from **Files**, **Changes**, a diff
  or a search result. Find text, preview Markdown or select lines to attach to a message.
  Choose **Edit**, then **Save** to update an existing UTF-8 file in the session folder
  (up to 1 MB). If the file changed on disk, you can copy your edits before reloading.
- **Edit from your phone.** In a **Full app** share, files open full-screen without
  bringing up the keyboard. Tap **Edit** for undo, redo and indentation controls.
  Your edits stay on your device until you save them to the host.
- **Use Remote from your Home Screen.** Stay signed in with Google and scan a pairing
  code inside the app. Chat and the editor refit the screen when you fold, unfold or
  rotate your phone, without changing the zoom on your PC.

## 0.14.3 — 2026-12-19

- **More room for chat on your phone.** The message box starts with one line and grows
  as you type. In Full app, swipe through attachments in one row and choose **+ > Queue
  for after this turn** to send a follow-up without interrupting Copilot.
- **Keep the latest reply in view.** Opening the phone keyboard or writing a longer
  message keeps you at the bottom of the conversation unless you’ve scrolled up to read.

## 0.14.2 — 2026-12-19

- **Attach files from your phone or browser.** In a Full app share, use **+ > Upload
  files** or **Upload photos** to choose files on the device you’re using, up to 10 MB
  each. See progress, cancel an upload or remove an attachment before sending.
  Graysense keeps the copies on your PC, outside your project.
- **Terminal icons in the browser.** Powerline separators, Git branches, folders and
  other Nerd Font symbols now have a built-in fallback. No phone font installation needed.

## 0.14.1 — 2026-12-19

- **Smoother replies with a long session history.** The sidebar updates active sessions
  without sorting and regrouping past chats every time an agent’s status changes.
  Opening the session list and preparing search results also take less work.
- **Faster Full app sharing.** Graysense spends less time comparing long conversations
  and avoids redrawing the whole app for each remote update.
- **Keep terminal output in view on your phone.** Fixed a blank terminal on high-resolution
  displays. The view follows your typing, returns to the left edge after Enter and keeps
  recent output visible when the on-screen keyboard opens.
- **Refresh without pairing again.** A connected browser tab reconnects to the same share
  without resending commands. Choose **Disconnect** to turn off automatic reconnect.

## 0.14.0 — 2026-12-19

- **Take Graysense with you.** Open **Remote access** next to Settings in the sidebar.
  Sign in with Google, choose what to share, then copy a private link or show a QR code
  to scan on your phone. Use the same Google account on both devices. Your Copilot
  sign-in stays separate.
- **Share one session or a workspace.** Control a single terminal or chat, or switch
  between open chats and start new ones without moving the host’s focus. A workspace
  can include one terminal you choose. Read Markdown, expand tool output and respond
  to individual approval requests.
- **Mirror the full app in a browser.** With your explicit permission, both devices
  follow the same session, drafts, terminals and pages. Retry on another model,
  edit a message or review file changes before undoing a turn. Incognito views,
  sign-in screens and the Remote access dialog pause the mirror.
- **Stay in control.** Sharing is off by default. The sidebar shows connected devices
  and lets you revoke the link with **Stop sharing**. Only pair devices you trust:
  a shared terminal or full app can run commands with your privileges.

## 0.13.1 — 2026-12-18

- **Try changes in a separate copy.** Choose a Git project, then work directly in the project
  folder or start from the last commit in a separate copy (a Git worktree). Graysense recommends
  a copy when another agent is editing the same project.
- **Open Terminal before your first message.** Press **Ctrl+J** to create the copy and open a
  terminal there without sending your draft. If shell integration reports that you’ve left the
  copy, **Open in copy** starts a fresh terminal and keeps the old one running separately.
- **Set up the copy.** Review the suggested dependency command or enter your own. You can
  remember it for the project. Local settings such as `.env` are copied only if you select them.
- **Review before applying.** Click **Separate copy** to see the full changes, including terminal
  edits. Graysense flags files changed on both sides. Apply changes locally, open a pull request,
  keep the copy for later or discard it.
- **Find kept copies in the sidebar.** Expand **Project copies** to reopen work by project,
  see disk usage and recent activity, and clean up unused copies.

## 0.12.2 — 2026-12-17

- **Copilot now comes with Graysense.** Fixed “Copilot isn't on this PC yet” on machines
  where the Copilot CLI worked in a terminal. The installer, portable app and updates now
  include the runtime Graysense needs.
- **Sign in without installing a separate CLI.** Graysense uses your existing Copilot sign-in
  when available. Otherwise, choose **Sign in** and follow the prompts in the terminal.

## 0.12.1 — 2026-12-16

- **Graphite brings back Carbon’s near-black background and cyan accents.** The sidebar,
  conversation and message box now use distinct shades of charcoal. Code highlighting and
  terminal colors match the new palette. If you use Graphite, the change is automatic.
  Paper is unchanged.

## 0.12.0 — 2026-12-16

- **Two themes: Graphite and Paper.** Preview the new dark and light palettes in **Settings >
  Appearance** or type `> theme` in **Ctrl+K**. They carry through the title bar, conversations,
  code and terminal. If you used Carbon or Slate, Graysense switches to Graphite.
- **A quieter sidebar.** Copilot CLI sessions stay out of the history by default unless you
  open or pin them. You can still find them with **Ctrl+K**, or turn on **Settings > Appearance >
  Show CLI sessions in the sidebar** to see them all.
- **Windows taskbar icon.** Fixed a blank document icon that could appear instead of the
  Graysense mark after an update.

## 0.11.1 — 2026-12-16

- **The Graysense icon now matches the sidebar** in the Windows title bar, taskbar,
  shortcuts, notifications and installer. The browser favicon and About page use it too.

## 0.11.0 — 2026-12-15

- **Next up** brings waiting questions and approvals, mission reviews, memory suggestions,
  unsent drafts and unfinished sessions together. Find it on the start screen or press
  **Ctrl+K** and type `!` to search the list. Opening an item never sends a message or approves
  an action.
- **Pick up where you left off.** Resume a session and choose **Continue** to put its latest
  next step above your draft. **Clear next step** removes it from Next up without losing the
  summary. Closing a session right after typing keeps your last edit.
- **Review missions in the conversation.** Open the changed files and mark a mission done
  without going back to the board. If you change your mind, choose **Undo**.
- **More selective memory.** Agents start with pinned memories, a few preferences and matches
  for the task. Follow-ups bring in newly relevant context. Expand **Used memories** under a
  reply to see why each item was shared and what it said at the time.
- **More control over learning.** Review everything learned now includes session summaries.
  Bulk review leaves approval rules and proposed deletions for you to decide individually.
  After a restart, Graysense works through the whole learning queue instead of just the first
  six conversations.

## 0.10.0 — 2026-12-15

Graysense has a flatter, cleaner look across all four themes, from the sidebar and conversations
to Missions, Memory, Customize and Settings.

- **Start in a project.** Pick a recent folder on the home screen or choose one from the
  message box. Your draft goes with you without being sent. Suggested prompts also keep
  anything you've already typed.
- **Fewer trips through menus.** Open a terminal beside **New session**, go to Settings from
  the gear beside your account, or hover over an open session and choose **Open to the side**.
- **Narrow a search without retyping.** In **Ctrl+K**, switch between **All**, **Sessions**,
  **Files** and **Commands**. The `@`, `#` and `>` shortcuts still work.
- **More room in small panes.** Approval requests keep the command and its controls readable,
  and the `/` and `@` menus scroll to the item you select with the keyboard.
- **Terminals fit when they open**, even with Windows animations turned off.

## 0.9.4 — 2026-12-14

- **Task summaries now read like replies.** When Copilot sends its final answer as a task summary,
  paragraphs, lists and code render as Markdown instead of running together in a green status line.

## 0.9.3 — 2026-12-13

- **Reports open when you choose.** A reply can offer **Open report**, **Open table** or
  **Open dashboard** without splitting the conversation or switching away from the tab you're
  reading. Copilot is asked to give the takeaway in chat rather than repeat a separate report.
- **Checklist updates are yours to send.** Read-only views no longer have a **Send to agent**
  button. After you change a checklist, **Add update to draft** puts just the changed items in
  your message box, keeping anything you've already written.

## 0.9.2 — 2026-12-13

- **Prompt cards respond on the first click.** Submit and the other buttons stay under your
  pointer when the keyboard shortcuts appear.

## 0.9.1 — 2026-12-12

A closer look at the details, mostly in the conversation and the message box.

### The sidebar

- **The Graysense mark is just a mark**: clicking it no longer starts a new session; **New
  session** (Ctrl+Shift+N) does. In the collapsed sidebar, the pencil starts a session straight
  away, and right-clicking it offers the other ways to start.
- **Shortcuts when you want them**: New session and Search show their keys while you point at
  them, not all the time.

### The conversation

- **Answers sit closer to your questions**, and there's less empty space between one exchange
  and the next.
- **Quieter work logs**: steps are a shade dimmer than the answer, and brighten when you point at
  them. A step's lines added and removed, and how long it took, follow its name instead of
  sitting at the far edge. While Copilot works, the log says what it's doing ("Running the
  tests") rather than repeating the step under it, and "Thought it through" reads as words,
  without stray asterisks.
- **Long messages fold**: a long message of yours (a pasted log, say) shows its first 12 lines,
  with **Show more**. Find in conversation opens it when what it found is inside.
- **Stopping is tidy**: stop Copilot while it waits for an approval or an answer, and the card
  above the message box goes away, since nothing can answer it any more. The conversation says
  "Stopped" once, instead of "Turn aborted" and "Operation cancelled by user".

### The message box

- **Approvals and the message box line up**: a card waiting above the box has the same rounded
  corners, so the two read as one.
- **Attach from the home screen**: its message box has the + too. Files you pick start a session
  with your message, as pasting an image does.
- **One question at a time**: a new session's greeting asks what to build, and the box under it
  says what you can ask instead of asking again.
- **The / menu** looks like the app's other menus, and each command fits on one line.

## 0.9.0 — 2026-12-11

The last part of a calmer Graysense: everything that opens over your work gets the same quiet
look, text is easier to read in every theme, and Graysense works better with a screen reader and
the keyboard.

### One quiet look

- **Dialogs** have more room and a clearer title, and the window behind them dims without
  blurring.
- **The command bar** (Ctrl+K, Ctrl+Shift+P) has a bigger search box and taller rows. The row
  you're on is a soft grey instead of the accent color, and the letters you typed are in bold.
- **Menus, the model picker, notifications and the find bar** share one surface, with softer
  shadows in the dark themes. The model picker marks the reasoning effort you chose without a
  colored ring.
- **Tooltips** are flat, and dark in every theme, Paper included.
- **Labels in sentence case**: group names in the command bar, the shortcut sheet, menus and the
  model picker, and section titles across the pages, no longer shout in capitals.

### Easier to read

- **Faint text** (times, hints, counts, placeholders) has more contrast in all four themes: it
  meets WCAG AA (4.5:1) on every surface it sits on.
- **White text on accent buttons** meets it too in Graphite and Slate, and so do **Paper's green,
  amber and red**.

### Screen readers and the keyboard

- **Every icon button has a name** a screen reader can announce, the same as its tooltip: Send,
  Stop, Copy, Wrap lines and so on. The send button's says what it will do: send, steer Copilot or
  queue the message.
- **A menu opened from the keyboard starts on its first item**, so Enter picks it right away.
  Opened with the mouse, nothing is highlighted until you point at it.

### Also

- The README has a new screenshot of the new look.
## 0.8.0 — 2026-12-11

The third part of a calmer Graysense: Settings, Memory, Missions and Customize become pages with
room to work, the way Claude and ChatGPT lay out their settings and the Codex app its Customize.

### Settings

- **One category at a time**: Appearance, Agents, Terminal, Memory, Sync, Updates & about and
  Advanced, listed on the left (a row of chips in a narrow window). Up and down go through them.
- **Search finds a setting in any category**, listed under its category's name, with how many
  match beside each category in the list.
- **Settings › Memory** has everything about how memory works: learning, sharing, reviewing
  everything learned, the learning model, the projects it doesn't learn from, tidying, export and
  import, and forgetting everything. The gear on the Memory page goes there.
- Links into Settings land on the right category: About in the account menu opens Updates &
  about, GitHub sync's buttons open Sync, and a folder's "Sessions folder settings" opens Agents.

### Memory

- **Notes, Learned and Review.** Review, counted on its tab and in the sidebar, has what waits for
  a yes or no: new memories (Accept, Edit, Dismiss), suggested updates and approval rules, and
  **Accept all**.
- **Learned shows the memory you pick beside the list**: where it came from (with a link to the
  conversation), when agents last used it, how sure learning is, and its history, with Pin, Edit
  and Delete. Up and down go through the list. In a narrow window it opens in place, as before.

### Missions

- **A board**: Ideas (with the capture box at its top), In progress, Ready for review and Done.
  Drag a card to another column to move it along, or onto a session in the sidebar to hand it
  over, as before. Done shows the latest five, and Show all the rest. The arrow keys go between
  cards and columns.
- In a window too narrow for four columns, it's the list by status.

### Customize

- **One page for what your agents work with**, in the sidebar in place of MCP servers and
  Plugins: **MCP servers** (pick one to see its details beside the list), **Plugins**, **Prompts**
  (moved from Settings, with the parts you fill in) and, new, **Agents & skills**: the custom
  agents and skills the session in front can use, where each comes from (a plugin, the repository,
  your config), with **Work as** and **Use**.
- Agents can open a tab for you: the page setting takes `mcp`, `plugins`, `prompts`, `skills` or
  `customize`.

### Also

- In the collapsed sidebar, a session's initial takes a dragged mission or files, like its row.
- Esc goes back to your session from a page even when nothing on the page has the keyboard.

## 0.7.0 — 2026-12-11

The second part of a calmer Graysense, after Claude and the Codex and Claude Code apps: one
sidebar, one session at a time, and side by side when you want it.

### One sidebar

- **Everything in one place on the left**: New session (its ⌄ has the other ways to start),
  Search, the Missions, Memory, MCP servers and Plugins pages, a line when something needs you,
  and your sessions: the ones open (sessions and terminals, with what each is doing), pinned
  ones, then Today, Yesterday and earlier. Rename (F2), pin, reveal and delete from a row's menu;
  drag open ones to reorder them.
- **No tab strip, rail or status bar.** What the status bar said moved where you'd look for it:
  your account at the foot of the sidebar, with premium requests left, and a menu with **Restart
  to update**, GitHub sync, memory, settings, shortcuts, what's new and the version. A dot on
  your avatar says when something there wants a look. System stats, when on, sit just above it.
- **Ctrl+Shift+B** shrinks the sidebar to a rail of icons, with the open sessions as initials and
  their status. In a narrow window it does so by itself, and opens over the sessions when you
  need it. Drag its edge to make it wider or narrower.
- **Pages, not panels**: Missions, Memory, MCP servers, Plugins and Settings open in the main
  area, at a readable width. Esc, or the session in the sidebar, takes you back.

### One session at a time, side by side when you want

- **The session you pick fills the window**, like a conversation in a chat app. Its header has its
  name (click it for its menu), where it works, and its tools.
- **Side by side on demand**: Ctrl+click a session in the sidebar, choose **Open to the side**, or
  drag it onto the session you're in. Up to four show at once, arranged automatically, in columns
  or in rows (Ctrl+Shift+L). Ctrl+Shift+Enter maximizes one for a while, and a pane's × takes it
  out of the view (it stays open). Graysense reopens them side by side next time.

### A terminal for each session

- **Ctrl+J** opens a terminal in the session's folder, under the conversation, and hides it again;
  it keeps running meanwhile, and closes with its session. Drag its edge to resize it. A command
  that fails there offers **Fix with Copilot**, which goes straight to that session. Pop it out to
  make it a terminal of its own, without restarting it.
- Terminals of their own (Ctrl+Shift+T) are listed with the open sessions.

### Also

- **Ctrl+Shift+H** finds a session by name. **Ctrl+Tab** and **Ctrl+Alt+1–9** go through the open
  sessions; a session's own terminal isn't one of them.
- Drag a mission onto a session in the sidebar to delegate it, or files onto one to attach them.
- The agents overview (Ctrl+Shift+O) has the activity feed that was under the sessions list.
- Notifications slide in at the top right, clear of the message box.

## 0.6.0 — 2026-12-11

The first part of a calmer Graysense, after Claude and ChatGPT: the conversation, the message box
and the home screen.

### Easier to read

- **Bigger, calmer text**: answers and your messages are 15px, with more room between lines and
  turns. **Settings › Appearance › Chat text** makes them Compact (14px) or Large (16px).
- **Your messages are plain bubbles**, without the tint and border. Tables read as rows, code
  blocks are rounder and quieter, notices like "Compacted the conversation" are dividers, and
  "Used 2 memories" is a quiet line instead of a colored pill. The accent color is kept for what
  you can act on.

### Approvals where you look

- **Approvals, questions, forms and plan reviews wait above the message box**, so they stay in
  sight while you scroll back to read what led to them. The work log marks where each came
  ("Run a command · Waiting for your approval"); click it to go to the card. The keys work as
  before (Y, A, N, 1–9, Esc and Ctrl+Shift+A), and Find in conversation still finds what a card
  shows.

### A simpler message box

- **One mode chip** in place of Ask / Plan / Autopilot, the shield and the custom agent chip. Its
  menu says what each mode does, and holds **Approve all tool calls** and **Work as** (your custom
  agents). Shift+Tab still switches modes, and the chip says "Approving all" in amber while that's
  on.
- **Usage at a glance**: the context meter shows its percentage. Click it for the context window,
  the session's tokens and premium requests, how many premium requests you have left and when
  they reset, and **Usage by model**.
- **Jump to latest** sits just above the message box, however tall the box or a waiting card is.

### Fewer buttons on messages

- **Your messages**: Copy, Edit, and ⋯ for Undo from here, Fork into a new session, Fork into a
  worktree, Save as a prompt and Save to notes.
- **The latest answer keeps its actions in sight**: Copy, Save to notes and Retry (on the same
  model or another). Older answers show theirs when you point at them.

### A quieter start

- **Home and new sessions**: a smaller mark and the greeting above the message box, and where the
  session will work just under it (click it to change). Four suggestions, and recent sessions lined
  up with the box. A new session in a folder where another agent is changing files says so under
  the box, with **Start in a worktree instead**.

## 0.5.0 — 2026-12-11

### Faster

- **Streaming sends only what's new**: as an answer or a command's output streams in, the window
  gets just the text added, not all of it again. A 20 KB answer now sends about 30 KB to the window
  instead of 1.2 MB.
- **Long answers stay smooth**: finished paragraphs aren't drawn again while the rest arrives, and
  code is colored once its block is complete. Near the end of a 20 KB answer, an update takes
  about 2 ms instead of 27.
- **Only what changed is drawn again**: one agent's update no longer redraws every tab. Tabs you
  can't see wait until you look, terminals out of sight give back their graphics memory, and a
  minimized Graysense gets fewer updates. With nothing going on, it does next to nothing.
- **Starts sooner**: the code loaded before the first screen went from 1.4 MB to about 0.6 MB.
  Terminals, code coloring and the side panels load in idle time just after.
- **Long conversations open fast**: a resumed session arrives with its latest turns (about the last
  300 steps), so a 400 MB session's first update is under 0.5 MB instead of 4 MB. **Show earlier
  messages** brings back more, and Find loads the whole conversation before it searches.
- **Never misses a step**: if Graysense falls behind a very busy agent, it reads the conversation
  again from the session's history once the turn settles, instead of skipping what it missed.
- **See how it keeps up**: **Settings › Appearance › System stats in status bar** now also shows
  how quickly Graysense keeps up with its agents. Hover it for updates a second, data sent, the
  slowest update and any late frames.

### Smoother

- **Changes happen when you click**: tabs, modes, Approve all, layouts and themes switch at once,
  and go back if Graysense can't make the change.
- **Calm motion**: answers stream in smoothly (**Settings › Appearance › Smooth streaming**), panes
  and the side panel glide into place when the layout changes, and new turns and tabs ease in. With
  Windows set to show fewer animations, everything appears in place.
- **Approvals can't take your typing**: a card that appears in another tab while you type waits
  for you instead of taking the keyboard, and ignores keys for a moment after it appears, so a
  stray Enter doesn't approve anything.
- **Answer from the keyboard**: **Ctrl+Shift+A** goes to the next approval or question waiting for
  you, in any tab (so does "needs you" in the status bar). There, Y allows, A allows for the
  session, N denies (type why, then Enter), 1–9 pick an answer, Enter takes the plan's recommended
  step and Esc goes back to your message.
- **Change a message while it waits**: hover a message waiting for the agent to **edit** it (it
  goes back to the message box), **send it now** (at the agent's next step) or **remove** it.
- **The keyboard goes where you expect**: side panels open with their search box ready, and
  dialogs keep the keyboard until they close, then hand it back.
- **Many tabs**: with more than fit, the mouse wheel scrolls them, **All tabs** lists every one with
  its status and folder, and the tab you're on stays in view.

### Clearer

- **One command bar** (Ctrl+K) for open tabs, notes, sessions, conversations, files and commands.
  Type `>` for commands (Ctrl+Shift+P opens it so, with the ones you ran lately first), `@` for
  tabs and sessions, or `#` for files. New commands work on the session you're in: stop it, switch
  its mode, approve all, rename, fork, attach files, copy the last answer, show its files and
  changes, or send to several models.
- **Every agent at a glance** (Ctrl+Shift+O, or *agents working* in the status bar): what each is
  doing and for how long, its tokens and premium requests, messages waiting and files changed.
  Show the ones that need you or are working, stop one or all of them, switch Approve all, or go
  to one.
- **When Copilot can't start, the home screen says why**: its runtime isn't on this PC, you're
  signed out (**Sign in** opens a terminal running `copilot login`), or something else went wrong
  (with the details). **Retry** tries again, and so does coming back to Graysense. The account
  Copilot works as shows in Settings and in the status bar's tooltip.
- **What's new**: after an update, Graysense offers that version's notes (they're in the command
  bar too). Now and then a **tip** under the message box points out something you haven't used
  yet, at most one new tip a day (**Settings › Appearance › Tips**).
- **Plain words**: Graysense says tab, session or terminal, never "bay".

### More you can do

- **Compare models**: right-click Send (or use the + menu or the command bar) and choose **Send to
  several models…**. Pick two to four, each showing its premium-request multiplier: each gets a
  copy of the conversation and your message, in a worktree of its own if you like. They work side
  by side, each labelled with its model; **Keep this one** closes the others and takes the
  original's place.
- **Terminals and agents work together**: with shell integration (PowerShell and Command Prompt;
  **Settings › Terminal › Shell integration**, on by default), a terminal follows the folder you
  `cd` to and marks each command. Ctrl+↑/↓ jumps between commands, and failed ones show red beside
  the scrollbar. A failed command offers **Fix with Copilot**: an open agent or a new one gets the
  command, the end of its output and the folder. Right-click to send a selection, or the last
  command and its output, to an agent. Ctrl+click a file (`src\app.ts:12`) to open it in VS Code at
  that line.
- **Custom agents, skills and saved prompts**: when Copilot has custom agents, a chip beside the
  mode switches between them (or type `/agent <name>`). Type `/` for Graysense's commands, your
  skills and your saved prompts. Save any message as a prompt, with parts written `{{like this}}`
  to fill in each time (Tab goes from one to the next); **Settings › Prompts** lists them.
- **Attach just the lines you mean**: select lines in a diff or in the Files preview and choose
  **Attach lines 12–30**, and the agent gets just those lines. Select text in an answer or a step
  and **Quote in reply** puts it in the message box, quoted (code and output as a code block).
- **Saved workspaces**: keep the open sessions and terminals as a named workspace (**Workspaces ›**
  in the ⌄ menu beside +, the command bar, or the button atop Sessions). Open it again later, with
  the layout you had, beside the open tabs or instead of them.
- **Usage by model**: each turn's work log says the tokens it used, and **Usage…** in a session's ⋯
  menu breaks them down by model (calls, in, out, cached). The premium requests tooltip in the
  status bar shows the focused session's too.
- **Summon Graysense from any app** with a key of your choosing (**Settings › Advanced › Summon
  Graysense**, off at first; Ctrl+Alt+Space is suggested). It comes to the front with the keyboard
  in the message box; press the key again to send it back.

### Known limitations

- Saved prompts and workspaces stay on the PC where you made them: sync doesn't carry them yet.
- Shell integration works in PowerShell and Command Prompt. Git Bash and WSL terminals don't follow
  `cd`, mark commands or offer Fix with Copilot.
- Graysense runs agents with the Copilot runtime (`copilot-runtime.exe`) that building Graysense
  puts in place; the Copilot CLI installed on its own doesn't work in its place yet. Where the
  runtime is missing, the home screen says so (or set `COPILOT_CLI_PATH` to one).
- Copies made to compare models are ordinary tabs again after Graysense restarts. Without
  worktrees they share a folder, so files one changes change for the others.
- Quote in reply takes an answer's text without its formatting, and lines attached from a step's
  diff are numbered as the file was right after that edit.

## 0.4.0 — 2026-11-15

### Undo, edit, retry and fork

- **Undo from here**: hover one of your messages and undo it. The conversation goes back to just
  before it, the message returns to the message box, and the files the agent changed since are put
  back as they were (files you changed by hand since are left alone). A dialog lists what goes
  first. Graysense now records the files agents change so it can do this (**Settings › Agents ›
  Track file changes for undo**, on by default); turns from before this version undo the
  conversation only.
- **Edit and send again**: the edit button on one of your messages now takes the conversation back
  to it, after the same check, so you can change it and send it again. Before, it only copied the
  message to the message box.
- **Retry** the last answer, on the same model or another one.
- **Fork a conversation** into a new session: all of it from the bay's ⋯ menu, or from any of your
  messages (the copy stops just before it and puts it in the message box). The fork keeps the
  model, thinking level, context window and approval choice.

### Agents side by side

- **Worktree sessions**: **New agent in a worktree** (the ⌄ menu beside +, the command palette, or
  a mission's launch options) gives the session a branch and a folder of its own beside the
  repository (`<repo>.worktrees\<slug>`), made with its first message and named after it.
  **Fork into a worktree** takes the uncommitted changes along. When the work is done, click the
  branch chip to review it, then merge it or open a pull request. Merging into a branch that's
  checked out updates its files, and a conflict changes nothing. Closing a session with work in its
  worktree asks whether to keep it.
- **A warning when agents share a folder**: start a session where another agent is changing files
  (the same repository, or the same folder outside one) and it says who. Before its first message,
  **Start in a worktree instead** swaps it for a worktree session, keeping its model, mode,
  attachments and the message you were writing.

### Memory

- **See what an agent was given, and correct it**: the "Used 3 memories" chip under an answer
  opens into those memories, with Show, Edit, Pin and **Wrong or outdated**. That forgets the
  memory (with Undo), stops it being learned again, and tells the agents that were given it.
- **Learns how failures were fixed**: the curator now sees why a step failed (one line, with
  secrets removed) and saves the fix as a how-to when the conversation shows one.
- **Finds memories by other names**: learning gives each memory a few hidden search words
  (synonyms, the tool or area it's about), so asking about *the bundler* finds *"Start Vite
  with…"*. They sync too, and older versions don't wipe them.
- **Where you left off**: when a session's work isn't finished, learning notes the next step.
  Resuming the session (or reopening one left for more than 12 hours) shows a card with the
  summary and that step, and **Continue** puts the step in the message box. New agents in the
  project are told what was left to do.
- **Memory tidies itself**: about once a week, or with **Tidy up now** in Memory, the curator
  merges saved preferences, facts and how-tos that say the same thing. What you wrote or pinned is
  only proposed for change, and anything dropped waits in Deleted for 30 days.
- **Don't learn from a project**: from a session's folder menu, or in Memory. Nothing said there
  is learned or saved, and agents there still get your memories.
- **Cut cleanly**: long memories end after a whole word (with "…"), and what happened in a
  session is kept to one short sentence.

### Everyday

- **Find in a conversation** (Ctrl+F, or the search button in a bay's header): matches reach turns
  that aren't on screen yet, opening the work log or step they're in, and a match can run across
  bold text or code. Enter and Shift+Enter step through them; Esc closes.
- **Unsent messages are kept** across restarts and updates, and come back when you reopen the
  session.
- **Windows notifications** when an agent finishes, asks a question or needs approval while
  Graysense is in the background (several at once are combined, questions first). Click one to go
  to that agent. Incognito sessions only say what happened. Turn them off in **Settings ›
  Appearance › Desktop notifications**.
- **Premium requests left** show in the status bar (it warns under 10%), with the reset date and
  what the focused session has used.

### Fixes

- **A damaged settings, memory or missions file is never written over**: it's moved aside and the
  last good copy is restored, with a message saying so. Saves reach the disk before they replace
  the old file, and one that fails is tried again, then reported. Messages raised before the window
  opens (such as "Graysense updated") now show once it does.
- **The Changes tab lists the files patches wrote** (how GPT models edit), not only files edited
  one at a time.

### Known limitations

- Undoing a turn doesn't take back what was learned from it.
- Retrying or editing a question you asked about your notes sends it without the notes.
- A fork works in the same folder as the original unless you fork into a worktree; a worktree fork
  from an earlier message takes the files as they are now.
- Worktrees don't get the files Git ignores (such as `node_modules` or `.env`): install
  dependencies in them. Merging into a branch that isn't checked out needs Git 2.38 or newer.
  Deleting a session that isn't open leaves its worktree.
- The warning about agents sharing a folder is given when a session starts or moves, not when
  another agent moves in later.
- Hidden search words help agents find memories, not the Memory panel's search. The projects
  Graysense doesn't learn from are kept per PC, and unsent messages in incognito sessions aren't
  kept.

## 0.3.2 — 2026-11-14

- **Changes shown inline**: an agent's edits now read like a code review. Open an edit or a new
  file in the work log to see the change itself, with line numbers, the code in color and the
  added and removed lines marked, and every step says how many lines it added and removed without
  being opened. A long change shows its first lines and **Show all** for the rest; you can wrap
  long lines, copy the diff or open the file. Approving an edit shows the same diff first.
- **Changed files, folded**: the files a turn changed are listed under its answer with their
  counts, and past four the rest fold into "+N more" (hover it to see them). Click a file to see
  everything the turn did to it as one diff, even when it was edited several times; when later
  edits undo earlier ones, it says there's no net change. A change too big to show whole still
  lists every file it touched, with its counts.

## 0.3.1 — 2026-11-14

- **A calmer look, without the glow**: the soft halos around the message box, text boxes,
  approval cards and the focused session are gone (a plain border shows where you're typing), and
  so are the light behind the logo, the tinted backdrops on the start page and in About, and the
  gradients: the accent is one flat color. Busy and waiting dots pulse gently instead of sending
  out rings, and the outline that shows keyboard focus is a crisp neutral line, so it no longer
  looks like a glow or like the accent's "selected".
- **"Thinking" shows once**: when an agent starts on your message, what it's doing and for how
  long appear on one line until its first step, not on two.

## 0.3.0 — 2026-11-14

- **Keep your memory in a GitHub repository**: in **Settings › Sync**, connect Graysense to a
  private repository (it can create one for you) and your memories, notes, projects, missions and
  a short list of preferences are saved there and shared by every PC you connect. It uses the Git
  and `gh` sign-in you already have; Graysense never asks for a token. Sync runs on its own after
  a change, when it starts and every so often, and **Sync now** does it on request. Each part can
  be switched off, and the status bar shows when everything is up to date.
- **Merge with AI**: connect a repository that already holds Graysense data and the two sets are
  reconciled instead of one replacing the other. Anything only one side has is kept, an item both
  sides changed keeps the version with your own words (or else the newer one), and duplicates and
  contradictions are sorted out by your curator model. Memories you wrote or pinned are never
  changed behind your back: the AI's suggestions for them wait in **Review**. Notes are never
  rewritten. A copy of what was on this PC is kept first, and **Use the repository's copy** starts
  over from the repository instead.
- **Made to be safe**: only private repositories are used unless you confirm otherwise, approval
  rules, shell access, Approve all and anything that looks like a secret are never synced, and
  what comes back from the repository is checked before it is used: network paths are never
  opened, and a file that a note names on another PC is never handed to an agent. A sync that
  would remove most of what it keeps in step, because the repository was deleted and made again
  or this PC's memory file wouldn't load, stops and asks first. A git step that stops answering
  is stopped, with everything it started.

## 0.2.5 — 2026-11-14

- **Rows stay put on hover**: pointing at an installed plugin no longer makes its row taller (and
  everything below it jump) as its Update and Uninstall buttons appear. No list with buttons that
  appear on hover changes height any more.

## 0.2.4 — 2026-11-14

- **Pick up where you left off**: close Graysense (or restart it to update) while an agent is
  working, and when it opens again the agent carries on with its task. Messages it hadn't read
  yet are sent again, and reopened sessions keep their names and their Approve all setting.
- **Reopened sessions stay put**: closing Graysense again while a session is still reopening (or
  after you cleared it with `/clear`) no longer swaps it for a new, empty one the next time.
  Steps that were cut off show as interrupted instead of running forever, and the first message
  you send to a reopened session no longer renames it.
- **"Approving all" stays on one line**: in a narrow message box it shrinks to its lit shield
  (hover it for what it means), leaving room for the model's name.

## 0.2.3 — 2026-11-14

- **Recent folders, a hover away**: in the ⌄ menu beside +, **New agent in folder** and **New
  terminal in folder** now list the folders you've worked in lately, with **Choose a folder…**
  for any other.
- **Move a session to another folder**: click the folder beside a session's title and choose
  **Change folder**, type `/cd <folder>` (`/cd` alone lets you pick one), or use the command
  palette. The agent's commands, file lookups, permissions, project instructions and memory follow
  it there. A new session that hasn't started yet can start in a folder you choose instead of
  getting its own.
- **Image previews**: attached images show as thumbnails in the message box, in your messages and
  in the Files panel. Click one to see it large, with buttons to open it, show it in File Explorer
  or copy its path.

## 0.2.2 — 2026-11-13

- **Choose the context window**: for models that have a long window (such as 1M tokens on Claude
  Opus), the model picker now has a Context window row beside Thinking: Auto, the standard size
  or the long one. It applies mid-session, the picker says when the long window costs more per
  token, and the chip shows the size you chose. Set what new sessions start with in Settings >
  Agents, or type `/context 1m` (`/context` alone shows how full the window is).
- **No more stacks of "Context compacted"**: when a long turn compacts its context several times,
  the notice shows once with a count (×3). A compaction that fails now says so instead of
  claiming it freed space.

## 0.2.1 — 2026-11-13

- **Open in VS Code from the Files panel**: a button beside Refresh opens the folder you're
  looking at in VS Code, and the folders in its path now have the same right-click menu as the
  files and folders below them.
- **No more text spilling out of the work log**: a long answer to an agent's question or form now
  ends with "…" at the edge of the conversation; hover it to read the whole answer. In narrow
  panels, a long step name at the top of a running work log is shortened the same way, so the
  timer and step count stay on one line.

## 0.2.0 — 2026-11-13

- **Steer Copilot while it works**: press Enter while an agent is busy and Copilot reads your
  message at its next step, without waiting for the turn to finish. Ctrl+Enter (or Ctrl+click on
  send) queues it for after the turn instead. Waiting messages show below the turn.
- **Mention files with `@`**: type `@` in the message box to autocomplete paths from the session
  folder. Tab or Enter picks a file or opens a folder; mentioned files are attached when you send.
- **Paste images**: Ctrl+V a screenshot or a copied picture into the message box to attach it.
  Pasting on the home screen starts a session.
- **Approve all tool calls by default**: a new setting (Settings > Agents) lets new sessions run
  tools without asking. It's off by default, and each session keeps its own approval toggle.

## 0.1.0 — 2026-11-13

The first release of Graysense: a futuristic workbench for GitHub Copilot agents. A Rust core on the
Copilot SDK, with a fast, flat, modern interface (Tauri and React).

- **Copilot agents, Claude-style**: a centered conversation with streaming answers, a work log of
  every step (commands, edits with diffs, reads, searches, subagents) that folds away when the
  turn is done, inline approvals, questions, forms and plan reviews, Ask / Plan / Autopilot modes,
  a context meter, slash commands, attachments and queued messages.
- **Pick a model and how hard it thinks**: models grouped into Powerful, Versatile and Fast, with
  Auto at the top, and thinking levels (Auto, Low, Medium, High, Extra high, Max, as each model
  offers them) beside them. Change them mid-session, set what new sessions start with, or use
  `/model` and `/effort` from the message box.
- **Notes: a bucket for context you'll need later**. Save what happened ("Sent Charles the Rayfin
  logo for the partner deck") with the files and links that go with it, from anywhere
  (Ctrl+Shift+S, or the bookmark on any message). Search or just ask: "What did I give Charles?"
  answers from your notes, with their files attached. Notes rise with your votes and use, fade
  when they're not touched, and agents find them when they're relevant. Clean up the stale ones in
  one click.
- **Memory you can see**: agents learn your preferences and each project's conventions. Review
  what they learned, edit it, pin it, or turn memory off.
- **Sessions**: every session gets its own folder in your sessions folder (you choose where). A
  history sidebar with pinning, renaming, date groups and an activity feed, and Ctrl+K search
  across notes, conversations and session files.
- **Bays**: run several agents and terminals side by side (grid, columns, rows or one at a time),
  drag tabs to reorder, drop files onto an agent to attach them.
- **Real terminals**: PowerShell, Command Prompt, Git Bash or WSL through ConPTY, with WebGL
  rendering, find, and flow control for floods of output.
- **Mission board**: capture ideas, then drag one onto an agent (or launch it) to delegate it.
- **Canvases and MCP Apps**: checklists, tables, dashboards and documents beside the conversation,
  and sandboxed interactive UIs from MCP servers.
- **MCP servers and plugins**: add, configure and inspect servers and their tools; browse and
  install plugins from marketplaces.
- **Ask agents to set things up**: they can change any setting, MCP server or plugin for you.
- **Four themes** (Graphite, Carbon, Slate and Paper), interface zoom, a command palette
  (Ctrl+Shift+P) and keyboard shortcuts for everything (Ctrl+/).
- **Signed installer and automatic updates**: a one-click, code-signed installer for your account.
  New versions download in the background and install when you restart Graysense.
