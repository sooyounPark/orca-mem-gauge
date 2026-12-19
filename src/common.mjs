// 두 운영체제가 같이 쓰는 도구
import { execFile } from 'node:child_process'

export const GB = 1024 ** 3
export const MB = 1024 ** 2

export const run = (cmd, args, timeout = 30000, opts = {}) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout, maxBuffer: 64 << 20, windowsHide: true, ...opts }, (err, out) => (err ? reject(err) : resolve(out)))
})
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const fmt = (b) => (b >= GB ? (b / GB).toFixed(1) + 'GB' : Math.round(b / MB) + 'MB')

export function fmtAge(sec) {
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60)
  if (d) return h ? `${d}일 ${h}시간` : `${d}일`
  if (h) return `${h}시간 ${m}분`
  return `${m}분`
}

// 언어 서버(필요하면 다시 자동으로 뜸)
export const LSP_MARKERS = ['jdt.ls', 'jdtls', 'typescript-language-server', 'tsserver', 'gopls',
  'kotlin-lsp', 'kotlin-language-server', 'pyright', 'rust-analyzer']

// 보안·원격 접속·VPN 같은 프로그램은 후보로 올리지 않는다
export const PROTECT_RE = /guard|secur|defender|antivirus|anti-virus|endpoint|vpn|parsec|teamviewer|anydesk|remote ?desktop|1password|bitwarden|keychain/i

export function descendants(pid, children) {
  const out = [], stack = [pid], seen = new Set()
  while (stack.length) {
    const p = stack.pop()
    if (seen.has(p)) continue
    seen.add(p); out.push(p)
    for (const c of children.get(p) || []) stack.push(c)
  }
  return out
}

export function childrenOf(procs) {
  const ch = new Map()
  for (const p of procs.values()) {
    if (!ch.has(p.ppid)) ch.set(p.ppid, [])
    ch.get(p.ppid).push(p.pid)
  }
  return ch
}

// 앱 단위 합계 상위 10개
export function topGroups(procs, groupOf) {
  const g = new Map()
  for (const p of procs.values()) {
    const k = groupOf(p)
    g.set(k, (g.get(k) || 0) + p.mem)
  }
  return [...g].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([name, mem]) => ({ name, mem }))
}

export function sortCands(cands) {
  const order = { orphan: 0, proc: 1, claude: 2, app: 3 }
  return cands.sort((a, b) => order[a.kind] - order[b.kind] || (a.busy - b.busy) || (b.mem - a.mem))
}
