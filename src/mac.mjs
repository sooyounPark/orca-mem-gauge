// macOS: ps·top·sysctl·memory_pressure 로 상태와 후보를 모은다
import { homedir } from 'node:os'
import { basename } from 'node:path'
import { run, sleep, MB, GB, fmtAge, LSP_MARKERS, PROTECT_RE, descendants, childrenOf, topGroups, sortCands } from './common.mjs'

const HOME = homedir()
const BIG_APP = 400 * MB
const PROTECTED_APPS = new Set(['Orca', 'Finder', 'Terminal', 'iTerm', 'iTerm2', 'Dock', 'SystemUIServer'])

function parseSize(s) {
  const m = /([\d.]+)([BKMG])/.exec(s || '')
  return m ? Math.round(Number(m[1]) * { B: 1, K: 1024, M: MB, G: GB }[m[2]]) : 0
}
function parseEtime(s) {
  let days = 0
  if (s.includes('-')) { const [d, r] = s.split('-'); days = Number(d); s = r }
  const p = s.split(':').map(Number)
  while (p.length < 3) p.unshift(0)
  return days * 86400 + p[0] * 3600 + p[1] * 60 + p[2]
}

export async function quickStatus() {
  const out = await run('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_level', 'vm.swapusage'], 5000)
  const [lvl, swap] = out.split('\n')
  const used = /used = ([\d.]+)M/.exec(swap || '')
  return { free: Number(lvl), swap: used ? Number(used[1]) * MB : 0, swapName: '스왑' }
}

async function collect() {
  const procs = new Map()
  for (const line of (await run('/bin/ps', ['-axo', 'pid=,ppid=,tty=,etime=,pcpu=,comm='])).split('\n')) {
    const p = line.trim().split(/\s+/)
    if (p.length < 6) continue
    const comm = line.trim().split(/\s+/).slice(5).join(' ')
    procs.set(Number(p[0]), { pid: Number(p[0]), ppid: Number(p[1]), tty: p[2], age: parseEtime(p[3]), cpu: Number(p[4]), comm, args: '', mem: 0 })
  }
  for (const line of (await run('/bin/ps', ['-axo', 'pid=,args='])).split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line)
    if (m && procs.has(Number(m[1]))) procs.get(Number(m[1])).args = m[2]
  }
  // top 의 MEM = 압축·스왑된 것까지 포함한 실제 부담
  let inTable = false
  for (const line of (await run('/usr/bin/top', ['-l', '1', '-stats', 'pid,mem', '-n', '3000'], 60000)).split('\n')) {
    if (line.startsWith('PID')) { inTable = true; continue }
    if (!inTable) continue
    const p = line.trim().split(/\s+/)
    if (p.length >= 2 && /^\d+$/.test(p[0]) && procs.has(Number(p[0]))) procs.get(Number(p[0])).mem = parseSize(p[1])
  }
  return procs
}

async function systemStatus() {
  const total = Number((await run('/usr/sbin/sysctl', ['-n', 'hw.memsize'])).trim()) || 0
  const swap = await run('/usr/sbin/sysctl', ['-n', 'vm.swapusage'])
  const su = /used = ([\d.]+)M/.exec(swap)
  const phys = /PhysMem: (\S+) used/.exec(await run('/usr/bin/top', ['-l', '1', '-n', '0']))
  const free = /free percentage: (\d+)%/.exec(await run('/usr/bin/memory_pressure', []))
  return { total, used: phys ? parseSize(phys[1]) : 0, swap_used: su ? Number(su[1]) * MB : 0, swap_name: '스왑', free_pct: free ? Number(free[1]) : null }
}

function appOf(p) {
  const m = /\/([^/]+)\.app\//.exec(p.comm + '/')
  if (m && (p.comm.startsWith('/Applications/') || p.comm.startsWith(HOME + '/Applications/') || p.comm.startsWith('/Volumes/'))) return m[1]
  return null
}
const isClaude = (p) => (basename(p.comm) === 'claude' || p.comm.includes('/.local/share/claude/versions/')) && !appOf(p)

async function cwdOf(pid) {
  try {
    for (const l of (await run('/usr/sbin/lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], 5000)).split('\n')) {
      if (l.startsWith('n')) return l.slice(1)
    }
  } catch { }
  return '?'
}

export async function scan() {
  const procs = await collect()
  const children = childrenOf(procs)
  const me = new Set()
  for (let p = process.pid; procs.has(p) && !me.has(p) && p > 1; p = procs.get(p).ppid) me.add(p)
  const cands = []

  // 1) Claude Code 세션 (Orca 봇·Orca 채팅이 띄운 건 제외)
  for (const p of procs.values()) {
    if (!isClaude(p) || me.has(p.pid)) continue
    const parent = procs.get(p.ppid)?.comm || ''
    const cwd = await cwdOf(p.pid)
    if (parent.includes('orca-provider-exec') || (p.args + cwd).includes('/.orca/bots/')) continue
    const tree = descendants(p.pid, children).filter((x) => procs.has(x))
    const mem = tree.reduce((s, x) => s + procs.get(x).mem, 0)
    const busy = tree.some((x) => basename(procs.get(x).comm) === 'caffeinate') || tree.reduce((s, x) => s + procs.get(x).cpu, 0) > 5
    cands.push({ kind: 'claude', pids: tree, mem, age: p.age, busy,
      label: `Claude 세션  ${cwd.replace(HOME, '~')}`,
      note: `${p.tty} · ${fmtAge(p.age)} 전 시작 · ${busy ? '작업 중' : '대기 중'}` })
  }
  // 2) 언어 서버
  for (const p of procs.values()) {
    if (me.has(p.pid) || p.mem < 200 * MB || !LSP_MARKERS.some((m) => p.args.includes(m))) continue
    cands.push({ kind: 'proc', pids: descendants(p.pid, children), mem: p.mem, age: p.age, busy: false,
      label: p.args.includes('jdt') ? 'Java 언어 서버(jdtls)' : '언어 서버',
      note: `${fmtAge(p.age)} 전 시작 · 끄면 그 세션의 코드 탐색이 잠시 멈출 수 있음` })
  }
  // 3) 부모 세션이 끝났는데 남은 프로세스
  for (const p of procs.values()) {
    if (p.ppid !== 1 || me.has(p.pid) || p.mem < 50 * MB) continue
    if (p.args.includes('/tmp/claude-') || p.comm.includes('ms-playwright')) {
      cands.push({ kind: 'orphan', pids: descendants(p.pid, children), mem: p.mem, age: p.age, busy: false,
        label: `잔여 프로세스  ${basename(p.comm)}`, note: `${fmtAge(p.age)} 전 시작 · 부모 세션이 이미 끝남` })
    }
  }
  // 4) 무거운 앱
  const apps = new Map()
  for (const p of procs.values()) { const a = appOf(p); if (a) { if (!apps.has(a)) apps.set(a, []); apps.get(a).push(p.pid) } }
  const myApps = new Set([...me].map((x) => appOf(procs.get(x))).filter(Boolean))
  for (const [a, pids] of apps) {
    const mem = pids.reduce((s, x) => s + procs.get(x).mem, 0)
    if (mem < BIG_APP || PROTECTED_APPS.has(a) || PROTECT_RE.test(a) || myApps.has(a)) continue
    cands.push({ kind: 'app', app: a, pids, mem, age: 0, busy: false, label: `앱  ${a}`, note: `프로세스 ${pids.length}개 · 종료 요청` })
  }

  const groupOf = (p) => appOf(p) || (isClaude(p) ? 'Claude Code 세션들' : basename(p.comm))
  return {
    status: await systemStatus(),
    top: topGroups(procs, groupOf),
    candidates: sortCands(cands).map((c) => ({ ...c, procs: c.pids.filter((x) => procs.has(x)).map((x) => [x, procs.get(x).comm]) })),
  }
}

async function commOf(pid) {
  try { return (await run('/bin/ps', ['-o', 'comm=', '-p', String(pid)], 5000)).trim() } catch { return null }
}

// 앱은 정상 종료 요청, 나머지는 TERM → 3초 뒤 남은 것만 KILL. 끄기 직전에 pid 가 같은 프로그램인지 다시 확인.
export async function stop(cands, log) {
  let done = 0
  const targets = []
  for (const c of cands) {
    if (c.kind === 'app') {
      const name = String(c.app || '').replace(/["\\]/g, '')
      try { await run('/usr/bin/osascript', ['-e', `tell application "${name}" to quit`], 30000); done++ } catch (e) { log(`${name} 종료 실패: ${e.message}`) }
      continue
    }
    for (const [pid, comm] of [...c.procs].reverse()) {
      if ((await commOf(pid)) !== comm) continue
      try { process.kill(pid, 'SIGTERM'); targets.push([pid, comm]) } catch { }
    }
    done++
  }
  if (targets.length) {
    await sleep(3000)
    for (const [pid, comm] of targets) if ((await commOf(pid)) === comm) { try { process.kill(pid, 'SIGKILL') } catch { } }
  }
  return done
}
