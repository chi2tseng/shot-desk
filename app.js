'use strict';
/* ShotDesk 分鏡台 — 核心:資料、儲存、雲端同步、共用元件、首頁。畫面在 views.js。 */

// ---------- helpers ----------
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = n => `<span class="ms">${n}</span>`;
const fmtDur = s => s >= 60 ? `${Math.floor(s / 60)} 分 ${Math.round(s % 60)} 秒` : `${Math.round(s * 10) / 10} 秒`;
const fmtDate = t => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const app = $('#app');
let main = null;

// ---------- IndexedDB ----------
const idb = (() => {
  let p;
  const open = () => p ??= new Promise((res, rej) => {
    const r = indexedDB.open('shotdesk', 1);
    r.onupgradeneeded = () => ['projects', 'images', 'meta'].forEach(s => r.result.createObjectStore(s));
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const tx = async (store, mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction(store, mode);
      const rq = fn(t.objectStore(store));
      t.oncomplete = () => res(rq?.result);
      t.onerror = () => rej(t.error);
    });
  };
  return {
    get: (s, k) => tx(s, 'readonly', o => o.get(k)),
    set: (s, k, v) => tx(s, 'readwrite', o => o.put(v, k)),
    del: (s, k) => tx(s, 'readwrite', o => o.delete(k)),
    all: s => tx(s, 'readonly', o => o.getAll()),
  };
})();

// ---------- model ----------
const COL_W = { image: 300, text: 300, select: 100, number: 100 };
const TYPE_ICON = { image: 'image', text: 'title', number: 'tag', select: 'expand_circle_down' };
const TYPE_NAME = { text: '文字', select: '單選', number: '數字', image: '圖片' };
const RATIOS = ['1/1', '16/9', '2/1', '1.85/1', '2.35/1', '2.39/1', '1.66/1', '4/3', '9/16', '1/2', '3/4'];
const MARKS = [['', '無標誌'], ['#e5484d', '紅'], ['#f08c00', '橙'], ['#f2c200', '黃'], ['#30a46c', '綠'], ['#3e7bfa', '藍'], ['#8e4ec6', '紫']];
const DEFAULT_COLS = (all = false) => [
  { key: 'image', label: '畫面', type: 'image', visible: true },
  { key: 'ref', label: '參考', type: 'image', visible: all },
  { key: 'size', label: '景別', type: 'select', visible: true, options: ['大遠景', '遠景', '全景', '中全景', '中景', '中近景', '近景', '特寫', '大特寫'] },
  { key: 'dur', label: '時長(秒)', type: 'number', visible: true },
  { key: 'content', label: '內容', type: 'text', visible: true },
  { key: 'note', label: '備註', type: 'text', visible: true },
  { key: 'scene', label: '場景預期', type: 'select', visible: all, options: ['日內', '日外', '夜內', '夜外'] },
  { key: 'sound', label: '聲音', type: 'text', visible: all },
  { key: 'angle', label: '攝影機角度', type: 'select', visible: all, options: ['平視', '俯視', '仰視', '鳥瞰', '傾斜', '過肩', '主觀'] },
  { key: 'move', label: '運鏡', type: 'select', visible: all, options: ['固定', '推', '拉', '搖', '移', '跟', '升', '降', '手持', '變焦'] },
  { key: 'rig', label: '攝影機裝備', type: 'select', visible: all, options: ['腳架', '手持', '穩定器', '滑軌', '搖臂', '空拍機'] },
  { key: 'lens', label: '鏡頭焦段', type: 'select', visible: all, options: ['14mm', '24mm', '35mm', '50mm', '85mm', '135mm', '200mm'] },
];
const DEFAULT_SCENE_TAGS = () => [
  { key: 'period', label: '時段', options: ['白天', '夜晚', '日出', '清晨', '中午', '下午', '傍晚', '黃昏'] },
  { key: 'inout', label: '內外景', options: ['內景', '外景', '內外景'] },
  { key: 'place', label: '場地', options: [] }, { key: 'cast', label: '演員', options: [] },
  { key: 'costume', label: '服裝', options: [] }, { key: 'makeup', label: '化妝', options: [] }, { key: 'props', label: '道具', options: [] },
];
const newRow = (kind = 'shot') => kind === 'scene'
  ? { id: uid(), kind, title: '', tags: {}, sceneNo: '', collapsed: false, c: {} }
  : { id: uid(), kind, c: {}, no: '', plan: null, done: false };

function normalize(p) {
  p.columns ??= DEFAULT_COLS();
  p.columns.forEach(c => { c.width ??= COL_W[c.type] || 200; c.options ??= []; });
  const s = p.settings = Object.assign({ font: 's', ratio: '16/9', fit: 'contain', align: 'center', customNo: false, noWidth: 90, sceneAuto: true, sceneSuffix: '場' }, p.settings);
  if (s.font === 'm') s.font = 's';
  s.card = Object.assign({ image: 'image', tag1: 'size', tag2: 'dur', main: 'content', sub: 'sound' }, s.card);
  s.planCard = Object.assign({ image: 'image', main: 'content', sub: 'scene' }, s.planCard);
  p.sceneTags ??= DEFAULT_SCENE_TAGS();
  p.rows ??= [];
  p.rows.forEach(r => { r.c ??= {}; if (r.kind === 'scene') r.tags ??= {}; });
  p.plans ??= [];
  const c = p.call = Object.assign({ title: '', date: '', first: '', place: '', weather: '', note: '', meet: '', meetPlace: '', meal: '', traffic: '', notice: '', planIds: [], schedule: [], appendPlans: true,
    crew: [{ role: '導演', name: '' }, { role: '製片', name: '' }, { role: '攝影', name: '' }, { role: '聯絡人', name: '' }] }, p.call);
  if (c.time && !c.first) c.first = c.time;
  p.mark ??= '';
  p.deleted ??= 0;
  return p;
}
const templates = () => JSON.parse(localStorage.getItem('shotdesk.templates') || '[]');
const allTemplates = () => [
  { id: 'simple', name: '簡潔', columns: DEFAULT_COLS() },
  { id: 'full', name: '完整', columns: DEFAULT_COLS(true) },
  ...templates(),
];
function newProject(name, tplId = 'simple', mark = '') {
  const t = structuredClone(allTemplates().find(x => x.id === tplId) || allTemplates()[0]);
  return normalize({ id: uid(), name, mark, createdAt: Date.now(), updatedAt: Date.now(), deleted: 0, columns: t.columns, settings: t.settings, sceneTags: t.sceneTags, rows: [newRow()], plans: [] });
}

let projects = [];
const shotsOf = p => p.rows.filter(r => r.kind !== 'scene');
const totalDur = rows => rows.reduce((a, r) => a + (Number(r.c.dur) || 0), 0);
const colOf = (p, key) => p.columns.find(c => c.key === key);
function numbering(p) {
  const m = new Map(); let n = 0;
  for (const r of p.rows) if (r.kind !== 'scene') { n++; m.set(r.id, p.settings.customNo && r.no ? r.no : String(n)); }
  return m;
}
function sceneNos(p) {
  const m = new Map(); let n = 0;
  for (const r of p.rows) if (r.kind === 'scene') { n++; m.set(r.id, p.settings.sceneAuto || !r.sceneNo ? String(n) : r.sceneNo); }
  return m;
}
const isEmptyShot = r => r.kind !== 'scene' && !Object.values(r.c).some(v => v !== '' && v != null);

// ---------- 儲存 + 復原/重做 ----------
const hist = { id: null, undo: [], redo: [], snap: '' };
const snapOf = p => JSON.stringify({ ...p, updatedAt: 0 });
function histFor(p) { if (hist.id !== p.id) Object.assign(hist, { id: p.id, undo: [], redo: [], snap: snapOf(p) }); }
function replaceProject(p, o) { Object.keys(p).forEach(k => delete p[k]); Object.assign(p, o); }
const meta = async id => (await idb.get('meta', id)) || {};
async function persist(p, track = true) {
  if (track && hist.id === p.id) {
    const now = snapOf(p);
    if (now !== hist.snap) { hist.undo.push(hist.snap); if (hist.undo.length > 80) hist.undo.shift(); hist.redo = []; hist.snap = now; }
  }
  p.updatedAt = Date.now();
  await idb.set('projects', p.id, p);
  const m = await meta(p.id); m.dirty = true; await idb.set('meta', p.id, m);
  scheduleSync();
}
let saveTimer, pending = null;
const queueSave = p => { pending = p; clearTimeout(saveTimer); saveTimer = setTimeout(() => { pending = null; persist(p); }, 400); };
const save = p => { pending = null; clearTimeout(saveTimer); return persist(p); };
async function stepHistory(p, from, to) {
  if (pending) await save(pending);
  if (hist.id !== p.id || !from.length) return;
  to.push(hist.snap);
  hist.snap = from.pop();
  replaceProject(p, JSON.parse(hist.snap));
  await persist(p, false);
  render();
}
const undo = p => stepHistory(p, hist.undo, hist.redo);
const redo = p => stepHistory(p, hist.redo, hist.undo);

// ---------- images ----------
const urlCache = new Map();
async function compress(file) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const cv = document.createElement('canvas');
  cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
  cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
  return new Promise(res => cv.toBlob(res, 'image/jpeg', 0.85));
}
async function storeImage(file) {
  const id = uid();
  await idb.set('images', id, await compress(file));
  return id;
}
async function imgURL(id) {
  if (urlCache.has(id)) return urlCache.get(id);
  let blob = await idb.get('images', id);
  if (!blob && cloud.cfg) {
    const r = await gh(`contents/images/${id}.jpg`, { raw: true });
    blob = await r.blob();
    await idb.set('images', id, blob);
    await idb.set('meta', 'img:' + id, true);
  }
  if (!blob) throw new Error('no image');
  const u = URL.createObjectURL(blob);
  urlCache.set(id, u);
  return u;
}
function hydrate(root = document) {
  $$('img[data-img]', root).forEach(img => imgURL(img.dataset.img).then(u => { img.src = u; }).catch(() => { img.alt = '圖片未同步'; }));
}
function pickFiles(multiple, cb, accept = 'image/*') {
  const i = document.createElement('input');
  i.type = 'file'; i.accept = accept; i.multiple = multiple;
  i.onchange = () => cb([...i.files]);
  i.click();
}

// ---------- cloud (GitHub repo) ----------
const cloud = { cfg: JSON.parse(localStorage.getItem('shotdesk.cloud') || 'null'), state: 'off', error: '', running: false, again: false };
cloud.state = cloud.cfg ? 'idle' : 'off';
const CLOUD_ICON = { off: 'cloud_off', idle: 'cloud_done', busy: 'sync', error: 'cloud_alert' };
const CLOUD_TIP = { off: '尚未連接雲端', idle: '已同步', busy: '同步中', error: '同步失敗' };
function setCloud(state, error = '') {
  cloud.state = state; cloud.error = error;
  const b = $('#cloudbtn');
  if (b) { b.className = 'btn icon ghost ' + state; b.title = CLOUD_TIP[state] + (error ? ':' + error : ''); b.innerHTML = icon(CLOUD_ICON[state]); }
}
async function gh(path, { method = 'GET', body, raw = false, ok = [], cfg = cloud.cfg } = {}) {
  const r = await fetch(`https://api.github.com/repos/${cfg.owner}/${cfg.repo}${path ? '/' + path : ''}`, {
    method, cache: 'no-store',
    headers: { Authorization: `Bearer ${cfg.token}`, Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    body: body && JSON.stringify(body),
  });
  if (!r.ok && !ok.includes(r.status)) {
    const why = { 401: 'token 無效或過期', 403: 'token 權限不足', 404: '找不到 repo 或檔案' }[r.status] || '';
    throw new Error(`GitHub ${r.status} ${why}`);
  }
  return r;
}
const b64 = blob => new Promise(res => { const f = new FileReader(); f.onload = () => res(f.result.split(',')[1]); f.readAsDataURL(blob); });
const imageIds = p => p.rows.flatMap(r => p.columns.filter(c => c.type === 'image').map(c => r.c[c.key]).filter(Boolean));
const tombs = () => JSON.parse(localStorage.getItem('shotdesk.tombs') || '[]');
const setTombs = t => localStorage.setItem('shotdesk.tombs', JSON.stringify(t));

let syncTimer;
function scheduleSync(ms = 4000) { if (!cloud.cfg) return; clearTimeout(syncTimer); syncTimer = setTimeout(sync, ms); }
async function sync() {
  if (!cloud.cfg) return;
  if (cloud.running) { cloud.again = true; return; }
  cloud.running = true; setCloud('busy');
  let changed = false;
  try {
    const lr = await gh('contents/projects', { ok: [404] });
    const list = lr.status === 404 ? [] : await lr.json();
    const remote = new Map(list.filter(f => f.name.endsWith('.json')).map(f => [f.name.slice(0, -5), f.sha]));

    for (const id of tombs()) {
      if (remote.has(id)) { await gh(`contents/projects/${id}.json`, { method: 'DELETE', body: { message: `delete ${id}`, sha: remote.get(id) }, ok: [404, 409] }); remote.delete(id); }
      setTombs(tombs().filter(x => x !== id));
    }
    for (const [id, sha] of remote) {
      const local = projects.find(p => p.id === id);
      const m = await meta(id);
      if (local && m.sha === sha) continue;
      const rp = normalize(await (await gh(`contents/projects/${id}.json`, { raw: true })).json());
      if (local && m.dirty && local.updatedAt !== rp.updatedAt) {
        const localWins = local.updatedAt >= rp.updatedAt;
        const lose = structuredClone(localWins ? rp : local);
        lose.id = uid(); lose.name += '(衝突副本)';
        projects.push(lose);
        await idb.set('projects', lose.id, lose); await idb.set('meta', lose.id, { dirty: true });
        if (!localWins) { replaceProject(local, rp); await idb.set('projects', id, local); }
        await idb.set('meta', id, { sha, dirty: localWins });
      } else {
        if (local) replaceProject(local, rp); else projects.push(rp);
        await idb.set('projects', id, rp); await idb.set('meta', id, { sha, dirty: false });
      }
      if (hist.id === id) hist.id = null;
      changed = true;
    }
    for (const p of [...projects]) {
      const m = await meta(p.id);
      if (m.sha && !remote.has(p.id) && !m.dirty) {
        projects.splice(projects.indexOf(p), 1);
        await idb.del('projects', p.id); await idb.del('meta', p.id);
        changed = true;
      }
    }
    for (const p of projects) {
      const m = await meta(p.id);
      if (!m.dirty && m.sha) continue;
      for (const iid of imageIds(p)) {
        if (await idb.get('meta', 'img:' + iid)) continue;
        const blob = await idb.get('images', iid);
        if (!blob) continue;
        await gh(`contents/images/${iid}.jpg`, { method: 'PUT', body: { message: `image ${iid}`, content: await b64(blob) }, ok: [422] });
        await idb.set('meta', 'img:' + iid, true);
      }
      const stamp = p.updatedAt;
      const res = await gh(`contents/projects/${p.id}.json`, { method: 'PUT', body: { message: `save ${p.name}`, content: await b64(new Blob([JSON.stringify(p)])), sha: remote.get(p.id) } });
      const sha = (await res.json()).content.sha;
      await idb.set('meta', p.id, { sha, dirty: p.updatedAt !== stamp });
    }
    localStorage.setItem('shotdesk.lastSync', Date.now());
    setCloud('idle');
  } catch (e) {
    console.error(e);
    setCloud('error', e.message);
  }
  cloud.running = false;
  if (changed && !document.activeElement?.matches('input,textarea') && !$('dialog')) render();
  if (cloud.again) { cloud.again = false; scheduleSync(1000); }
}

function cloudDialog() {
  const c = cloud.cfg || { owner: '', repo: 'shotdesk-data', token: '' };
  const last = Number(localStorage.getItem('shotdesk.lastSync'));
  const d = dialog(`<form method="dialog">
    <h3>雲端儲存</h3>
    <label>GitHub 帳號</label><input class="field" name="owner" value="${esc(c.owner)}" autocomplete="off">
    <label>資料 repo(私人)</label><input class="field" name="repo" value="${esc(c.repo)}" autocomplete="off">
    <label>Access token</label><input class="field" name="token" type="password" value="${esc(c.token)}" autocomplete="off">
    <div class="hint">token 只存在這個瀏覽器。${last ? '上次同步 ' + fmtDate(last) : ''}</div>
    <div class="err">${esc(cloud.error)}</div>
    <menu>
      ${cloud.cfg ? `<button class="btn danger" type="button" onclick="this.closest('dialog').close('off')">中斷連線</button>` : ''}
      <span class="grow"></span>${CANCEL}
      <button class="btn primary" value="ok">儲存並同步</button>
    </menu></form>`);
  d.addEventListener('close', async () => {
    if (d.returnValue === 'off') { localStorage.removeItem('shotdesk.cloud'); cloud.cfg = null; setCloud('off'); return; }
    if (d.returnValue !== 'ok') return;
    const f = new FormData($('form', d));
    const cfg = { owner: f.get('owner').trim(), repo: f.get('repo').trim(), token: f.get('token').trim() };
    if (!cfg.owner || !cfg.repo || !cfg.token) return;
    setCloud('busy');
    try { await gh('', { cfg }); } catch (e) { setCloud('error', e.message); cloudDialog(); return; }
    localStorage.setItem('shotdesk.cloud', JSON.stringify(cfg));
    cloud.cfg = cfg;
    sync();
  });
}

// ---------- ui primitives ----------
const CANCEL = `<button class="btn" type="button" onclick="this.closest('dialog').close('')">取消</button>`;
function dialog(html, cls = '') {
  closePop();
  const d = document.createElement('dialog');
  d.className = cls;
  d.innerHTML = html;
  document.body.append(d);
  d.addEventListener('close', () => d.remove());
  d.showModal();
  return d;
}
const ask = (title, value = '', placeholder = '') => new Promise(res => {
  const d = dialog(`<form method="dialog"><h3>${esc(title)}</h3><input class="field" name="v" value="${esc(value)}" placeholder="${esc(placeholder)}"><menu>${CANCEL}<button class="btn primary" value="ok">確定</button></menu></form>`);
  $('input', d).select();
  d.addEventListener('close', () => res(d.returnValue === 'ok' ? $('input', d).value.trim() : null));
});
const confirmBox = (title, msg = '', okLabel = '確定', danger = false) => new Promise(res => {
  const d = dialog(`<form method="dialog"><h3>${esc(title)}</h3><div class="hint" style="margin:0">${esc(msg)}</div><menu><button class="btn ${danger ? 'dangerfill' : 'primary'}" value="ok">${esc(okLabel)}</button>${CANCEL}</menu></form>`);
  d.addEventListener('close', () => res(d.returnValue === 'ok'));
});
/* 表單對話框:fields = [{k,label,type,options,required,half,placeholder}],回傳物件或 null */
const formDialog = (title, fields, values = {}, okLabel = '確定') => new Promise(res => {
  const f = x => {
    const v = esc(values[x.k] ?? '');
    const ctl = x.type === 'select'
      ? `<select class="field" name="${x.k}">${x.options.map(o => { const [ov, ol] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(ov)}" ${String(values[x.k] ?? '') === String(ov) ? 'selected' : ''}>${esc(ol)}</option>`; }).join('')}</select>`
      : x.type === 'textarea' ? `<textarea class="field" name="${x.k}" placeholder="${esc(x.placeholder || '')}">${v}</textarea>`
      : `<input class="field" name="${x.k}" type="${x.type || 'text'}" value="${v}" placeholder="${esc(x.placeholder || '')}" ${x.required ? 'required' : ''} ${x.list ? `list="fd-${x.k}"` : ''}>${x.list ? `<datalist id="fd-${x.k}">${x.list.map(o => `<option value="${esc(o)}">`).join('')}</datalist>` : ''}`;
    return `<div class="${x.half ? 'half' : 'full'}"><label>${x.required ? '<b class="req">*</b>' : ''}${esc(x.label)}</label>${ctl}</div>`;
  };
  const d = dialog(`<form method="dialog"><h3>${esc(title)}</h3><div class="fgrid">${fields.map(f).join('')}</div><menu><button class="btn primary" value="ok">${esc(okLabel)}</button>${CANCEL}</menu></form>`);
  d.addEventListener('close', () => res(d.returnValue === 'ok' ? Object.fromEntries(new FormData($('form', d))) : null));
});
const popOut = e => { if (!e.target.closest('.pop')) closePop(); };
function closePop() { $$('.pop').forEach(x => x.remove()); document.removeEventListener('pointerdown', popOut, true); }
/* place: 'below'(預設) | 'above' | 'left' */
function popover(anchor, html, place = 'below', cls = '') {
  closePop();
  const d = document.createElement('div');
  d.className = 'pop ' + cls; d.innerHTML = html;
  document.body.append(d);
  const r = anchor.getBoundingClientRect();
  let top = r.bottom + 6, left = r.left;
  if (place === 'above') top = r.top - d.offsetHeight - 6;
  if (place === 'left') { top = r.top; left = r.left - d.offsetWidth - 6; }
  d.style.top = Math.max(8, Math.min(top, innerHeight - d.offsetHeight - 8)) + scrollY + 'px';
  d.style.left = Math.max(8, Math.min(left, innerWidth - d.offsetWidth - 12)) + scrollX + 'px';
  setTimeout(() => document.addEventListener('pointerdown', popOut, true));
  return d;
}
/* 簡單選單:items = [[icon,label,fn] | null(分隔線)] */
function menu(anchor, items, place) {
  const d = popover(anchor, items.map((it, i) => it ? `<button class="item ${it[3] || ''}" data-i="${i}">${it[0] ? icon(it[0]) : ''}${esc(it[1])}</button>` : '<hr>').join(''), place);
  d.onclick = e => { const b = e.target.closest('.item'); if (!b || b.classList.contains('disabled')) return; closePop(); items[b.dataset.i][2](); };
  return d;
}
const cloudBtn = () => `<button id="cloudbtn" class="btn icon ghost ${cloud.state}" title="${CLOUD_TIP[cloud.state]}${cloud.error ? ':' + esc(cloud.error) : ''}">${icon(CLOUD_ICON[cloud.state])}</button>`;
function toast(msg) {
  $('.toast')?.remove();
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg;
  document.body.append(t); setTimeout(() => t.remove(), 2600);
}

// ---------- router ----------
function currentProject() { const [, a, id] = location.hash.slice(1).split('/'); return a === 'p' ? projects.find(x => x.id === id && !x.deleted) : null; }
function render() {
  closePop();
  const [, a, id, tab = 'board'] = location.hash.slice(1).split('/');
  if (a === 'p') {
    const p = projects.find(x => x.id === id && !x.deleted);
    if (!p) { location.hash = '#/'; return; }
    return viewProject(p, tab);
  }
  viewHome(a === 'trash');
}
window.addEventListener('hashchange', render);
document.addEventListener('click', e => { if (e.target.closest('#cloudbtn')) cloudDialog(); });

// ---------- home ----------
let homeQuery = '';
const SORTS = { updated: ['最近更新', (a, b) => b.updatedAt - a.updatedAt], created: ['建立時間', (a, b) => b.createdAt - a.createdAt], name: ['名稱', (a, b) => a.name.localeCompare(b.name, 'zh-Hant')] };
function viewHome(trash) {
  const sortKey = localStorage.getItem('shotdesk.sort') || 'updated';
  const list = projects.filter(p => !!p.deleted === trash && p.name.toLowerCase().includes(homeQuery.toLowerCase())).sort(SORTS[sortKey][1]);
  app.innerHTML = `<header class="top">
      <a class="brand" href="#/"><i></i>ShotDesk 分鏡台</a><span class="grow"></span>
      <input class="field" id="q" placeholder="搜尋專案名稱" value="${esc(homeQuery)}">
      <a class="btn ${trash ? 'primary' : ''}" href="${trash ? '#/' : '#/trash'}">${icon(trash ? 'arrow_back' : 'delete')}${trash ? '返回' : '回收桶'}</a>
      <button class="btn" data-act="import">${icon('upload')}匯入</button>
      ${cloudBtn()}
    </header>
    <main><div class="toolbar"><h2>${trash ? '回收桶' : '我的專案'}</h2><span class="grow"></span>
      <label class="mute">排序</label><select class="field" id="sort">${Object.entries(SORTS).map(([k, v]) => `<option value="${k}" ${k === sortKey ? 'selected' : ''}>${v[0]}</option>`).join('')}</select></div>
    <div class="grid">
      ${trash ? '' : `<div class="pcardh new" data-act="new"><div>${icon('add')} 建立新專案</div></div>`}
      ${list.map(p => {
        const first = shotsOf(p).find(r => r.c.image);
        return `<div class="pcardh" data-id="${p.id}">
          <div class="thumb">${first ? `<img data-img="${first.c.image}">` : icon('movie')}</div>
          <div class="meta"><b>${p.mark ? `<i class="mark" style="background:${esc(p.mark)}"></i>` : ''}${esc(p.name)}</b><small>${shotsOf(p).length} 個鏡頭 · ${fmtDate(p.updatedAt)}</small></div>
          <div class="acts">${trash
            ? `<button class="btn icon" data-act="restore" title="還原">${icon('restore_from_trash')}</button><button class="btn icon danger" data-act="purge" title="永久刪除">${icon('delete_forever')}</button>`
            : `<button class="btn icon" data-act="edit" title="編輯">${icon('edit')}</button><button class="btn icon" data-act="dup" title="建立副本">${icon('content_copy')}</button><button class="btn icon" data-act="trash" title="刪除">${icon('delete')}</button>`}</div>
        </div>`;
      }).join('')}
    </div>${trash && !list.length ? '<div class="empty">回收桶是空的</div>' : ''}</main>`;
  main = $('main');
  hydrate(main);
  $('#q').oninput = e => { homeQuery = e.target.value; viewHome(trash); const q = $('#q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); };
  $('#sort').onchange = e => { localStorage.setItem('shotdesk.sort', e.target.value); viewHome(trash); };
  const projectForm = (title, v, withTpl) => formDialog(title, [
    { k: 'name', label: '專案名稱', required: true, placeholder: '必填,輸入專案名稱' },
    { k: 'mark', label: '專案標誌', type: 'select', options: MARKS, half: true },
    ...(withTpl ? [{ k: 'tpl', label: '範本', type: 'select', options: allTemplates().map(t => [t.id, t.name]), half: true }] : []),
  ], v, withTpl ? '建立' : '確定');
  app.onclick = async e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    const p = projects.find(x => x.id === e.target.closest('.pcardh[data-id]')?.dataset.id);
    if (act === 'new') {
      const v = await projectForm('建立專案', { tpl: 'simple' }, true); if (!v || !v.name.trim()) return;
      const np = newProject(v.name.trim(), v.tpl, v.mark); projects.push(np); await save(np);
      location.hash = `#/p/${np.id}/board`;
    } else if (act === 'import') {
      pickFiles(false, async files => {
        try {
          const data = JSON.parse(await files[0].text());
          const np = normalize({ ...data.project, id: uid(), deleted: 0 });
          for (const [id, url] of Object.entries(data.images || {})) await idb.set('images', id, await (await fetch(url)).blob());
          projects.push(np); await save(np); viewHome(false);
        } catch { confirmBox('無法匯入', '檔案格式不對'); }
      }, '.json');
    } else if (!p) { return; }
    else if (act === 'edit') { const v = await projectForm('編輯專案', p, false); if (v && v.name.trim()) { p.name = v.name.trim(); p.mark = v.mark; await save(p); viewHome(trash); } }
    else if (act === 'dup') { const c = structuredClone(p); c.id = uid(); c.name += ' 副本'; c.createdAt = Date.now(); projects.push(c); await save(c); viewHome(trash); }
    else if (act === 'trash') { p.deleted = Date.now(); await save(p); viewHome(trash); }
    else if (act === 'restore') { p.deleted = 0; await save(p); viewHome(trash); }
    else if (act === 'purge') {
      if (!await confirmBox('永久刪除', `確定要永久刪除「${p.name}」嗎?無法復原`, '徹底刪除', true)) return;
      projects.splice(projects.indexOf(p), 1);
      await idb.del('projects', p.id); await idb.del('meta', p.id);
      setTombs([...tombs(), p.id]); scheduleSync(500); viewHome(trash);
    } else if (!trash) location.hash = `#/p/${p.id}/board`;
  };
}

// ---------- project shell ----------
const TABS = [['board', '分鏡製作'], ['cards', '故事板'], ['plan', '拍攝計畫'], ['call', '拍攝通告']];
function saveTemplate(p) {
  ask('範本名稱', p.name + ' 範本').then(name => {
    if (!name) return;
    localStorage.setItem('shotdesk.templates', JSON.stringify([...templates(), { id: 't' + uid(), name, columns: structuredClone(p.columns), settings: structuredClone(p.settings), sceneTags: structuredClone(p.sceneTags) }]));
    toast('已儲存範本,建立新專案時可選用');
  });
}
function viewProject(p, tab) {
  histFor(p);
  app.onclick = null;
  document.onpaste = null;
  app.innerHTML = `<header class="top noprint">
      <a class="btn icon ghost" href="#/" title="返回">${icon('arrow_back')}</a>
      <input class="name" value="${esc(p.name)}">
      <nav class="tabs">${TABS.map(([k, l]) => `<a href="#/p/${p.id}/${k}" class="${k === tab ? 'on' : ''}">${l}</a>`).join('')}</nav>
      <span class="hright">${cloudBtn()}<button class="btn icon ghost" id="morebtn" title="更多">${icon('more_horiz')}</button>
      <a class="btn" href="#/p/${p.id}/export">${icon('ios_share')}匯出</a></span>
    </header><main></main>`;
  main = $('main');
  $('header .name').onchange = e => { p.name = e.target.value.trim() || p.name; save(p); };
  $('#morebtn').onclick = e => menu(e.currentTarget, [
    ['undo', '復原  Ctrl+Z', () => undo(p), hist.undo.length || pending ? '' : 'disabled'],
    ['redo', '重做  Ctrl+Shift+Z', () => redo(p), hist.redo.length ? '' : 'disabled'],
    null,
    ['dashboard_customize', '儲存範本', () => saveTemplate(p)],
  ]);
  ({ board: viewBoard, cards: viewCards, plan: viewPlan, call: viewCall, export: viewExport }[tab] || viewBoard)(p);
}
document.addEventListener('keydown', e => {
  const p = currentProject(); if (!p) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.target.matches?.('input,textarea') && !$('dialog')) {
    e.preventDefault(); e.shiftKey ? redo(p) : undo(p);
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y' && !e.target.matches?.('input,textarea')) { e.preventDefault(); redo(p); }
});
