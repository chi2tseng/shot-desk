'use strict';
/* ShotDesk 分鏡台 — 單檔前端。本機存 IndexedDB,雲端同步到 GitHub 私人 repo。 */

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
const DEFAULT_COLS = () => [
  { key: 'image', label: '畫面', type: 'image', visible: true },
  { key: 'ref', label: '參考', type: 'image', visible: false },
  { key: 'size', label: '景別', type: 'select', visible: true, options: ['大遠景', '遠景', '全景', '中景', '中近景', '近景', '特寫', '大特寫'] },
  { key: 'dur', label: '時長(秒)', type: 'number', visible: true },
  { key: 'content', label: '內容', type: 'text', visible: true },
  { key: 'note', label: '備註', type: 'text', visible: true },
  { key: 'scene', label: '場景', type: 'select', visible: false, options: ['日內', '日外', '夜內', '夜外'] },
  { key: 'sound', label: '聲音', type: 'text', visible: false },
  { key: 'angle', label: '攝影機角度', type: 'select', visible: false, options: ['平視', '俯視', '仰視', '鳥瞰', '傾斜', '過肩', '主觀'] },
  { key: 'move', label: '運鏡', type: 'select', visible: false, options: ['固定', '推', '拉', '搖', '移', '跟', '升', '降', '手持', '變焦'] },
  { key: 'rig', label: '攝影機裝備', type: 'select', visible: false, options: ['腳架', '手持', '穩定器', '滑軌', '搖臂', '空拍機'] },
  { key: 'lens', label: '鏡頭焦段', type: 'select', visible: false, options: ['14mm', '24mm', '35mm', '50mm', '85mm', '135mm', '200mm'] },
];
const newRow = (kind = 'shot') => ({ id: uid(), kind, title: kind === 'scene' ? '新的一場' : '', c: {}, plan: null, done: false });
const newProject = name => ({
  id: uid(), name, createdAt: Date.now(), updatedAt: Date.now(), deleted: 0,
  columns: DEFAULT_COLS(),
  settings: { font: 'm', ratio: '16/9', fit: 'contain', align: 'left', perScene: false, cardsPerRow: 4 },
  rows: [newRow()], plans: [],
  call: { title: '', date: '', time: '', place: '', weather: '', note: '', planId: '', crew: [{ role: '導演', name: '', phone: '' }, { role: '攝影', name: '', phone: '' }] },
});

let projects = [];
const shotsOf = p => p.rows.filter(r => r.kind !== 'scene');
const totalDur = rows => rows.reduce((a, r) => a + (Number(r.c.dur) || 0), 0);
function numbering(p) {
  const m = new Map(); let n = 0, s = 0, k = 0;
  for (const r of p.rows) {
    if (r.kind === 'scene') { s++; k = 0; continue; }
    n++; k++;
    m.set(r.id, p.settings.perScene && s ? `${s}-${k}` : String(n));
  }
  return m;
}
const isEmptyShot = r => r.kind !== 'scene' && !Object.values(r.c).some(v => v !== '' && v != null);

const meta = async id => (await idb.get('meta', id)) || {};
async function persist(p, touch = true) {
  if (touch) p.updatedAt = Date.now();
  await idb.set('projects', p.id, p);
  const m = await meta(p.id); m.dirty = true; await idb.set('meta', p.id, m);
  scheduleSync();
}
let saveTimer;
let pending = null;
const queueSave = p => { pending = p; clearTimeout(saveTimer); saveTimer = setTimeout(() => { pending = null; persist(p); }, 400); };
const save = p => { pending = null; clearTimeout(saveTimer); return persist(p); };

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
function pickFiles(multiple, cb) {
  const i = document.createElement('input');
  i.type = 'file'; i.accept = 'image/*'; i.multiple = multiple;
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

    // 永久刪除
    for (const id of tombs()) {
      if (remote.has(id)) { await gh(`contents/projects/${id}.json`, { method: 'DELETE', body: { message: `delete ${id}`, sha: remote.get(id) }, ok: [404, 409] }); remote.delete(id); }
      setTombs(tombs().filter(x => x !== id));
    }
    // 拉取
    for (const [id, sha] of remote) {
      const local = projects.find(p => p.id === id);
      const m = await meta(id);
      if (local && m.sha === sha) continue;
      const rp = await (await gh(`contents/projects/${id}.json`, { raw: true })).json();
      if (local && m.dirty && local.updatedAt !== rp.updatedAt) {
        const localWins = local.updatedAt >= rp.updatedAt;
        const lose = structuredClone(localWins ? rp : local);
        lose.id = uid(); lose.name += '(衝突副本)';
        projects.push(lose);
        await idb.set('projects', lose.id, lose); await idb.set('meta', lose.id, { dirty: true });
        if (!localWins) { Object.keys(local).forEach(k => delete local[k]); Object.assign(local, rp); await idb.set('projects', id, local); }
        await idb.set('meta', id, { sha, dirty: localWins });
      } else {
        if (local) { Object.keys(local).forEach(k => delete local[k]); Object.assign(local, rp); } else projects.push(rp);
        await idb.set('projects', id, rp); await idb.set('meta', id, { sha, dirty: false });
      }
      changed = true;
    }
    // 遠端已刪除
    for (const p of [...projects]) {
      const m = await meta(p.id);
      if (m.sha && !remote.has(p.id) && !m.dirty) {
        projects.splice(projects.indexOf(p), 1);
        await idb.del('projects', p.id); await idb.del('meta', p.id);
        changed = true;
      }
    }
    // 推送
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
  if (changed && !document.activeElement?.matches('input,textarea')) render();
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
      <span class="grow"></span>
      <button class="btn" type="button" onclick="this.closest('dialog').close('')">取消</button>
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
function dialog(html) {
  const d = document.createElement('dialog');
  d.innerHTML = html;
  document.body.append(d);
  d.addEventListener('close', () => d.remove());
  d.showModal();
  return d;
}
const ask = (title, value = '') => new Promise(res => {
  const d = dialog(`<form method="dialog"><h3>${esc(title)}</h3><input class="field" name="v" value="${esc(value)}"><menu><button class="btn" type="button" onclick="this.closest('dialog').close('')">取消</button><button class="btn primary" value="ok">確定</button></menu></form>`);
  $('input', d).select();
  d.addEventListener('close', () => res(d.returnValue === 'ok' ? $('input', d).value.trim() : null));
});
const confirmBox = (msg, okLabel = '確定') => new Promise(res => {
  const d = dialog(`<form method="dialog"><h3>${esc(msg)}</h3><menu><button class="btn" type="button" onclick="this.closest('dialog').close('')">取消</button><button class="btn primary" value="ok">${esc(okLabel)}</button></menu></form>`);
  d.addEventListener('close', () => res(d.returnValue === 'ok'));
});
const popOut = e => { if (!e.target.closest('.pop')) closePop(); };
function closePop() { $('.pop')?.remove(); document.removeEventListener('pointerdown', popOut); }
function popover(anchor, html) {
  closePop();
  const d = document.createElement('div');
  d.className = 'pop'; d.innerHTML = html;
  document.body.append(d);
  const r = anchor.getBoundingClientRect();
  d.style.top = r.bottom + 6 + scrollY + 'px';
  d.style.left = Math.max(8, Math.min(r.left + scrollX, innerWidth - d.offsetWidth - 12)) + 'px';
  setTimeout(() => document.addEventListener('pointerdown', popOut));
  return d;
}
const cloudBtn = () => `<button id="cloudbtn" class="btn icon ghost ${cloud.state}" title="${CLOUD_TIP[cloud.state]}${cloud.error ? ':' + esc(cloud.error) : ''}">${icon(CLOUD_ICON[cloud.state])}</button>`;

// ---------- router ----------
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
function viewHome(trash) {
  const list = projects.filter(p => !!p.deleted === trash && p.name.toLowerCase().includes(homeQuery.toLowerCase())).sort((a, b) => b.updatedAt - a.updatedAt);
  app.innerHTML = `<header class="top">
      <a class="brand" href="#/"><i></i>ShotDesk 分鏡台</a><span class="grow"></span>
      <input class="field" id="q" placeholder="搜尋專案" value="${esc(homeQuery)}">
      <a class="btn ${trash ? 'primary' : ''}" href="${trash ? '#/' : '#/trash'}">${icon(trash ? 'arrow_back' : 'delete')}${trash ? '返回' : '回收桶'}</a>
      <button class="btn" data-act="import">${icon('upload')}匯入</button>
      ${cloudBtn()}
    </header>
    <main><div class="toolbar"><h2>${trash ? '回收桶' : '我的專案'}</h2></div>
    <div class="grid">
      ${trash ? '' : `<div class="pcardh new" data-act="new"><div>${icon('add')} 新專案</div></div>`}
      ${list.map(p => {
        const first = shotsOf(p).find(r => r.c.image);
        return `<div class="pcardh" data-id="${p.id}">
          <div class="thumb">${first ? `<img data-img="${first.c.image}">` : icon('movie')}</div>
          <div class="meta"><b>${esc(p.name)}</b><small>${shotsOf(p).length} 個鏡頭 · ${fmtDate(p.updatedAt)}</small></div>
          <div class="acts">${trash
            ? `<button class="btn icon" data-act="restore" title="還原">${icon('restore_from_trash')}</button><button class="btn icon danger" data-act="purge" title="永久刪除">${icon('delete_forever')}</button>`
            : `<button class="btn icon" data-act="rename" title="重新命名">${icon('edit')}</button><button class="btn icon" data-act="dup" title="建立副本">${icon('content_copy')}</button><button class="btn icon" data-act="trash" title="刪除">${icon('delete')}</button>`}</div>
        </div>`;
      }).join('')}
    </div>${trash && !list.length ? '<div class="empty">回收桶是空的</div>' : ''}</main>`;
  main = $('main');
  hydrate(main);
  $('#q').oninput = e => { homeQuery = e.target.value; viewHome(trash); const q = $('#q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); };
  app.onclick = async e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    const p = projects.find(x => x.id === e.target.closest('.pcardh[data-id]')?.dataset.id);
    if (act === 'new') {
      const name = await ask('專案名稱', '未命名專案'); if (!name) return;
      const np = newProject(name); projects.push(np); await save(np);
      location.hash = `#/p/${np.id}/board`;
    } else if (act === 'import') {
      const i = document.createElement('input'); i.type = 'file'; i.accept = '.json';
      i.onchange = async () => {
        try {
          const data = JSON.parse(await i.files[0].text());
          const np = { ...newProject(''), ...data.project, id: uid(), deleted: 0 };
          for (const [id, url] of Object.entries(data.images || {})) await idb.set('images', id, await (await fetch(url)).blob());
          projects.push(np); await save(np); viewHome(false);
        } catch { confirmBox('檔案格式不對,無法匯入'); }
      };
      i.click();
    } else if (!p) { return; }
    else if (act === 'rename') { const n = await ask('重新命名', p.name); if (n) { p.name = n; await save(p); viewHome(trash); } }
    else if (act === 'dup') { const c = structuredClone(p); c.id = uid(); c.name += ' 副本'; c.createdAt = Date.now(); projects.push(c); await save(c); viewHome(trash); }
    else if (act === 'trash') { p.deleted = Date.now(); await save(p); viewHome(trash); }
    else if (act === 'restore') { p.deleted = 0; await save(p); viewHome(trash); }
    else if (act === 'purge') {
      if (!await confirmBox(`永久刪除「${p.name}」?無法復原`, '永久刪除')) return;
      projects.splice(projects.indexOf(p), 1);
      await idb.del('projects', p.id); await idb.del('meta', p.id);
      setTombs([...tombs(), p.id]); scheduleSync(500); viewHome(trash);
    } else if (!trash) location.hash = `#/p/${p.id}/board`;
  };
}

// ---------- project shell ----------
const TABS = [['board', '分鏡表'], ['cards', '故事板'], ['plan', '拍攝計畫'], ['call', '拍攝通告'], ['export', '匯出']];
function viewProject(p, tab) {
  app.onclick = null;
  app.innerHTML = `<header class="top noprint">
      <a class="btn icon ghost" href="#/" title="返回">${icon('arrow_back')}</a>
      <input class="name" value="${esc(p.name)}">
      <nav class="tabs">${TABS.map(([k, l]) => `<a href="#/p/${p.id}/${k}" class="${k === tab ? 'on' : ''}">${l}</a>`).join('')}</nav>
      <span style="width:220px"></span>${cloudBtn()}
    </header><main></main>`;
  main = $('main');
  $('header .name').onchange = e => { p.name = e.target.value.trim() || p.name; save(p); };
  ({ board: viewBoard, cards: viewCards, plan: viewPlan, call: viewCall, export: viewExport }[tab] || viewBoard)(p);
}

// ---------- board ----------
const selected = new Set();
function cellHTML(col, row) {
  const v = row.c[col.key];
  if (col.type === 'image') {
    return `<td class="c-image"><div class="frame" tabindex="0" data-key="${col.key}">${v
      ? `<img data-img="${v}"><div class="fa"><button data-act="imgpick" title="更換">${icon('swap_horiz')}</button><button data-act="imgdel" title="移除">${icon('close')}</button></div>`
      : icon('add_photo_alternate')}</div></td>`;
  }
  if (col.type === 'text') return `<td class="c-text"><textarea rows="1" data-key="${col.key}">${esc(v)}</textarea></td>`;
  if (col.type === 'number') return `<td class="c-number"><input type="number" min="0" step="0.5" data-key="${col.key}" value="${esc(v)}"></td>`;
  return `<td class="c-select"><input type="text" list="dl-${col.key}" data-key="${col.key}" value="${esc(v)}"></td>`;
}
function viewBoard(p) {
  const cols = p.columns.filter(c => c.visible);
  const nums = numbering(p);
  const s = p.settings;
  [...selected].forEach(id => p.rows.some(r => r.id === id) || selected.delete(id));
  const grip = r => `<td class="grip"><input type="checkbox" class="selbox" ${selected.has(r.id) ? 'checked' : ''}> <span class="ms handle" draggable="true" title="拖曳排序">drag_indicator</span><span class="rowacts"><button data-act="insert" title="在下方新增">${icon('add')}</button><button data-act="duprow" title="複製">${icon('content_copy')}</button><button data-act="delrow" title="刪除">${icon('delete')}</button></span></td>`;
  main.innerHTML = `
    <div class="toolbar">
      <div class="split"><button class="btn primary" data-act="add" data-n="1">${icon('add')}新增鏡頭</button><button class="btn primary" data-act="addmenu">${icon('expand_more')}</button></div>
      <button class="btn" data-act="addimgs">${icon('photo_library')}批次匯入圖片</button>
      <span class="grow"></span>
      <button class="btn" data-act="selempty">${icon('select_all')}選取空鏡頭</button>
      <button class="btn" data-act="settings">${icon('tune')}分鏡設定</button>
      <button class="btn" data-act="columns">${icon('view_column')}欄位設定</button>
    </div>
    ${cols.filter(c => c.type === 'select').map(c => `<datalist id="dl-${c.key}">${(c.options || []).map(o => `<option value="${esc(o)}">`).join('')}</datalist>`).join('')}
    <div class="tablewrap"><table class="board fs-${s.font} al-${s.align}" style="--ratio:${s.ratio};--fit:${s.fit}">
      <thead><tr><th></th><th>鏡號</th>${cols.map(c => `<th>${esc(c.label)}</th>`).join('')}</tr></thead>
      <tbody>${p.rows.map(r => r.kind === 'scene'
        ? `<tr class="scene" data-id="${r.id}">${grip(r)}<td colspan="${cols.length + 1}"><input type="text" data-title value="${esc(r.title)}"></td></tr>`
        : `<tr data-id="${r.id}" class="${selected.has(r.id) ? 'sel' : ''}">${grip(r)}<td class="no">${nums.get(r.id)}</td>${cols.map(c => cellHTML(c, r)).join('')}</tr>`).join('')}</tbody>
    </table></div>
    <div class="foot"></div>
    ${selected.size ? `<div class="selbar">已選 ${selected.size} 項 <button class="btn" data-act="seldup">${icon('content_copy')}複製</button><button class="btn" data-act="seldel">${icon('delete')}刪除</button><button class="btn" data-act="selnone">取消</button></div>` : ''}`;
  hydrate(main);
  const foot = () => { $('.foot', main).textContent = `鏡頭總數 ${shotsOf(p).length} · 總時長 ${fmtDur(totalDur(p.rows))}`; };
  foot();
  const redraw = () => viewBoard(p);
  const rowOf = el => p.rows.find(r => r.id === el.closest('tr[data-id]')?.dataset.id);
  const addShots = (n, after) => {
    const at = after ? p.rows.indexOf(after) + 1 : p.rows.length;
    p.rows.splice(at, 0, ...Array.from({ length: n }, () => newRow()));
    save(p); redraw();
  };
  const setImg = async (row, key, file) => { row.c[key] = await storeImage(file); save(p); redraw(); };
  const addImageShots = async files => {
    for (const f of files.filter(f => f.type.startsWith('image/'))) { const r = newRow(); r.c.image = await storeImage(f); p.rows.push(r); }
    save(p); redraw();
  };

  main.oninput = e => {
    const row = rowOf(e.target); if (!row) return;
    if (e.target.dataset.key) { row.c[e.target.dataset.key] = e.target.value; if (e.target.dataset.key === 'dur') foot(); }
    else if ('title' in e.target.dataset) row.title = e.target.value;
    else return;
    queueSave(p);
  };
  main.onchange = e => {
    if (!e.target.classList.contains('selbox')) return;
    const row = rowOf(e.target);
    e.target.checked ? selected.add(row.id) : selected.delete(row.id);
    redraw();
  };
  main.onclick = e => {
    const b = e.target.closest('[data-act]');
    const row = rowOf(e.target);
    const frame = e.target.closest('.frame');
    if (!b) { if (frame && !frame.querySelector('img')) pickFiles(false, f => f[0] && setImg(row, frame.dataset.key, f[0])); return; }
    const act = b.dataset.act;
    if (act === 'add') { closePop(); addShots(Number(b.dataset.n)); }
    else if (act === 'addscene') { closePop(); p.rows.push(newRow('scene')); save(p); redraw(); }
    else if (act === 'addmenu') popover(b, `<button class="item" data-n="1">${icon('add')}新增 1 個鏡頭</button><button class="item" data-n="5">${icon('add')}新增 5 個鏡頭</button><button class="item" data-n="10">${icon('add')}新增 10 個鏡頭</button><hr><button class="item" data-scene>${icon('movie')}新增分場</button>`)
      .onclick = ev => { const it = ev.target.closest('.item'); if (!it) return; closePop(); if ('scene' in it.dataset) { p.rows.push(newRow('scene')); save(p); redraw(); } else addShots(Number(it.dataset.n)); };
    else if (act === 'addimgs') pickFiles(true, addImageShots);
    else if (act === 'insert') addShots(1, row);
    else if (act === 'duprow') { const c = structuredClone(row); c.id = uid(); p.rows.splice(p.rows.indexOf(row) + 1, 0, c); save(p); redraw(); }
    else if (act === 'delrow') { p.rows.splice(p.rows.indexOf(row), 1); save(p); redraw(); }
    else if (act === 'imgpick') pickFiles(false, f => f[0] && setImg(row, frame.dataset.key, f[0]));
    else if (act === 'imgdel') { row.c[frame.dataset.key] = ''; save(p); redraw(); }
    else if (act === 'selempty') { p.rows.filter(isEmptyShot).forEach(r => selected.add(r.id)); redraw(); }
    else if (act === 'selnone') { selected.clear(); redraw(); }
    else if (act === 'seldel') { p.rows = p.rows.filter(r => !selected.has(r.id)); selected.clear(); save(p); redraw(); }
    else if (act === 'seldup') { p.rows = p.rows.flatMap(r => selected.has(r.id) ? [r, { ...structuredClone(r), id: uid() }] : [r]); selected.clear(); save(p); redraw(); }
    else if (act === 'settings') settingsPop(b, p, redraw);
    else if (act === 'columns') columnsPop(b, p, redraw);
  };
  // 貼上圖片
  let hoverFrame = null;
  main.onmouseover = e => { hoverFrame = e.target.closest('.frame'); };
  document.onpaste = e => {
    const frame = hoverFrame?.isConnected ? hoverFrame : null;
    const file = [...e.clipboardData.files].find(f => f.type.startsWith('image/'));
    if (frame && file) { e.preventDefault(); setImg(rowOf(frame), frame.dataset.key, file); }
  };
  // 拖曳:排序列 / 丟入圖片
  let dragId = null;
  const clearMarks = () => $$('.dropbefore,.dropafter', main).forEach(t => t.classList.remove('dropbefore', 'dropafter'));
  main.ondragstart = e => {
    if (!e.target.closest?.('.handle')) return;
    dragId = e.target.closest('tr').dataset.id;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragId);
  };
  main.ondragover = e => {
    if (!dragId && !e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    if (!dragId) return;
    clearMarks();
    const tr = e.target.closest('tr[data-id]'); if (!tr) return;
    const r = tr.getBoundingClientRect();
    tr.classList.add(e.clientY < r.top + r.height / 2 ? 'dropbefore' : 'dropafter');
  };
  main.ondrop = e => {
    e.preventDefault();
    if (dragId) {
      const tr = e.target.closest('tr[data-id]');
      if (tr && tr.dataset.id !== dragId) {
        const moving = p.rows.splice(p.rows.findIndex(r => r.id === dragId), 1)[0];
        const i = p.rows.findIndex(r => r.id === tr.dataset.id);
        p.rows.splice(tr.classList.contains('dropbefore') ? i : i + 1, 0, moving);
        save(p);
      }
      dragId = null; redraw(); return;
    }
    const files = [...e.dataTransfer.files].filter(f => f.type.startsWith('image/'));
    if (!files.length) return;
    const frame = e.target.closest('.frame');
    frame ? setImg(rowOf(frame), frame.dataset.key, files[0]) : addImageShots(files);
  };
  main.ondragend = () => { dragId = null; clearMarks(); };
}

function settingsPop(anchor, p, redraw) {
  const s = p.settings;
  const sel = (k, opts) => `<select class="field" data-k="${k}">${opts.map(([v, l]) => `<option value="${v}" ${String(s[k]) === String(v) ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  const d = popover(anchor, `
    <div class="row"><label>文字大小</label>${sel('font', [['s', '小'], ['m', '中'], ['l', '大']])}</div>
    <div class="row"><label>圖片比例</label>${sel('ratio', [['16/9', '16:9'], ['9/16', '9:16'], ['4/3', '4:3'], ['1/1', '1:1'], ['2.39/1', '2.39:1']])}</div>
    <div class="row"><label>圖片適配</label>${sel('fit', [['contain', '完整顯示'], ['cover', '填滿裁切']])}</div>
    <div class="row"><label>文字對齊</label>${sel('align', [['left', '靠左'], ['center', '置中']])}</div>
    <div class="row"><label>鏡號</label>${sel('perScene', [['false', '連續編號'], ['true', '每場重編']])}</div>`);
  d.onchange = e => {
    const k = e.target.dataset.k;
    s[k] = k === 'perScene' ? e.target.value === 'true' : e.target.value;
    save(p); redraw();
  };
}
function columnsPop(anchor, p, redraw) {
  const TYPE_ICON = { image: 'image', text: 'notes', number: 'tag', select: 'arrow_drop_down_circle' };
  const draw = () => {
    const d = popover($('[data-act=columns]', main) || anchor, `${p.columns.map((c, i) => `<div class="col" data-i="${i}">
        <button data-a="vis" class="${c.visible ? '' : 'off'}" title="顯示/隱藏">${icon(c.visible ? 'visibility' : 'visibility_off')}</button>
        ${icon(TYPE_ICON[c.type])}
        <input class="lbl" value="${esc(c.label)}">
        ${c.type === 'select' ? `<button data-a="opts" title="編輯選項">${icon('list')}</button>` : ''}
        <button data-a="up" title="上移">${icon('arrow_upward')}</button><button data-a="down" title="下移">${icon('arrow_downward')}</button>
        ${c.custom ? `<button data-a="del" title="刪除欄位">${icon('delete')}</button>` : ''}
      </div>`).join('')}<hr>
      <button class="item" data-new="text">${icon('notes')}新增文字欄</button>
      <button class="item" data-new="select">${icon('arrow_drop_down_circle')}新增選項欄</button>
      <button class="item" data-new="number">${icon('tag')}新增數字欄</button>`);
    d.onchange = e => { if (e.target.classList.contains('lbl')) { p.columns[e.target.closest('.col').dataset.i].label = e.target.value.trim() || '未命名'; save(p); redraw(); } };
    d.onclick = async e => {
      const nb = e.target.closest('[data-new]');
      if (nb) { p.columns.push({ key: 'x' + uid(), label: '新欄位', type: nb.dataset.new, visible: true, custom: true, options: [] }); save(p); redraw(); draw(); return; }
      const b = e.target.closest('[data-a]'); if (!b) return;
      const i = Number(b.closest('.col').dataset.i), c = p.columns[i], a = b.dataset.a;
      if (a === 'vis') c.visible = !c.visible;
      else if (a === 'up' && i > 0) [p.columns[i - 1], p.columns[i]] = [c, p.columns[i - 1]];
      else if (a === 'down' && i < p.columns.length - 1) [p.columns[i + 1], p.columns[i]] = [c, p.columns[i + 1]];
      else if (a === 'del') p.columns.splice(i, 1);
      else if (a === 'opts') {
        closePop();
        const v = await ask(`「${c.label}」的選項(用逗號分隔)`, (c.options || []).join(','));
        if (v !== null) c.options = v.split(/[,，、]/).map(x => x.trim()).filter(Boolean);
        save(p); redraw(); return;
      }
      save(p); redraw(); draw();
    };
  };
  draw();
}

// ---------- cards / slideshow ----------
function viewCards(p) {
  const nums = numbering(p), s = p.settings;
  main.innerHTML = `<div class="toolbar"><h2>故事板</h2><span class="grow"></span>
      <label style="color:var(--mute)">每列</label><select class="field" id="per">${[2, 3, 4, 5, 6].map(n => `<option ${n == s.cardsPerRow ? 'selected' : ''}>${n}</option>`).join('')}</select>
      <button class="btn primary" data-act="play">${icon('play_arrow')}放映</button></div>
    <div class="cards" style="--n:${s.cardsPerRow};--ratio:${s.ratio};--fit:${s.fit}">${p.rows.map(r => r.kind === 'scene'
      ? `<div class="scenehead">${esc(r.title)}</div>`
      : `<div class="card" data-id="${r.id}"><div class="pic">${r.c.image ? `<img data-img="${r.c.image}">` : icon('image')}</div>
          <div class="txt"><div class="l1"><b>${nums.get(r.id)}</b><span>${esc(r.c.size || '')}</span><span>${r.c.dur ? esc(r.c.dur) + ' 秒' : ''}</span></div><p>${esc(r.c.content || '')}</p></div></div>`).join('')}</div>
    ${shotsOf(p).length ? '' : '<div class="empty">還沒有鏡頭</div>'}`;
  hydrate(main);
  $('#per').onchange = e => { s.cardsPerRow = Number(e.target.value); save(p); viewCards(p); };
  main.onclick = e => {
    if (e.target.closest('[data-act=play]')) return slideshow(p, 0);
    const c = e.target.closest('.card');
    if (c) slideshow(p, shotsOf(p).findIndex(r => r.id === c.dataset.id));
  };
}
function slideshow(p, start) {
  const shots = shotsOf(p); if (!shots.length) return;
  const nums = numbering(p);
  let i = Math.max(0, start), timer, playing = false;
  const o = document.createElement('div'); o.className = 'show'; document.body.append(o);
  const draw = () => {
    const r = shots[i];
    o.innerHTML = `<div class="stage">${r.c.image ? `<img data-img="${r.c.image}">` : '<div class="noimg">無畫面</div>'}</div>
      <div class="cap"><b>${nums.get(r.id)}</b><small>${esc(r.c.size || '')}</small>${esc(r.c.content || '')}</div>
      <div class="ctl"><button data-s="prev">${icon('skip_previous')}</button><button data-s="play">${icon(playing ? 'pause' : 'play_arrow')}</button><button data-s="next">${icon('skip_next')}</button><button data-s="close">${icon('close')}</button><span class="n">${i + 1} / ${shots.length}</span></div>`;
    hydrate(o);
    clearTimeout(timer);
    if (playing) timer = setTimeout(() => { if (i < shots.length - 1) i++; else playing = false; draw(); }, (Number(r.c.dur) || 3) * 1000);
  };
  const go = a => {
    if (a === 'prev') i = Math.max(0, i - 1);
    else if (a === 'next') i = Math.min(shots.length - 1, i + 1);
    else if (a === 'play') playing = !playing;
    else if (a === 'close') { clearTimeout(timer); document.removeEventListener('keydown', key); o.remove(); return; }
    draw();
  };
  const key = e => { const a = { ArrowLeft: 'prev', ArrowRight: 'next', ' ': 'play', Escape: 'close' }[e.key]; if (a) { e.preventDefault(); go(a); } };
  o.onclick = e => { const a = e.target.closest('[data-s]')?.dataset.s; if (a) go(a); };
  document.addEventListener('keydown', key);
  draw();
}

// ---------- plan ----------
function viewPlan(p) {
  const nums = numbering(p);
  const shot = r => `<div class="pshot ${r.done ? 'done' : ''}" draggable="true" data-id="${r.id}">
      <input type="checkbox" class="donebox" ${r.done ? 'checked' : ''} title="已拍完">
      <div class="mini">${r.c.image ? `<img data-img="${r.c.image}">` : ''}</div>
      <div class="t"><b>鏡頭 ${nums.get(r.id)}</b> ${esc(r.c.size || '')}<div>${esc(r.c.content || '')}</div></div></div>`;
  const col = (id, head, rows) => `<div class="pcol" data-plan="${id}">${head}
      <div class="pd">${rows.length} 個鏡頭 · ${fmtDur(totalDur(rows))}</div>
      ${rows.map(shot).join('') || '<div class="none">把鏡頭拖到這裡</div>'}</div>`;
  const valid = new Set(p.plans.map(x => x.id));
  const of = id => shotsOf(p).filter(r => (valid.has(r.plan) ? r.plan : '') === id);
  main.innerHTML = `<div class="toolbar"><h2>拍攝計畫</h2><button class="btn primary" data-act="newplan">${icon('add')}新增計畫</button></div>
    <div class="plan">
      ${col('', `<div class="ph"><input class="t" value="未規劃" disabled></div>`, of(''))}
      ${p.plans.map(pl => col(pl.id, `<div class="ph"><input class="t" data-f="name" value="${esc(pl.name)}"><button data-act="delplan" title="刪除計畫">${icon('delete')}</button></div>
        <div class="pd" style="margin-bottom:0"><input type="date" data-f="date" value="${esc(pl.date)}"></div>`, of(pl.id))).join('')}
    </div>`;
  hydrate(main);
  const redraw = () => viewPlan(p);
  const planOf = el => p.plans.find(x => x.id === el.closest('.pcol')?.dataset.plan);
  main.onclick = e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'newplan') { p.plans.push({ id: uid(), name: `第 ${p.plans.length + 1} 天`, date: '' }); save(p); redraw(); }
    else if (act === 'delplan') { const pl = planOf(e.target); p.plans.splice(p.plans.indexOf(pl), 1); p.rows.forEach(r => { if (r.plan === pl.id) r.plan = null; }); save(p); redraw(); }
  };
  main.onchange = e => {
    if (e.target.classList.contains('donebox')) { const r = p.rows.find(x => x.id === e.target.closest('.pshot').dataset.id); r.done = e.target.checked; save(p); redraw(); }
    else if (e.target.dataset.f) { planOf(e.target)[e.target.dataset.f] = e.target.value; save(p); }
  };
  let dragId = null;
  main.ondragstart = e => { const s = e.target.closest?.('.pshot'); if (!s) return; dragId = s.dataset.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragId); };
  main.ondragover = e => { const c = e.target.closest('.pcol'); if (!dragId || !c) return; e.preventDefault(); $$('.pcol.over', main).forEach(x => x.classList.remove('over')); c.classList.add('over'); };
  main.ondrop = e => {
    const c = e.target.closest('.pcol'); if (!dragId || !c) return;
    e.preventDefault();
    const r = p.rows.find(x => x.id === dragId);
    r.plan = c.dataset.plan || null;
    const before = e.target.closest('.pshot');
    if (before && before.dataset.id !== dragId) { p.rows.splice(p.rows.indexOf(r), 1); p.rows.splice(p.rows.findIndex(x => x.id === before.dataset.id), 0, r); }
    dragId = null; save(p); redraw();
  };
  main.ondragend = () => { dragId = null; $$('.pcol.over', main).forEach(x => x.classList.remove('over')); };
}

// ---------- call sheet ----------
function viewCall(p) {
  const c = p.call;
  const f = (k, label, type = 'text') => `<label>${label}<input class="field" type="${type}" data-k="${k}" value="${esc(c[k])}"></label>`;
  main.innerHTML = `<div class="form">
      <h3>基本資訊</h3>
      <div class="fg">${f('title', '通告標題')}${f('date', '拍攝日期', 'date')}${f('time', '集合時間', 'time')}${f('place', '拍攝地點')}${f('weather', '天氣')}
        <label>對應拍攝計畫<select class="field" data-k="planId"><option value="">全部鏡頭</option>${p.plans.map(pl => `<option value="${pl.id}" ${c.planId === pl.id ? 'selected' : ''}>${esc(pl.name)}</option>`).join('')}</select></label></div>
      <label class="full" style="margin-top:12px">注意事項<textarea class="field" data-k="note">${esc(c.note)}</textarea></label>
      <h3>人員</h3>
      ${c.crew.map((m, i) => `<div class="crew" data-i="${i}"><input class="field" data-c="role" placeholder="職務" value="${esc(m.role)}"><input class="field" data-c="name" placeholder="姓名" value="${esc(m.name)}"><input class="field" data-c="phone" placeholder="電話" value="${esc(m.phone)}"><button class="btn icon ghost" data-act="delcrew">${icon('close')}</button></div>`).join('')}
      <button class="btn" data-act="addcrew">${icon('add')}新增人員</button>
      <a class="btn primary" style="float:right" href="#/p/${p.id}/export" data-act="toexport">${icon('print')}預覽與列印</a>
    </div>`;
  main.oninput = e => {
    const t = e.target;
    if (t.dataset.k) c[t.dataset.k] = t.value;
    else if (t.dataset.c) c.crew[t.closest('.crew').dataset.i][t.dataset.c] = t.value;
    else return;
    queueSave(p);
  };
  main.onclick = e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'addcrew') { c.crew.push({ role: '', name: '', phone: '' }); save(p); viewCall(p); }
    else if (act === 'delcrew') { c.crew.splice(e.target.closest('.crew').dataset.i, 1); save(p); viewCall(p); }
    else if (act === 'toexport') exportOpt.type = 'call';
  };
}

// ---------- export ----------
const exportOpt = { type: 'board', orient: 'landscape', img: 160, per: 3 };
function shotTable(p, rows, nums, cols) {
  return `<table class="ptable"><thead><tr><th>鏡號</th>${cols.map(c => `<th>${esc(c.label)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => r.kind === 'scene'
    ? `<tr class="pscene"><td colspan="${cols.length + 1}">${esc(r.title)}</td></tr>`
    : `<tr><td>${nums.get(r.id)}</td>${cols.map(c => c.type === 'image' ? `<td class="pi">${r.c[c.key] ? `<img data-img="${r.c[c.key]}">` : ''}</td>` : `<td>${esc(r.c[c.key])}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}
function paperHTML(p, o) {
  const nums = numbering(p), cols = p.columns.filter(c => c.visible);
  const head = t => `<h1>${esc(p.name)}</h1><div class="sub">${t} · ${shotsOf(p).length} 個鏡頭 · 總時長 ${fmtDur(totalDur(p.rows))}</div>`;
  if (o.type === 'board') return head('分鏡表') + shotTable(p, p.rows, nums, cols);
  if (o.type === 'cards') return head('故事板') + `<div class="pcards" style="--n:${o.per};--ratio:${p.settings.ratio}">${shotsOf(p).map(r => `<div class="pc">${r.c.image ? `<img data-img="${r.c.image}">` : '<div class="ph0"></div>'}<div class="tx"><b>${nums.get(r.id)}</b> ${esc(r.c.size || '')} ${r.c.dur ? esc(r.c.dur) + '秒' : ''}\n${esc(r.c.content || '')}</div></div>`).join('')}</div>`;
  const valid = new Set(p.plans.map(x => x.id));
  const of = id => shotsOf(p).filter(r => (valid.has(r.plan) ? r.plan : '') === id);
  if (o.type === 'plan') {
    return head('拍攝計畫') + [...p.plans, { id: '', name: '未規劃', date: '' }].map(pl => {
      const rows = of(pl.id);
      return rows.length || pl.id ? `<h2>${esc(pl.name)}${pl.date ? ' · ' + esc(pl.date) : ''} · ${rows.length} 個鏡頭 · ${fmtDur(totalDur(rows))}</h2>${shotTable(p, rows, nums, cols)}` : '';
    }).join('');
  }
  const c = p.call, rows = c.planId && valid.has(c.planId) ? of(c.planId) : shotsOf(p);
  return `<h1>${esc(c.title || p.name + ' 拍攝通告')}</h1><div class="sub">${esc(p.name)}</div>
    <div class="kv"><div>拍攝日期</div><div>${esc(c.date)}</div><div>集合時間</div><div>${esc(c.time)}</div>
      <div>拍攝地點</div><div>${esc(c.place)}</div><div>天氣</div><div>${esc(c.weather)}</div>
      <div>注意事項</div><div class="wide">${esc(c.note)}</div></div>
    <h2>人員</h2><table class="ptable"><thead><tr><th>職務</th><th>姓名</th><th>電話</th></tr></thead><tbody>${c.crew.map(m => `<tr><td>${esc(m.role)}</td><td>${esc(m.name)}</td><td>${esc(m.phone)}</td></tr>`).join('')}</tbody></table>
    <h2>當日鏡頭 · ${rows.length} 個 · ${fmtDur(totalDur(rows))}</h2>${shotTable(p, rows, nums, cols)}`;
}
function download(name, blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function viewExport(p) {
  const o = exportOpt;
  const sel = (k, opts) => `<select class="field" data-k="${k}">${opts.map(([v, l]) => `<option value="${v}" ${String(o[k]) === String(v) ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  main.innerHTML = `<style>@page{size:A4 ${o.orient};margin:10mm}</style><div class="export">
    <aside class="noprint">
      <label>內容</label>${sel('type', [['board', '分鏡表'], ['cards', '故事板'], ['plan', '拍攝計畫'], ['call', '拍攝通告']])}
      <label>紙張方向</label>${sel('orient', [['landscape', '橫向'], ['portrait', '直向']])}
      <label>圖片大小</label>${sel('img', [[110, '小'], [160, '中'], [230, '大']])}
      <label>故事板每列</label>${sel('per', [[2, '2'], [3, '3'], [4, '4'], [5, '5']])}
      <button class="btn primary" data-act="print">${icon('print')}列印 / 存成 PDF</button>
      <button class="btn" data-act="csv">${icon('table_view')}下載 CSV</button>
      <button class="btn" data-act="json">${icon('download')}下載備份檔</button>
    </aside>
    <div class="paper ${o.orient}" style="--pw:${o.img}px">${paperHTML(p, o)}</div></div>`;
  hydrate(main);
  main.onchange = e => { const k = e.target.dataset.k; if (k) { o[k] = e.target.value; viewExport(p); } };
  main.onclick = async e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'print') {
      await Promise.all($$('.paper img', main).map(i => i.complete && i.src ? 0 : new Promise(r => { i.onload = i.onerror = r; setTimeout(r, 4000); })));
      window.print();
    } else if (act === 'csv') {
      const cols = p.columns.filter(c => c.visible && c.type !== 'image'), nums = numbering(p);
      const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const lines = [['鏡號', ...cols.map(c => c.label)].map(q).join(','), ...p.rows.map(r => r.kind === 'scene' ? q(r.title) : [nums.get(r.id), ...cols.map(c => r.c[c.key])].map(q).join(','))];
      download(`${p.name}.csv`, new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv' }));
    } else if (act === 'json') {
      const images = {};
      for (const id of imageIds(p)) { const b = await idb.get('images', id); if (b) images[id] = 'data:image/jpeg;base64,' + await b64(b); }
      download(`${p.name}.shotdesk.json`, new Blob([JSON.stringify({ project: p, images })], { type: 'application/json' }));
    }
  };
}

// ---------- boot ----------
(async () => {
  projects = await idb.all('projects');
  render();
  if (cloud.cfg) sync();
  window.addEventListener('focus', () => scheduleSync(500));
  window.addEventListener('beforeunload', () => { if (pending) save(pending); });
})();
