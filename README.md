# Graysense

A futuristic workbench for **GitHub Copilot agents**: a Rust core on the
[GitHub Copilot SDK](https://crates.io/crates/github-copilot-sdk) with a fast, flat, modern
interface (Tauri + React). Run agents and terminals side by side, keep the context you'll need
later, and let Copilot set everything up for you.

![Two Graysense sessions side by side, one showing a reply and the other waiting for approval](docs/images/hero.png)

## Install

Download **Graysense-win-Setup.exe** from the [latest release](https://github.com/spatney/graysense-terminal/releases/latest)
and run it. It installs for your account (no admin rights), adds a Start menu shortcut and opens.
The installer and app are code-signed. Installed copies update themselves: new versions download
in the background and install when you restart or close Graysense.

Needs Windows 10 or 11 (x64) and a GitHub account with Copilot. Graysense includes the Copilot
runtime and CLI. It uses your existing Copilot sign-in if available. Otherwise choose **Sign in**
on the home screen and follow the prompts in the terminal. No separate CLI installation or `PATH`
change is needed. **Settings > Agents** shows the account Copilot works as.

## Highlights

### Pick up where you left off
- [**Next up**](docs/images/next-up.png) on the start screen and in **Ctrl+K** brings together questions and approvals,
  missions ready to review, memory suggestions, unsent drafts and sessions with a next step.
  Choose **Next up** in search or type `!` to filter the full list. Opening an item never sends
  a message or approves an action.
- **Reply** goes to the waiting question. **Review** opens the work or the mission on the board.
  In a linked session, **View changes** shows the files and **Mark done** finishes the mission
  without leaving the conversation. You can undo it.
- **Resume** opens the session with your draft intact. **Continue** puts the proposed next
  step above your draft. **Clear next step** takes it out of the queue but keeps the summary.

### Copilot agents, Claude-style
- A centered conversation with streaming markdown answers (highlighted, copyable code; tables;
  task lists). Copilot's task summary appears as a formatted reply below the work log. While the
  agent works, a live **work log** shows every step — commands with their
  output, edits as diffs, reads, searches, web fetches, subagents — and folds into
  "Worked for 2m · 14 steps" when the turn is done.
- **See what subagents do**: work an agent hands to others shows as a card for each, with what it's
  doing now, its model and how long it has taken. Open one, or **Subagents** in the session's
  header, to read its task, every step and its answer in the side panel, as it works or long after.
  Alt+↑/↓ goes through them, **Stop** ends one without the others, and a card says when that
  subagent is the one waiting for your approval. While any are at work, the panel's list folds the
  finished ones away under **Finished**.
- Cards for **approvals** (*Allow*, *Allow for session*, *Deny* with feedback, showing the
  exact command, diff, path or URL), **questions**, **forms** and **plan reviews** wait above the
  message box, so they stay in sight while you scroll back through what led to them. The work log
  marks where each came ("Run a command · Waiting for your approval"); click it to go to the card.
- **Answer from the keyboard**: **Ctrl+Shift+A** goes to the next approval or question waiting
  for you, in any session (so does clicking "needs you" in the sidebar). There, Y allows, A allows
  for the session, N denies (type why, then Enter), 1–9 pick an answer, Enter takes the plan's
  recommended step and Esc goes back to your message. A card never takes the keyboard while
  you're typing elsewhere, and ignores keys for a moment after it appears.
- **Every agent at a glance** (Ctrl+Shift+O, or the button beside *Open* in the sidebar): what each is
  doing and for how long, its tokens and premium requests, messages waiting to send and files
  changed. Show the ones that need you or are working, stop one or all of them, switch Approve all,
  or go to one. Underneath, the **activity** of every agent, newest first.
- **Settings > Agents > Approve all tool calls by default** lets new sessions run tools without
  asking, including commands and file changes. Off by default; existing and resumed sessions
  are unchanged. Each session still has its own switch, in its mode menu.
- **One mode chip** in the message box: **Ask**, **Plan** or **Autopilot** (Shift+Tab cycles them),
  **Approve all tool calls** for the session, and the custom agent to work as. Beside the model, a
  **usage meter** shows how full the context window is; click it for the session's tokens and
  premium requests, and how many premium requests you have left. Esc to stop, ↑ for earlier
  messages, and slash commands (`/model`, `/effort`, `/context`, `/mode`, `/attach`, `/cd`,
  `/rename`, `/learn`, `/clear`, `/stop`, `/terminal`, `/new`, `/agent`).
- **Custom agents, skills and saved prompts**: when Copilot has custom agents, **Work as** in the
  mode menu switches between them (or `/agent <name>`). Type `/` for Graysense's commands, your skills
  (they ask Copilot to use one) and your saved prompts. Save any message as a prompt (its ⋯ menu, or the
  + menu in the message box), with parts written `{{like this}}` to fill in each time: Tab goes from one to
  the next. **Customize › Prompts** lists them (kept on this PC), and **Customize › Agents & skills**
  shows what the session in front can use, where each comes from, with **Work as** and **Use**.
- **Steer the agent while it works**: Enter sends a message that Copilot reads at its next step,
  without waiting for the turn to finish. Ctrl+Enter queues it for after the turn instead. Until
  Copilot reads it, hover a waiting message to **edit** it (it goes back to the message box),
  **send it now** (at the next step) or **remove** it.
- **Undo, edit and retry**: hover one of your messages to **edit and send it again**, or open its ⋯
  menu to **undo from here** (the conversation goes back to just before it, and the message returns
  to the message box). The last answer keeps **retry** in sight, on the same model or another. A
  dialog lists what goes and the files the agent changed since, and puts those files back as they
  were (files you changed by hand since are left alone). Graysense records the files agents change
  for this (**Settings > Agents > Track file changes for undo**, on by default).
- **Fork a conversation** into a new session: all of it from the session's ⋯ menu, or from the ⋯ menu
  of any of your messages (the copy stops just before it and puts it in the message box). The fork keeps the
  model, thinking level, context window and approval choice.
- **Compare models**: right-click Send (or use the + menu or the command bar) and choose **Send to
  several models…**. Pick two to four, each showing its premium-request multiplier: each gets a
  copy of the conversation and your message, in a worktree of its own if you like (in a Git
  repository). They work side by side, each labelled with its model; **Keep this one** closes the
  others, and the one you keep takes the original's place.
- **Find in a conversation** (Ctrl+F): matches reach turns that aren't on screen yet, opening the
  work log or step they're in. Enter and Shift+Enter step through them.
- **Go through your own messages** with Alt+Up and Alt+Down, however much the agent did between them.
- **Messages you haven't sent are kept** across restarts and updates, and come back when you
  reopen the session.
- **Notifications**: while Graysense is in the background, Windows tells you when an agent
  finishes, asks a question or needs approval; click the notification to go to that agent
  (**Settings > Appearance > Desktop notifications**). Incognito sessions only say what happened.
- **Premium requests left** show under your name at the foot of the sidebar (it warns under 10%);
  click it for the allowance and its reset date. The usage meter in the message box has what the
  session has used, tokens by model too. Each turn's work log says the tokens it used, and
  **Usage…** in a session's ⋯ menu breaks them down by model (calls, in, out, cached).
- **A model picker with thinking levels and context windows**: models grouped into Powerful,
  Versatile and Fast, with Auto at the top; how hard the model thinks (Auto, Low, Medium, High,
  Extra high, Max, as each model offers them); and, for models that have a long window, how much
  the session holds before compacting (Auto, the standard size such as 200K, or the long one
  such as 1M; the picker says when the long window costs more per token). Change them
  mid-session, or make them what new sessions start with (Settings > Agents has the defaults).
- Attach files by dropping them on an agent, with the + button, or `/attach <path>`. To attach just
  part of a file, select its lines in a diff or in the Files preview and choose **Attach lines
  12–30**; the agent gets those lines. Select text in an answer or a step and **Quote in reply**
  puts it in the message box, quoted (code and output as a code block).
  Type **@** in a message to autocomplete paths from the session folder (the default folder
  before a session has its own folder). Use Up/Down and Tab/Enter to select, navigate folders,
  or Esc to dismiss.
  Absolute paths, `..`, `~`, and quoted paths with spaces work too. Selected files are attached
  when you send; deleting a mention before sending removes it from the message's attachments.
  **Paste an image** (Ctrl+V a screenshot or a copied PNG, JPEG, GIF or WebP picture) into the
  message box to attach it to the next message; pasting on the home screen starts a session.
  Pasted images are kept in `%APPDATA%\Graysense\pasted-images`; ones older than 30 days are
  deleted the next time you paste.
  **Images preview** as thumbnails in the message box and in your messages. Click a thumbnail
  or an image in Files to see it large, open it, reveal it or copy its path.
- **View and edit session files.** Open a file from **Files**, **Changes**, a diff or a search
  result in the active session’s folder. Find text with **Ctrl+F**, wrap lines or switch
  between Markdown and source. Choose **Edit**, then **Save** (**Ctrl+S** or **⌘S**).
  If Copilot or another editor changed the file on disk, you can copy your edits before
  reloading. The **⋯** menu also opens the file in VS Code or its default app.
  Editing is for existing UTF-8 text files up to 1 MB. Larger files show a read-only
  preview of the first 256 KB. Files with mixed line endings stay read-only.

### Notes: a bucket for context you'll need later
- Save what happened — *"When Charles asked for the Rayfin logo, I sent him the dark version"* —
  with the files and links that go with it. Capture from anywhere with **Ctrl+Shift+S**, the
  bookmark on any message, or by dropping files on Memory › Notes. Graysense keeps a copy of each
  file, so the note still works if the original moves.
- **Search or ask**: type *"what did I give Charles?"* and Copilot answers from your notes, with
  their files attached. Notes also show up in Ctrl+K search, and agents look them up on their own
  when they're relevant (`graysense_recall`), or save one when you ask (`graysense_save_note`).
- **Relevance that maintains itself**: upvote or downvote any note; opening its files, copying it
  and agents using it raise it, and notes nobody touches fade (half-life of about four months).
  Rarely useful notes collect in one place to clean up in a click; deleted notes wait in the
  trash for 30 days.

### Memory you can see and control
- Agents learn your preferences and each project's conventions in the background (a cheap model
  reads finished conversations); new agents start with what's relevant. Review suggestions,
  edit, pin or delete anything, see where each memory came from, export or import it, and turn
  learning — or all of memory — off. Incognito sessions never read or write memory.
- **The Memory page** (Ctrl+Shift+M) has three tabs: **Notes**, **Learned** (pick a memory and its
  details — where it came from, how often it's used, its history — show beside the list) and
  **Review** (suggestions waiting for a yes or no). Accept suggestions together or individually.
  Bulk review excludes approval rules and proposed deletions. **Settings › Memory** controls
  learning, sharing and review, including whether new session summaries must be approved first.
- **Selective recall**: agents start with pinned memories and a few preferences. Other facts
  and how-tos need a topic in common with your message. Automatic recall of saved notes and
  unpinned past work needs two distinct matches, which can include a file name or the next step.
  Follow-ups get only new matches.
- **See why something was shared**: expand "Used 3 memories" under a reply to see the wording
  at the time, matched words, pins and notes Copilot looked up. If you edited a memory later,
  you can open its current version. **Wrong or outdated** forgets a memory with Undo.
- **Learns how failures were fixed**: when a step fails and the conversation shows the fix, the
  fix is saved as a how-to.
- **Finds memories by other names**: each memory gets a few hidden search words (synonyms, the tool
  or area it's about), so asking about *the bundler* finds *"Start Vite with…"*.
- **Where you left off**: when a session's work isn't finished, learning notes the next step.
  Resuming the session (or reopening one left for more than 12 hours) shows a card with the summary
  and that step. Only the latest summary of each session can supply a next step to another
  agent in the project. **Memory › Learned › Past work** keeps the earlier summaries.
- **Tidies itself**: about once a week (or **Tidy up now** in Settings › Memory) the curator merges memories
  that say the same thing. What you wrote or pinned is only proposed for change, and anything
  dropped waits in Deleted for 30 days.
- **Don't learn from a project**: choose it from the session's folder menu, or in Memory › Learned
  when the project is picked. Agents there still get your memories, and Settings › Memory lists the
  projects it doesn't learn from.

### Sync to GitHub
- Keep your **memories, notes (with their files), missions and a few preferences** in a **private
  GitHub repository**, so they survive a reinstall and follow you between PCs. **Settings > Sync**
  makes the repository for you (with the [GitHub CLI](https://cli.github.com): `gh auth login`) or
  connects one you already have. It needs Git installed.
- Connect a repository that already holds Graysense data (from another PC, say) while this PC has
  some too, and choose **Merge with AI**: duplicates are combined, conflicts are settled by rules
  (what you wrote wins, then the newer), and an AI pass compares what each PC learned on its own.
  Anything you wrote or pinned is only *proposed* for change, waiting in Memory › Review; notes are
  never rewritten; and a backup of this PC's memory is kept first
  (`%APPDATA%\Graysense\sync\backups`). Or take the repository's copy as it is.
- After that it syncs by itself: shortly after you change something, when Graysense opens, and every
  so often (or press **Sync now**). A deletion on one PC reaches the others, and a deleted memory can
  still be restored for 30 days. Project memories follow the project's git remote, so the same
  repository cloned into different folders shares its memories.
- A sync never passes on a wipe. If most of what was synced would go at once (the repository was
  deleted and made again, this PC's memory file wouldn't load, you pressed "forget everything"),
  Graysense stops and asks: put it back, or go ahead. Nothing has changed until you answer.
- The repository is yours to browse: `MEMORY.md` is a readable copy of everything. Never synced:
  approval rules (they let commands run without asking), folders, your shell and any setting that
  changes what agents may do on their own. A public repository is refused unless you confirm, and
  anything that looks like a secret stays on the PC it's on, as do missions from incognito sessions.
  What comes back from the repository is checked before it's used: file names, paths that lead off
  the PC, files a note names on another PC (never given to an agent), and settings outside the
  short list above are never trusted.

### Sessions
- **One sidebar** for everything: **New session** (its ⌄ has the other ways to start), **Search**
  (Ctrl+K), the Missions, Memory and Customize pages, what needs you, and your sessions:
  the ones open (sessions and terminals, with what each is doing), pinned ones, then Today /
  Yesterday / Previous 7 days…, with rename (F2), pin, reveal and delete. A session is titled
  after its first message, or the first after you clear it, until you rename it. Drag open ones to
  reorder them. At its foot, your account: premium requests left, and a menu with updates,
  GitHub sync, memory, settings, shortcuts and what's new.
  Ctrl+Shift+B shrinks it to a rail of icons (it does so by itself in a narrow window, and opens
  over the sessions when you need it); drag its edge to resize it.
- **Copilot CLI sessions** stay out of the sidebar by default unless you open or pin them.
  Find them with **Ctrl+K** or turn on **Settings > Appearance > Show CLI sessions in the sidebar**.
- **Start in a project** from the home screen: pick a recent folder or use the folder menu in
  the message box. Your draft goes with you without being sent. Otherwise, new sessions get
  their own folders named after your first message (`~\Graysense\Sessions` by default).
- **Move a session to another folder** at any time: click the folder beside its title (or on its
  home screen) and choose **Change folder**, type `/cd <folder>` (`/cd` alone picks one), or use
  the command bar. The agent's commands, file lookups, permissions, project instructions and
  memory follow it there. A new session that hasn't started yet starts in the folder you choose
  instead of getting its own.
- **Pick up where you left off**: Graysense reopens the sessions and terminals you had open, side
  by side if they were, with each session's name, terminal and approval choice. An agent that was
  working when Graysense closed (or restarted to update) carries on with its task, and messages it
  hadn't read yet are sent again. The window comes back where it was, and side panels left open do
  too. Closing asks first if an agent hasn't finished or a terminal is running a command.
- **One command bar** (Ctrl+K): open sessions, notes, missions, session names and conversations, the
  contents of every file in your sessions folder (with highlighted snippets and line numbers) and
  commands.
  Switch between **All**, **Next up**, **Sessions**, **Files** and **Commands** without retyping your search,
  or start with `@` for sessions (Ctrl+Shift+H), `#` for files or `>` for commands (Ctrl+Shift+P).
  The commands you ran lately come first. Commands cover the session you're in
  too: stop it, switch its mode, approve all, rename, fork, attach files, copy the last answer or
  show its files and changes.
- Each session's header has its name (click it for the session's menu), where it works, and its
  tools: find, its terminal, and a panel with its **files** (open the folder in VS Code from there),
  the **changes** it made, and any canvases or apps.

### Separate copies (Git worktrees)
- Choose a Git project, then choose **In the project folder** to edit your files directly or
  **In a separate copy** to try changes first. Graysense recommends a copy when another agent is
  editing the same files. You can also start one from the ⌄ beside New session or a mission.
- The first message creates a folder beside the project (`<repo>.worktrees\<slug>`) and a branch
  (`graysense/<slug>`) from the last commit. Uncommitted edits stay behind. To bring those along,
  use **Fork into a separate copy** in the session menu instead.
- **Terminal** (Ctrl+J) starts in the copy, in the corresponding subfolder if there is one.
  Before the first message, it asks to create the copy without sending your draft. This is a
  starting folder, not a sandbox. If shell integration reports that you've left the copy,
  **Open in copy** keeps that terminal running separately and opens a fresh one in the drawer.
- **Set up environment** offers a dependency command you can edit and remember per project.
  It runs only on request, in a new terminal at the copy's root. Local settings such as `.env`
  are offered only if Git ignores them in both folders. Select files explicitly; existing files
  aren't overwritten. Skip setup and reopen it from the session menu any time.
- Click **Separate copy · Review** for the full diff, including terminal edits. Files changed on
  both sides are flagged as possible conflicts. **Apply changes** merges into the local target
  branch; **Open pull request** pushes the copy's branch for review. Both commit outstanding
  changes first. A merge conflict leaves the target untouched. **Keep for later** closes the
  session without deleting the copy. **Discard copy** deletes the folder and local branch.
- Expand **Project copies** in the sidebar to reopen copies by project, check disk use and recent
  activity, and clean up unused copies. **Find project** looks in another project's worktrees.
  Cleanup rechecks that the copy is unused and has no outstanding commits, edits or ignored files.

### Side by side, and terminals
- One session at a time, the way a chat app shows one conversation. To see more, **Ctrl+click**
  one in the sidebar (or choose **Open to the side**, or drag it onto the session you're in): up to
  four show side by side, arranged automatically, in columns or in rows (Ctrl+Shift+L).
  Ctrl+Shift+Enter maximizes one for a while; a pane's × takes it out (it stays open). Ctrl+Tab
  and Ctrl+Alt+1–9 go through the open sessions.
- **Each session has a terminal of its own**: Ctrl+J opens one in its folder, under the
  conversation (drag its edge to make it taller), and hides it again; it keeps running meanwhile,
  and closes with its session. When a command fails there, **Fix with Copilot** in its header goes
  straight to that session. Pop it out to make it a terminal of its own.
- **Run commands from the conversation**: **Run in terminal** (▷) on a block of commands, or on a
  step's command, runs it in the session's terminal. While that's busy, has something typed in it
  or has left the session's folder, the command gets another terminal. Blocks for another shell
  (Bash, Command Prompt) open in it if you have it. In PowerShell and Bash, several lines run as
  one command, so Ctrl+C stops them all. Git Bash and WSL, or any shell without shell integration,
  can't say when they're free, so each command for them opens a new terminal.
- The **New terminal** button beside **New session** (Ctrl+Shift+T) opens a standalone terminal
  in the list of open sessions.
- **Recent folders** are a hover away: in the ⌄ beside New session, **New agent in folder ›** and
  **New terminal in folder ›** list the folders you've worked in lately, with **Choose a folder…**
  for any other.
- **Saved workspaces**: keep the open sessions and terminals as a named workspace (**Workspaces ›**
  in the ⌄ beside New session, or the command bar) and open them all again later, side by side as
  you had them: beside what's open, or **Switch to** it instead (it asks first if agents are
  working there; their sessions and worktrees are kept). Workspaces are kept on this PC.
- Real terminals (PowerShell, Command Prompt, Git Bash or WSL) through ConPTY with xterm.js and
  WebGL: find, copy and paste, clickable links, and flow control so floods of output never freeze
  the app. Drop files on a terminal to type their paths.
- [**Remote access**](#remote-access): share one session, a workspace or the full desktop
  interface with a phone or another computer. Sharing is off by default.
- **Terminals and agents work together**: with shell integration (PowerShell and Command Prompt;
  **Settings > Terminal > Shell integration**, on by default), a terminal follows the folder you
  `cd` to and marks each command: Ctrl+↑/↓ jumps between them, and failed ones show red beside the
  scrollbar. When one fails (not when you stop it with Ctrl+C), **Fix with Copilot** shows in the
  terminal's header until you run something else: an open agent or a new one here gets the command,
  the end of its output and the folder. Right-click to send a selection, or the last command and its
  output, to an agent. Ctrl+click a file (`src\app.ts:12`) to open it in VS Code at that line.

### Mission board
- Capture ideas (Ctrl+Shift+I), then launch one as a new session or drag its card onto a session in
  the sidebar to delegate it. Missions follow their agent: in progress → ready for review → done.
  Agents can add missions too, filed under the folder they work in (or name) and linked to the
  session they came from.
- **Click a mission to read it** beside the board: its notes as Markdown, with checklists you can
  tick. Alt+Up and Alt+Down go to the ones before and after it, and Esc goes back. E edits it where
  you read it: it's saved as you write, and Esc puts back what it said before.
- **Launch** starts an agent on it in its folder. The menu beside it opens it as a draft instead, to
  change it or pick a model before you send it, or starts it in a separate copy.
- The **Missions page** is a board: Ideas, In progress, Ready for review and Done, left to right.
  Drag a card to another column to move it along, or up and down to put what matters first (or use
  its menu). Search with Ctrl+F or show one folder's missions. Done shows the latest few, and
  columns with nothing in them make room for the others. In a window too narrow for four columns,
  it's a list by status.
- **Ideas are grouped by project** (or by tag, or not at all: it's in the menu beside the search).
  Click a group's name to fold it away, and drop an idea in another group to move it there. Tags
  like `#ci` say what a mission is about: click one to see the others that have it.
- **Organize** has Copilot file missions under their project, tag them and point out the ones that
  look like the same work. It only fills in what's missing, and **Undo** takes it back. Combining is
  up to you, and keeps all their notes. What agents add is organized by itself a little later
  (turn that off in **Settings > Agents**). It uses the model Memory learns with, and never sees
  what an incognito session came up with.
- **Check what's still needed**, in the menu beside Organize or a project's own, opens a session to
  compare a project's missions with its code. Agents can read the board (`graysense_missions`), ask
  before they change it, and can't write over what you wrote since they read it.

### Canvases, MCP Apps, MCP servers and plugins
- Reports, sortable tables and dashboards are optional: use **Open report**, **Open table** or
  **Open dashboard** under the reply to view one alongside the conversation. **Hide panel** takes
  you back to chat without removing it.
- Interactive checklists open when they're ready. After you tick or untick an item, **Add update
  to draft** puts just your changes in the message box to review. Nothing is sent until you send it.
- **MCP Apps** (SEP-1865) render in a sandboxed frame that reaches only the domains their server
  declares, and never Graysense itself.
- **Customize** (in the sidebar) has your **MCP servers** (local commands or remote URLs, status,
  tools, restart; pick one to see its details beside the list), **plugins** (installed,
  marketplaces, browse and install), saved **prompts**, and the **custom agents and skills** the
  session in front can use.

### Ask agents to set things up
- Everything you can configure, agents can configure for you: *"switch to the light theme"*,
  *"make new sessions go in D:\Work"*, *"add the GitHub MCP server"*. Appearance changes apply
  right away; anything else shows the exact change and asks first.
- Or do it yourself in **Settings** (Ctrl+, or the gear beside your account): Appearance, Agents, Terminal,
  Memory, Sync, Updates & about and Advanced, one at a time, with a search across all of them.

### Look and feel
- **System** (the default) follows your device’s light or dark appearance as it changes.
  Choose **Graphite** for a near-black workspace with cyan controls, or **Paper** for light
  surfaces and indigo accents. The title bar, conversations, code and terminal follow your
  choice. Pick a preview in **Settings > Appearance** or type `> theme` in **Ctrl+K**.
  Updating from 0.16 or earlier moves Graphite to System once; **Keep Graphite** in the notice
  puts it back.
- Zoom the interface (Ctrl+= / Ctrl+-), set the size of text in conversations (**Settings >
  Appearance > Chat text**: Compact, Default or Large), run commands from the keyboard
  (Ctrl+Shift+P) and see every shortcut on one sheet (Ctrl+/).
- One quiet style for everything that opens over your work: dialogs, the command bar, menus,
  tooltips, notifications and the model picker share one surface, with no blur behind dialogs and
  labels in sentence case. Text meets WCAG AA contrast in both themes.
- **Summon Graysense from any app** with a key of your choosing (**Settings > Advanced > Summon
  Graysense**, off at first; Ctrl+Alt+Space is suggested). It comes to the front with the keyboard in
  the message box; press it again to send it back.
- **What's new** after an update opens that version's notes right in Graysense (also from the
  command bar), and now and then a **tip** under the message box points out something you haven't
  used yet, at most one new tip a day (**Settings > Appearance > Tips**).
- Calm motion: answers stream in smoothly (**Settings > Appearance > Smooth streaming**), panes
  glide into place when sessions open side by side, and new turns ease in. With Windows set to
  show fewer animations, everything appears in place.
- Scroll up to pause following a reply. **New activity** appears when more arrives; click it or
  scroll to the bottom to follow again. Inspecting a step keeps its work log open. The log of a very
  long turn shows its latest steps, and the earlier ones a few hundred at a time or all at once.
- Drag the sidebar, Files panel or terminal divider to resize it. Double-click to reset, or use
  Tab to focus the divider, arrow keys to resize and Home to reset. Reopening Files in the same
  session remembers the folder, selected file and scroll position on that device.
- **Settings > Appearance > System stats in the sidebar**: hover over the stats for the time
  from input to the next frame, how long updates take to reach the screen, estimated refresh rate
  and missed frames, and unexpected layout shifts where supported. These are local measurements,
  not the agent's response time.
- For the keyboard and screen readers: every button has a name a screen reader can announce,
  menus opened from the keyboard start on their first item, and Tab goes through the window in the
  order you see it.

## Remote access

1. On the host PC, open **Remote access** next to Settings in the sidebar, from your
   account menu or from a session's **⋯** menu. Choose **Sign in with Google** and
   finish in your default browser. This is separate from GitHub Copilot. Signing in
   does not turn on sharing.
2. Under **Share this PC**, choose a scope below and start sharing. Use **Copy private
   link** or **Show QR code**. The QR code is generated locally, only when requested.
3. On the other device, open the link or sign in to Graysense Remote with the **same Google
   account** and choose **Scan QR code**. Point the camera at the code on your PC, then tap
   **Connect**. Scanning happens on the device, without opening another browser or uploading
   images. You can also paste the private link. Keep Graysense open and online on the host. For
   one session or a workspace, you can also paste the link into another Graysense desktop
   under **Remote access > Connect**.

The desktop app, browser and Home Screen app each remember your Google sign-in across
launches. Quitting Graysense stops sharing. Restarting it never resumes a share or
reconnects to another PC. On a shared PC, choose **Remote access > Sign out** to
clear the saved desktop sign-in.

After you connect, refresh the same browser tab or Home Screen window to reconnect
without scanning or pasting the link again, even after a network interruption.
This starts a fresh connection and never resends commands.

**Going out with your phone?** Turn on **Keep this link on this device** before you connect.
You then reconnect after closing the page or restarting the device too, without going back to
the PC for the QR code. Otherwise a new tab or fresh launch needs the link again. A kept link
stays when your PC sleeps, loses its connection or stops sharing, but it only works while that
share is on: stopping it or quitting Graysense on the PC revokes the link, and sharing again
makes a new one. It's off by default. Use it only on your own devices, since anyone who can open
that browser can use the link.

**Disconnect** turns off automatic reconnect but keeps you signed in, and leaves a kept link
ready for **Connect**. Turn the option off to remove the link. **Sign out** removes it too and
clears the browser sign-in, including in other tabs that use it.

**More screen space on your phone.** To open without a browser address bar, visit
https://graysense-remote.web.app/ in Safari, choose **Share > Add to Home Screen** and leave
**Open as Web App** on. On Android, choose **Install app** or **Add to Home screen** in the
browser menu. The shortcut opens the site, not your private link. After signing in,
use **Scan QR code** inside the app instead of the phone’s Camera app to stay in the
same window. When you unfold or rotate the phone, the app refits the available display
without changing zoom on the PC. If iOS leaves a gap after you rotate back to landscape,
the Home Screen app corrects the layout without reloading the session. You can still pinch to zoom.

**Choose what the other device can control**

- **One session** (the default) shares exactly one chat or terminal. Closing the session
  or restarting that terminal revokes the link.
- **Workspace** includes all open non-incognito chats, including ones opened later.
  Optionally pick **one** terminal. Closing or restarting it removes it from the workspace;
  no other terminal takes its place.
- **Full app** runs the desktop interface in a browser against this PC. Confirm full
  control, choose **Share full app**, then **Close and resume** once you've copied the link
  or scanned the code. The same chat, unsent messages, terminals, Missions, Memory, Customize
  and Settings follow you across devices. Both devices can type and act. Use the regular
  composer, message actions and file-change previews for Retry, Edit and Undo.
  **Only use this with a trusted device**: it can see your work, change files and run
  commands as you. The mirror pauses for incognito and sign-in views and while the host's
  Remote access dialog is open. Sharing controls, sign-in, approval escalation, sensitive
  integration configuration, native dialogs and app installation stay on the host.

**Attach from the browser.** In a Full app chat, choose **+ > Upload files** or
**Upload photos** to pick files on your phone or computer. `/attach` without a path
also opens the device picker. Each non-empty file can be up to 10 MB with a name of
up to 120 characters. The encrypted relay transfers the selection to Graysense on the
host. The files appear in the draft on both devices; they aren’t sent to Copilot until
you send the message. Use **@** or `/attach <path>` for files already on the host.
The desktop picker is unchanged. One-session and workspace shares do not accept uploads.

The host stores uploads in separate directories under `remote-attachments` in its
Graysense profile, not in your project. Removing an attachment from the draft doesn’t
delete the copy. Later uploads clear copies older than 30 days. Update the host to
0.14.2 or later for general file uploads; older hosts accept supported images only.

**Keep the link and QR code private.** Closing the dialog or disconnecting a client
doesn't revoke the link. Reconnect with the same link after a network interruption.
Use **Stop sharing** in the host sidebar, sign out of Remote access on the host or quit
Graysense to revoke it. Work already started isn't cancelled.

**Working in a shared session**

- In **Full app**, open **Files** to read a file full-screen on your phone without raising
  the keyboard. Tap **Edit** for touch controls including undo, redo and indentation.
  Your edits stay on your device until you **Save** to the host. Save before disconnecting
  or pausing sharing. Older hosts support previews only.
- With the phone keyboard open, tap the up chevron beside Send to show the model and
  other chat tools. Mobile chat asks the keyboard not to autocorrect or suggest text.
  In **Full app**, tap the send arrow while Copilot is working to steer it now, or choose
  **+ > Queue for after this turn** to send it later.
- In a **workspace**, use the sidebar (the **Sessions** button on a phone) to switch chats
  without changing the host's focus or another device's selection. **New session** starts
  a chat in the host's default folder or an active chat's folder, with Approve all off.
  Pick a model and thinking effort in the message box, or stop a running reply.
- A shared **terminal** accepts keystrokes with your full privileges on the host. It mirrors
  the host's screen and recent scrollback. The host controls the terminal size. On a narrow
  screen the view follows your typing, then returns to the left edge for command output.
  The browser can load [Symbols Nerd Font Mono](https://github.com/ryanoasis/nerd-fonts/releases/tag/v3.5.1)
  from the same site for prompt icons and Powerline symbols ([license](public/nerd-fonts-license.txt)).
- With **One session** or **Workspace**, a conversation shows recent messages, Markdown and a foldable
  work log. Thinking follows **Show agent reasoning** on the host. Expand tool steps for
  command, output and diff previews. These can contain sensitive information; long previews
  and older steps are cut to keep the relay bounded. Send text, answer questions and forms,
  and allow **once** or deny individual tool requests. Existing Copilot permissions apply.
  Plan reviews, URL prompts, automatic model switch requests and approvals too large to show
  in full stay on the host. Resolve local attachments there before sending a remote prompt.
  Incognito conversations and Copilot sign-in terminals aren't offered for sharing.

### Sharing architecture

The host PC runs the shell and the Copilot SDK. Firebase Hosting serves the browser UI,
while Realtime Database relays encrypted messages. The [diagram](docs/images/remote-sharing.svg)
shows how the private link bypasses the relay.

![Graysense Remote: both devices sign in with the same Google account. Encrypted requests travel through Firebase to the host, which checks the sharing scope and sends encrypted updates back.](docs/images/remote-sharing.svg)

1. **Pair.** The [host](src/remote/RemoteDialog.tsx) creates a random room ID and key.
   The [browser](src/remote/browser.tsx) reads both from the URL fragment, then removes
   the fragment from the address bar. Hosting never receives it. [Database rules](database.rules.json)
   require the owner's verified Google sign-in and deny listing rooms.
2. **Connect.** The [client](src/remote/relay.ts) reads the room's current generation
   (`epoch`), creates a fresh peer ID and sends an encrypted hello. The host replies
   with a challenge and the initial view. Both ends use [Web Crypto (AES-GCM)](src/remote/pairing.ts)
   to bind each packet to the room, generation, peer and direction.
3. **Run on the PC.** The host checks each action against the selected
   [session or workspace](src/remote/source.ts) or the [Full app allowlist](src/remote/app/host.ts).
   It rejects stale or out-of-order input. A keystroke goes to the existing host shell;
   [terminal cells](src/remote/app/terminals.ts) travel back to xterm.js on the device.
   Joining doesn't start a second shell.
4. **Stay in sync.** Host-side changes also trigger updates without a request. Full app
   runs the [desktop React UI](src/remote/app/Desktop.tsx) with a [remote backend](src/remote/app/client.ts)
   instead of native IPC. It applies [incremental changes](src/remote/app/protocol.ts) in
   order. Pausing blocks input and clears the mirrored view; resuming starts with a fresh snapshot.

Under `remote/{uid}/{room}/peers/{peer}`, each new `request` or `response` replaces the
previous one. The relay doesn't keep a command log. Firebase can see connection metadata
and traffic sizes, but the pairing key stays on the devices. Both ends register `onDisconnect`
cleanup so Firebase removes a disconnected client's peer or the entire room if the host drops.

### Set up Firebase for a build

The Graysense deployment uses `graysense-remote` and hosts the browser client at
https://graysense-remote.web.app/. Use a **dedicated** Firebase project for a separate
deployment. Without configuration, local use needs no Firebase account and remote
access is unavailable.

1. Register a Firebase web app and create a **Realtime Database** in locked mode. Use the
   project's default Hosting site.
2. In **Authentication > Sign-in method**, enable **Google** with the project's support
   address. Disable **Email/Password** and other providers. This is a project setting,
   not part of the public deployment config. Under **Settings > Authorized domains**,
   include `YOUR_PROJECT_ID.web.app`, `YOUR_PROJECT_ID.firebaseapp.com` and `127.0.0.1`
   (desktop). In Google Cloud's OAuth web client for Firebase, allow both
   `https://YOUR_PROJECT_ID.web.app/__/auth/handler` and
   `https://YOUR_PROJECT_ID.firebaseapp.com/__/auth/handler` as redirect URIs.
3. Copy `.env.example` to `.env.local`. Fill in the four public web app values, including
   the exact database URL from the console. Never include service account keys. For release
   builds, set the same four names as GitHub Actions repository **variables**.
4. Build the browser client locally with `npm ci` and `npm run build:remote`. Build the
   desktop with the same configuration (`npm run build:desktop` or `npm run tauri dev`).
   Neither build publishes anything.

Only `remote/dist` is hosted at `https://YOUR_PROJECT_ID.web.app/`.
Firebase Auth remembers the sign-in in the desktop WebView or browser using IndexedDB,
falling back to local storage, then session storage if persistent storage is unavailable.
In the browser, the successful pairing fragment stays in that tab's `sessionStorage`,
tied to the Firebase project, user and a random marker on the paired history entry.
The marker contains no part of the link. **Keep this link on this device** also stores the
fragment in `localStorage`, for that project and user only. Failing to connect never removes
it, because Firebase clears the room the same way whether the host stopped sharing or just
went offline. The Home Screen app also uses tab storage across
Google sign-in. If opened from a private link, it removes the fragment before redirecting
and can prefill it once on return within five minutes. That doesn't grant automatic
reconnect. If storage is blocked, use a browser tab and reopen the private link after
a refresh.

The desktop keeps sharing links in memory only. Its temporary sign-in page in the
system browser uses in-memory authentication, separate from the saved desktop sign-in.
It returns a Google ID token over a single local connection, not in the URL or through
the relay. The listener closes on completion, cancellation or after three minutes.

A device is connected to the database only while it's sharing or connected to a share. The free
Spark plan allows 100 connections at once and 10 GB of downloads a month, then turns the database
off until the next month. Monitor its bandwidth for busy terminals.

For local development, run `firebase emulators:start --only "auth,database" --project demo-graysense`
and, in another PowerShell window, `$env:VITE_FIREBASE_PROJECT_ID = 'demo-graysense'; npm run tauri dev`.
The development-only pairing links open `http://localhost:1420/remote/`. Use the same
mock Google identity in the Auth emulator on both devices. To exercise the relay and rules separately, with the emulators
stopped, run `firebase emulators:exec --only database --project demo-graysense "npm test -- relay.test.ts"`.

### Deploy Firebase from GitHub Actions

[CI and Firebase](https://github.com/spatney/graysense-terminal/actions/workflows/firebase.yml)
runs the frontend and Windows checks on every push to `main`. When browser inputs change
(including the shared UI, public assets, changelog or build configuration), it publishes
that run's `remote/dist` to Hosting **only after both checks pass**. Pull requests, Windows
release tags and changes only to the database rules never publish the site.

For a manual deployment, choose **Run workflow** on `main`:

- `hosting` rebuilds and publishes the website.
- `database-check` validates `database.rules.json` against Firebase without publishing.
- `database` replaces the live Realtime Database rules. **Only this explicit choice changes rules.**

The build uses the four public `VITE_FIREBASE_*` repository variables. Only the deployment
job receives Google credentials, via GitHub OIDC. The `firebase-hosting` and `firebase-database`
environments allow only `main`, each with its own `FIREBASE_DEPLOY_SERVICE_ACCOUNT` variable.
The Hosting account has no database privileges. Local Firebase deploys are blocked by
`firebase.json` predeploy hooks; builds and emulators don't need deployment credentials.

For a separate deployment, change the default project in `.firebaserc` and the repository
checks in `firebase.yml`. Set `FIREBASE_WORKLOAD_IDENTITY_PROVIDER` to the Google Workload
Identity provider resource name. Restrict the provider to your repository and owner IDs,
`firebase.yml` on `main`, GitHub-hosted runners and the two environments. Allow only manual
events for the database. Grant each environment identity `roles/iam.workloadIdentityUser`
on its corresponding service account, not both. Don't store Google keys or login tokens.

## How it's built

```
src-tauri/          Rust: the Graysense core
  src/agent/        Copilot SDK actor (sessions, tools, permissions, canvases, MCP, plugins)
  src/engine/       UI-agnostic core: bays, actions, learning, rewind, forks, worktrees, and
                    dirty-tracked UI updates
  src/memory.rs     memory and notes (ranking, relevance, curation, attachments)
  src/sync/         GitHub sync: items and the three-way merge, git transport, AI reconcile
  src/terminal/     PTY service (ConPTY via portable-pty)
  src/worktree.rs   git worktrees for sessions (make, review, merge, publish, remove)
  src/notify.rs     Windows notifications
  src/search.rs     search index over sessions and session files
  src/update.rs     Velopack updater (draft-aware GitHub releases source)
src/                React + TypeScript UI (Vite)
  components/       shell, agent bay (transcript, composer, prompts, dock), terminal, panels
  lib/              store (applies core updates), API, notes ranking, theming
tests/browser/      layout, scrolling and the content security policy, in Chrome on the built page
scripts/            release.ps1 (build, sign, package, publish), render-assets.ps1 (icons)
.github/workflows/  ci.yml (checks), firebase.yml (site and rules), release.yml (Windows)
```

The core runs on its own thread: backend events in, batched UI updates out (only what changed;
transcripts as per-item patches). The window says when it has painted an update; until then the
next one waits and gathers what changes, so a window that's slow never falls behind (`pace.rs`).
What an update says about folders and files comes from `sight.rs`, which doesn't wait for a disk or
a file server that's out of reach. The UI calls one `act` command with typed actions. Live
agent updates refresh the open rows without sorting past sessions again. Full-app sharing
keeps the same UI subscriptions and sends only the changed span of each updated section.

The window shows only Graysense's own page, under the content security policy in `tauri.conf.json`:
its own files, the core and Firebase. The Vite dev server doesn't apply it, so after adding
something the page loads from elsewhere, run `npm run test:browser`, which does. MCP Apps' pages
come from a scheme of their own (`mcp_app.rs`) with the policy their server declared.

## Develop

Needs Node.js 20+ and Rust 1.94+. For faster development builds, the SDK caches the runtime on
the build machine. These builds use the [Copilot CLI](https://github.com/github/copilot-cli)
on `PATH` for `copilot login`. Use `npm run tauri dev -- --features bundled` to try the
self-contained build instead.

```powershell
npm install
npm run tauri dev           # Vite dev server + the debug app with hot reload
npm test                    # frontend tests (vitest)
npm run test:browser        # layout tests on the built page, in the Chrome you have
npm run typecheck
cd src-tauri; cargo test    # core tests
```

To time the page in a turn of 1,400 steps, run
`$env:GRAYSENSE_PERF=1; npx vitest run --config vitest.browser.config.ts tests/browser/long.perf.test.ts`.

`public/graysense.svg` is the source for the themed in-app mark and the desktop icon. After
editing it, run `pwsh scripts\render-assets.ps1` from the repository root on Windows and commit
the regenerated files in `assets`, `public` and `src-tauri/icons` together.
The Windows taskbar groups the installed app by its AppUserModelID. Velopack uses the Tauri
`identifier` for the shortcut and running app; keep it aligned with `AUMID` in `notify.rs`.

`GRAYSENSE_CONFIG_DIR` points the app at another profile (settings, memory, workspace), handy for
trying things without touching your own. `GRAYSENSE_LOG=debug` turns up logging
(`%APPDATA%\Graysense\graysense.log`; the four runs before are `graysense.1.log` to `.4.log`).
Panics and errors in the page go there too, and what the window had to show when it stopped
responding (how much, not what it said). `GRAYSENSE_SYNC_REMOTE` points sync at a folder of bare
repositories (`<owner>/<name>.git`) instead of github.com, to try sync (two profiles, one repository)
without GitHub.

## Release

`npm run build:desktop` builds the Windows executable with the SDK's pinned Copilot runtime,
assets and sign-in CLI embedded (`bundled`). Tauri's `--no-bundle` skips only its installer:
Velopack packages the same executable for installs, portable copies and updates. The release
script checks that the executable can unpack both artifacts before packaging, even with `-SkipBuild`.

GitHub Actions makes the releases (`.github/workflows/release.yml`):

1. Set the version in `src-tauri/Cargo.toml` (and `Cargo.lock`), `package.json` (and its lock) and
   `tauri.conf.json`, add a `## <version> — <date>` section to `CHANGELOG.md`, commit and push to
   `main`.
2. Tag that commit and push the tag: `git tag v<version>; git push origin v<version>`. The workflow
   runs the CI checks, builds, signs and publishes the release (about 20 minutes). Its notes are the
   CHANGELOG section.

Windows releases never deploy Firebase. The website follows `main` independently;
see [Deploy Firebase from GitHub Actions](#deploy-firebase-from-github-actions).

To try the pipeline without releasing, run **Actions › Release › Run workflow** with mode
`dry-run`: it builds and signs, and attaches the packages to the run. Mode `publish` (or `draft`)
makes the release for the version in `Cargo.toml` straight from `main`, without a tag.

Packages are made with [Velopack](https://velopack.io) and signed with Azure Artifact Signing, as
the service principal in these repository secrets (it needs the *Artifact Signing Certificate
Profile Signer* role on the `rayfinfabricator` signing account): `AZURE_SIGNING_CLIENT_ID`,
`AZURE_SIGNING_CLIENT_SECRET` and `AZURE_SIGNING_TENANT_ID`. The secret is a client secret of the
`rayfin-fabricator-signing-ci` app registration, made for this repository; it expires on 2027-11-14
(`az ad app credential list --id <client id>` shows it as `graysense-terminal-ci`). To rotate it, add
a new one (without replacing the others, which rayfin-fabricator uses) and set the secret again:

```powershell
az ad app credential reset --id <client id> --append --display-name graysense-terminal-ci --years 1
```

For an unsigned local packaging test, run `pwsh scripts\release.ps1 -NoUpload -NoSign`.
Signing and publishing are restricted to the Release workflow.
