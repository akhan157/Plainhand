import { app, BrowserWindow } from 'electron'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { fixture } from './fixture.mjs'
import { deliver } from '../src/core/store.mjs'
import { compose, node } from '../src/core/evidence.mjs'
import { printHTML } from '../src/core/page.mjs'
import { launch, print } from '../src/app.mjs'

const dir = mkdtempSync(join(tmpdir(), 'plainhand-smoke-'))
app.setPath('userData', dir)
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
let passed = 0
function pass(message) {
  console.log('ok', ++passed, message)
}
const timeout = setTimeout(() => {
  console.error('Smoke deadline')
  app.exit(1)
}, 60000)
app.whenReady().then(async () => {
  let code = 0
  try {
    const seed = fixture()

    const { win, db } = await launch(dir, { show: false, port: 0 })
    const errors = []
    win.webContents.on('console-message', (d) => {
      if (d.level === 'error') {
        errors.push(d.message)
        console.log(d.message, d.lineNumber)
      }
    })
    const js = (script) => win.webContents.executeJavaScript(script, true)
    async function until(test) {
      for (let i = 0; i < 150; i++) {
        if (await js('!document.body.classList.contains("busy") && (' + test + ')')) return
        await wait(50)
      }
      throw Error(test + ' failed: ' + (await js('document.body.innerText.slice(0,1200)')) + errors.join(','))
    }
    async function click(q) {
      await until(`document.querySelector('${q}')`)
      await js(`document.querySelector('${q}').click()`)
      await until('true')
    }
    await until('document.querySelector("[data-do=job]")')
    const submit = async (selector, data) => {
      await js(
        `(()=>{const form=document.querySelector('${selector}');for(const [k,v] of Object.entries(${JSON.stringify(data)}))form.elements.namedItem(k).value=v;form.requestSubmit()})()`,
      )
      await until('!document.querySelector("dialog").open')
    }
    await click('[data-view="Master résumé"]')
    await submit('[data-form=contact]', seed.contact)
    for (const { kind, quote, role, dates, ownership } of seed.facts) {
      await click('[data-do=fact]')
      await submit('dialog form', { kind, quote, role, dates, ownership })
    }
    await click('[data-view=Applications]')
    await click('[data-do=job]')
    const { company, title, url, description } = seed.jobs[0]
    await submit('dialog form', { company, title, url, description })
    await until('document.querySelector("[data-do=prepare]")')
    assert.equal(db.read().facts.length, 2)
    pass('First-run contact, master facts and application created from UI')
    await click('[data-do=question]')
    await submit('dialog form', { label: 'Why did you choose engineering?' })

    assert.equal(await js('typeof require'), 'undefined')
    pass('Sandboxed renderer loads local job')
    await click('[data-do=prepare]')
    await until('document.querySelector(".sheet")')
    assert.equal(await js('document.querySelector("#pages").textContent'), 'Page 1 of 1')
    pass('Preparation renders live page')
    const edit = (text) =>
      js(
        `(()=>{const row=document.querySelector('.sheet .bullet');row.focus();row.textContent=${JSON.stringify(text)};row.dispatchEvent(new Event('input',{bubbles:true}))})()`,
      )
    await edit('Led 90 teams.')
    assert.match(await js('document.querySelector("#inspect").innerText'), /bullet/)
    assert.match(await js('document.querySelector("#quality").innerText'), /stretched/)
    await click('[data-act=undo]')
    assert.equal(await js('document.querySelector(".sheet .bullet").textContent'), seed.facts[0].quote)
    await click('[data-act=redo]')
    assert.equal(await js('document.querySelector(".sheet .bullet").textContent'), 'Led 90 teams.')
    await click('[data-act=undo]')
    pass('Inline calibration and undo/redo')
    await click('[data-act=add]')
    assert.equal(await js('document.querySelectorAll(".sheet .bullet").length'), 2)
    await click('[data-act=delete]')
    await edit('Built robots for pilots. '.repeat(225))
    assert.match(await js('document.querySelector("#overflow").innerText'), /Overflow/)
    await click('[data-act=fit]')
    assert.equal(await js('document.querySelector("#pages").textContent'), 'Page 1 of 1')
    pass('Structural edit and fit to one page')
    await edit('Built robots for 15 pilots.')
    await click('[data-target=answers]')
    await js(
      `(()=>{const el=document.querySelector('[data-answer]');el.value='I enjoy building robots.';el.dispatchEvent(new Event('input',{bubbles:true}))})()`,
    )
    await click('[data-reviewed]')
    await click('[data-target=cover]')
    pass('Form answers are edited and explicitly reviewed')

    await click('#ack')
    await click('[data-act=approve]')
    await until('document.querySelector("#saved")?.innerText==="Approved"')
    const s = db.read(),
      j = s.jobs[0]
    const files = deliver(s, j)
    assert.equal(j.packet.answers[0].text, 'I enjoy building robots.')
    assert.equal(j.packet.answers[0].reviewed, true)
    assert.ok(files.resume.length > 1000 && files.cover.length > 1000)
    pass('Review and real dual PDF delivery')
    for (const size of ['Letter', 'A4']) {
      const packet = compose(j, s.facts)
      packet.layout.resume.size = size
      for (let i = 0; i < 100; i++) packet.resume.push(node('line', 'UniqueSample' + i + ' Civil engineer'))
      const pdf = await print(printHTML(packet, 'resume', s.contact))
      assert.ok(pdf.pages > 1)
      assert.equal(pdf.bytes.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length, pdf.pages)
      if (process.platform === 'linux') {
        const text = execFileSync('pdftotext', ['-', '-'], { input: pdf.bytes, encoding: 'utf8' })
        assert.equal(text.match(/UniqueSample\d+/g)?.length, 100)
        assert.match(text, /UniqueSample99/)
        assert.match(text, /jordan@example.invalid/)
      }
      pass(size + ' PDF pagination matches meter and preserves text')
    }
    await click('[data-act=back]')
    for (const name of ['Connections', 'Master résumé', 'Insights', 'Discover', 'Applications']) {
      await click('[data-view="' + name + '"]')
      assert.ok(await js('document.querySelector("h1").innerText.length'))
    }
    assert.deepEqual(errors, [])
    pass('Desktop navigation')
    const page = new BrowserWindow({ show: false, webPreferences: { sandbox: true } })
    const evaluate = (code) => page.webContents.executeJavaScript(code)
    await page.loadURL(
      'data:text/html,' +
        encodeURIComponent(
          '<form><label for="n">Full name</label><input id="n"><label for="s">Salary</label><input id="s"><label for="f">Resume</label><input id="f" type="file"><button type="submit">Submit</button></form>',
        ),
    )
    for (const path of ['vendor/plainhand-vendor.js', 'content/fill.js'])
      await evaluate(readFileSync(join(import.meta.dirname, '../../extension', path), 'utf8'))
    const form = await evaluate(`(async()=>{
  let submitted=0;document.addEventListener('submit',e=>{submitted++;e.preventDefault()})
  const {fields}=await __plainhand.read()
  const answers=Object.fromEntries(fields.map(f=>[f.id,f.type==='file'?'__resume__':'Jordan Example']))
  const request={fields,answers,files:{resume:{name:'resume.pdf',base64:'${files.resume.toString('base64')}'}}}
  const result=await __plainhand.fill(request)
  const name=document.getElementById('n'),salary=document.getElementById('s')
  const values={name:name.value,salary:salary.value,files:document.getElementById('f').files.length}
  name.value=''
  document.body.insertAdjacentHTML('afterbegin','<div class="g-recaptcha" style="width:300px;height:70px">Verify you are human</div>')
  const paused=await __plainhand.fill(request)
  return {values,result,submitted,paused,empty:name.value}
 })()`)
    assert.deepEqual(form.values, { name: 'Jordan Example', salary: '', files: 1 })
    assert.equal(form.submitted, 0)
    assert.equal(form.paused.reason, 'security-check')
    assert.equal(form.empty, '')
    pass('Real content script fills, preserves sensitive fields and pauses on CAPTCHA')
    page.destroy()
    win.destroy()
  } catch (error) {
    code = 1
    console.error(error)
  } finally {
    clearTimeout(timeout)
    console.log(passed + ' smoke checks passed')
    rmSync(dir, { recursive: true, force: true })
    app.exit(code)
  }
})
