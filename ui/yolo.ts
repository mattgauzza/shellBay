/** What makes an agent act without asking first. Chosen once, it stays chosen for that agent. */
export const YOLO: Record<string, string> = { claude: '--permission-mode bypassPermissions', codex: '--dangerously-bypass-approvals-and-sandbox' }
export const yoloOn = (agent: string) => localStorage.getItem(`yolo ${agent}`) === '1'
export const withYolo = (command: string, agent: string, on: boolean) => { const flag = YOLO[agent], bare = command.replace(` ${flag}`, '').trimEnd(); return flag && on ? `${bare} ${flag}` : bare }
