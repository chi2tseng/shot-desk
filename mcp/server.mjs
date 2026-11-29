#!/usr/bin/env node
/* ShotDesk MCP server — 讓 agent 直接讀寫 ShotDesk 的雲端資料(GitHub 私人 repo)。
   零相依,stdio JSON-RPC。設定:
     SHOTDESK_REPO   owner/repo(必填,例 me/shotdesk-data)
     SHOTDESK_TOKEN  GitHub token(選填;沒給就用本機 git 已存的 GitHub 登入)
     SHOTDESK_SITE   網站網址(選填,用來回傳可點的專案連結)
   自架(存在本機 / NAS 而不是 GitHub,網址模式用):
     SHOTDESK_DATA     資料夾路徑;設了就不用 GitHub。每個帳號一個資料夾 users/<id>/
     GOOGLE_CLIENT_ID  Google OAuth 用戶端 ID(選填;設了網頁就多一顆 Google 登入)
     SHOTDESK_SIGNUP   設成 off 就關閉註冊(已有的帳號照常登入) */
import { readFileSync, statSync, existsSync, readdirSync, mkdirSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { createHash, createHmac, randomBytes, timingSafeEqual, scryptSync } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));
const M = vm.runInNewContext(readFileSync(path.join(here, '..', 'model.js'), 'utf8')
  + '\n;({ uid, DEFAULT_COLS, newRow, normalize, shotsOf, totalDur, numbering, sceneNos })');
const REPO = process.env.SHOTDESK_REPO;
const SITE = (process.env.SHOTDESK_SITE || '').replace(/\/$/, '');

// ---------- 檔案儲存(SHOTDESK_DATA):回應格式比照 GitHub Contents API,網頁與工具共用同一套邏輯 ----------
const DATA = process.env.SHOTDESK_DATA;
const sha1 = b => createHash('sha1').update(b).digest('hex');
const QUOTA = (Number(process.env.SHOTDESK_QUOTA_MB) || 2048) * 1048576, MAX_FILES = 5000, MAX_FILE = 12 * 1048576;
function usage(base) {
  let bytes = 0, files = 0;
  for (const d of ['projects', 'images']) { const dir = path.join(base, d); if (existsSync(dir)) for (const n of readdirSync(dir)) { bytes += statSync(path.join(dir, n)).size; files++; } }
  return { bytes, files };
}
function fsApi(base, p, { method = 'GET', body } = {}) {
  const j = (status, o = {}) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
  const m = /^contents\/(projects|images)(?:\/([\w-]+\.(?:json|jpg)))?$/.exec(p);
  if (!m) return j(404, { message: 'not found' });
  const dir = path.join(base, m[1]);
  if (!m[2]) {
    if (method !== 'GET') return j(405);
    if (!existsSync(dir)) return j(404, { message: 'empty' });
    return j(200, readdirSync(dir).filter(n => !n.endsWith('.tmp')).map(name => ({ name, sha: sha1(readFileSync(path.join(dir, name))) })));
  }
  const file = path.join(dir, m[2]);
  const cur = existsSync(file) ? readFileSync(file) : null;
  if (method === 'GET') return cur ? new Response(cur, { status: 200, headers: { 'content-type': m[2].endsWith('.jpg') ? 'image/jpeg' : 'application/json' } }) : j(404, { message: 'not found' });
  if (method === 'DELETE') {
    if (!cur) return j(404, { message: 'not found' });
    if (body?.sha && body.sha !== sha1(cur)) return j(409, { message: 'sha mismatch' });
    unlinkSync(file); return j(200);
  }
  if (method === 'PUT') {
    if (cur && !body?.sha) return j(422, { message: 'exists' });
    if (cur && body.sha !== sha1(cur)) return j(409, { message: 'sha mismatch' });
    const buf = Buffer.from(body?.content || '', 'base64');
    if (buf.length > MAX_FILE) return j(413, { message: '單一檔案超過 12MB' });
    const u = usage(base);
    if (u.bytes - (cur ? cur.length : 0) + buf.length > QUOTA || (!cur && u.files >= MAX_FILES)) return j(507, { message: '這個帳號的儲存空間已滿' });
    mkdirSync(dir, { recursive: true });
    writeFileSync(file + '.tmp', buf); renameSync(file + '.tmp', file);
    return j(cur ? 200 : 201, { content: { sha: sha1(buf) } });
  }
  return j(405);
}

// ---------- 帳號(自架模式):帳號密碼註冊,或 Google 登入;每個帳號各自一份資料與一組 agent 金鑰 ----------
const GCID = process.env.GOOGLE_CLIENT_ID || '';
const SIGNUP = (process.env.SHOTDESK_SIGNUP || 'on').toLowerCase() !== 'off';
const MAX_USERS = 200;
const als = new AsyncLocalStorage();                 // 這個請求是哪個帳號
const userDir = id => path.join(DATA, 'users', id);
const usersFile = () => path.join(DATA, 'users.json');
let users;
function loadUsers() { return users ??= existsSync(usersFile()) ? JSON.parse(readFileSync(usersFile(), 'utf8')) : {}; }
function saveUsers() {
  mkdirSync(DATA, { recursive: true });
  writeFileSync(usersFile() + '.tmp', JSON.stringify(users, null, 1), { mode: 0o600 }); renameSync(usersFile() + '.tmp', usersFile());
}
const findUser = fn => Object.values(loadUsers()).find(fn);
function addUser(fields) {
  const u = { id: randomBytes(6).toString('hex'), mcp: randomBytes(24).toString('base64url'), created: Date.now(), ...fields };
  loadUsers()[u.id] = u; saveUsers();
  return u;
}
const hashPw = (pw, salt) => scryptSync(pw, salt, 32);
const fails = new Map();                              // 鍵 → 最近事件時間,擋暴力猜密碼與灌註冊
function tooMany(key, max = 8, win = 6e5) { const t = (fails.get(key) || []).filter(x => x > Date.now() - win); fails.set(key, t); return t.length >= max; }
const hit = key => { (fails.get(key) || fails.set(key, []).get(key)).push(Date.now()); };
setInterval(() => { const old = Date.now() - 864e5; for (const [k, t] of fails) if (!t.some(x => x > old)) fails.delete(k); }, 6e5).unref();
// 來源 IP:取反向代理附加的最後一個 X-Forwarded-For(前面的可由用戶端偽造)
const ipOf = h => String(h['x-forwarded-for'] || '').split(',').at(-1).trim() || h['x-real-ip'] || h['x-peer'] || 'direct';
let secret;
function getSecret() {
  if (secret) return secret;
  const f = path.join(DATA, '.secret');
  if (!existsSync(f)) { mkdirSync(DATA, { recursive: true }); writeFileSync(f, randomBytes(32).toString('hex'), { mode: 0o600 }); }
  return secret = readFileSync(f, 'utf8');
}
const sign = s => createHmac('sha256', getSecret()).update(s).digest('base64url');
function makeSession(id) {
  const b = Buffer.from(JSON.stringify({ u: id, x: Date.now() + 30 * 864e5 })).toString('base64url');
  return b + '.' + sign(b);
}
function checkSession(auth) {
  const [b, s] = (auth || '').replace(/^Bearer /, '').split('.');
  if (!b || !s) return null;
  const a = Buffer.from(s), c = Buffer.from(sign(b));
  if (a.length !== c.length || !timingSafeEqual(a, c)) return null;
  try { const o = JSON.parse(Buffer.from(b, 'base64url')); return o.x > Date.now() && loadUsers()[o.u] ? o.u : null; } catch { return null; }
}
export async function handleApi(method, p, headers, bodyText) {
  const j = (status, o = {}) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
  if (!DATA) return j(404, { error: 'not found' });
  if (p === '/api/config') return j(200, { google: GCID || null, signup: SIGNUP });
  let body; try { body = bodyText ? JSON.parse(bodyText) : undefined; } catch { return j(400, { error: 'bad json' }); }
  const signedIn = u => j(200, { session: makeSession(u.id), name: u.name, mcp: u.mcp });
  const ip = ipOf(headers);
  if (p === '/api/register' && method === 'POST') {
    if (!SIGNUP) return j(403, { error: '目前不開放註冊' });
    if (tooMany('reg:' + ip, 5, 36e5) || tooMany('reg:*', 30, 864e5)) return j(429, { error: '註冊太頻繁,請稍後再試' });
    const name = String(body?.user || '').trim().toLowerCase(), pw = String(body?.password || '');
    if (!/^[a-z0-9._@-]{3,64}$/.test(name)) return j(400, { error: '帳號要 3–64 個字,只能用英數字和 . _ @ -' });
    if (pw.length < 8 || pw.length > 200) return j(400, { error: '密碼至少 8 個字' });
    if (findUser(u => u.name === name)) return j(409, { error: '這個帳號已經有人用了' });
    if (Object.keys(loadUsers()).length >= MAX_USERS) return j(403, { error: '帳號數已達上限' });
    const salt = randomBytes(16).toString('hex');
    hit('reg:' + ip); hit('reg:*');
    return signedIn(addUser({ name, salt, hash: hashPw(pw, salt).toString('hex') }));
  }
  if (p === '/api/login' && method === 'POST') {
    if (body?.credential) {
      if (!GCID) return j(503, { error: '伺服器沒有設定 Google 登入' });
      const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(body.credential));
      const t = r.ok ? await r.json() : {};
      if (t.aud !== GCID || String(t.email_verified) !== 'true' || !t.sub || !t.email) return j(401, { error: 'Google 登入驗證失敗' });
      let u = findUser(x => x.google === t.sub);
      if (!u) {
        if (!SIGNUP) return j(403, { error: '目前不開放註冊' });
        if (Object.keys(loadUsers()).length >= MAX_USERS) return j(403, { error: '帳號數已達上限' });
        if (tooMany('reg:' + ip, 5, 36e5) || tooMany('reg:*', 30, 864e5)) return j(429, { error: '註冊太頻繁,請稍後再試' });
        hit('reg:' + ip); hit('reg:*');
        u = addUser({ name: t.email.toLowerCase(), google: t.sub });
      }
      return signedIn(u);
    }
    const name = String(body?.user || '').trim().toLowerCase(), pw = String(body?.password || '');
    if (tooMany(name + '|' + ip) || tooMany('ip:' + ip, 40)) return j(429, { error: '嘗試太多次,請 10 分鐘後再試' });
    const u = findUser(x => x.name === name && x.hash);
    const good = u && timingSafeEqual(hashPw(pw, u.salt), Buffer.from(u.hash, 'hex'));
    if (!good) { hit(name + '|' + ip); hit('ip:' + ip); return j(401, { error: '帳號或密碼不對' }); }
    return signedIn(u);
  }
  const uid = checkSession(headers.authorization);
  if (!uid) return j(401, { error: 'unauthorized' });
  if (p === '/api/me') { const u = loadUsers()[uid]; return j(200, { name: u.name, mcp: u.mcp }); }
  if (!p.startsWith('/api/contents/')) return j(404, { error: 'not found' });
  return fsApi(userDir(uid), p.slice(5), { method, body });
}

// ---------- GitHub ----------
let token;
function getToken() {
  if (token) return token;
  token = process.env.SHOTDESK_TOKEN;
  if (!token) {
    const out = execFileSync('git', ['credential', 'fill'], { input: 'protocol=https\nhost=github.com\n\n', encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, stdio: ['pipe', 'pipe', 'ignore'] });
    token = /^password=(.+)$/m.exec(out)?.[1];
  }
  if (!token) throw new Error('找不到 GitHub token:請設定 SHOTDESK_TOKEN,或先在本機用 git 登入 GitHub');
  return token;
}
async function gh(p, { method = 'GET', body, raw = false, ok = [] } = {}) {
  if (DATA) {
    const uid = als.getStore();
    if (!uid) throw new Error('自架模式要從網址使用:/mcp/<你的金鑰>');
    const r = fsApi(userDir(uid), p, { method, body });
    if (!r.ok && !ok.includes(r.status)) throw new Error(`儲存 ${method} ${p} → ${r.status}`);
    return r;
  }
  if (!REPO) throw new Error('未設定 SHOTDESK_REPO(owner/repo)');
  const r = await fetch(`https://api.github.com/repos/${REPO}/${p}`, {
    method,
    headers: { Authorization: `Bearer ${getToken()}`, Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'shotdesk-mcp' },
    body: body && JSON.stringify(body),
  });
  if (!r.ok && !ok.includes(r.status)) throw new Error(`GitHub ${method} ${p} → ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r;
}
async function listFiles() {
  const r = await gh('contents/projects', { ok: [404] });
  return r.status === 404 ? [] : (await r.json()).filter(f => f.name.endsWith('.json')).map(f => ({ id: f.name.slice(0, -5), sha: f.sha }));
}
const loadById = async id => M.normalize(await (await gh(`contents/projects/${id}.json`, { raw: true })).json());
async function loadAll() { return Promise.all((await listFiles()).map(async f => ({ p: await loadById(f.id), sha: f.sha }))); }
async function open(ref) {
  const files = await listFiles();
  let f = files.find(x => x.id === ref);
  if (f) return { p: await loadById(f.id), sha: f.sha };
  const all = await Promise.all(files.map(async x => ({ p: await loadById(x.id), sha: x.sha })));
  const hits = all.filter(x => !x.p.deleted && x.p.name === ref);
  if (hits.length === 1) return hits[0];
  throw new Error(hits.length ? `有 ${hits.length} 個專案叫「${ref}」,請改用 id` : `找不到專案「${ref}」。可用:${all.filter(x => !x.p.deleted).map(x => `${x.p.name}(${x.p.id})`).join('、') || '(沒有專案)'}`);
}
async function write(p, sha, msg) {
  p.updatedAt = Date.now();
  await gh(`contents/projects/${p.id}.json`, { method: 'PUT', body: { message: `mcp: ${msg}`, content: Buffer.from(JSON.stringify(p)).toString('base64'), sha } });
}
let REMOTE = false; // 以 --http 對外提供服務時為 true
async function uploadImage(file) {
  // 網址模式的呼叫者在遠端,image_path 會變成讀取伺服器上的任意檔案,一律拒絕
  if (REMOTE) throw new Error('網址模式不支援 image_path(不能讀取伺服器上的檔案),請在網頁上傳圖片');
  const size = statSync(file).size;
  if (size > 8 * 1024 * 1024) throw new Error(`圖片太大(${(size / 1048576).toFixed(1)}MB,上限 8MB):${file}`);
  const id = M.uid();
  await gh(`contents/images/${id}.jpg`, { method: 'PUT', body: { message: `mcp: image ${id}`, content: readFileSync(file).toString('base64') } });
  return id;
}

// ---------- helpers ----------
const url = p => SITE ? `${SITE}/#/p/${p.id}/board` : undefined;
function col(p, ref) {
  const c = p.columns.find(x => x.key === ref) || p.columns.find(x => x.label === ref);
  if (!c) throw new Error(`沒有欄位「${ref}」。可用:${p.columns.map(x => `${x.label}(${x.key})`).join('、')}`);
  return c;
}
function shot(p, ref) {
  ref = String(ref);
  const nums = M.numbering(p);
  const r = p.rows.find(x => x.kind !== 'scene' && x.id === ref) || p.rows.find(x => x.kind !== 'scene' && nums.get(x.id) === ref);
  if (!r) throw new Error(`找不到鏡頭「${ref}」(可用鏡號 1–${M.shotsOf(p).length} 或鏡頭 id)`);
  return r;
}
function scene(p, ref) {
  ref = String(ref);
  const nos = M.sceneNos(p);
  const r = p.rows.find(x => x.kind === 'scene' && x.id === ref) || p.rows.find(x => x.kind === 'scene' && nos.get(x.id) === ref);
  if (!r) throw new Error(`找不到場「${ref}」(可用場號或場 id)`);
  return r;
}
const plan = (p, ref) => { const x = p.plans.find(q => q.id === ref) || p.plans.find(q => q.name === ref); if (!x) throw new Error(`找不到拍攝計畫「${ref}」。可用:${p.plans.map(q => q.name).join('、') || '(沒有)'}`); return x; };
async function applyShot(p, r, spec) {
  for (const [k, v] of Object.entries(spec.cells || {})) {
    const c = col(p, k);
    if (c.type === 'image') throw new Error(`「${c.label}」是圖片欄,請用 image_path`);
    r.c[c.key] = v == null ? '' : String(v);
    c.visible = true;
  }
  if (spec.image_path) { const c = col(p, spec.image_column || 'image'); r.c[c.key] = await uploadImage(spec.image_path); c.visible = true; }
  if (spec.clear_image) r.c[col(p, spec.image_column || 'image').key] = '';
  if ('plan' in spec) r.plan = spec.plan ? plan(p, spec.plan).id : null;
  if ('done' in spec) r.done = !!spec.done;
  if ('no' in spec) { r.no = String(spec.no ?? ''); if (r.no) p.settings.customNo = true; }
}
function view(p) {
  const nums = M.numbering(p), snos = M.sceneNos(p);
  const imgKeys = new Set(p.columns.filter(c => c.type === 'image').map(c => c.key));
  return {
    id: p.id, name: p.name, url: url(p), deleted: !!p.deleted,
    totals: { shots: M.shotsOf(p).length, duration_sec: M.totalDur(p.rows) },
    settings: { font: p.settings.font, ratio: p.settings.ratio, fit: p.settings.fit, align: p.settings.align, customNo: p.settings.customNo, rowH: p.settings.rowH ?? null },
    columns: p.columns.map(c => ({ key: c.key, label: c.label, type: c.type, visible: c.visible, width: c.width, ...(c.type === 'select' ? { options: c.options } : {}) })),
    scene_tags: p.sceneTags.map(t => ({ key: t.key, label: t.label, options: t.options })),
    rows: p.rows.map(r => r.kind === 'scene'
      ? { type: 'scene', id: r.id, no: snos.get(r.id), title: r.title, tags: r.tags }
      : { type: 'shot', id: r.id, no: nums.get(r.id),
          cells: Object.fromEntries(Object.entries(r.c).filter(([k, v]) => v !== '' && v != null && !imgKeys.has(k))),
          images: Object.fromEntries(Object.entries(r.c).filter(([k, v]) => v && imgKeys.has(k))),
          plan: p.plans.find(q => q.id === r.plan)?.name ?? null, done: !!r.done }),
    plans: p.plans, call_sheet: p.call,
  };
}
const done = (p, text) => ({ ok: true, project: p.name, id: p.id, url: url(p), shots: M.shotsOf(p).length, result: text });

// ---------- tools ----------
const S = (props, required = []) => ({ type: 'object', properties: props, required });
const PROJECT = { type: 'string', description: '專案 id 或專案名稱' };
const SHOTSPEC = {
  cells: { type: 'object', description: '欄位值,鍵用欄位 key 或顯示名稱。內建欄:size 景別、dur 時長(秒)、content 內容、note 備註、scene 場景預期、sound 聲音、angle 攝影機角度、move 運鏡、rig 攝影機裝備、lens 鏡頭焦段。寫入隱藏欄會自動顯示該欄', additionalProperties: true },
  image_path: { type: 'string', description: '本機圖片檔的絕對路徑,會上傳並放進畫面欄' },
  image_column: { type: 'string', description: '圖片欄 key,預設 image(畫面),另有 ref(參考)' },
};
const tools = {
  list_projects: {
    description: '列出 ShotDesk 所有分鏡專案(id、名稱、鏡頭數、總時長、更新時間)。',
    schema: S({ include_deleted: { type: 'boolean', description: '是否包含回收桶裡的專案' } }),
    run: async a => (await loadAll()).filter(x => a.include_deleted || !x.p.deleted).sort((x, y) => y.p.updatedAt - x.p.updatedAt)
      .map(({ p }) => ({ id: p.id, name: p.name, url: url(p), shots: M.shotsOf(p).length, duration_sec: M.totalDur(p.rows), plans: p.plans.length, deleted: !!p.deleted, updated: new Date(p.updatedAt).toISOString() })),
  },
  get_project: {
    description: '讀取一個專案的完整內容:欄位定義、所有鏡頭與分場(依順序)、拍攝計畫、拍攝通告。修改前先用這個看現況與欄位 key。',
    schema: S({ project: PROJECT }, ['project']),
    run: async a => view((await open(a.project)).p),
  },
  create_project: {
    description: '建立新的分鏡專案,可同時給一批鏡頭。',
    schema: S({ name: { type: 'string' }, template: { type: 'string', enum: ['simple', 'full'], description: 'simple=畫面/景別/時長/內容/備註;full=全部 12 欄' },
      shots: { type: 'array', description: '初始鏡頭,依序', items: S(SHOTSPEC) } }, ['name']),
    run: async a => {
      const p = M.normalize({ id: M.uid(), name: a.name, mark: '', createdAt: Date.now(), updatedAt: Date.now(), deleted: 0, columns: M.DEFAULT_COLS(a.template === 'full'), rows: [], plans: [] });
      for (const spec of a.shots || []) { const r = M.newRow(); await applyShot(p, r, spec); p.rows.push(r); }
      if (!p.rows.length) p.rows.push(M.newRow());
      await write(p, undefined, `create ${p.name}`);
      return done(p, '已建立專案');
    },
  },
  update_project: {
    description: '改專案名稱、分鏡設定,或移到回收桶 / 還原。',
    schema: S({ project: PROJECT, name: { type: 'string' },
      settings: S({ font: { type: 'string', enum: ['s', 'l'] }, ratio: { type: 'string', description: '圖片比例,如 16/9、9/16、4/3、1/1、2.39/1' }, fit: { type: 'string', enum: ['contain', 'cover'] }, align: { type: 'string', enum: ['center', 'left', 'lefttop'] }, customNo: { type: 'boolean' }, rowH: { type: ['number', 'null'], description: '列高(px),null=自動' } }),
      deleted: { type: 'boolean', description: 'true=移到回收桶,false=還原' } }, ['project']),
    run: async a => {
      const { p, sha } = await open(a.project);
      if (a.name) p.name = a.name;
      if (a.settings) { Object.assign(p.settings, a.settings); if (a.settings.rowH === null) delete p.settings.rowH; }
      if ('deleted' in a) p.deleted = a.deleted ? Date.now() : 0;
      await write(p, sha, `update ${p.name}`);
      return done(p, '已更新專案');
    },
  },
  add_shots: {
    description: '新增一個或多個鏡頭。預設加在最後;可指定插在某個鏡頭或某一場之後。',
    schema: S({ project: PROJECT, shots: { type: 'array', items: S(SHOTSPEC), minItems: 1 },
      after: { type: 'string', description: '插在這個鏡頭(鏡號或 id)之後' }, in_scene: { type: 'string', description: '加到這一場(場號或 id)的最後' }, at_start: { type: 'boolean' } }, ['project', 'shots']),
    run: async a => {
      const { p, sha } = await open(a.project);
      let at = p.rows.length;
      if (a.at_start) at = 0;
      else if (a.after) at = p.rows.indexOf(shot(p, a.after)) + 1;
      else if (a.in_scene) { at = p.rows.indexOf(scene(p, a.in_scene)) + 1; while (at < p.rows.length && p.rows[at].kind !== 'scene') at++; }
      const rows = [];
      for (const spec of a.shots) { const r = M.newRow(); await applyShot(p, r, spec); rows.push(r); }
      p.rows.splice(at, 0, ...rows);
      await write(p, sha, `add ${rows.length} shots`);
      const nums = M.numbering(p);
      return done(p, { added: rows.map(r => ({ id: r.id, no: nums.get(r.id) })) });
    },
  },
  update_shots: {
    description: '修改現有鏡頭:欄位值、圖片、所屬拍攝計畫、是否已拍完、自訂鏡號。一次可改多個。',
    schema: S({ project: PROJECT, updates: { type: 'array', minItems: 1, items: S({ shot: { type: 'string', description: '鏡號或鏡頭 id' }, ...SHOTSPEC,
      clear_image: { type: 'boolean' }, plan: { type: ['string', 'null'], description: '拍攝計畫名稱或 id;null=移回未規劃' }, done: { type: 'boolean' }, no: { type: 'string', description: '自訂鏡號(會開啟自訂編號)' } }, ['shot']) } }, ['project', 'updates']),
    run: async a => {
      const { p, sha } = await open(a.project);
      const targets = a.updates.map(u => [shot(p, u.shot), u]); // 先全部解析,鏡號才不會因修改而位移
      for (const [r, u] of targets) await applyShot(p, r, u);
      await write(p, sha, `update ${targets.length} shots`);
      return done(p, `已更新 ${targets.length} 個鏡頭`);
    },
  },
  delete_shots: {
    description: '刪除鏡頭。',
    schema: S({ project: PROJECT, shots: { type: 'array', items: { type: 'string' }, minItems: 1, description: '鏡號或鏡頭 id' } }, ['project', 'shots']),
    run: async a => {
      const { p, sha } = await open(a.project);
      const ids = new Set(a.shots.map(s => shot(p, s).id));
      p.rows = p.rows.filter(r => !ids.has(r.id));
      await write(p, sha, `delete ${ids.size} shots`);
      return done(p, `已刪除 ${ids.size} 個鏡頭`);
    },
  },
  move_shots: {
    description: '移動鏡頭順序。不給 before / after 就移到最後。',
    schema: S({ project: PROJECT, shots: { type: 'array', items: { type: 'string' }, minItems: 1 }, before: { type: 'string', description: '移到這個鏡頭之前' }, after: { type: 'string', description: '移到這個鏡頭之後' }, in_scene: { type: 'string', description: '移到這一場的最後' } }, ['project', 'shots']),
    run: async a => {
      const { p, sha } = await open(a.project);
      const moving = a.shots.map(s => shot(p, s));
      const anchor = a.before ? shot(p, a.before) : a.after ? shot(p, a.after) : a.in_scene ? scene(p, a.in_scene) : null;
      if (moving.includes(anchor)) throw new Error('目標位置不能是被移動的鏡頭');
      p.rows = p.rows.filter(r => !moving.includes(r));
      let at = p.rows.length;
      if (a.before) at = p.rows.indexOf(anchor);
      else if (a.after) at = p.rows.indexOf(anchor) + 1;
      else if (a.in_scene) { at = p.rows.indexOf(anchor) + 1; while (at < p.rows.length && p.rows[at].kind !== 'scene') at++; }
      p.rows.splice(at, 0, ...moving);
      await write(p, sha, `move ${moving.length} shots`);
      return done(p, `已移動 ${moving.length} 個鏡頭`);
    },
  },
  edit_scenes: {
    description: '新增、修改、刪除分場。場是容器:場之後到下一場之前的鏡頭屬於它。標籤 key:period 時段、inout 內外景、place 場地、cast 演員、costume 服裝、makeup 化妝、props 道具。',
    schema: S({ project: PROJECT, ops: { type: 'array', minItems: 1, items: S({ op: { type: 'string', enum: ['add', 'update', 'delete'] }, scene: { type: 'string', description: 'update/delete 用:場號或場 id' },
      title: { type: 'string' }, tags: { type: 'object', additionalProperties: { type: 'string' } }, before_shot: { type: 'string', description: 'add 用:場從這個鏡頭開始;不給就加在最後' }, collapsed: { type: 'boolean' }, with_shots: { type: 'boolean', description: 'delete 用:連同場內鏡頭一起刪' } }, ['op']) } }, ['project', 'ops']),
    run: async a => {
      const { p, sha } = await open(a.project);
      const tagKey = k => { const t = p.sceneTags.find(x => x.key === k || x.label === k); if (!t) throw new Error(`沒有場標籤「${k}」。可用:${p.sceneTags.map(x => `${x.label}(${x.key})`).join('、')}`); return t.key; };
      for (const o of a.ops) {
        if (o.op === 'add') {
          const r = M.newRow('scene'); r.title = o.title || '';
          for (const [k, v] of Object.entries(o.tags || {})) r.tags[tagKey(k)] = v;
          p.rows.splice(o.before_shot ? p.rows.indexOf(shot(p, o.before_shot)) : p.rows.length, 0, r);
        } else {
          const r = scene(p, o.scene), i = p.rows.indexOf(r);
          if (o.op === 'update') {
            if ('title' in o) r.title = o.title;
            if ('collapsed' in o) r.collapsed = !!o.collapsed;
            for (const [k, v] of Object.entries(o.tags || {})) r.tags[tagKey(k)] = v;
          } else { let n = 1; if (o.with_shots) while (i + n < p.rows.length && p.rows[i + n].kind !== 'scene') n++; p.rows.splice(i, n); }
        }
      }
      await write(p, sha, `edit scenes`);
      return done(p, `已套用 ${a.ops.length} 個分場操作`);
    },
  },
  edit_columns: {
    description: '新增自訂欄、改欄名 / 顯示隱藏 / 寬度 / 選項 / 類型、刪除自訂欄、調整欄順序。',
    schema: S({ project: PROJECT, ops: { type: 'array', minItems: 1, items: S({ op: { type: 'string', enum: ['add', 'update', 'delete', 'move'] }, column: { type: 'string', description: 'update/delete/move 用:欄位 key 或顯示名稱' },
      label: { type: 'string' }, type: { type: 'string', enum: ['text', 'select', 'number'] }, options: { type: 'array', items: { type: 'string' } }, visible: { type: 'boolean' }, width: { type: 'number', description: 'px,最小 60' }, to: { type: 'number', description: 'move 用:新位置(0 起算)' } }, ['op']) } }, ['project', 'ops']),
    run: async a => {
      const { p, sha } = await open(a.project);
      const out = [];
      for (const o of a.ops) {
        if (o.op === 'add') { const c = { key: 'x' + M.uid(), label: o.label || '自訂欄', type: o.type || 'text', visible: o.visible ?? true, custom: true, width: Math.max(60, o.width || 100), options: o.options || [] }; p.columns.push(c); out.push({ added: c.key, label: c.label }); continue; }
        const c = col(p, o.column);
        if (o.op === 'update') {
          if (o.label) c.label = o.label;
          if ('visible' in o) c.visible = !!o.visible;
          if (o.width) c.width = Math.max(60, o.width);
          if (o.options) c.options = o.options;
          if (o.type) { if (c.type === 'image') throw new Error('圖片欄不能改類型'); c.type = o.type; }
        } else if (o.op === 'delete') {
          if (!c.custom) throw new Error(`「${c.label}」是內建欄,只能隱藏(visible:false)`);
          p.columns.splice(p.columns.indexOf(c), 1); p.rows.forEach(r => delete r.c[c.key]);
        } else if (o.op === 'move') { p.columns.splice(p.columns.indexOf(c), 1); p.columns.splice(Math.max(0, Math.min(o.to ?? 0, p.columns.length)), 0, c); }
      }
      await write(p, sha, `edit columns`);
      return done(p, { applied: a.ops.length, ...(out.length ? { columns: out } : {}) });
    },
  },
  edit_plans: {
    description: '新增、修改、刪除拍攝計畫。把鏡頭排進計畫請用 update_shots 的 plan。',
    schema: S({ project: PROJECT, ops: { type: 'array', minItems: 1, items: S({ op: { type: 'string', enum: ['add', 'update', 'delete'] }, plan: { type: 'string', description: 'update/delete 用:計畫名稱或 id' },
      name: { type: 'string', description: '拍攝場次名稱' }, period: { type: 'string', description: '時段,如 白天 / 夜晚' }, inout: { type: 'string', description: '內景 / 外景 / 內外景' }, date: { type: 'string', description: 'YYYY-MM-DD' }, time: { type: 'string', description: 'HH:MM' }, place: { type: 'string' } }, ['op']) } }, ['project', 'ops']),
    run: async a => {
      const { p, sha } = await open(a.project);
      const F = ['name', 'period', 'inout', 'date', 'time', 'place'];
      for (const o of a.ops) {
        if (o.op === 'add') { if (!o.name) throw new Error('新增計畫需要 name'); p.plans.push({ id: M.uid(), ...Object.fromEntries(F.map(k => [k, o[k] || ''])) }); continue; }
        const x = plan(p, o.plan);
        if (o.op === 'update') F.forEach(k => { if (k in o) x[k] = o[k]; });
        else { p.plans.splice(p.plans.indexOf(x), 1); p.rows.forEach(r => { if (r.plan === x.id) r.plan = null; }); }
      }
      await write(p, sha, `edit plans`);
      return done(p, { plans: p.plans.map(x => x.name) });
    },
  },
  update_call_sheet: {
    description: '填寫拍攝通告。只需給要改的欄位。',
    schema: S({ project: PROJECT, title: { type: 'string' }, date: { type: 'string', description: 'YYYY-MM-DD' }, first: { type: 'string', description: '第一鏡時間 HH:MM' }, place: { type: 'string' }, weather: { type: 'string' }, note: { type: 'string' },
      meet: { type: 'string', description: '集合時間 HH:MM' }, meetPlace: { type: 'string' }, meal: { type: 'string' }, traffic: { type: 'string' }, notice: { type: 'string', description: '注意事項' },
      crew: { type: 'array', description: '整份人員表(會取代原本的)', items: S({ role: { type: 'string' }, name: { type: 'string' } }, ['role', 'name']) },
      schedule: { type: 'array', description: '整份日程(會取代原本的)', items: S({ time: { type: 'string' }, item: { type: 'string' } }, ['time', 'item']) },
      plans: { type: 'array', items: { type: 'string' }, description: '這張通告包含的拍攝計畫(名稱或 id)' }, appendPlans: { type: 'boolean', description: '匯出時是否附上鏡頭表' } }, ['project']),
    run: async a => {
      const { p, sha } = await open(a.project);
      for (const k of ['title', 'date', 'first', 'place', 'weather', 'note', 'meet', 'meetPlace', 'meal', 'traffic', 'notice', 'crew', 'schedule', 'appendPlans']) if (k in a) p.call[k] = a[k];
      if (a.plans) p.call.planIds = a.plans.map(x => plan(p, x).id);
      await write(p, sha, `update call sheet`);
      return done(p, '已更新拍攝通告');
    },
  },
  export_project: {
    description: '把分鏡表輸出成文字(markdown 表格、csv 或完整 json),只含顯示中的非圖片欄。',
    schema: S({ project: PROJECT, format: { type: 'string', enum: ['markdown', 'csv', 'json'] } }, ['project']),
    run: async a => {
      const { p } = await open(a.project);
      if (a.format === 'json') return p;
      const cols = p.columns.filter(c => c.visible && c.type !== 'image'), nums = M.numbering(p), snos = M.sceneNos(p);
      const head = ['鏡號', ...cols.map(c => c.label)];
      if (a.format === 'csv') { const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`; return [head.map(q).join(','), ...p.rows.map(r => r.kind === 'scene' ? q(`${snos.get(r.id)} ${p.settings.sceneSuffix} ${r.title}`) : [nums.get(r.id), ...cols.map(c => r.c[c.key])].map(q).join(','))].join('\n'); }
      const cell = v => String(v ?? '').replace(/\|/g, '\\|').replace(/\n/g, '<br>');
      return [`# ${p.name}`, '', `${M.shotsOf(p).length} 個鏡頭 · 總時長 ${M.totalDur(p.rows)} 秒`, '', `| ${head.join(' | ')} |`, `|${head.map(() => ' --- ').join('|')}|`,
        ...p.rows.map(r => r.kind === 'scene' ? `| **${snos.get(r.id)} ${p.settings.sceneSuffix} ${cell(r.title)}** |${cols.map(() => ' ').join('|')}|` : `| ${[nums.get(r.id), ...cols.map(c => cell(r.c[c.key]))].join(' | ')} |`)].join('\n');
    },
  },
};

// ---------- JSON-RPC ----------
async function handle(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
  const reply = result => m.id === undefined ? null : { jsonrpc: '2.0', id: m.id, result };
  try {
    if (m.method === 'initialize') return reply({ protocolVersion: m.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'shotdesk', version: '1.0.0' },
      instructions: 'ShotDesk 分鏡台的資料介面。先 list_projects / get_project 看現況與欄位 key,再用 add_shots、update_shots 等修改。鏡頭可用鏡號或 id 指定;一次呼叫內多筆操作會合併成一次存檔。改完後網頁約 30 秒內自動更新。' });
    if (m.method === 'ping') return reply({});
    if (m.method === 'tools/list') return reply({ tools: Object.entries(tools).map(([name, t]) => ({ name, description: t.description, inputSchema: t.schema })) });
    if (m.method === 'tools/call') {
      const t = tools[m.params?.name];
      if (!t) return reply({ content: [{ type: 'text', text: `沒有這個工具:${m.params?.name}` }], isError: true });
      try {
        const out = await t.run(m.params.arguments || {});
        return reply({ content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out, null, 1) }] });
      } catch (e) { return reply({ content: [{ type: 'text', text: `錯誤:${e.message}` }], isError: true }); }
    }
    return m.id === undefined ? null : { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `Method not found: ${m.method}` } };
  } catch (e) { return m.id === undefined ? null : { jsonrpc: '2.0', id: m.id, error: { code: -32603, message: e.message } }; }
}

/* 網址模式(Streamable HTTP,無狀態):POST JSON-RPC → JSON 回應。
   設了 SHOTDESK_KEY 就必須帶 Authorization: Bearer <key>,或把 key 放在網址路徑最後一段。 */
export async function handleHttp(method, urlPath, headers, bodyText) {
  const key = process.env.SHOTDESK_KEY;
  const json = (status, obj) => ({ status, headers: { 'content-type': 'application/json' }, body: obj === undefined ? '' : JSON.stringify(obj) });
  const run = async () => {
    if (method !== 'POST') return json(405, { error: 'POST only' });
    let msg; try { msg = JSON.parse(bodyText); } catch { return json(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    const out = Array.isArray(msg) ? (await Promise.all(msg.map(handle))).filter(Boolean) : await handle(msg);
    return out == null || (Array.isArray(out) && !out.length) ? json(202) : json(200, out);
  };
  if (DATA) {  // 自架模式:金鑰是每個帳號自己的,決定讀寫誰的資料
    const k = (headers.authorization || '').replace(/^Bearer /, '') || urlPath.split('?')[0].split('/').filter(Boolean).at(-1);
    const u = k && k !== 'mcp' && findUser(x => x.mcp === k);
    return u ? als.run(u.id, run) : json(401, { error: 'unauthorized' });
  }
  // 對外監聽時一定要有存取金鑰,避免任何人都能改資料
  if (!key && (process.env.HOST || '127.0.0.1') !== '127.0.0.1') return json(503, { error: 'SHOTDESK_KEY 未設定,MCP 已停用' });
  if (key && headers.authorization !== `Bearer ${key}` && urlPath.split('?')[0].split('/').filter(Boolean).at(-1) !== key) return json(401, { error: 'unauthorized' });
  return run();
}

const httpAt = process.argv.indexOf('--http');
if (httpAt > 0) {
  const { createServer } = await import('node:http');
  const port = Number(process.argv[httpAt + 1]) || 8787;
  REMOTE = true;
  // 同一個埠也提供網站本身(只給白名單內的靜態檔),方便整包放在 NAS 上
  const root = path.join(here, '..');
  const STATIC = { '/': 'index.html', '/index.html': 'index.html', '/style.css': 'style.css', '/model.js': 'model.js', '/app.js': 'app.js', '/views.js': 'views.js', '/logo.svg': 'logo.svg', '/apple-touch-icon.png': 'apple-touch-icon.png' };
  const TYPES = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', svg: 'image/svg+xml', png: 'image/png' };
  const host = process.env.HOST || '127.0.0.1';
  const SEC = {
    'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer',
    'strict-transport-security': 'max-age=31536000',
    'content-security-policy': "default-src 'self'; script-src 'self' https://accounts.google.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' blob: data: https:; connect-src 'self' https://accounts.google.com https://api.github.com; frame-src https://accounts.google.com; frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
  };
  process.on('unhandledRejection', e => console.error('unhandledRejection', e?.message || e));
  const serve = async (req, res) => {
    for (const [k, v] of Object.entries(SEC)) res.setHeader(k, v);
    req.headers['x-peer'] = req.socket.remoteAddress || '';
    const p = req.url.split('?')[0];
    if (p === '/mcp' || p.startsWith('/mcp/')) {
      let body = ''; for await (const c of req) { body += c; if (body.length > 4e6) { res.writeHead(413); return res.end(); } }
      const r = await handleHttp(req.method, req.url, req.headers, body);
      res.writeHead(r.status, r.headers); return res.end(r.body);
    }
    if (p.startsWith('/api/')) {
      let body = ''; for await (const c of req) { body += c; if (body.length > 40e6) { res.writeHead(413); return res.end(); } }
      const r = await handleApi(req.method, p, req.headers, body).catch(e => new Response(JSON.stringify({ error: e.message }), { status: 500 }));
      res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'application/json', 'cache-control': 'no-store' });
      return res.end(Buffer.from(await r.arrayBuffer()));
    }
    const f = STATIC[p];
    if (!f || req.method !== 'GET') { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': TYPES[f.split('.').pop()],'cache-control': 'no-cache' });
    res.end(readFileSync(path.join(root, f)));
  };
  createServer((req, res) => serve(req, res).catch(e => { console.error('request failed', e?.message || e); if (!res.headersSent) res.writeHead(500); res.end(); })).listen(port, host, () => console.error(`shotdesk  site http://${host}:${port}/  mcp http://${host}:${port}/mcp`));
} else if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  createInterface({ input: process.stdin }).on('line', async line => {
    if (!line.trim()) return;
    let m; try { m = JSON.parse(line); } catch { return; }
    const out = await handle(m);
    if (out) process.stdout.write(JSON.stringify(out) + '\n');
  });
}
