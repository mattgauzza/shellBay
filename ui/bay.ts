import { Channel, invoke } from '@tauri-apps/api/core'
import type { Bay, Event } from '../shared/bridge.ts'
import { DEFAULTS } from './keys.ts'

const ask = (name: string, ...args: unknown[]) => invoke<any>('ask', { name, args })
const tell = (name: string, ...args: unknown[]) => void invoke('tell', { name, args })
const MUCH = 64_000

/** What was typed goes out in order: what comes while one piece is on its way joins the next. */
let typed: [string, string][] = [], sending = false
async function send() {
  if (sending) return
  sending = true
  while (typed.length) {
    const id = typed[0][0], end = typed.findIndex((t) => t[0] !== id), part = typed.splice(0, end < 0 ? typed.length : end)
    await invoke('tell', { name: 'write', args: [id, part.map((t) => t[1]).join('')] }).catch(() => {})
  }
  sending = false
}

let hear: (e: Event) => void = () => {}
const events = () => {
  const c = new Channel<Event[]>()
  c.onmessage = (group) => {
    let size = 0
    for (const e of group) { if (e.t === 'data' || e.t === 'snapshot') size += e.data.length; hear(e) }
    const took = () => void invoke('took'), term = (window as any).shellbayTerminal
    // the next group waits until the terminal has drawn this one, so heavy output never piles up here
    if (size > MUCH && term) term.write('', took)
    else took()
  }
  return c
}

const bay: Bay = {
  info: () => ask('info'),
  installed: () => ask('installed'),
  recent: () => ask('recent'),
  elsewhere: () => ask('elsewhere'),
  outside: () => ask('outside'),
  shells: (chats) => ask('shells', chats),
  closeEmpty: (shells) => ask('closeEmpty', shells),
  accounts: () => ask('accounts'),
  signedIn: () => ask('signedIn'),
  addAccount: (name) => ask('addAccount', name),
  background: (roots) => ask('background', roots),
  says: (pid, began) => ask('says', pid, began),
  stopProgram: (p) => ask('stopProgram', p),
  shellRun: (key, cwd, command) => ask('shellRun', key, cwd, command),
  addons: () => ask('addons'),
  addonInstall: (id) => ask('addonInstall', id),
  browserProfiles: () => ask('browserProfiles'),
  browserSetting: (on) => ask('browserSetting', on ?? null),
  browserState: () => ask('browserState'),
  browserOpen: (profile) => ask('browserOpen', profile),
  browserPlace: (x, y, width, height, show) => tell('browserPlace', x, y, width, height, show),
  browserPopOut: () => ask('browserPopOut'),
  browserBack: () => ask('browserBack'),
  browserRelease: () => ask('browserRelease'),
  browserAdd: (profile) => tell('browserAdd', profile),
  shellStop: (key) => ask('shellStop', key),
  portAddress: (host, port) => ask('portAddress', host, port),
  showWindow: (pid) => ask('showWindow', pid),
  servers: () => ask('servers'),
  serverLook: (host) => ask('serverLook', host),
  cut: () => ask('cut'),
  dropCut: (chats) => ask('dropCut', chats),
  inExplorer: (on) => ask('inExplorer', on),
  withWindows: (on) => ask('withWindows', on),
  ready: () => void invoke('ready', { events: events() }),
  onEvent: (f) => { hear = f },
  ask: (t, o) => ask('ask', t, o),
  say: (id, text) => ask('ask', 'say', { id, text }),
  answer: (id, a, allow, answers) => ask('ask', 'answer', { id, ask: a, allow, ...(answers && { answers }) }),
  set: (id, to) => ask('ask', 'set', { id, ...to }),
  stop: (id) => ask('ask', 'stop', { id }),
  history: (t, o) => ask('history', t, o),
  write: (id, data) => { typed.push([id, data]); void send() },
  resize: (id, cols, rows) => tell('resize', id, cols, rows),
  projects: () => ask('projects'),
  latest: (o) => ask('latest', o),
  about: (folder) => ask('about', folder),
  note: (root, text) => ask('note', root, text),
  openFolder: (folder) => tell('openFolder', folder),
  pickFolder: (at) => ask('pickFolder', at),
  site: (what, site, more) => ask('site', what, site, more),
  pickFiles: (at) => ask('pickFiles', at),
  keepFile: (name, data) => ask('keepFile', name, data),
  copiedFiles: () => ask('copiedFiles'),
  picture: (file) => ask('picture', file),
  offers: (id) => ask('offers', id),
  findFiles: (id, typed) => ask('findFiles', id, typed),
  forkChat: (id, at) => ask('forkChat', id, at),
  undoChange: (id, file, change) => ask('undoChange', id, file, change),
  tools: (id) => ask('tools', id),
  filesExist: (id, names) => ask('filesExist', id, names),
  openFile: (id, name) => tell('openFile', id, name),
  view: (id, file, choose) => ask('view', id, file, choose),
  programs: (id, file) => ask('programs', id, file),
  openWith: (id, file, program) => ask('openWith', id, file, program),
  reveal: (id, file) => ask('reveal', id, file),
  files: (id) => ask('files', id),
  review: (id) => ask('review', id),
  helpers: (ids) => ask('helpers', ids),
  schedule: () => ask('schedule'),
  saveTask: (t) => ask('saveTask', t),
  dropTask: (id) => ask('dropTask', id),
  turnTask: (id, on) => ask('turnTask', id, on),
  runTask: (id) => ask('runTask', id),
  talks: (chats) => ask('talks', chats),
  used: (id) => ask('used', id),
  worked: () => ask('worked'),
  load: (id) => ask('load', id),
  output: (id) => ask('output', id),
  openLink: (url) => tell('openLink', url),
  openKeys: () => tell('openKeys', DEFAULTS),
  installPage: (agent) => tell('installPage', agent),
  restartKeeper: () => tell('restartKeeper'),
  checkUpdate: () => ask('checkUpdate'),
  keeperAge: () => ask('keeperAge'),
  renewKeeper: () => tell('renewKeeper'),
  agentUpdates: (fresh) => ask('agentUpdates', !!fresh),
  updateAgent: (agent) => ask('updateAgent', agent),
  agentAuto: (on) => ask('agentAuto', on ?? null),
  installUpdate: () => tell('installUpdate'),
  copy: (text) => tell('copy', text),
  transcript: (agent, chatId) => ask('transcript', agent, chatId),
  paste: () => ask('paste'),
  popOut: (id, at) => tell('popOut', id, at),
  popProject: (root, at) => tell('popProject', root, at),
  putBack: (own) => tell('putBack', own),
  window: (what) => tell('window', what)
}
Object.assign(globalThis, { bay, shellbayHear: (e: Event) => hear(e) }) // the second is for the app tests
