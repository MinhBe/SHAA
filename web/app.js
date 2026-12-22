const byId = id => document.getElementById(id)
const kind = byId('kind')
const picker = byId('picker')
const history = byId('history')
const root = '/api/reviews'
const mib = 1024 * 1024
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const states = { pending: 'Waiting for run approval', waiting: 'Source required', queued: 'Queued', held: 'Held draft', stopped: 'Stopped' }
let authenticated = false
let sessionActor = null
let sessionClosed = false
let sessionChecking = null
let sessionChannel
try { sessionChannel = new BroadcastChannel('shaa-session') } catch { /* Focus checks remain available. */ }

function signalSessionChange() {
  try { sessionChannel?.postMessage('session-changed') } catch { /* No private data or storage fallback. */ }
}

function invalidateSession() {
  if (sessionClosed) return
  clearSessionView()
  window.location.reload()
}

function element(tag, text) {
  const node = document.createElement(tag)
  node.textContent = text
  return node
}

function button(text, click) {
  const node = element('button', text)
  node.type = 'button'
  node.onclick = click
  return node
}

function pathFor(file) {
  return file.webkitRelativePath?.split('/').slice(1).join('/') || file.name
}

picker.onchange = () => {
  byId('confirm').checked = false
  const files = [...picker.files]
  byId('scope').textContent = files.length > 512 ? 'Select at most 512 files.' :
    files.map(pathFor).join('\n')
}

kind.onchange = () => {
  const mode = kind.value
  const example = mode === 'example'
  const folder = mode === 'folder' || mode === 'git'
  const requirement = byId('requirement')
  if (!example && requirement.value === requirement.defaultValue) requirement.value = ''
  if (example && !requirement.value) requirement.value = requirement.defaultValue
  byId('example').hidden = byId('code').disabled = !example
  byId('upload').hidden = picker.disabled = byId('confirm').disabled = example
  byId('git').hidden = byId('commit').disabled = mode !== 'git'
  picker.required = byId('commit').required = byId('confirm').required = true
  picker.value = ''
  picker.toggleAttribute('webkitdirectory', folder)
  picker.multiple = folder
  picker.accept = folder ? '' : mode === 'zip' ? '.zip' : '.patch,.diff,.txt'
  byId('picker-label').textContent = folder ? 'Select folder' : 'Select file'
  byId('hint').textContent = {
    folder: 'Choose a UTF-8 folder on this device. All files, including unsupported ones, go to the local service.',
    git: 'Select an exported UTF-8 source folder without .git metadata. No repository is contacted and the commit cannot be verified.',
    zip: 'Choose a ZIP archive up to 4 MiB. The local service checks the contents.',
    diff: 'Choose a UTF-8 patch. Only the supplied changes and context are available.'
  }[mode] ?? ''
  picker.onchange()
}
kind.onchange()

async function input() {
  if (kind.value === 'example') return { kind: 'folder', files: [{ path: 'price.py', text: byId('code').value }] }
  const files = [...picker.files]
  if (!files.length || files.length > 512 || files.reduce((sum, file) => sum + file.size, 0) > 4 * mib)
    throw Error('Select 1–512 files totaling at most 4 MiB.')
  if (kind.value === 'zip') {
    const bytes = new Uint8Array(await files[0].arrayBuffer())
    let binary = ''
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
    return { kind: 'zip', archive: btoa(binary) }
  }
  if (kind.value === 'diff') return { kind: 'diff', patch: decoder.decode(await files[0].arrayBuffer()) }
  const result = { kind: kind.value, files: [] }
  if (kind.value === 'git') result.commit = byId('commit').value.trim()
  for (const file of files) {
    const path = pathFor(file)
    if (path.split('/').includes('.git')) throw Error('Use an exported folder without .git metadata.')
    if (file.size > mib) throw Error(`${path} exceeds the 1 MiB file limit.`)
    const bytes = await file.arrayBuffer()
    try { result.files.push({ path, text: decoder.decode(bytes) }) }
    catch { throw Error(`${path} is not UTF-8. Supply a ZIP archive instead.`) }
  }
  return result
}

function inspect(file, finding) {
  const source = byId('source')
  byId('evidence').hidden = false
  byId('location').textContent = file.path
  source.textContent = file.text
  source.scrollTop = 0
  if (finding) {
    const lines = file.text.split(/\r\n?|\n/)
    const index = finding.line - 1
    if (lines[index] !== finding.quote) {
      byId('location').append(' — citation does not match this snapshot')
    } else {
      byId('location').append(` — line ${finding.line}`)
      source.replaceChildren(lines.slice(0, index).join('\n'), index ? '\n' : '',
        element('mark', lines[index]), '\n', lines.slice(index + 1).join('\n'))
      source.scrollTop = source.querySelector('mark').offsetTop - source.clientHeight / 2
    }
  }
  byId('location').focus()
}

function showEvidence({ snapshot, draft }) {
  const inventory = byId('inventory')
  inventory.replaceChildren(element('p', `${snapshot.partial ? 'Partial snapshot' : 'Supplied scope'}: ${snapshot.files.length} files captured. Capture does not establish review coverage.`))
  inventory.append(element('small', `Digest: ${snapshot.digest}`))
  const list = element('div', '')
  for (const file of snapshot.files) list.append(button(file.path, () => inspect(file)))
  inventory.append(list)
  if (snapshot.excluded.length) {
    inventory.append(element('h3', 'Exclusions and limits'), element('p', snapshot.excluded.join('\n')))
  }
  byId('evidence').hidden = true
  byId('source').replaceChildren()
  const section = byId('draft')
  section.hidden = !draft
  section.replaceChildren()
  if (!draft) return
  if (snapshot.kind === 'diff' && draft.findings.length) section.append(element('p', 'Omitted lines may put a match inside a string or comment. Check the complete source before relying on it.'))
  section.append(element('h2', draft.outcome === 'defect' ? 'Draft: possible defect' : 'Draft: insufficient evidence'),
    element('p', draft.summary), element('small', `Model calls: ${draft.calls} · Tokens: ${draft.tokens ?? 'unknown'}`))
  for (const finding of draft.findings) {
    const file = snapshot.files.find(item => item.path === finding.path)
    const entry = element('div', '')
    entry.className = 'finding'
    entry.append(element('p', finding.message), element('pre', finding.quote))
    entry.append(file ? button(`Inspect ${finding.path}:${finding.line}`, () => inspect(file, finding)) : 'Source unavailable')
    section.append(entry)
  }
}

let reviews = []
let current = null
let timer

function canInspect(review) {
  const latest = reviews.find(item => item.id === review?.id)?.revision
  return authenticated && !sessionClosed && sessionActor?.manager === true &&
    sessionActor.id !== review?.owner.id && review?.canInspect === true &&
    review.state === 'held' && !!review.draft && latest === review.revision &&
    /^[a-f0-9]{64}$/i.test(review.draftDigest ?? '')
}

function showInspections(review) {
  byId('held-inspection').hidden = !review.draft && !review.inspections?.length
  byId('draft-seal').textContent = review.draftDigest
    ? 'Frozen private download · SHA-256 digest:'
    : 'Unsealed legacy draft: no digest was recorded. This draft cannot receive a digest-bound inspection.'
  byId('draft-digest').textContent = review.draftDigest ?? ''
  const notes = byId('inspections')
  notes.replaceChildren()
  for (const inspection of review.inspections ?? []) {
    const entry = element('div', '')
    entry.className = 'inspection-note'
    const decision = { needs_evidence: 'Needs evidence', correction_required: 'Correction required' }[inspection.decision] ?? inspection.decision
    entry.append(element('p', `${decision} · ${inspection.actorId} · ${inspection.at}`),
      element('code', `Draft digest: ${inspection.digest}`), element('p', inspection.note))
    notes.append(entry)
  }
  if (!notes.childElementCount) notes.append(element('p', 'No private inspections recorded.'))
  const allowed = canInspect(review)
  byId('inspection-entry').hidden = !allowed
  byId('inspection-access').textContent = allowed
    ? 'You may record a private inspection as an authorized non-owner manager. The draft remains held.'
    : 'Only an authorized non-owner manager can inspect the latest held revision with a recorded digest.'
  if (!allowed) {
    byId('inspection').reset()
    byId('inspection-entry').open = false
  }
}

function render(review) {
  const changed = review?.id !== current?.id || review?.revision !== current?.revision
  if (changed || review?.draftDigest !== current?.draftDigest) {
    byId('inspection').reset()
    byId('inspection-entry').open = false
  }
  current = review
  history.replaceChildren(new Option('New review', ''))
  for (const item of reviews) {
    history.add(new Option(`${item.id.slice(0, 8)} · ${states[item.state]} · ${item.requirement.slice(0, 48)}`, item.id))
  }
  history.value = review?.id ?? ''
  const versions = byId('revisions')
  versions.replaceChildren()
  if (!reviews.length) versions.append(element('small', 'No saved reviews yet.'))
  byId('review').hidden = !review
  byId('create').hidden = !!review
  if (!review) return
  const { revision, id, state, draft, issues } = review
  const latest = reviews.find(item => item.id === id)?.revision ?? revision
  for (let n = latest; n > 0; n--) {
    const version = button(`Revision ${n}${n === latest ? ' (latest)' : ''}`, () => openRevision(id, n))
    if (n === revision) version.setAttribute('aria-current', 'true')
    versions.append(version)
  }
  if (changed) {
    byId('issue').reset()
    byId('next').value = review.requirement
    byId('change').open = byId('report').open = false
  }
  byId('title').textContent = states[state]
  byId('identity').textContent = `Revision ${revision}${latest !== revision ? ' (read only)' : ''} · ${id}`
  byId('ownership').textContent = `Owner: ${review.owner.id} · Department: ${review.owner.department} · Level ${review.level} · ${review.small ? 'Small review' : 'Standard review'}`
  byId('approve').hidden = state !== 'pending' || review.canApprove !== true || latest !== revision
  const revisionUrl = `${root}/${encodeURIComponent(id)}/${revision}`
  byId('download-report').href = `${revisionUrl}/report`
  byId('download-status').href = `${revisionUrl}/status`
  byId('private-download').hidden = !draft
  byId('warning').textContent = draft?.warning || (state === 'pending' ? 'Waiting for run approval. Approval permits local checks only; it does not accept or publish a draft.' : state === 'queued' ? 'Waiting for local checks.' : 'Work stopped. No draft available.')
  if (state === 'waiting') byId('warning').textContent = 'No supported Python or C source was found. This review stops after five minutes. Start a new review with a different selection.'
  if (state === 'queued' && review.attempt) byId('warning').textContent = 'Local checks are running.'
  else if (state === 'queued' && review.queueTime) {
    const { since, estimateMs, warnedAt } = review.queueTime
    const target = new Date(since + estimateMs).toLocaleString('en-GB')
    byId('warning').textContent = warnedAt != null ? 'The queue estimate has passed. Your review is still waiting.' :
      `Estimated start by ${target} (estimated backlog plus 15 minutes). This is not a guarantee.`
  }
  byId('goal').textContent = review.requirement
  byId('stop').hidden = latest !== revision || state === 'stopped'
  byId('change').hidden = latest !== revision || review.canUpdate !== true
  byId('report').hidden = latest !== revision
  byId('events').replaceChildren(...review.events.map(text => element('li', text)))
  byId('issues').replaceChildren(...issues.map(item => element('p', `Level ${item.level} · Due ${item.due}\n${item.message}`)))
  showEvidence(review)
  showInspections(review)
}

async function request(url, body, method = 'GET', download = false) {
  const reviewRequest = url === root || url.startsWith(`${root}/`)
  const actor = sessionActor
  if (reviewRequest && (!authenticated || sessionClosed)) throw Error('Session is no longer available.')
  const options = { method, headers: {}, credentials: 'same-origin', cache: 'no-store', mode: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(20000) }
  if (reviewRequest) options.headers['x-shaa-operator'] = actor.id
  if (body) {
    const encoded = JSON.stringify(body)
    if (new TextEncoder().encode(encoded).byteLength > 6 * mib)
      throw Error('Encoded request exceeds 6 MiB. Reduce the selection or submit a smaller ZIP.')
    options.headers['Content-Type'] = 'application/json'
    Object.assign(options, { method: 'POST', body: encoded })
  }
  let response, data
  try {
    response = await fetch(url, options)
    if (response.status === 401 && authenticated) {
      invalidateSession()
      throw Error('Session expired.')
    }
    data = response.status === 204 ? {} : download && response.ok ? await response.blob() : await response.json()
    if (sessionClosed || (reviewRequest && actor !== sessionActor)) throw Error('Session changed.')
  } catch {
    throw Object.assign(Error('Local service did not confirm the request. Refresh history to check the saved state.'), { transient: true })
  }
  if (!response.ok) throw Object.assign(Error(data.error || 'Request failed. Refresh history and try again.'), { transient: response.status >= 500 })
  return data
}

let sequence = 0
let pending

async function run(load, { writing = false, quiet = false, activity = null, failures = 0 } = {}) {
  if (!authenticated) return
  const ticket = ++sequence
  clearTimeout(timer)
  byId('error').textContent = ''
  if (!quiet) byId('status').textContent = writing ? 'Saving…' : 'Loading…'
  if (writing) document.querySelector('.layout').inert = true
  try {
    const { record, list } = await load()
    if (ticket !== sequence) return
    if (list) reviews = list
    else if (record) {
      const known = reviews.find(item => item.id === record.id)
      if (!known || known.revision <= record.revision) {
        const {id,revision,state,requirement}=record
        reviews = [{id,revision,state,requirement:requirement.slice(0,48)}, ...reviews.filter(item => item.id !== id)]
      }
    }
    if (!quiet || record?.state !== current?.state || record?.events.length !== current?.events.length || list) {
      render(record)
      byId('status').textContent = record ? `Revision ${record.revision}: ${states[record.state]}` : ''
    }
    if (['queued','pending','waiting'].includes(record?.state)) {
      timer = setTimeout(() => refreshActivity(record), record.state === 'queued' ? 1000 : 5000)
    }
  } catch (error) {
    if (ticket !== sequence) return
    history.value = current?.id ?? ''
    byId('status').textContent = ''
    byId('error').textContent = error.message
    if (quiet && !writing && activity && error.transient && failures < 5 && authenticated && !sessionClosed) {
      const seconds = Math.min(30, 2 ** (failures + 1))
      byId('error').textContent = `Activity unavailable. Retrying in ${seconds} seconds.`
      timer = setTimeout(() => {
        if (ticket === sequence && authenticated && !sessionClosed && current?.id === activity.id && current.revision === activity.revision)
          return refreshActivity(activity, failures + 1)
      }, seconds * 1000)
    }
  } finally {
    if (writing && !sessionClosed) document.querySelector('.layout').inert = false
    if (ticket === sequence) {
      if (!quiet && byId('error').textContent) byId('error').focus()
      else if (!quiet) byId('workspace').focus()
    }
  }
}

function refreshActivity(record, failures = 0) {
  return run(async () => {
    const url = `${root}/${encodeURIComponent(record.id)}/${record.revision}`
    const cursor = record.events.length
    const page = await request(`${url}/events?after=${cursor}`)
    if (page.latest !== record.revision) {
      const list = await request(root)
      return { list, record: await request(url) }
    }
    if (page.state !== record.state || page.issueCount !== record.issues.length || page.more ||
        page.events.some((entry, i) => entry.sequence !== cursor + i + 1)) {
      return { record: await request(url) }
    }
    if (!page.events.length) return { record }
    const updated = { ...record, events: record.events.concat(page.events.map(entry => entry.text)) }
    if (page.warnedAt != null) updated.queueTime = { ...record.queueTime, warnedAt: page.warnedAt }
    if (page.startedAt != null) updated.attempt = { ...record.attempt, startedAt: page.startedAt }
    return { record: updated }
  }, { quiet: true, activity: record, failures })
}

function openRevision(id, revision, quiet = false) {
  return run(async () => ({ record: await request(`${root}/${encodeURIComponent(id)}/${revision}`) }), { quiet })
}

function refresh(quiet = false) {
  return run(async () => {
    const list = await request(root)
    const selected = list.find(item => item.id === current?.id)
    return { list, record: selected ? await request(`${root}/${selected.id}/${selected.revision}`) : null }
  }, { quiet })
}

function save(action) {
  return run(async () => {
    const actor = sessionActor
    const url = action ? `${root}/${encodeURIComponent(current.id)}` : root
    const body = action ? { action, revision: current.revision } : { requirement: byId('requirement').value, level: Number(byId('review-level').value), small: byId('small').checked, input: await input() }
    if (sessionClosed || actor !== sessionActor) throw Error('Session changed.')
    if (action === 'update') body.requirement = byId('next').value
    if (action === 'issue') {
      body.level = Number(byId('level').value)
      body.message = byId('message').value
    }
    if (action === 'inspect') {
      if (!canInspect(current)) throw Error('This draft is not available for inspection. Refresh history.')
      const decision = byId('inspection-decision').value
      const note = byId('inspection-note').value.trim()
      if (!['needs_evidence', 'correction_required'].includes(decision) || !note || !byId('inspection-confirm').checked)
        throw Error('Choose an inspection decision, add a note, and confirm that you inspected this exact draft.')
      Object.assign(body, { digest: current.draftDigest, decision, note, confirmed: true })
    }
    // Reuse the same key after an unconfirmed write, never auto-resubmit.
    const intent = JSON.stringify([url, body])
    if (pending?.intent !== intent) pending = { intent, key: crypto.randomUUID() }
    const record = await request(url, { ...body, key: pending.key })
    pending = null
    if (!action) {
      byId('create').reset()
      kind.onchange()
    }
    if (action === 'issue') {
      byId('issue').reset()
      byId('report').open = false
    }
    if (action === 'inspect') {
      byId('inspection').reset()
      byId('inspection-entry').open = false
    }
    return { record }
  }, { writing: true })
}

byId('new').onclick = () => run(() => ({ record: null }))
byId('refresh').onclick = () => refresh()
for (const name of ['download-report', 'download-status']) {
  byId(name).onclick = async event => {
    event.preventDefault()
    if (!authenticated || sessionClosed) return
    const link = event.currentTarget
    const path = new URL(link.href).pathname
    try {
      const blob = await request(path, null, 'GET', true)
      if (sessionClosed) return
      const url = URL.createObjectURL(blob)
      const download = element('a', '')
      download.href = url
      download.download = name === 'download-report' ? 'private-review.txt' : 'coordination-status.md'
      download.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (error) {
      if (!sessionClosed) byId('error').textContent = error.message
    }
  }
}
history.onchange = () => {
  const review = reviews.find(item => item.id === history.value)
  if (review) openRevision(review.id, review.revision)
  else byId('new').click()
}
byId('stop').onclick = () => {
  if (window.confirm('Stop this review? Pending work will be canceled. Saved revisions remain in history.')) save('stop')
}
byId('approve').onclick = () => {
  if (current?.state === 'pending' && current.canApprove === true) save('approve')
}
byId('inspection').onsubmit = event => {
  event.preventDefault()
  save('inspect')
}
for (const name of ['create', 'update', 'issue']) {
  byId(name).onsubmit = event => {
    event.preventDefault()
    save(name === 'create' ? null : name)
  }
}
function clearSessionView() {
  sessionClosed = true
  authenticated = false
  sessionActor = null
  ++sequence
  clearTimeout(timer)
  reviews = []
  current = pending = null
  document.querySelector('.layout').hidden = true
  document.querySelector('.layout').replaceChildren()
  byId('actor').textContent = ''
  byId('actor').hidden = byId('logout').hidden = true
}

function startSession(actor) {
  if (sessionClosed) return
  sessionActor = actor
  authenticated = true
  byId('login-panel').hidden = true
  byId('actor').textContent = `${actor.id} · ${actor.department}${actor.manager ? ' · Manager' : ''}`
  byId('actor').hidden = byId('logout').hidden = false
  document.querySelector('.layout').hidden = false
  return refresh()
}

byId('login').onsubmit = async event => {
  event.preventDefault()
  byId('login-submit').disabled = true
  byId('login-error').textContent = ''
  byId('login-status').textContent = 'Logging in…'
  try {
    const attempt = request('/api/session', { code: byId('operator-code').value })
    byId('operator-code').value = ''
    const { actor } = await attempt
    if (!actor) throw Error('Login was not confirmed. Try again.')
    signalSessionChange()
    await startSession(actor)
  } catch (error) {
    byId('login-error').textContent = error.message
    byId('login-error').focus()
  } finally {
    byId('operator-code').value = ''
    byId('login-status').textContent = ''
    byId('login-submit').disabled = false
  }
}

byId('logout').onclick = async () => {
  clearSessionView()
  try {
    // The view is already erased; the cookie still belongs to the server.
    const response = await fetch('/api/session', { method: 'DELETE', credentials: 'same-origin', cache: 'no-store', mode: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(20000) })
    if (!response.ok) throw Error('Logout was not confirmed.')
    signalSessionChange()
  }
  catch { window.alert('Logout was not confirmed. Please try logging out again after the page reloads.') }
  finally { window.location.reload() }
}

async function checkSession() {
  try {
    const { actor } = await request('/api/session')
    if (actor) await startSession(actor)
  } catch (error) {
    byId('login-error').textContent = error.message
  } finally {
    byId('login-status').textContent = ''
    byId('login-submit').disabled = false
  }
}
function recheckSession() {
  if (sessionClosed || sessionChecking) return sessionChecking
  const actor = sessionActor
  sessionChecking = (async () => {
    try {
      const { actor: actual } = await request('/api/session')
      // A login may have completed while this check was in flight.
      if (actor !== sessionActor) return
      if ((actor?.id ?? null) !== (actual?.id ?? null) ||
          actor?.department !== actual?.department || actor?.manager !== actual?.manager) invalidateSession()
    } catch {
      // Do not leave private drafts visible when the actor cannot be verified.
      if (authenticated) invalidateSession()
    } finally { sessionChecking = null }
  })()
  return sessionChecking
}
if (sessionChannel) sessionChannel.onmessage = event => {
  if (event.data === 'session-changed') invalidateSession()
}
window.addEventListener('focus', recheckSession)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') recheckSession()
})
window.addEventListener('pageshow', event => {
  if (event.persisted) invalidateSession()
})
checkSession()
