// 메모리 정리 워커 (macOS · Windows)
// - 15초마다 하단 바 "메모리 NN%" 갱신 (가벼운 값만 읽음)
// - 하단 바를 누르면: 끝난 세션이 남긴 잔여 프로세스만 바로 정리 → 오른쪽 '메모리' 패널 열기
// - 패널: 후보 목록을 받아 고른 것만 끈다
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { GB, fmt, sleep } from './common.mjs'

const IS_WIN = process.platform === 'win32'
const os = await import(IS_WIN ? './win.mjs' : './mac.mjs')

function orcaCli() {
  const exe = IS_WIN ? 'orca.exe' : 'orca'
  const list = [
    process.env.ORCA_CLI_COMMAND,
    join(dirname(process.execPath), 'resources', 'bin', exe),
    join(dirname(process.execPath), '..', 'Resources', 'bin', exe),
    IS_WIN ? join(process.env.LOCALAPPDATA || '', 'Programs', 'orca', 'resources', 'bin', exe) : '/Applications/Orca.app/Contents/Resources/bin/orca',
  ]
  return list.find((p) => p && existsSync(p))
}

export default function activate(orca) {
  let last = null
  const pluginKey = orca.plugin?.key || orca.pluginKey || 'sooyounpark.mem-gauge'

  async function refreshBar() {
    try {
      const { free, swap, swapName } = await os.quickStatus()
      const used = 100 - free
      const tone = free < 20 ? 'danger' : free < 35 ? 'warning' : 'neutral'
      const swapText = swap >= GB ? ` · ${IS_WIN ? '페이지' : '스왑'} ${(swap / GB).toFixed(1)}G` : ''
      await orca.host.call('statusBar.update', {
        id: 'mem',
        text: `메모리 ${used}%${swapText}`,
        tone,
        tooltip: `여유 ${free}% · ${swapName} ${fmt(swap)} 사용\n누르면 잔여 프로세스 정리 + 정리 목록 열기`,
      })
      return { free, swap }
    } catch (e) { orca.log('상태 갱신 실패: ' + e.message) }
  }

  async function freshScan() {
    last = await os.scan()
    refreshBar()
    return {
      status: last.status,
      top: last.top,
      candidates: last.candidates.map((c, id) => ({
        id, kind: c.kind, label: c.label, note: c.note, mem: c.mem, age: c.age, busy: c.busy, count: c.procs.length,
      })),
    }
  }

  async function cleanIds(ids) {
    if (!last) throw new Error('먼저 목록을 불러와 주세요')
    const chosen = ids.map((i) => last.candidates[i]).filter(Boolean)
    const before = await os.quickStatus()
    const est = chosen.reduce((s, c) => s + c.mem, 0)
    const done = await os.stop(chosen, (m) => orca.log(m))
    await sleep(1500)
    const after = await refreshBar()
    return { done, est, before, after }
  }

  orca.panels.handle('mg.scan', async () => freshScan())

  orca.panels.handle('mg.clean', async (input) => {
    const ids = Array.isArray(input?.ids) ? input.ids.filter((n) => Number.isInteger(n)) : []
    const r = await cleanIds(ids)
    return { ...r, scan: await freshScan() }
  })

  orca.commands.register('memGauge.clean', async () => {
    let msg
    try {
      await freshScan()
      const orphanIds = last.candidates.map((c, i) => (c.kind === 'orphan' ? i : -1)).filter((i) => i >= 0)
      if (orphanIds.length) {
        const r = await cleanIds(orphanIds)
        msg = `잔여 프로세스 ${r.done}개 정리 (약 ${fmt(r.est)}). 나머지는 오른쪽 '메모리' 패널에서 골라 끄세요.`
      } else {
        msg = `바로 정리할 잔여 프로세스는 없어요. 오른쪽 '메모리' 패널에서 골라 끄세요.`
      }
    } catch (e) {
      msg = '정리 실패: ' + e.message
    }
    const cli = orcaCli()
    if (cli) { try { spawn(cli, ['plugin', 'open', pluginKey], { stdio: 'ignore', detached: true, windowsHide: true }).unref() } catch { } }
    orca.panels.post('mg.changed', {})
    return msg
  })

  refreshBar()
  const timer = setInterval(refreshBar, 15000)
  return { dispose() { clearInterval(timer) } }
}
