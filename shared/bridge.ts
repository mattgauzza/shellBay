import type { Allow, EngineEvent, Session } from './types.ts'

export type RecentChat = { /** A script or schedule started it. */ auto?: boolean; /** The other Claude account it belongs to. */ account?: string; /** Where it is open, when that is not a terminal. */ place?: 'app' | 'background'; agent: 'claude' | 'codex' | 'copilot'; chatId: string; cwd: string; title: string; at: number; /** The latest request in it. */ asked?: string; /** It is running in a terminal outside shellBay. */ elsewhere?: 'open' | 'working'; /** What Claude calls that running session. */ name?: string; project: string; projectRoot: string }
/** What Claude chats are doing in terminals outside shellBay, by chat ID. */
export type Elsewhere = Record<string, 'open' | 'working'>
export type Hit = {
  agent: Session['agent']
  /** The agent's chat, or the session's own ID for a command. */
  chatId: string
  title: string; cwd: string; project: string; root: string
  /** The latest request, or the whole command. */
  asked: string
  began: number; at: number; turns: number
  /** Where the searched words are. */
  line?: string; who?: 'you' | 'agent' | 'ran' | 'file' | 'title'
}
export type HistoryFilter = { agent: 'claude' | 'codex' | 'copilot' | 'command' | null; auto: boolean; /** One project's folder, in lowercase. */ root?: string | null }
/** What was open at one time. */
export type Moment = { id: number; at: number; items: Hit[] }
export type Collection = { id: number; name: string; items: Hit[] }
/** What a window may ask the history. */
export const HISTORY = ['printed', 'days', 'read', 'search', 'refresh', 'moments', 'collections', 'save-collection', 'rename-collection', 'add-to-collection', 'drop-from-collection', 'drop-collection', 'storage', 'keep', 'clean', 'save-project', 'move', 'delete'] as const
/** What the history keeps. Sizes are in bytes. */
export type Stored = {
  folder: string; database: number; copies: number; chats: number; began: number
  /** The day of the last backup. */
  backup: string | null
  /** 0 is forever. */
  keepDays: number
  /** A cleanup that wants an answer first. */
  waiting: { count: number; why: 'first' | 'many' | 'clock' } | null
  /** Projects that are not saved, by folder in lowercase. */
  off: string[]
  projects: { name: string; root: string; chats: number }[]
}
export type FileRow = { /** Clicking it shows it in Explorer. */ place?: boolean; file: string; name: string; folder: string; /** Lines, when git knows them. */ added: number | null; removed: number | null }
/** A file the agent pointed to. */
export type ShownFile = FileRow & { /** When it last did. 0 when that is not known. */ said: number; /** True when that was after the person's last message. */ latest: boolean }
export type FilesView = {
  root: string
  /** Null outside a git repository. */
  branch: string | null
  changed: number
  added: number
  removed: number
  /** Pictures, documents and pages the agent pointed to, the latest first. */
  shown: ShownFile[]
  edited: FileRow[]
  read: FileRow[]
  /** Changed, but not by this chat as far as its log says. */
  others: FileRow[]
  more: number
  /** False when the agent does not record what it reads. */
  readsKnown: boolean
}
/** What is known of an agent account's plan limits, from whichever chat heard it last. Times are in milliseconds, but resets_at is in seconds. */
export type KnownPlan = { agent: import('./types.ts').Session['agent']; account: string | null; at: number; limits: Record<string, { used_percentage: number; resets_at: number | null; at: number }> }
/** Numbers an agent wrote down about a chat, in tokens. */
export type Used = {
  context: number | null; fits: number | null
  sent: number; /** Read from the agent's cache. */ again: number; written: number
  limits: { minutes: number; used: number; resets: number | null }[]
  model: string | null; at: number
  /** How hard it thinks, as it last asked: low, medium, high and the like. */
  effort: string | null
  /** The beginning of a very long chat was not counted. */
  part: boolean
}
/** What a session and everything it started use. Processor time is in milliseconds since each began. */
export type Load = { cpu: number; memory: number; processes: number; cores: number }
/** What an agent changed in a file: Claude's edits, a whole file it wrote, or the part of a Codex patch for that file. */
export type Change = { edits?: { old: string; new: string; all: boolean }[]; whole?: string; /** The file was not there before. */ created?: boolean; patch?: string; kind?: 'update' | 'add' | 'delete' }
/** A connected tool (MCP server). "set" is set up, when the agent does not check that it connects. */
export type Tool = { name: string; to: string; state: 'on' | 'sign-in' | 'failed' | 'off' | 'set'; note: string }
/** "mark" is where the chat was summarized, with the summary as its text. */
export type Said = { who: 'you' | 'agent' | 'ran' | 'file' | 'other' | 'mark' | 'plan' | 'todo' | 'qa' | 'cmd' | 'error' | 'recap' | 'offer'; /** For an offered chat: its first message. */ prompt?: string; change?: Change; /** A to-do list. */ items?: { text: string; state: string }[]; /** The agent that sent it, for "other". */ from?: string; text: string; at: number; /** For a command: the tool that ran it, what it is for, and what it printed. */ tool?: string; about?: string; printed?: string; /** A picture you sent, where the agent says it is. */ picture?: string; /** The pictures of a message. */ pictures?: string[] }
/** A port on this PC that leads to one on a server. */
export type Tunnel = { id: string; host: string; port: number; to: string; /** Connects when shellBay starts. */ auto: boolean; state: 'off' | 'connecting' | 'on' | 'waiting' | 'sign-in' | 'changed' | 'failed'; note: string }
/** An agent that a chat started. */
export type Helper = {
  id: string; /** The one that started it. Null when the chat itself did. */ parent: string | null
  title: string; kind: string; model: string
  /** "stopped" never said that it was done. */
  state: 'working' | 'done' | 'stopped'
  began: number; at: number; /** The last thing it said or ran. */ doing: string
}
/** How a server is doing. Sizes are in bytes, as used and whole. */
export type ServerLook = {
  /** "sign-in" is there but wants a password. "new" was never connected to from this PC. */
  state: 'on' | 'sign-in' | 'new' | 'changed' | 'off'
  note: string; os: string | null; up: number | null; cpu: number | null; memory: [number, number] | null; disk: [number, number] | null; heat: number | null
  /** An update waits for a restart. */
  restart: boolean
}
/** What was open in an outside terminal when the PC went off. A plain shell has what ran in it as its request. */
export type CutChat = Omit<RecentChat, 'agent'> & { agent: RecentChat['agent'] | 'shell'; working: boolean; /** In the Claude app. */ app: boolean }
/** A folder with sessions or chats. */
export type Project = { name: string; root: string }
/** What the page of a project shows besides its sessions. */
export type About = {
  folder: string; root: string; name: string
  /** Null outside a git repository. */
  git: { branch: string; changed: number; added: number; removed: number; commits: { text: string; at: number }[] } | null
  /** From package.json. */
  scripts: { name: string; command: string; what: string }[]
  note: string
}
export type Shell = { chat: string; pid: number; began: string }
/** A terminal that is open outside shellBay. */
export type OutsideTerminal = {
  pid: number; name: string; agent: 'claude' | 'codex' | 'copilot' | null; title: string; folder: string | null; project: string; projectRoot: string
  /** The shell may be in another folder by now. */
  beganThere: boolean
  /** The command that runs in it, when that is not an agent. */
  runs: string
  load: Load | null; window: boolean; chat: string | null; working: boolean
}
export type Port = { port: number; host: string; /** Other devices can reach it. */ open: boolean }
export type Program = { pid: number; began: string; at: number; runs: string; folder: string; root: string; ports: Port[]; memory: number; /** Since when it has not used the processor or had anything connected to it. */ quiet: number | null; /** The chat and the session it was started from, when known. */ chat: string | null; session: string | null }
/** An agent task at set times. Days count from Sunday. Dates and times are as this PC's clock has them. */
export type Task = { id: string; title: string; command: string; account: string | null; cwd: string; prompt: string; every: 'once' | 'days' | 'hour'; days: number[]; from: string; time: string; wake: boolean }
export type Scheduled = Task & { /** Null when it is no longer in Windows' schedule. */ on: boolean | null; next: string | null; runs: { at: number; session: string | null; /** Why it did not start. */ note: string }[] }
/** A script in Windows' own schedule that shellBay did not put there. */
export type OtherTask = { path: string; name: string; runs: string; folder: string; agent: 'claude' | 'codex' | 'copilot' | null; when: string; time: string | null; on: boolean; busy: boolean; next: string | null; last: string | null; code: number | null }
/** One agent sent another a message. */
export type Talk = { from: string; to: string; at: number; said: string }
/** What a program prints. */
export type Says = { text: string; /** The file it goes to. Null for a console. */ file: string | null; /** It cannot be read from here. */ hidden: boolean }
export type Compared = { file: string; name: string; folder: string; added: number | null; removed: number | null; /** Lines as git writes a comparison. Empty when the file is not text. */ text: string; cut: boolean }
export type Info = { /** This window's own name. */ label: string; /** It shows only the browser, popped out of the side panel. */ browser: boolean; home: string; folder: string; build: number; version: string; /** Other terminals are listed. */ shells: boolean; keys: Record<string, string>; popped: string | null; project: string | null }
export type Event =
  | { t: 'sessions'; sessions: Session[]; popped: string[]; projects: string[] }
  | { t: 'session'; session: Session }
  | { t: 'gone'; id: string }
  | { t: 'popped'; popped: string[]; projects: string[] }
  | { t: 'snapshot'; id: string; data: string; cols: number; rows: number }
  | { t: 'data'; id: string; data: string }
  | { t: 'link'; state: 'ready' | 'lost' | 'version'; text?: string }
  | { t: 'tunnels'; tunnels: Tunnel[] }
  | { t: 'plans'; plans: KnownPlan[] }
  | { t: 'saving'; ok: boolean }
  /** A newer version is ready to be put in place. */
  | { t: 'update'; version: string; failed?: string }
  | { t: 'agents'; list: AgentUpdate[] }
  /** What the Browser tab shows. */
  | BrowserState
  /** The Browser tab setting changed. */
  | { t: 'browserOn'; on: boolean }
  /** The history process cannot run. Sessions are not affected. */
  | { t: 'history'; ok: boolean; text?: string }
  /** How far it is with reading the agents' chats. Zero of zero when it is done. */
  | { t: 'reading'; done: number; total: number }
  /** Something an agent that runs as an engine said. "n" counts them for each session. */
  | { t: 'engine'; id: string; e: EngineEvent; n: number }
  | { t: 'changed' }
  | { t: 'show'; id: string }
  | { t: 'folder'; folder: string; root: string }
  /** A terminal, or one of shellBay's own windows, is over this window. x is measured from its left edge. */
  | { t: 'drag'; x: number | null; /** From the top of the window. */ y?: number; title?: string; own?: string }
  | { t: 'drop'; x: number; y?: number; title: string; own?: string }

/** What a window may ask the keeper to do. Quitting is only in the tray menu. */
export const ASKS = ['beta', 'aal-shadow', 'heard-limits', 'switch-project', 'create', 'reopen', 'close', 'undo', 'rename', 'move', 'seen', 'leave', 'forget', 'attach', 'detach', 'save-tunnel', 'drop-tunnel', 'tunnel', 'tunnel-sign-in', 'resumes', 'screen', 'say', 'answer', 'set', 'stop', 'mode', 'showing', 'sleep-after', 'group-limit', 'browser-allow', 'browser-focus', 'browser-panel'] as const
/** By the hour: when it began, milliseconds worked, then tokens that were sent, read again from the cache and written. */
export type Worked = { ready: boolean; who: { agent: 'claude' | 'codex' | 'copilot'; account: string; hours: [at: number, ms: number, sent: number, again: number, written: number][] }[] }
export type Ask = (typeof ASKS)[number]

/** A command or skill of an agent. */
export type Offer = { name: string; about: string; /** What it wants after its name. */ hint: string }

export type Bay = {
  info(): Promise<Info>
  installed(): Promise<Record<string, boolean>>
  recent(): Promise<RecentChat[]>
  elsewhere(): Promise<Elsewhere>
  outside(): Promise<OutsideTerminal[]>
  /** The shells these chats were started from, for closing them once they are empty. */
  shells(chats: string[]): Promise<Shell[]>
  closeEmpty(shells: Shell[]): Promise<number>
  /** Claude accounts besides the default one. */
  accounts(): Promise<string[]>
  /** The email address each Claude account is signed in with, by its name. The default one's name is empty. */
  signedIn(): Promise<Record<string, string>>
  addAccount(name: string): Promise<string[]>
  /** Programs that run by themselves in these projects, such as a server an agent started. */
  background(roots: string[]): Promise<Program[]>
  /** What one of them printed last. Null when it has ended. */
  says(pid: number, began: string): Promise<Says | null>
  stopProgram(p: Program): Promise<boolean>
  /** Runs a command typed after "!" in a chat, in its folder. The key stops it. */
  shellRun(key: string, cwd: string, command: string): Promise<{ out: string; code: number | null }>
  /** shellBay's sister apps, and which agents have them. */
  addons(): Promise<Addon[]>
  addonInstall(id: Addon['id']): Promise<Addon[] | { error: string }>
  /** The Browser tab setting; given on, turns it on or off first. */
  browserSetting(on?: boolean): Promise<boolean | { error: string }>
  /** shellBay's own tools, in groups that can be turned off for chats started after. */
  ownTools(): Promise<OwnTools[]>
  ownToolSet(key: string, on: boolean): Promise<OwnTools[] | { error: string }>
  browserState(): Promise<BrowserState>
  /** Where the showing tab goes, in CSS pixels in this window, and whether it shows there. Tabs held by another window move here. */
  /** Draws this window that many times its usual size. */
  zoom(by: number): void
  browserPlace(x: number, y: number, width: number, height: number, show: boolean): void
  browserPopOut(): Promise<BrowserState>
  browserBack(): Promise<BrowserState>
  /** What the person does in the browser: new [address], new-for chat, show id, close id, go address, back, forward, reload, stop-agent id, show-download, look chat. */
  browserAct(what: string, arg?: string): void
  shellStop(key: string): Promise<boolean>
  /** The web address of a port. Null when nothing answers there. */
  portAddress(host: string, port: number): Promise<string | null>
  /** Brings the window of an outside terminal forward. */
  showWindow(pid: number): Promise<boolean>
  /** The servers named in the SSH settings. */
  servers(): Promise<string[]>
  /** Connects to a server to see how it is doing. */
  serverLook(host: string): Promise<ServerLook>
  /** What was open in outside terminals when the PC went off. */
  cut(): Promise<CutChat[]>
  dropCut(chats: string[]): Promise<void>
  /** Whether shellBay opens when Windows starts, after changing it if asked. Null for a copy that is not installed. */
  /** The entry in the menu of a folder. Null in a copy that is not installed. */
  inExplorer(on?: boolean): Promise<boolean | null>
  withWindows(on?: boolean): Promise<boolean | null>
  ready(): void
  onEvent(f: (e: Event) => void): void
  ask(t: Ask, o?: object): Promise<any>
  /** For agents that run as an engine: a message, an answer to what it asks, a new model, effort or permission mode, and stopping what it does. */
  say(id: string, text: string): Promise<void>
  /** With answers, by question, it answers the questions an agent asks, as the labels chosen or the words written. */
  answer(id: string, ask: string, allow: Allow, answers?: Record<string, string>): Promise<void>
  set(id: string, to: { model?: string; effort?: string; mode?: string }): Promise<void>
  stop(id: string): Promise<void>
  history(t: (typeof HISTORY)[number], o?: object): Promise<any>
  write(id: string, data: string): void
  resize(id: string, cols: number, rows: number): void
  /** The projects there are chats of and that still exist, the latest first. */
  projects(): Promise<Project[]>
  /** The last few chats of each project, the project with the latest first. */
  latest(o: { projects: number; each: number }): Promise<Hit[]>
  /** Null when the folder is gone. */
  about(folder: string): Promise<About | null>
  /** Keeps the person's note about a project. False when it could not be saved. */
  note(root: string, text: string): Promise<boolean>
  openFolder(folder: string): void
  pickFolder(at: string): Promise<string | null>
  /** A website in a tab: show (with something to ask), place (where it is, or null for out of sight), go (new, back, again or browser) and close. */
  site(what: 'show' | 'place' | 'go' | 'close', site: string, more?: string | { x: number; y: number; width: number; height: number } | null): Promise<void>
  pickFiles(at: string): Promise<string[]>
  /** Keeps a copy of a pasted or dropped file for an agent to read, and says where it is. */
  keepFile(name: string, base64: string): Promise<string>
  /** Files that were copied in Explorer. */
  copiedFiles(): Promise<string[]>
  /** A picture on this PC as an address the page can show. Null when it is gone or is not a picture. */
  picture(file: string): Promise<string | null>
  /** The commands and skills the agent of a session has, as it says itself. Null when it did not answer. */
  offers(id: string): Promise<Offer[] | null>
  /** Files and folders below a session's folder that fit what was typed. */
  findFiles(id: string, typed: string): Promise<{ path: string; folder: boolean }[]>
  /** Makes a copy of a session's chat that ends with the message said at that time, and gives its ID. */
  forkChat(id: string, at: number): Promise<string>
  /** Puts back what an agent changed in a file, if the file still holds that change. */
  undoChange(id: string, file: string, change: Change): Promise<null>
  /** The tools the agent of a session is connected to. */
  tools(id: string): Promise<Tool[]>
  filesExist(id: string, names: string[]): Promise<boolean[]>
  openFile(id: string, name: string): void
  /** Opens a picture or document with what Windows uses for it, or asks which program to use. */
  view(id: string, file: string, ask?: boolean): Promise<string | null>
  /** Programs a file can be opened with. */
  programs(id: string, file: string): Promise<{ id: string; name: string }[]>
  /** Opens a file with one of those, or lets Windows ask. Returns what went wrong. */
  openWith(id: string, file: string, program?: string): Promise<string | null>
  /** Shows a file in its folder. */
  reveal(id: string, file: string): Promise<string | null>
  files(id: string): Promise<FilesView | null>
  /** What changed since the last commit, file by file. Takes a session's ID or a folder. */
  review(id: string): Promise<Compared[]>
  /** The agents each of these sessions started. One without any is left out. */
  helpers(ids: string[]): Promise<Record<string, Helper[]>>
  schedule(): Promise<{ own: Scheduled[]; others: OtherTask[] }>
  saveTask(t: Task): Promise<void>
  dropTask(id: string): Promise<void>
  /** By ID for one of shellBay's own, by its path for another. */
  turnTask(id: string, on: boolean): Promise<void>
  runTask(id: string): Promise<void>
  /** The last message between each two of these chats, the latest first. */
  talks(chats: string[]): Promise<Talk[]>
  used(id: string): Promise<Used | null>
  /** What each agent did in the last 8 days. Asked again, it knows more until it is ready. */
  worked(): Promise<Worked>
  load(id: string): Promise<Load | null>
  /** What a command had printed when it ended. */
  output(id: string): Promise<string | null>
  openLink(url: string): void
  openKeys(): void
  installPage(agent: string): void
  restartKeeper(): void
  /** Looks for a newer version now. Gives the one that is ready, or null when this is the latest. */
  checkUpdate(): Promise<string | null>
  /** The version that holds the sessions, and whether it is older than this shellBay. */
  keeperAge(): Promise<{ version: string; old: boolean }>
  /** Ends the sessions and the older keeper, after asking when something is at work. */
  renewKeeper(): void
  /** The agents installed with npm, their version and the newest one. With fresh, looks again now. */
  agentUpdates(fresh?: boolean): Promise<AgentUpdate[]>
  /** Installs the newest version of an agent that is not running. Gives the version it has now. */
  updateAgent(agent: string): Promise<string>
  /** Whether agents are updated by themselves when none of their sessions runs. Gives the choice. */
  agentAuto(on?: boolean): Promise<boolean>
  /** Puts the newer version in place and opens it. Sessions go on. */
  installUpdate(): void
  copy(text: string): void
  /** The file an agent keeps a chat in. */
  transcript(agent: string, chatId: string): Promise<string | null>
  paste(): Promise<string>
  popOut(id: string, at?: { x: number; y: number }): void
  /** Gives a project its own window, or brings that window forward. */
  popProject(root: string, at?: { x: number; y: number }): void
  /** Closes one of shellBay's own windows, so what it shows is listed in the main window again. */
  putBack(own: string): void
  /** "front" takes the keyboard from the window something was dragged from. */
  window(what: 'smallest' | 'largest' | 'close' | 'front'): void
}

/** An agent installed with npm. */
export type AgentUpdate = { agent: string; package: string; version: string; latest: string | null; busy: boolean }

/** What the Browser tab shows. no-extension: Chrome opened, but shellBay's extension is not on in that profile. */
export type BrowserTab = { id: number; title: string; url: string; icon: string; loading: boolean; /** The chat using it, by its title. */ agent: string | null; /** The person stopped agents using it until the chat's turn ends. */ stopped: boolean; /** The chats whose side panel shows it, by id: the one it belongs to, and any whose agent uses it. None: every chat shows it. */ chats: string[]; /** An agent opened it. */ byAgent: boolean }
export type BrowserState = { t: 'browser'; tabs: BrowserTab[]; showing: number | null; /** The showing tab is over its place, not out of sight. */ shown: boolean; download: { name: string; path: string } | null; /** A picture of the showing tab, while a menu lies over its place. */ still: string | null; popped: boolean; /** The shellBay window holding the tabs, by its label. */ window: string | null; /** The chat whose tabs show, by its id. */ looking: string | null; /** Where words that aren't an address are searched, ending where the words go. */ search: string }
/** A group of shellBay's own tools: its key, title, what it lets an agent do, its tools, and whether chats are given it. */
export type OwnTools = { key: string; title: string; what: string; tools: string[]; on: boolean }
/** A feature in the beta program: its key, name, what it does, and whether the person turned it on. */
export type BetaFeature = { empirical?: { linked: boolean; upgrade: boolean; ready: boolean; busy: boolean; failed: boolean; message: string }; key: string; title: string; what: string; on: boolean; /** Its own switches, while it is on. One that needs another first can't be turned on. */ options?: { key: string; title: string; what: string; on: boolean; can: boolean }[] }
export type Addon = { id: 'empirical' | 'gauzzadocs'; /** Its command line is on this PC. */ there: boolean; /** The agents that have it: claude, codex. */ agents: string[] }
