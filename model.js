'use strict';
/* ShotDesk 分鏡台 — 資料模型。瀏覽器與 mcp/server.mjs 共用,不可使用 DOM / localStorage。 */
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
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

