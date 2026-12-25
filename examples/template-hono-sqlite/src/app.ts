import { Hono } from 'hono'
import type { Database } from 'bun:sqlite'
import { createNote, deleteNote, getNote, listNotes, updateNote } from './db'

const MAX_TITLE = 120
const MAX_BODY = 10_000

function parseNoteInput(value: unknown): { title: string; body: string } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (typeof record.title !== 'string') return null
  if (record.body !== undefined && typeof record.body !== 'string') return null
  const title = record.title.trim()
  const body = typeof record.body === 'string' ? record.body : ''
  if (!title || title.length > MAX_TITLE || body.length > MAX_BODY) return null
  return { title, body }
}

function parseNotePatch(value: unknown): { title: string | null; body: string | null } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const hasTitle = Object.hasOwn(record, 'title')
  const hasBody = Object.hasOwn(record, 'body')
  if (!hasTitle && !hasBody) return null
  let title: string | null = null
  let body: string | null = null
  if (hasTitle) {
    if (typeof record.title !== 'string') return null
    title = record.title.trim()
    if (!title || title.length > MAX_TITLE) return null
  }
  if (hasBody) {
    if (typeof record.body !== 'string' || record.body.length > MAX_BODY) return null
    body = record.body // explicit empty string clears; omitted body stays null/preserved
  }
  return { title, body }
}

function parseId(value: string): number | null {
  if (!/^[1-9]\d*$/.test(value)) return null
  const id = Number(value)
  return Number.isSafeInteger(id) ? id : null
}

const PAGE = `<!doctype html>
<html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Template Hono + SQLite</title>
<style>
body{font-family:system-ui,sans-serif;max-width:760px;margin:40px auto;padding:0 20px;line-height:1.5;color:#172033}
.card{border:1px solid #d8deea;border-radius:16px;padding:20px;margin:16px 0;background:#fff}
input,textarea,button{font:inherit;width:100%;box-sizing:border-box;margin:6px 0 12px;padding:10px;border-radius:10px;border:1px solid #b9c2d4}
button{width:auto;background:#173f8a;color:white;border:0;cursor:pointer;padding-inline:18px}
small{color:#5b657a}.note h3{margin-bottom:4px}.note p{white-space:pre-wrap}
</style></head><body>
<h1>Template Hono + Bun + SQLite</h1>
<p>CRUD kecil nyata. Data tersimpan di file SQLite lokal; restart server tidak menghapus catatan.</p>
<p><small>Template ini belum punya login. Tambahkan autentikasi dan batasi akses sebelum memakai data pribadi/produksi.</small></p>
<section class="card"><h2>Catatan baru</h2>
<label>Judul<input id="title" maxlength="120" required></label>
<label>Isi<textarea id="body" rows="4" maxlength="10000"></textarea></label>
<button id="save">Simpan</button><span id="status" role="status"></span></section>
<section><h2>Catatan tersimpan</h2><div id="notes">Memuat…</div></section>
<script>
const notes=document.querySelector('#notes'),status=document.querySelector('#status');
async function load(){const r=await fetch('/api/notes');const data=await r.json();notes.replaceChildren();
 if(!data.notes.length){notes.textContent='Belum ada catatan.';return}
 for(const note of data.notes){const el=document.createElement('article');el.className='card note';
 const h=document.createElement('h3');h.textContent=note.title;const p=document.createElement('p');p.textContent=note.body;
 const s=document.createElement('small');s.textContent='#'+note.id+' · '+note.updatedAt;el.append(h,p,s);notes.append(el)}}
document.querySelector('#save').addEventListener('click',async()=>{status.textContent='Menyimpan…';
 const r=await fetch('/api/notes',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({title:document.querySelector('#title').value,body:document.querySelector('#body').value})});
 status.textContent=r.ok?'Tersimpan.':'Gagal: judul wajib, maks 120 karakter.';if(r.ok){document.querySelector('#title').value='';document.querySelector('#body').value='';await load()}});
load().catch(()=>notes.textContent='Gagal memuat catatan.');
</script></body></html>`

export function createApp(db: Database) {
  const app = new Hono()
  app.get('/', (c) => c.html(PAGE))
  app.get('/health', (c) => {
    db.query('SELECT 1').get()
    return c.json({ ok: true })
  })
  app.get('/api/notes', (c) => c.json({ notes: listNotes(db) }))
  app.post('/api/notes', async (c) => {
    const input = parseNoteInput(await c.req.json().catch(() => null))
    if (!input) return c.json({ error: 'title wajib (1-120 karakter); body maks 10000 karakter' }, 400)
    return c.json({ note: createNote(db, input) }, 201)
  })
  app.get('/api/notes/:id', (c) => {
    const id = parseId(c.req.param('id'))
    const note = id === null ? null : getNote(db, id)
    return note ? c.json({ note }) : c.json({ error: 'not found' }, 404)
  })
  app.patch('/api/notes/:id', async (c) => {
    const id = parseId(c.req.param('id'))
    const input = parseNotePatch(await c.req.json().catch(() => null))
    if (!input) return c.json({ error: 'PATCH perlu title dan/atau body valid; title 1-120 karakter, body maks 10000 karakter' }, 400)
    const note = id === null ? null : updateNote(db, id, input)
    return note ? c.json({ note }) : c.json({ error: 'not found' }, 404)
  })
  app.delete('/api/notes/:id', (c) => {
    const id = parseId(c.req.param('id'))
    return id !== null && deleteNote(db, id)
      ? c.body(null, 204)
      : c.json({ error: 'not found' }, 404)
  })
  app.notFound((c) => c.json({ error: 'not found' }, 404))
  app.onError((error, c) => {
    console.error(error)
    return c.json({ error: 'internal error' }, 500)
  })
  return app
}
