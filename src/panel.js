// 메모리 패널: 상태 + 정리 후보(체크) → "정리" 두 번 눌러 실행
const $ = (id) => document.getElementById(id)
const GB = 1024 ** 3
const fmt = (b) => (b >= GB ? (b / GB).toFixed(1) + 'GB' : Math.round(b / 1048576) + 'MB')

const SECTIONS = [
  { key: 'safe', title: '남은 프로세스 · 언어 서버', hint: '작업 내용과 무관', kinds: ['orphan', 'proc'] },
  { key: 'claude', title: 'Claude 세션', hint: '대화는 남음', kinds: ['claude'] },
  { key: 'app', title: '무거운 앱', hint: '저장 안 한 건 앱이 물어봄', kinds: ['app'] },
]
const DAY = 86400

let data = null
let picked = new Set()
let armed = false
let busy = false

function defaultPick(c) {
  if (c.kind === 'orphan') return true
  if (c.kind === 'claude') return !c.busy && c.age >= 3 * DAY   // 3일 넘게 대기 중인 세션
  return false
}

function setMsg(t, bad) { $('msg').textContent = t || ''; $('msg').classList.toggle('err', !!bad) }

function renderStatus(s) {
  const free = s.free_pct ?? 0
  const used = 100 - free
  $('head').textContent = `메모리 ${used}% 사용 · ${free < 20 ? '부족' : free < 35 ? '빠듯' : '여유 있음'}`
  $('sub').textContent = `${fmt(s.total)} 중 ${fmt(s.used)} · ${s.swap_name || '스왑'} ${fmt(s.swap_used)}`
  const bar = $('bar')
  bar.style.width = used + '%'
  bar.className = free < 20 ? 'danger' : free < 35 ? 'warn' : ''
}

function updateButton() {
  const sel = data ? data.candidates.filter((c) => picked.has(c.id)) : []
  const est = sel.reduce((a, c) => a + c.mem, 0)
  const go = $('go')
  go.disabled = busy || sel.length === 0
  if (busy) go.textContent = '정리하는 중…'
  else if (!sel.length) go.textContent = '정리할 것을 골라 주세요'
  else if (armed) go.textContent = `한 번 더 누르면 ${sel.length}개를 끕니다`
  else go.textContent = `${sel.length}개 정리 · 약 ${fmt(est)} 확보`
}

function item(c) {
  const li = document.createElement('li')
  const label = document.createElement('label')
  const cb = document.createElement('input')
  cb.type = 'checkbox'
  cb.checked = picked.has(c.id)
  cb.addEventListener('change', () => {
    cb.checked ? picked.add(c.id) : picked.delete(c.id)
    armed = false
    updateButton()
  })
  const t = document.createElement('div')
  t.className = 't'
  t.textContent = c.label.replace(/^(Claude 세션|앱|잔여 프로세스)\s+/, '').replace(/^~\/(orca\/workspaces\/)?/, '')
  t.title = c.label
  if (c.busy) {
    const b = document.createElement('span'); b.className = 'busy'; b.textContent = '작업 중'; t.append(b)
  }
  const d = document.createElement('div')
  d.className = 'd'
  d.textContent = c.note
  d.title = c.note
  const m = document.createElement('div')
  m.className = 'm'
  m.textContent = fmt(c.mem)
  label.append(cb, t, m, d)
  li.append(label)
  return li
}

function renderLists() {
  const box = $('lists')
  box.textContent = ''
  for (const sec of SECTIONS) {
    const rows = data.candidates.filter((c) => sec.kinds.includes(c.kind))
    if (!rows.length) continue
    const wrap = document.createElement('div')
    wrap.className = 'sec'
    const h = document.createElement('h3')
    h.textContent = `${sec.title}`
    const hint = document.createElement('span'); hint.className = 'muted'; hint.style.fontWeight = '400'; hint.textContent = `· ${sec.hint}`
    const all = document.createElement('button')
    all.className = 'all'
    const allOn = rows.filter((c) => !c.busy).every((c) => picked.has(c.id))
    all.textContent = allOn ? '모두 해제' : '모두 선택'
    all.addEventListener('click', () => {
      for (const c of rows) {
        if (allOn) picked.delete(c.id)
        else if (!c.busy) picked.add(c.id)   // 작업 중인 세션은 일괄 선택에서 뺌
      }
      armed = false
      renderLists()
    })
    h.append(hint, all)
    const ul = document.createElement('ul')
    ul.className = 'items'
    rows.forEach((c) => ul.append(item(c)))
    wrap.append(h, ul)
    box.append(wrap)
  }
  if (data.top?.length) {
    const wrap = document.createElement('div')
    wrap.className = 'sec'
    const h = document.createElement('h3'); h.textContent = '많이 쓰는 순서 (참고)'
    const ul = document.createElement('ul'); ul.className = 'top'
    for (const t of data.top.slice(0, 8)) {
      const li = document.createElement('li')
      const v = document.createElement('span'); v.className = 'v'; v.textContent = fmt(t.mem)
      const n = document.createElement('span'); n.className = 'n'; n.textContent = t.name
      li.append(v, n); ul.append(li)
    }
    wrap.append(h, ul)
    box.append(wrap)
  }
  if (!data.candidates.length) setMsg('정리할 후보가 없어요.')
  updateButton()
}

function apply(scan, keepPicks) {
  data = scan
  const ids = new Set(scan.candidates.map((c) => c.id))
  picked = keepPicks ? new Set([...picked].filter((i) => ids.has(i))) : new Set(scan.candidates.filter(defaultPick).map((c) => c.id))
  armed = false
  renderStatus(scan.status)
  renderLists()
}

async function load() {
  if (busy) return
  setMsg('확인하는 중…')
  try {
    apply(await orca.plugin.request('mg.scan', undefined, { timeoutMs: 90000 }))
    setMsg('')
  } catch (e) {
    setMsg('불러오기 실패: ' + (e?.message || e), true)
  }
}

$('go').addEventListener('click', async () => {
  if (!armed) { armed = true; updateButton(); return }
  busy = true; armed = false; updateButton()
  setMsg('정리하는 중… (앱은 저장 여부를 물어볼 수 있어요)')
  try {
    const r = await orca.plugin.request('mg.clean', { ids: [...picked] }, { timeoutMs: 180000 })
    busy = false
    apply(r.scan)
    const b = r.before, a = r.after || b
    setMsg(`${r.done}개 정리 완료 · 여유 ${b.free}% → ${a.free}% · 스왑은 천천히 줄어요`)
  } catch (e) {
    busy = false
    updateButton()
    setMsg('정리 실패: ' + (e?.message || e), true)
  }
})
$('reload').addEventListener('click', load)
try { orca.plugin.on('mg.changed', () => load()) } catch { }
load()
