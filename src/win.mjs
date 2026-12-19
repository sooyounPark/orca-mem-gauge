// Windows: PowerShell(CIM) 한 번으로 프로세스·메모리 상태를 모은다
import os from 'node:os'
import { run, sleep, MB, fmtAge, LSP_MARKERS, PROTECT_RE, descendants, childrenOf, topGroups, sortCands } from './common.mjs'

const BIG_APP = 400 * MB
const PROTECTED = new Set(['orca', 'explorer', 'windowsterminal', 'openconsole', 'conhost', 'cmd', 'powershell', 'pwsh',
  'dwm', 'csrss', 'winlogon', 'sihost', 'taskmgr', 'searchhost', 'startmenuexperiencehost', 'shellexperiencehost',
  'textinputhost', 'ctfmon', 'runtimebroker', 'applicationframehost', 'systemsettings', 'lockapp', 'msedgewebview2'])
const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'

const SCRIPT = `
$ErrorActionPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$a=@{}; foreach($p in Get-Process){ $a[$p.Id]=$p.CPU }
Start-Sleep -Milliseconds 1000
$b=@{}; $desc=@{}; foreach($p in Get-Process){ $b[$p.Id]=$p.CPU; $desc[$p.Id]=$p.Description }
$me=(Get-Process -Id $PID).SessionId
$list=foreach($w in Get-CimInstance Win32_Process){
  $id=[int]$w.ProcessId
  $cpu=0; if($a.ContainsKey($id) -and $b.ContainsKey($id) -and $a[$id] -ne $null -and $b[$id] -ne $null){ $cpu=[math]::Round(($b[$id]-$a[$id])*100,1) }
  $c=$null; if($w.CreationDate){ $c=$w.CreationDate.ToUniversalTime().ToString('o') }
  [pscustomobject]@{pid=$id;ppid=[int]$w.ParentProcessId;name=$w.Name;path=$w.ExecutablePath;cmd=$w.CommandLine;created=$c;mem=[double]$w.PrivatePageCount;cpu=$cpu;sess=[int]$w.SessionId;desc=$desc[$id]}
}
$o=Get-CimInstance Win32_OperatingSystem
$pf=(Get-CimInstance Win32_PageFileUsage | Measure-Object CurrentUsage -Sum).Sum
[pscustomobject]@{session=$me;total=[double]$o.TotalVisibleMemorySize*1024;free=[double]$o.FreePhysicalMemory*1024;pagefile=[double]$pf*1048576;procs=@($list)} | ConvertTo-Json -Compress -Depth 4
`

let lastSwap = 0

export async function quickStatus() {
  const free = Math.round((os.freemem() / os.totalmem()) * 100)
  return { free, swap: lastSwap, swapName: '페이지 파일' }
}

async function collect() {
  const out = await run(PS, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT], 90000)
  const j = JSON.parse(out.replace(/^\uFEFF/, ''))
  const now = Date.now()
  const procs = new Map()
  for (const p of j.procs || []) {
    const created = p.created ? Date.parse(p.created) : now
    procs.set(p.pid, {
      pid: p.pid, ppid: p.ppid, name: p.name || '', base: (p.name || '').replace(/\.exe$/i, '').toLowerCase(),
      path: p.path || '', cmd: p.cmd || '', created, age: Math.max(0, Math.round((now - created) / 1000)),
      mem: p.mem || 0, cpu: p.cpu || 0, sess: p.sess, desc: p.desc || '',
    })
  }
  return { j, procs }
}

const isClaude = (p) => p.base === 'claude' || (p.base === 'node' && /claude-code[\\/]+cli\.js|@anthropic-ai[\\/]+claude-code/i.test(p.cmd))
const isLsp = (p) => LSP_MARKERS.some((m) => p.cmd.includes(m))
const ORPHAN_RE = /[\\/]Temp[\\/]claude-|ms-playwright|@playwright[\\/]mcp|modelcontextprotocol|mcp-server/i

function appOf(p) {
  if (!p.path || /^[A-Z]:\\Windows\\/i.test(p.path)) return null
  if (!/\\Program Files( \(x86\))?\\|\\AppData\\Local\\Programs\\|\\WindowsApps\\|\\AppData\\Local\\/i.test(p.path)) return null
  if (isClaude(p) || p.base === 'node') return null
  return p.desc || p.name.replace(/\.exe$/i, '')
}

export async function scan() {
  const { j, procs } = await collect()
  lastSwap = j.pagefile || 0
  const children = childrenOf(procs)
  const mySess = j.session
  // 이 워커와 그 조상(Orca)은 제외
  const me = new Set()
  for (let p = process.pid; procs.has(p) && !me.has(p); p = procs.get(p).ppid) me.add(p)
  // 부모가 없거나, 부모 pid 가 더 늦게 생긴 다른 프로세스로 재사용됐으면 "부모 끝남"
  const parentGone = (p) => { const pa = procs.get(p.ppid); return !pa || pa.created > p.created }
  const cands = []

  for (const p of procs.values()) {
    if (p.sess !== mySess || me.has(p.pid)) continue
    // 1) Claude Code 세션 (Orca 봇·Orca 채팅이 띄운 건 제외). 세션의 자식 node 는 세션 한 개로 묶임
    if (isClaude(p)) {
      const pa = procs.get(p.ppid)
      if (pa && isClaude(pa)) continue
      if (/orca-provider-exec/i.test(pa?.name || '') || /[\\/]\.orca[\\/]bots[\\/]/i.test(p.cmd)) continue
      const tree = descendants(p.pid, children).filter((x) => procs.has(x))
      const mem = tree.reduce((s, x) => s + procs.get(x).mem, 0)
      const busy = tree.reduce((s, x) => s + procs.get(x).cpu, 0) > 5
      cands.push({ kind: 'claude', pids: tree, mem, age: p.age, busy,
        label: `Claude 세션  PID ${p.pid}`,
        note: `${pa ? (pa.desc || pa.name) + ' 에서 · ' : ''}${fmtAge(p.age)} 전 시작 · ${busy ? '작업 중' : '대기 중'}` })
      continue
    }
    // 2) 언어 서버
    if (p.mem >= 200 * MB && isLsp(p)) {
      cands.push({ kind: 'proc', pids: descendants(p.pid, children), mem: p.mem, age: p.age, busy: false,
        label: p.cmd.includes('jdt') ? 'Java 언어 서버(jdtls)' : '언어 서버',
        note: `${fmtAge(p.age)} 전 시작 · 끄면 그 세션의 코드 탐색이 잠시 멈출 수 있음` })
      continue
    }
    // 3) 부모 세션이 끝났는데 남은 프로세스
    if (p.mem >= 50 * MB && parentGone(p) && ORPHAN_RE.test(p.cmd + ' ' + p.path)) {
      cands.push({ kind: 'orphan', pids: descendants(p.pid, children), mem: p.mem, age: p.age, busy: false,
        label: `잔여 프로세스  ${p.name}`, note: `${fmtAge(p.age)} 전 시작 · 부모 세션이 이미 끝남` })
    }
  }

  // 4) 무거운 앱
  const apps = new Map()
  const myApps = new Set([...me].map((x) => procs.get(x)).filter(Boolean).map(appOf).filter(Boolean))
  for (const p of procs.values()) {
    if (p.sess !== mySess) continue
    const a = appOf(p)
    if (!a || PROTECTED.has(p.base) || PROTECT_RE.test(a + ' ' + p.path) || myApps.has(a)) continue
    if (!apps.has(a)) apps.set(a, [])
    apps.get(a).push(p.pid)
  }
  for (const [a, pids] of apps) {
    const mem = pids.reduce((s, x) => s + procs.get(x).mem, 0)
    if (mem < BIG_APP) continue
    cands.push({ kind: 'app', app: a, pids, mem, age: 0, busy: false, label: `앱  ${a}`, note: `프로세스 ${pids.length}개 · 창 닫기 요청` })
  }

  const groupOf = (p) => appOf(p) || (isClaude(p) ? 'Claude Code 세션들' : p.name)
  const total = j.total || os.totalmem()
  const free = j.free || os.freemem()
  return {
    status: { total, used: total - free, swap_used: lastSwap, swap_name: '페이지 파일', free_pct: Math.round((free / total) * 100) },
    top: topGroups(procs, groupOf),
    candidates: sortCands(cands).map((c) => ({ ...c, procs: c.pids.filter((x) => procs.has(x)).map((x) => [x, procs.get(x).name]) })),
  }
}

async function nameOf(pid) {
  try {
    const out = await run('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], 10000)
    const m = /^"([^"]+)"/.exec(out.trim())
    return m ? m[1] : null
  } catch { return null }
}

// 앱은 창 닫기 요청(taskkill, 강제 아님 → 저장 안 한 건 앱이 물어봄), 나머지는 자식부터 강제 종료.
// 끄기 직전에 pid 가 스캔 때와 같은 프로그램인지 다시 확인한다.
export async function stop(cands, log) {
  let done = 0
  for (const c of cands) {
    if (c.kind === 'app') {
      let ok = false
      for (const [pid, name] of c.procs) {
        if ((await nameOf(pid)) !== name) continue
        try { await run('taskkill', ['/PID', String(pid)], 15000); ok = true } catch { /* 창 없는 보조 프로세스는 거절됨 — 앱이 같이 정리함 */ }
      }
      if (ok) done++
      else log(`${c.app}: 창 닫기 요청을 받은 프로세스가 없음`)
      continue
    }
    for (const [pid, name] of [...c.procs].reverse()) {
      if ((await nameOf(pid)) !== name) continue
      try { process.kill(pid) } catch { }
    }
    done++
  }
  await sleep(1000)
  return done
}
