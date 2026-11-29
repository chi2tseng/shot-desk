'use strict';
/* ShotDesk 分鏡台 — 核心:資料、儲存、雲端同步、共用元件、首頁。畫面在 views.js。 */

// ---------- helpers ----------
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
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

// ---------- model(共用定義在 model.js) ----------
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
  const r = cfg.nas
    ? await fetch('api/' + path, { method, cache: 'no-store', headers: { Authorization: `Bearer ${cfg.session}` }, body: body && JSON.stringify(body) })
    : await fetch(`https://api.github.com/repos/${cfg.owner}/${cfg.repo}${path ? '/' + path : ''}`, {
      method, cache: 'no-store',
      headers: { Authorization: `Bearer ${cfg.token}`, Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      body: body && JSON.stringify(body),
    });
  if (cfg.nas && r.status === 401) {
    localStorage.removeItem('shotdesk.cloud'); cloud.cfg = null;
    throw new Error('登入已過期,請重新登入');
  }
  if (!r.ok && !ok.includes(r.status)) {
    const why = { 401: 'token 無效或過期', 403: 'token 權限不足', 404: '找不到 repo 或檔案' }[r.status] || '';
    throw new Error(cfg.nas ? `儲存失敗 ${r.status}` : `GitHub ${r.status} ${why}`);
  }
  return r;
}
// data: 網址 → Blob。不用 fetch(data:…),那會被內容安全政策的 connect-src 擋掉
const dataBlob = url => { const [head, body] = url.split(','); return new Blob([Uint8Array.from(atob(body), c => c.charCodeAt(0))], { type: head.match(/^data:([^;]+)/)?.[1] || 'image/jpeg' }); };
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
  const changed = new Set(); // 內容被雲端改過的專案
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
      changed.add(id);
    }
    for (const p of [...projects]) {
      const m = await meta(p.id);
      if (m.sha && !remote.has(p.id) && !m.dirty) {
        projects.splice(projects.indexOf(p), 1);
        await idb.del('projects', p.id); await idb.del('meta', p.id);
        changed.add(p.id);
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
  // 只在畫面上看得到變動時才重畫:首頁(專案列表),或正在看的那個專案被改了
  const viewing = location.hash.match(/^#\/p\/([^/]+)/)?.[1];
  if (changed.size && (!viewing || changed.has(viewing)) && !document.activeElement?.matches('input,textarea') && !$('dialog')) render();
  if (cloud.again) { cloud.again = false; scheduleSync(1000); }
}

// 網站由 ShotDesk server(自架 / NAS)提供時:註冊或登入帳號,資料存在 server 上,每個帳號各自一份
let nasCfg = null;
fetch('api/config').then(r => r.ok ? r.json() : null).catch(() => null).then(j => {
  nasCfg = j && 'signup' in j ? j : null;
  if (nasCfg && !cloud.cfg) cloudDialog();
});
const loadGsi = () => window.google?.accounts ? Promise.resolve() : new Promise((res, rej) => {
  const s = document.createElement('script');
  s.src = 'https://accounts.google.com/gsi/client'; s.onload = res; s.onerror = () => rej(new Error('無法載入 Google 登入'));
  document.head.append(s);
});
async function nasAuth(path, body) {
  const r = await fetch('api/' + path, { method: 'POST', body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || '登入失敗');
  cloud.cfg = { nas: true, session: j.session, name: j.name, mcp: j.mcp };
  localStorage.setItem('shotdesk.cloud', JSON.stringify(cloud.cfg));
  setCloud('idle'); sync();
}
async function nasLogout() {
  await sync();
  if (cloud.state === 'error' && !confirm('還有變更沒同步上去,登出後會消失。仍要登出?')) return;
  ['shotdesk.cloud', 'shotdesk.tombs', 'shotdesk.lastSync'].forEach(k => localStorage.removeItem(k));
  // 這台裝置上的專案是這個帳號的,登出時清掉,下一個登入的人才不會看到
  await new Promise(res => {
    const r = indexedDB.open('shotdesk');
    r.onsuccess = () => { const t = r.result.transaction(['projects', 'images', 'meta'], 'readwrite'); ['projects', 'images', 'meta'].forEach(s => t.objectStore(s).clear()); t.oncomplete = t.onerror = res; };
    r.onerror = res;
  });
  location.hash = '#/'; location.reload();
}
function nasDialog(user = '') {
  const c = cloud.cfg?.nas ? cloud.cfg : null;
  if (c) {
    const last = Number(localStorage.getItem('shotdesk.lastSync'));
    const d = dialog(`<form method="dialog">
      <h3>帳號</h3>
      <div class="hint">已登入 ${esc(c.name)}。${last ? '上次同步 ' + fmtDate(last) : ''}</div>
      <label>給 agent 用的網址(MCP)</label><input class="field" readonly value="${esc(location.origin + '/mcp/' + c.mcp)}" data-selall>
      <div class="hint">這個網址等同密碼,不要公開。</div>
      <div class="err">${esc(cloud.error)}</div>
      <menu>
        <button class="btn danger" type="button" data-close="off">登出</button>
        <span class="grow"></span>${CANCEL.replace('取消', '關閉')}
      </menu></form>`);
    d.addEventListener('close', () => { if (d.returnValue === 'off') nasLogout(); });
    return;
  }
  const d = dialog(`<form method="dialog">
    <h3>登入</h3>
    <label>帳號</label><input class="field" name="user" value="${esc(user)}" autocomplete="username" autocapitalize="off">
    <label>密碼</label><input class="field" name="password" type="password" autocomplete="current-password">
    <div class="hint">登入後專案存在雲端,換裝置也能取用。${nasCfg.signup ? '沒有帳號就填好帳號密碼按「註冊」。' : ''}</div>
    ${nasCfg.google ? '<div id="gbtn" style="margin-top:14px;min-height:44px"></div>' : ''}
    <div class="err">${esc(cloud.error)}</div>
    <menu>
      ${CANCEL}<span class="grow"></span>
      ${nasCfg.signup ? `<button class="btn" type="button" data-close="register">註冊</button>` : ''}
      <button class="btn primary" value="login">登入</button>
    </menu></form>`);
  d.addEventListener('close', async () => {
    if (d.returnValue !== 'login' && d.returnValue !== 'register') { if (cloud.state === 'error' && !cloud.cfg) setCloud('off'); return; }
    const f = new FormData($('form', d));
    const body = { user: f.get('user').trim(), password: f.get('password') };
    try { await nasAuth(d.returnValue, body); toast(d.returnValue === 'register' ? '註冊完成,已登入' : '已登入'); }
    catch (e) { setCloud('error', e.message); nasDialog(body.user); }
  });
  if (!nasCfg.google) return;
  loadGsi().then(() => {
    google.accounts.id.initialize({
      client_id: nasCfg.google,
      callback: async ({ credential }) => {
        try { await nasAuth('login', { credential }); d.close(''); toast('已登入'); }
        catch (e) { $('.err', d).textContent = e.message; }
      },
    });
    google.accounts.id.renderButton($('#gbtn', d), { theme: 'outline', size: 'large', locale: 'zh-TW' });
  }).catch(e => { $('.err', d).textContent = e.message; });
}

function cloudDialog() {
  if (nasCfg) return nasDialog();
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
      ${cloud.cfg ? `<button class="btn danger" type="button" data-close="off">中斷連線</button>` : ''}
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
const CANCEL = `<button class="btn" type="button" data-close="">取消</button>`;
function dialog(html, cls = '') {
  closePop();
  const d = document.createElement('dialog');
  d.className = cls;
  d.innerHTML = html;
  document.body.append(d);
  d.addEventListener('close', () => d.remove());
  // 按鈕行為用 data 屬性 + 事件委派(內容安全政策不允許寫在 HTML 裡的 onclick)
  d.addEventListener('click', e => { const b = e.target.closest('[data-close]'); if (b) d.close(b.dataset.close); else if (e.target.matches('[data-selall]')) e.target.select(); });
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
const isMob = () => matchMedia('(max-width: 760px)').matches;
matchMedia('(max-width: 760px)').addEventListener('change', () => render());
const popOut = e => { if (!e.target.closest('.pop')) closePop(); };
function closePop() { $$('.pop, .popmask').forEach(x => x.remove()); document.removeEventListener('pointerdown', popOut, true); }
document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('.pop.ctx')) closePop(); });
/* place: 'below'(預設) | 'above' | 'left' */
function popover(anchor, html, place = 'below', cls = '') {
  closePop();
  const d = document.createElement('div');
  d.className = 'pop ' + cls; d.innerHTML = html;
  if (isMob()) { // 手機:從底部滑出的面板,有把手、可下拉關閉;非選單類加「完成」
    const mask = document.createElement('div'); mask.className = 'popmask'; document.body.append(mask);
    d.insertAdjacentHTML('afterbegin', '<i class="grab"></i>');
    if (!/menu|opts|ctx/.test(cls)) d.insertAdjacentHTML('beforeend', '<button class="btn sheetdone" type="button">完成</button>');
    d.addEventListener('click', e => { if (e.target.closest('.sheetdone')) closePop(); });
    let y0 = null;
    d.addEventListener('touchstart', e => { y0 = d.scrollTop <= 0 && e.touches[0].clientY - d.getBoundingClientRect().top < 48 ? e.touches[0].clientY : null; }, { passive: true });
    d.addEventListener('touchmove', e => { if (y0 != null) d.style.transform = `translateY(${Math.max(0, e.touches[0].clientY - y0)}px)`; }, { passive: true });
    d.addEventListener('touchend', e => { if (y0 == null) return; const dy = e.changedTouches[0].clientY - y0; y0 = null; if (dy > 80) closePop(); else d.style.transform = ''; });
  }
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
  const d = popover(anchor, items.map((it, i) => it ? `<button class="item ${it[3] || ''}" data-i="${i}">${it[0] ? icon(it[0]) : ''}${esc(it[1])}</button>` : '<hr>').join(''), place, 'menu');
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
  app.innerHTML = `<header class="top home">
      <a class="brand" href="#/"><img src="logo.svg" alt="">ShotDesk 分鏡台</a><span class="grow"></span>
      <input class="field" id="q" placeholder="搜尋專案名稱" value="${esc(homeQuery)}">
      <a class="btn lbl ${trash ? 'primary' : ''}" href="${trash ? '#/' : '#/trash'}">${icon(trash ? 'arrow_back' : 'delete')}${trash ? '返回' : '回收桶'}</a>
      <button class="btn lbl" data-act="import">${icon('upload')}匯入</button>
      ${cloudBtn()}
      ${trash ? '' : `<button class="btn icon primary mob" data-act="new" title="建立新專案">${icon('add')}</button>`}
    </header>
    <main class="t-home"><div class="toolbar"><h2>${trash ? '回收桶' : '我的專案'}</h2><span class="grow"></span>
      <label class="mute">排序</label><select class="field" id="sort">${Object.entries(SORTS).map(([k, v]) => `<option value="${k}" ${k === sortKey ? 'selected' : ''}>${v[0]}</option>`).join('')}</select></div>
    <div class="grid">
      ${trash ? '' : `<div class="pcardh new" data-act="new"><div>${icon('add')} 建立新專案</div></div>`}
      ${list.map(p => {
        const first = shotsOf(p).find(r => r.c.image);
        return `<div class="pcardh" data-id="${p.id}">
          <div class="thumb">${first ? `<img data-img="${first.c.image}">` : icon('movie')}</div>
          <div class="meta"><b>${p.mark ? `<i class="mark" style="background:${esc(p.mark)}"></i>` : ''}${esc(p.name)}</b><small>${shotsOf(p).length} 個鏡頭 · ${fmtDate(p.updatedAt)}</small></div>
          <button class="sbtn mob" data-act="pmenu" title="更多">${icon('more_vert')}</button>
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
          for (const [id, url] of Object.entries(data.images || {})) await idb.set('images', id, dataBlob(url));
          projects.push(np); await save(np); viewHome(false);
        } catch { confirmBox('無法匯入', '檔案格式不對'); }
      }, '.json');
    } else if (!p) { return; }
    else if (act === 'pmenu') {
      const card = e.target.closest('.pcardh'), go = a => () => $(`.acts [data-act="${a}"]`, card).click();
      menu(e.target.closest('[data-act]'), trash ? [['restore_from_trash', '還原', go('restore')], ['delete_forever', '永久刪除', go('purge')]]
        : [['edit', '編輯', go('edit')], ['content_copy', '建立副本', go('dup')], ['delete', '刪除', go('trash')]]);
    }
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
const TABS = [['board', '分鏡製作', 'view_agenda'], ['cards', '故事板', 'grid_view'], ['plan', '拍攝計畫', 'event_available'], ['call', '拍攝通告', 'article']];
const mzoom = () => Math.min(1.4, Math.max(0.5, Number(localStorage.getItem('shotdesk.mzoom')) || 0.85));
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
      <nav class="tabs">${TABS.map(([k, l, ic]) => `<a href="#/p/${p.id}/${k}" class="${k === tab ? 'on' : ''}">${icon(ic)}<span>${l}</span></a>`).join('')}</nav>
      <span class="hright">${cloudBtn()}<button class="btn icon ghost" id="morebtn" title="更多">${icon('more_horiz')}</button>
      <a class="btn lbl" href="#/p/${p.id}/export">${icon('ios_share')}匯出</a></span>
    </header><main class="t-${['cards', 'plan', 'call', 'export'].includes(tab) ? tab : 'board'}"></main>
    <div class="mdock noprint"><div class="mtools"><button data-m="undo" title="復原">${icon('undo')}</button><button data-m="redo" title="重做">${icon('redo')}</button>${['cards', 'plan', 'call', 'export'].includes(tab) ? '' : `<button data-m="zout" title="縮小">${icon('zoom_out')}</button><button data-m="zin" title="放大">${icon('zoom_in')}</button>`}</div></div>`;
  main = $('main');
  $('.mdock').onclick = e => {
    const m = e.target.closest('[data-m]')?.dataset.m; if (!m) return;
    if (m === 'undo') undo(p); else if (m === 'redo') redo(p);
    else { localStorage.setItem('shotdesk.mzoom', (mzoom() + (m === 'zin' ? 0.1 : -0.1)).toFixed(2)); const t = $('table.board'); if (t) t.style.zoom = mzoom(); }
  };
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
