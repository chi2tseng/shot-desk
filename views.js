'use strict';
/* ShotDesk 分鏡台 — 畫面:分鏡製作、故事板、拍攝計畫、拍攝通告、匯出。 */

// ====================== 分鏡製作 ======================
const selected = new Set();
const batch = { on: false, sel: new Set(), anchor: null };
let armed = null; // 已點一次、等待上傳或貼上的畫面格 "rowId|key"
const S0W = 90; // 排序欄寬

const ROW_COLORS = ['', '#fde4e4', '#fdebd3', '#fdf6c8', '#e3f5df', '#dcf3f4', '#e1e9fd', '#ebe5fb', '#f9e2f0', '#e6e8ec'];
// 篩選(只影響畫面,不存檔):同一組內任一符合,不同組之間都要符合;hide = 改成隱藏符合的
const filt = { pid: null, hide: false, bg: new Set(), cols: {} };
const filtCount = () => filt.bg.size + Object.values(filt.cols).reduce((a, x) => a + x.size, 0);
const filtPass = r => {
  if (r.kind === 'scene' || !filtCount()) return true;
  const m = (!filt.bg.size || filt.bg.has(r.bg || '')) && Object.entries(filt.cols).every(([k, x]) => !x.size || x.has(r.c[k] || ''));
  return filt.hide ? !m : m;
};
function viewBoard(p) {
  if (filt.pid !== p.id) { filt.pid = p.id; filt.hide = false; filt.bg.clear(); filt.cols = {}; }
  const cols = p.columns.filter(c => c.visible);
  const nums = numbering(p), snos = sceneNos(p), s = p.settings;
  [...selected].forEach(id => p.rows.some(r => r.id === id && filtPass(r)) || selected.delete(id));
  const shown = () => shotsOf(p).filter(filtPass);
  const old = $('.tablewrap', main), keep = old ? [old.scrollLeft, old.scrollTop] : [0, 0];
  const mob = isMob(), S0 = mob ? 0 : S0W; // 手機不顯示排序欄(改用勾選後的工具列移動)
  const total = S0 + s.noWidth + cols.reduce((a, c) => a + c.width, 0) + (mob ? 24 : 60);
  const redraw = () => viewBoard(p);
  const rowOf = el => p.rows.find(r => r.id === el.closest('tr[data-id]')?.dataset.id);
  const sceneCount = r => { let n = 0; for (let i = p.rows.indexOf(r) + 1; i < p.rows.length && p.rows[i].kind !== 'scene'; i++) n++; return n; };

  const allSelected = () => { const a = shown(); return a.length > 0 && a.every(r => selected.has(r.id)); };
  const selAllHTML = () => selected.size && !batch.on ? `<button class="selc ${allSelected() ? 'on' : ''}" data-act="selall">${allSelected() ? icon('check') : ''}</button>` : '';
  const selbarHTML = () => selected.size ? `<div class="selbar"><b>已選中 ${selected.size} 個項目</b><button data-act="selins">${icon('playlist_add')}插入鏡頭</button><button data-act="selmove">${icon('low_priority')}移動鏡頭</button><button data-act="seldup">${icon('content_copy')}複製鏡頭</button><button data-act="selbg">${icon('format_color_fill')}底色</button><button data-act="seldel">${icon('delete')}刪除鏡頭</button><button data-act="selnone">${icon('block')}取消選擇</button></div>` : '';
  // 只有「選取狀態」變了:就地改樣式,不重畫整張表(鏡頭多時整張重畫會卡住畫面)
  const resel = () => {
    $$('tr.shot', main).forEach(tr => {
      const on = selected.has(tr.dataset.id);
      if (tr.classList.contains('sel') === on) return;
      tr.classList.toggle('sel', on);
      const b = $('.selc', tr); if (b) { b.classList.toggle('on', on); b.innerHTML = on ? icon('check') : ''; }
    });
    const th = $('th.s1', main); $('.selc', th)?.remove(); th.insertAdjacentHTML('afterbegin', selAllHTML());
    $('.selbar', main)?.remove(); main.insertAdjacentHTML('beforeend', selbarHTML());
  };

  const cellHTML = (col, r) => {
    const v = r.c[col.key];
    if (batch.on) {
      const on = batch.sel.has(r.id + '|' + col.key) ? 'on' : '';
      return `<td class="bc ${on}" data-key="${col.key}">${col.type === 'image' ? (v ? `<div class="frame"><img data-img="${v}"></div>` : `<div class="frame dim">${icon('add')}</div>`) : `<div class="bt">${esc(v)}</div>`}</td>`;
    }
    if (col.type === 'image') {
      const isArmed = armed === r.id + '|' + col.key;
      return `<td class="c-image"><div class="frame ${isArmed ? 'armed' : ''}" data-key="${col.key}">${v
        ? `<img data-img="${v}"><div class="fa"><button data-act="imgpick" title="更換">${icon('swap_horiz')}</button><button data-act="imgdel" title="移除">${icon('close')}</button></div>`
        : isArmed ? '<small>點擊上傳圖片<br>或使用鍵盤貼上圖片</small>' : icon('add')}</div></td>`;
    }
    if (col.type === 'text') return `<td><textarea rows="1" data-key="${col.key}" placeholder="輸入內容">${esc(v)}</textarea></td>`;
    if (col.type === 'number') return `<td><input type="number" min="0" step="0.5" data-key="${col.key}" value="${esc(v)}" placeholder="輸入內容"></td>`;
    return `<td><input type="text" class="selinp" data-key="${col.key}" value="${esc(v)}" placeholder="輸入內容" autocomplete="off"></td>`;
  };
  let hide = false, zebra = 0;
  const rowsHTML = p.rows.map(r => {
    if (r.kind === 'scene') {
      hide = r.collapsed; zebra = 0;
      return `<tr class="scene" data-id="${r.id}"><td colspan="${cols.length + 3}"><div class="sh">
        <button class="sbtn" data-act="collapse" title="收合 / 展開">${icon(r.collapsed ? 'chevron_right' : 'expand_more')}</button>
        <span class="ms handle" draggable="true" title="拖曳排序">drag_handle</span>
        ${s.sceneAuto ? `<b class="sno">${esc(snos.get(r.id))} ${esc(s.sceneSuffix)}</b>` : `<input class="snoin" data-sno value="${esc(r.sceneNo)}" placeholder="${esc(snos.get(r.id))}"><b class="sno">${esc(s.sceneSuffix)}</b>`}
        <input class="stitle" data-title placeholder="未命名" value="${esc(r.title)}">
        <span class="scount">${sceneCount(r)}</span><span class="grow"></span>
        ${p.sceneTags.map(t => `<input class="chip" data-tag="${t.key}" placeholder="${esc(t.label)}" value="${esc(r.tags[t.key])}" autocomplete="off">`).join('')}
        ${batch.on ? '' : `<button class="sbtn" data-act="sceneadd" title="在此場新增鏡頭">${icon('add')}</button><button class="sbtn" data-act="scenemenu">${icon('more_horiz')}</button>`}
      </div></td></tr>`;
    }
    if (hide || !filtPass(r)) return '';
    zebra++;
    const sel = selected.has(r.id);
    return `<tr data-id="${r.id}" class="shot ${zebra % 2 ? '' : 'odd'} ${sel ? 'sel' : ''} ${r.bg ? 'hasbg' : ''}" ${r.bg ? `style="--rowbg:${esc(r.bg)}"` : ''}>
      <td class="sticky s0">${batch.on ? '' : `<button class="ins top" data-act="insbefore" title="向前插入">${icon('add')}</button><button class="ins bot" data-act="insafter" title="向後插入">${icon('add')}</button>`}<span class="handle rnd" draggable="true" title="拖曳排序">${icon('menu')}</span><i class="rzh" title="拖曳調整列高,雙擊還原自動高度"></i></td>
      <td class="sticky s1 no">${batch.on ? '' : `<button class="selc ${sel ? 'on' : ''}" data-act="togglesel">${sel ? icon('check') : ''}</button>`}${s.customNo && !batch.on ? `<input type="text" data-no value="${esc(r.no)}" placeholder="${nums.get(r.id)}">` : nums.get(r.id)}</td>
      ${cols.map(c => cellHTML(c, r)).join('')}<td></td></tr>`;
  }).join('');

  main.innerHTML = `
    <div class="toolbar">${batch.on ? '<h2>批次編輯模式</h2>' : `<h2>製作分鏡</h2>
      <div class="split"><button class="btn primary" data-act="add">${icon('add')}新建</button><button class="btn primary" data-act="addmenu">${icon('expand_more')}</button></div>
      <span class="grow"></span>
      <button class="btn ${filtCount() ? 'filt-on' : ''}" data-act="filter">${icon('filter_list')}篩選${filtCount() ? ` ${filtCount()}` : ''}</button>
      <button class="btn dsk" data-act="batch">${icon('edit_square')}批次模式</button>
      <button class="btn dsk" data-act="selmenu">${icon('select')}選擇${icon('arrow_drop_down')}</button>
      <button class="btn dsk" data-act="settings">${icon('format_list_bulleted')}分鏡設定${icon('arrow_drop_down')}</button>
      <button class="btn dsk" data-act="columns">${icon('settings')}欄位設定</button>
      <button class="btn mob" data-act="msettings">${icon('tune')}設定</button>`}
    </div>
    <div class="tablewrap ${batch.on ? 'batchmode' : ''}"><table class="board fs-${s.font} al-${s.align} ${s.rowH ? 'hasrowh' : ''}" style="width:${total}px;--ratio:${s.ratio};--fit:${s.fit};--s1:${S0}px;${s.rowH ? `--rowh:${s.rowH}px;` : ''}${mob ? `zoom:${mzoom()}` : ''}">
      <colgroup><col style="width:${S0}px"><col style="width:${s.noWidth}px">${cols.map(c => `<col style="width:${c.width}px">`).join('')}<col style="width:${mob ? 24 : 60}px"></colgroup>
      <thead><tr>
        <th class="sticky s0">排序</th>
        <th class="sticky s1" data-col="__no">${selAllHTML()}鏡號<i class="rz"></i></th>
        ${cols.map(c => `<th data-col="${c.key}"><span class="hl">${esc(c.label)}</span>${batch.on ? '' : `<button class="hbtn" data-act="colmenu">${icon('expand_more')}</button>`}<i class="rz"></i></th>`).join('')}
        <th>${batch.on ? '' : `<button class="hadd" data-act="addcol" title="新增自訂欄">${icon('add')}</button>`}</th>
      </tr></thead>
      <tbody>${rowsHTML}</tbody>
    </table></div>
    <div class="foot"></div>
    ${batch.on ? `<div class="hints"><span><kbd>左鍵</kbd>單選儲存格</span><span><kbd>Ctrl</kbd><kbd>左鍵</kbd>多選 / 反選</span><span><kbd>Shift</kbd><kbd>左鍵</kbd>範圍選取</span><span><kbd>Esc</kbd>退出批次編輯</span></div>
      <div class="selbar"><b>已選中 ${batch.sel.size} 個儲存格</b><button data-act="binput">${icon('edit_note')}批次輸入</button><button data-act="bpaste">${icon('content_paste')}批次貼上</button><button data-act="bclear">${icon('delete')}清空內容</button><button data-act="bexit">${icon('block')}退出批次編輯</button></div>`
    : selbarHTML()}`;
  hydrate(main);
  const wrap = $('.tablewrap', main);
  wrap.scrollLeft = keep[0]; wrap.scrollTop = keep[1];
  const foot = () => { $('.foot', main).innerHTML = `${filtCount() ? `<span>篩選後顯示 <b>${shown().length}</b></span>` : ''}<span>鏡頭總數 <b>${shotsOf(p).length}</b></span><span>總時長 <b>${fmtDur(totalDur(p.rows))}</b></span>`; };
  foot();

  const addShots = (n, at = p.rows.length) => { p.rows.splice(at, 0, ...Array.from({ length: n }, () => newRow())); save(p); redraw(); };
  const setImg = async (row, key, file) => { row.c[key] = await storeImage(file); armed = null; save(p); redraw(); };
  const addImageShots = async files => {
    for (const f of files.filter(f => f.type.startsWith('image/'))) { const r = newRow(); r.c.image = await storeImage(f); p.rows.push(r); }
    save(p); redraw();
  };
  const dropdown = (input, options, apply) => {
    if (!options.length) return;
    const d = popover(input, options.map(o => `<button class="item">${esc(o)}</button>`).join(''), 'below', 'opts');
    d.style.minWidth = input.offsetWidth + 'px';
    d.onclick = e => { const b = e.target.closest('.item'); if (!b) return; closePop(); input.value = b.textContent; apply(b.textContent); };
  };

  // ---- 輸入 ----
  main.oninput = e => {
    const row = rowOf(e.target), t = e.target; if (!row) return;
    if (t.dataset.key) { row.c[t.dataset.key] = t.value; if (t.dataset.key === 'dur') foot(); }
    else if ('title' in t.dataset) row.title = t.value;
    else if (t.dataset.tag) row.tags[t.dataset.tag] = t.value;
    else if ('sno' in t.dataset) row.sceneNo = t.value;
    else if ('no' in t.dataset) row.no = t.value;
    else return;
    queueSave(p);
  };

  // ---- 點擊 ----
  main.onclick = async e => {
    const b = e.target.closest('[data-act]');
    const row = rowOf(e.target);
    const frame = e.target.closest('.frame');
    if (batch.on) {
      const td = e.target.closest('td.bc');
      if (td && row) {
        const id = row.id + '|' + td.dataset.key;
        const shots = shotsOf(p), keys = cols.map(c => c.key);
        if (e.shiftKey && batch.anchor) {
          const [ar, ak] = batch.anchor.split('|');
          const r0 = shots.findIndex(x => x.id === ar), r1 = shots.indexOf(row), k0 = keys.indexOf(ak), k1 = keys.indexOf(td.dataset.key);
          for (let i = Math.min(r0, r1); i <= Math.max(r0, r1); i++) for (let k = Math.min(k0, k1); k <= Math.max(k0, k1); k++) batch.sel.add(shots[i].id + '|' + keys[k]);
        } else if (e.ctrlKey || e.metaKey) { batch.sel.has(id) ? batch.sel.delete(id) : batch.sel.add(id); batch.anchor = id; }
        else { batch.sel.clear(); batch.sel.add(id); batch.anchor = id; }
        return redraw();
      }
      if (!b) return;
      const cells = () => [...batch.sel].map(x => x.split('|')).map(([rid, key]) => [p.rows.find(r => r.id === rid), colOf(p, key)]).filter(([r, c]) => r && c);
      const ordered = () => { const shots = shotsOf(p), keys = cols.map(c => c.key); return cells().sort((a, z) => shots.indexOf(a[0]) - shots.indexOf(z[0]) || keys.indexOf(a[1].key) - keys.indexOf(z[1].key)); };
      if (b.dataset.act === 'binput') {
        if (!batch.sel.size) return toast('請先選取儲存格');
        const d = popover(b, `<form class="binput"><input class="field" placeholder="輸入內容"><button class="btn primary">批次輸入</button></form>`, 'above');
        $('input', d).focus();
        $('form', d).onsubmit = ev => { ev.preventDefault(); const v = $('input', d).value; cells().forEach(([r, c]) => { if (c.type !== 'image') r.c[c.key] = v; }); closePop(); save(p); redraw(); };
      } else if (b.dataset.act === 'bpaste') {
        if (!batch.sel.size) return toast('請先選取儲存格');
        const v = await formDialog('批次貼上', [{ k: 'text', label: '每行填入一個儲存格(依由上到下、由左到右)', type: 'textarea', placeholder: '貼上多行文字' }], {}, '貼上');
        if (!v) return;
        const lines = v.text.split(/\r?\n/);
        ordered().filter(([, c]) => c.type !== 'image').forEach(([r, c], i) => { if (i < lines.length) r.c[c.key] = lines[i]; });
        save(p); redraw();
      } else if (b.dataset.act === 'bclear') { cells().forEach(([r, c]) => { r.c[c.key] = ''; }); save(p); redraw(); }
      else if (b.dataset.act === 'bexit') { exitBatch(); }
      return;
    }
    if (!b) {
      if (frame && row && !frame.querySelector('img')) {
        // 點一下就開上傳;同時標記這一格,取消選檔後仍可直接 Ctrl+V 貼圖
        const id = row.id + '|' + frame.dataset.key, key = frame.dataset.key;
        if (armed !== id) {
          armed = id;
          $$('.frame.armed', main).forEach(f => { f.classList.remove('armed'); f.innerHTML = icon('add'); });
          frame.classList.add('armed'); frame.innerHTML = '<small>點擊上傳圖片<br>或使用鍵盤貼上圖片</small>';
        }
        pickFiles(false, f => f[0] && setImg(row, key, f[0]));
      } else if (e.target.classList.contains('selinp') && row) {
        dropdown(e.target, colOf(p, e.target.dataset.key).options, v => { row.c[e.target.dataset.key] = v; save(p); });
      } else if (e.target.classList.contains('chip') && row) {
        const tag = p.sceneTags.find(t => t.key === e.target.dataset.tag);
        dropdown(e.target, tag.options || [], v => { row.tags[tag.key] = v; save(p); });
      } else if (e.target.matches('tr.shot > td')) {
        // 點在儲存格的留白處也算點到欄位:整格都是點擊範圍
        const f = e.target.querySelector(':scope > textarea, :scope > input');
        if (f) {
          f.focus();
          if (f.classList.contains('selinp')) f.click();
          else if (f.tagName === 'TEXTAREA') { const at = e.clientY < f.getBoundingClientRect().top ? 0 : f.value.length; f.setSelectionRange(at, at); } // 點在文字上方 → 游標在開頭,下方 → 結尾
        }
      }
      return;
    }
    const act = b.dataset.act;
    if (act === 'add') addShots(1);
    else if (act === 'addmenu') menu(b, [
      ['add_circle', '建立分鏡', () => addShots(1)], ['add_circle', '建立 5 個分鏡', () => addShots(5)], ['add_circle', '建立 10 個分鏡', () => addShots(10)],
      ['photo_library', '批次匯入圖片', () => pickFiles(true, addImageShots)], null,
      ['add_box', '建立場', () => { p.rows.push(newRow('scene')); save(p); redraw(); }],
    ]);
    else if (act === 'batch') { batch.on = true; batch.sel.clear(); batch.anchor = null; selected.clear(); armed = null; redraw(); toast('已進入批次編輯模式,快捷鍵說明在左下角'); }
    else if (act === 'selmenu') menu(b, [['select', '選中空鏡頭', () => { p.rows.filter(r => isEmptyShot(r) && filtPass(r)).forEach(r => selected.add(r.id)); resel(); }]]);
    else if (act === 'filter') {
      const shots = shotsOf(p), uniq = a => [...new Set(a)];
      const bgs = uniq(shots.map(r => r.bg || '')).sort();
      const groups = cols.filter(c => c.type === 'select').map(c => [c, uniq(shots.map(r => r.c[c.key] || ''))]).filter(([, v]) => v.some(Boolean))
        .map(([c, v]) => [c, [...(c.options || []).filter(o => v.includes(o)), ...v.filter(o => o && !(c.options || []).includes(o)), ...(v.includes('') ? [''] : [])]]);
      const html = () => `<div class="filt"><div class="pophead"><b>篩選</b><button class="btn sm" data-clear ${filtCount() ? '' : 'disabled'}>清除</button></div>
        <div class="seg"><button data-mode="" class="${filt.hide ? '' : 'on'}">只顯示勾選的</button><button data-mode="1" class="${filt.hide ? 'on' : ''}">隱藏勾選的</button></div>
        <label>底色</label><div class="swatches">${bgs.map(c => `<button data-bg="${esc(c)}" class="${filt.bg.has(c) ? 'on' : ''}" style="background:${esc(c) || '#fff'}" title="${c ? esc(c) : '無底色'}">${filt.bg.has(c) ? icon('check') : c ? '' : icon('format_color_reset')}</button>`).join('')}</div>
        ${groups.map(([c, v]) => `<label>${esc(c.label)}</label><div class="fchips">${v.map(o => `<button data-col="${c.key}" data-v="${esc(o)}" class="${filt.cols[c.key]?.has(o) ? 'on' : ''}">${o ? esc(o) : '未填'}</button>`).join('')}</div>`).join('')}</div>`;
      const d = popover(b, html());
      const tog = (set, v) => set.has(v) ? set.delete(v) : set.add(v);
      d.onclick = ev => {
        const t = ev.target.closest('button'); if (!t) return;
        if ('clear' in t.dataset) { filt.bg.clear(); filt.cols = {}; }
        else if ('mode' in t.dataset) filt.hide = !!t.dataset.mode;
        else if ('bg' in t.dataset) tog(filt.bg, t.dataset.bg);
        else if (t.dataset.col) tog(filt.cols[t.dataset.col] ||= new Set(), t.dataset.v);
        $('.filt', d).outerHTML = html(); redraw();
      };
    }
    else if (act === 'msettings') { const go = a => () => $(`.toolbar [data-act="${a}"]`, main).click(); menu(b, [
      ['view_column', '欄位設定', go('columns')], ['format_list_bulleted', '分鏡設定', go('settings')], null,
      ['edit_square', '批次模式', go('batch')], ['select', '選中空鏡頭', () => { p.rows.filter(r => isEmptyShot(r) && filtPass(r)).forEach(r => selected.add(r.id)); resel(); }],
    ]); }
    else if (act === 'settings') settingsPop(p, redraw);
    else if (act === 'columns') columnsPop(p, redraw);
    else if (act === 'addcol') { p.columns.push({ key: 'x' + uid(), label: '自訂欄', type: 'text', visible: true, custom: true, width: 100, options: [] }); save(p); redraw(); }
    else if (act === 'colmenu') {
      const th = b.closest('th'), col = colOf(p, th.dataset.col);
      menu(b, [
        ['edit', '編輯欄', () => editColPop($(`th[data-col="${col.key}"]`, main), p, col, redraw)],
        ['visibility_off', '隱藏欄', () => { col.visible = false; save(p); redraw(); }],
        ...(col.custom ? [['delete', '刪除欄', async () => {
          if (!await confirmBox('刪除欄', '欄位刪除後,該欄的資料會一併刪除', '徹底刪除', true)) return;
          p.columns.splice(p.columns.indexOf(col), 1); p.rows.forEach(r => delete r.c[col.key]); save(p); redraw();
        }]] : []),
      ]);
    }
    else if (act === 'insbefore') addShots(1, p.rows.indexOf(row));
    else if (act === 'insafter') addShots(1, p.rows.indexOf(row) + 1);
    else if (act === 'togglesel') { selected.has(row.id) ? selected.delete(row.id) : selected.add(row.id); resel(); }
    else if (act === 'selall') { const all = shown(); all.every(r => selected.has(r.id)) ? selected.clear() : all.forEach(r => selected.add(r.id)); resel(); }
    else if (act === 'imgpick') pickFiles(false, f => f[0] && setImg(row, frame.dataset.key, f[0]));
    else if (act === 'imgdel') { row.c[frame.dataset.key] = ''; save(p); redraw(); }
    else if (act === 'collapse') { row.collapsed = !row.collapsed; save(p); redraw(); }
    else if (act === 'sceneadd') { row.collapsed = false; addShots(1, p.rows.indexOf(row) + 1 + sceneCount(row)); }
    else if (act === 'scenemenu') menu(b, [
      ['settings', '設定場', () => sceneSettings(p, redraw)],
      ['delete', '刪除場', async () => { if (await confirmBox('刪除場', '確定要刪除這個場嗎?場內的鏡頭會保留', '徹底刪除', true)) { p.rows.splice(p.rows.indexOf(row), 1); save(p); redraw(); } }],
    ]);
    else if (act === 'selnone') { selected.clear(); resel(); }
    else if (act === 'selbg') {
      const d = popover(b, SWATCHES(), 'above');
      d.onclick = ev => { const x = ev.target.closest('[data-c]'); if (x) sel.bg(x.dataset.c); };
      $('input', d).onchange = ev => sel.bg(ev.target.value);
    }
    else if (act === 'seldel') sel.del();
    else if (act === 'seldup') sel.dup();
    else if (act === 'selins') menu(b, [['', '向前插入', sel.insBefore], ['', '向後插入', sel.insAfter]], 'above');
    else if (act === 'selmove') menu(b, [['', '移至最前', sel.toTop], ['', '輸入位置', sel.toPos], ['', '移至最後', sel.toEnd]], 'above');
  };

  // ---- 對已選鏡頭的操作(底部工具列與右鍵選單共用) ----
  const SWATCHES = () => `<div class="swatches">${ROW_COLORS.map(c => `<button data-c="${c}" style="background:${c || '#fff'}" title="${c || '預設'}">${c ? '' : icon('format_color_reset')}</button>`).join('')}
    <label title="自訂顏色">${icon('colorize')}<input type="color" value="#fff3c4"></label></div>`;
  const selRows = () => p.rows.filter(r => selected.has(r.id));
  const moveSel = at => { const s = selRows(); const rest = p.rows.filter(r => !selected.has(r.id)); rest.splice(at(rest), 0, ...s); p.rows = rest; save(p); redraw(); };
  const sel = {
    bg: c => { closePop(); selRows().forEach(r => { if (c) r.bg = c; else delete r.bg; }); save(p); redraw(); },
    del: () => { p.rows = p.rows.filter(r => !selected.has(r.id)); selected.clear(); save(p); redraw(); },
    dup: () => { p.rows = p.rows.flatMap(r => selected.has(r.id) ? [r, { ...structuredClone(r), id: uid() }] : [r]); save(p); redraw(); },
    insBefore: () => addShots(1, p.rows.indexOf(selRows()[0])),
    insAfter: () => addShots(1, p.rows.indexOf(selRows().at(-1)) + 1),
    toTop: () => moveSel(() => 0),
    toEnd: () => moveSel(rest => rest.length),
    toPos: async () => {
      const v = await ask('移到第幾個鏡頭的位置', '1'); const n = parseInt(v); if (!n) return;
      moveSel(rest => { const shots = rest.filter(r => r.kind !== 'scene'); return n > shots.length ? rest.length : rest.indexOf(shots[n - 1]); });
    },
  };

  // ---- 貼上圖片(已點選或滑鼠停留的畫面格) ----
  let hoverFrame = null;
  main.onmouseover = e => { hoverFrame = e.target.closest('.frame'); };
  document.onpaste = e => {
    if (batch.on) return;
    const file = [...e.clipboardData.files].find(f => f.type.startsWith('image/')); if (!file) return;
    const frame = $('.frame.armed', main) || (hoverFrame?.isConnected ? hoverFrame : null);
    if (frame) { e.preventDefault(); setImg(rowOf(frame), frame.dataset.key, file); }
  };

  // ---- 右鍵:選中該鏡頭,在游標旁開選單(欄位裡有反白文字時保留瀏覽器選單,方便複製) ----
  main.oncontextmenu = e => {
    const tr = e.target.closest('tr.shot'); if (!tr || batch.on) return;
    const t = e.target;
    if (t.matches('input,textarea') && t.selectionStart !== t.selectionEnd) return;
    e.preventDefault();
    if (!selected.has(tr.dataset.id)) { selected.clear(); selected.add(tr.dataset.id); }
    resel();
    const x = e.clientX, y = e.clientY;
    const items = [
      ['arrow_upward', '向前插入鏡頭', sel.insBefore], ['arrow_downward', '向後插入鏡頭', sel.insAfter], ['content_copy', '複製鏡頭', sel.dup], null,
      ['vertical_align_top', '移至最前', sel.toTop], ['vertical_align_bottom', '移至最後', sel.toEnd], ['low_priority', '移到指定位置…', sel.toPos], null,
      ['delete', '刪除鏡頭', sel.del], null,
    ];
    const d = popover({ getBoundingClientRect: () => ({ left: x, right: x, top: y, bottom: y - 6 }) },
      items.map((it, i) => it ? `<button class="item" data-i="${i}">${icon(it[0])}${esc(it[1])}</button>` : '<hr>').join('') + SWATCHES(), 'below', 'ctx');
    d.oncontextmenu = ev => ev.preventDefault();
    d.onclick = ev => {
      const c = ev.target.closest('[data-c]'); if (c) return sel.bg(c.dataset.c);
      const b = ev.target.closest('.item'); if (b) { closePop(); items[b.dataset.i][2](); }
    };
    $('input', d).onchange = ev => sel.bg(ev.target.value);
  };

  // ---- 欄寬拖曳 ----
  main.ondblclick = e => { if (e.target.closest('.rzh') && s.rowH) { delete s.rowH; save(p); redraw(); } };
  main.onpointerdown = e => {
    const rzh = e.target.closest('.rzh');
    if (rzh) {
      e.preventDefault();
      const table = $('table.board', main), startY = e.clientY, startH = rzh.closest('tr').offsetHeight;
      let h = startH;
      document.body.classList.add('resizing', 'ns');
      table.classList.add('hasrowh');
      const mv = ev => { h = Math.max(44, Math.round(startH + ev.clientY - startY)); table.style.setProperty('--rowh', h + 'px'); };
      const up = () => {
        document.removeEventListener('pointermove', mv); document.removeEventListener('pointerup', up);
        document.body.classList.remove('resizing', 'ns');
        if (h !== startH) { s.rowH = h; save(p); }
        redraw();
      };
      document.addEventListener('pointermove', mv); document.addEventListener('pointerup', up);
      return;
    }
    const rz = e.target.closest('.rz'); if (!rz) return;
    e.preventDefault();
    const th = rz.closest('th'), table = $('table.board', main);
    const colEl = $$('col', table)[[...th.parentElement.children].indexOf(th)];
    const startX = e.clientX, startW = parseInt(colEl.style.width), tableW = parseInt(table.style.width);
    let w = startW;
    document.body.classList.add('resizing');
    const mv = ev => { w = Math.max(60, Math.round(startW + ev.clientX - startX)); colEl.style.width = w + 'px'; table.style.width = tableW - startW + w + 'px'; };
    const up = () => {
      document.removeEventListener('pointermove', mv); document.removeEventListener('pointerup', up);
      document.body.classList.remove('resizing');
      if (w === startW) return;
      if (th.dataset.col === '__no') s.noWidth = w; else colOf(p, th.dataset.col).width = w;
      save(p); redraw();
    };
    document.addEventListener('pointermove', mv); document.addEventListener('pointerup', up);
  };

  // ---- 拖曳:排序列(場連同場內鏡頭) / 丟入圖片 ----
  let dragId = null;
  const clearMarks = () => $$('.dropbefore,.dropafter', main).forEach(t => t.classList.remove('dropbefore', 'dropafter'));
  main.ondragstart = e => {
    if (!e.target.closest?.('.handle')) return;
    dragId = e.target.closest('tr').dataset.id;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragId);
    e.dataTransfer.setDragImage(e.target.closest('tr'), 20, 20);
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
        const from = p.rows.findIndex(r => r.id === dragId);
        const len = p.rows[from].kind === 'scene' ? 1 + sceneCount(p.rows[from]) : 1;
        const block = p.rows.slice(from, from + len);
        if (!block.some(r => r.id === tr.dataset.id)) {
          p.rows.splice(from, len);
          const i = p.rows.findIndex(r => r.id === tr.dataset.id);
          p.rows.splice(tr.classList.contains('dropbefore') ? i : i + 1, 0, ...block);
          save(p);
        }
      }
      dragId = null; redraw(); return;
    }
    if (batch.on) return;
    const files = [...e.dataTransfer.files].filter(f => f.type.startsWith('image/'));
    if (!files.length) return;
    const frame = e.target.closest('.frame');
    frame && rowOf(frame) ? setImg(rowOf(frame), frame.dataset.key, files[0]) : addImageShots(files);
  };
  main.ondragend = () => { dragId = null; clearMarks(); };
}
function exitBatch() { batch.on = false; batch.sel.clear(); render(); }
document.addEventListener('keydown', e => { if (e.key === 'Escape' && batch.on && !$('dialog') && !$('.pop')) exitBatch(); });

function settingsPop(p, redraw) {
  const s = p.settings;
  const seg = (k, opts) => `<div class="seg" data-k="${k}">${opts.map(([v, l]) => `<button data-v="${v}" class="${String(s[k]) === String(v) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  const draw = () => {
    const d = popover($('[data-act=settings]', main), `<div class="pad setp">
      <label>${icon('format_size')}文字大小</label>${seg('font', [['s', '小'], ['l', '大']])}
      <label>${icon('crop_16_9')}圖片比例</label>
      <div class="ratios" data-k="ratio">${RATIOS.map(r => `<button data-v="${r}" class="${s.ratio === r ? 'on' : ''}"><i style="aspect-ratio:${r}"></i>${r.replace('/', ':')}</button>`).join('')}</div>
      <label>${icon('fit_screen')}圖片適配</label>${seg('fit', [['contain', '適應'], ['cover', '縮放']])}
      <label>${icon('format_align_center')}文字對齊</label>${seg('align', [['center', '置中'], ['left', '靠左'], ['lefttop', '靠左上']])}
      <label>${icon('pin')}編號設定</label>
      <div class="switchrow">使用自訂編號<button class="switch ${s.customNo ? 'on' : ''}" data-toggle="customNo"></button></div></div>`);
    d.onclick = e => {
      const t = e.target.closest('[data-toggle]'), b = e.target.closest('[data-v]');
      if (t) s[t.dataset.toggle] = !s[t.dataset.toggle];
      else if (b) s[b.parentElement.dataset.k] = b.dataset.v;
      else return;
      save(p); redraw(); draw();
    };
  };
  draw();
}
function columnsPop(p, redraw) {
  const draw = () => {
    const d = popover($('[data-act=columns]', main), `<div class="pophead"><b>欄位設定</b><button class="btn sm" data-tpl>儲存範本</button></div>
      <div class="collist">${p.columns.map((c, i) => `<div class="col" draggable="true" data-i="${i}">
        <button data-a="vis" class="${c.visible ? '' : 'off'}" title="顯示 / 隱藏">${icon(c.visible ? 'visibility' : 'visibility_off')}</button>
        ${icon(TYPE_ICON[c.type])}<span class="lbl">${esc(c.label)}</span>${icon('drag_handle')}</div>`).join('')}</div>`);
    let from = null;
    d.ondragstart = e => { from = e.target.closest('.col')?.dataset.i; e.dataTransfer.effectAllowed = 'move'; };
    d.ondragover = e => { if (from !== null && e.target.closest('.col')) e.preventDefault(); };
    d.ondrop = e => {
      const to = e.target.closest('.col')?.dataset.i; if (from === null || to === undefined) return;
      e.preventDefault();
      p.columns.splice(Number(to), 0, p.columns.splice(Number(from), 1)[0]);
      save(p); redraw(); draw();
    };
    d.onclick = e => {
      if (e.target.closest('[data-tpl]')) { closePop(); return saveTemplate(p); }
      const b = e.target.closest('[data-a=vis]'); if (!b) return;
      const c = p.columns[b.closest('.col').dataset.i]; c.visible = !c.visible;
      save(p); redraw(); draw();
    };
  };
  draw();
}
function editColPop(anchor, p, col, redraw) {
  let type = col.type;
  const draw = (title = col.label, opts = (col.options || []).join(',')) => {
    const d = popover(anchor, `<form class="pad editcol">
      <label>欄標題</label><input class="field" name="t" value="${esc(title)}">
      <label>欄類型</label>
      <div class="types">${['text', 'select', 'number', 'image'].map(t => `<button type="button" data-t="${t}" class="item ${t === type ? 'on' : ''} ${(t === 'image') !== (col.type === 'image') ? 'disabled' : ''}">${icon(TYPE_ICON[t])}${TYPE_NAME[t]}</button>`).join('')}</div>
      ${type === 'select' ? `<label>選項(用逗號分隔)</label><input class="field" name="o" value="${esc(opts)}">` : ''}
      <menu><button type="button" class="btn" data-x>取消</button><button class="btn primary">確認</button></menu></form>`);
    const f = $('form', d);
    d.onclick = e => {
      if (e.target.closest('[data-x]')) return closePop();
      const b = e.target.closest('[data-t]');
      if (b && !b.classList.contains('disabled')) { type = b.dataset.t; draw(f.t.value, f.o?.value ?? opts); }
    };
    f.onsubmit = e => {
      e.preventDefault();
      col.label = f.t.value.trim() || col.label; col.type = type;
      if (f.o) col.options = f.o.value.split(/[,，、]/).map(x => x.trim()).filter(Boolean);
      closePop(); save(p); redraw();
    };
  };
  draw();
}
function sceneSettings(p, redraw) {
  const s = p.settings;
  const draw = () => {
    const d = dialog(`<h3>場設定</h3><button class="xbtn" data-close>${icon('close')}</button>
      <div class="fgrid"><div class="half"><label>場號設定</label><select class="field" data-k="sceneAuto"><option value="1" ${s.sceneAuto ? 'selected' : ''}>自動場號</option><option value="" ${s.sceneAuto ? '' : 'selected'}>手動場號</option></select></div>
      <div class="half"><label>場號尾綴</label><input class="field" data-k="sceneSuffix" value="${esc(s.sceneSuffix)}"></div></div>
      <label class="rowlabel">標籤設定 <button class="sbtn" data-a="add" title="新增標籤">${icon('add')}</button></label>
      <div class="taglist">${p.sceneTags.map((t, i) => `<div class="tagrow" data-i="${i}">
        <button class="sbtn" data-a="up" title="上移">${icon('arrow_upward')}</button><button class="sbtn" data-a="down" title="下移">${icon('arrow_downward')}</button>
        <input class="field" data-label value="${esc(t.label)}">
        <button class="sbtn" data-a="opts" title="下拉選項">${icon('settings')}</button><button class="sbtn" data-a="del" title="刪除">${icon('delete')}</button></div>`).join('')}</div>`, 'scenedlg');
    d.onchange = e => {
      const t = e.target;
      if (t.dataset.k === 'sceneAuto') s.sceneAuto = !!t.value;
      else if (t.dataset.k === 'sceneSuffix') s.sceneSuffix = t.value;
      else if ('label' in t.dataset) p.sceneTags[t.closest('.tagrow').dataset.i].label = t.value.trim() || '標籤';
      save(p); redraw();
    };
    d.onclick = async e => {
      if (e.target.closest('[data-close]')) return d.close();
      const b = e.target.closest('[data-a]'); if (!b) return;
      const i = Number(b.closest('.tagrow')?.dataset.i), a = b.dataset.a, tags = p.sceneTags;
      if (a === 'add') tags.push({ key: 'g' + uid(), label: '新標籤', options: [] });
      else if (a === 'up' && i > 0) [tags[i - 1], tags[i]] = [tags[i], tags[i - 1]];
      else if (a === 'down' && i < tags.length - 1) [tags[i + 1], tags[i]] = [tags[i], tags[i + 1]];
      else if (a === 'del') tags.splice(i, 1);
      else if (a === 'opts') {
        d.close();
        const v = await ask(`「${tags[i].label}」的下拉選項(用逗號分隔,留空為純文字)`, (tags[i].options || []).join(','));
        if (v !== null) tags[i].options = v.split(/[,，、]/).map(x => x.trim()).filter(Boolean);
        save(p); redraw(); return draw();
      } else return;
      save(p); redraw(); d.close(); draw();
    };
  };
  draw();
}

// ====================== 故事板 ======================
const slotOptions = (p, types, none = true) => [...(none ? [['', '不顯示']] : []), ...p.columns.filter(c => types.includes(c.type)).map(c => [c.key, c.label])];
function viewCards(p) {
  const nums = numbering(p), s = p.settings, k = s.card;
  const val = (r, key) => key && colOf(p, key) ? (r.c[key] ?? '') : '';
  main.innerHTML = `<div class="toolbar"><h2>預覽故事板</h2><button class="btn primary" data-act="new">${icon('add')}新建鏡頭</button><span class="grow"></span>
      <button class="btn" data-act="display">${icon('grid_view')}顯示設定</button>
      <button class="btn" data-act="play">${icon('play_arrow')}放映模式</button></div>
    <div class="cards" style="--ratio:${s.ratio};--fit:${s.fit}">${p.rows.map(r => r.kind === 'scene'
      ? `<div class="scenehead">${esc(sceneNos(p).get(r.id))} ${esc(s.sceneSuffix)}　${esc(r.title || '未命名')}</div>`
      : `<div class="card" data-id="${r.id}"><div class="pic">${val(r, k.image) ? `<img data-img="${val(r, k.image)}">` : '未新增圖片'}</div>
          <div class="txt"><div class="tags">${[k.tag1, k.tag2].map(t => val(r, t)).filter(v => v !== '').map(v => `<span>${esc(v)}</span>`).join('')}</div>
            <p class="${val(r, k.main) ? '' : 'mute'}">${esc(val(r, k.main) || '無內容')}</p>${val(r, k.sub) ? `<p class="sub">${esc(val(r, k.sub))}</p>` : ''}
            <div class="l2"><span>鏡頭 ${nums.get(r.id)}</span><button class="sbtn" data-act="edit" title="編輯">${icon('edit')}</button></div></div></div>`).join('')}</div>
    ${shotsOf(p).length ? '' : '<div class="empty">還沒有鏡頭</div>'}`;
  hydrate(main);
  const redraw = () => viewCards(p);
  const edit = r => {
    const draft = { ...r.c };
    const field = (key, half) => {
      const c = colOf(p, key); if (!c) return '';
      const v = esc(draft[key] ?? '');
      return `<div class="${half ? 'half' : 'full'}"><label>${esc(c.label)}</label>${c.type === 'select'
        ? `<input class="field" data-k="${key}" value="${v}" list="ce-${key}"><datalist id="ce-${key}">${c.options.map(o => `<option value="${esc(o)}">`).join('')}</datalist>`
        : `<input class="field" data-k="${key}" type="${c.type === 'number' ? 'number' : 'text'}" value="${v}" placeholder="${c.type === 'number' ? '請輸入數字' : ''}">`}</div>`;
    };
    const draw = () => {
      const d = dialog(`<form method="dialog"><h3>故事板編輯</h3>
        ${colOf(p, k.image) ? `<label>${esc(colOf(p, k.image).label)}</label><div class="frame small" data-pick>${draft[k.image] ? `<img data-img="${draft[k.image]}">` : icon('add')}</div>` : ''}
        <div class="fgrid">${field(k.tag1, true)}${field(k.tag2, true)}${field(k.main)}${field(k.sub)}</div>
        <menu><button class="btn primary" value="ok">確認</button>${CANCEL}</menu></form>`);
      hydrate(d);
      d.oninput = e => { if (e.target.dataset.k) draft[e.target.dataset.k] = e.target.value; };
      d.onclick = e => { if (e.target.closest('[data-pick]')) pickFiles(false, async f => { if (!f[0]) return; draft[k.image] = await storeImage(f[0]); d.close(''); draw(); }); };
      d.addEventListener('close', () => { if (d.returnValue === 'ok') { r.c = draft; save(p); redraw(); } });
    };
    draw();
  };
  main.onclick = async e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    const c = e.target.closest('.card'), row = c && p.rows.find(r => r.id === c.dataset.id);
    if (act === 'play') slideshow(p, 0);
    else if (act === 'new') { const r = newRow(); p.rows.push(r); save(p); redraw(); edit(r); }
    else if (act === 'edit' || (!act && row && isMob())) edit(row);
    else if (act === 'display') {
      const v = await formDialog('顯示設定', [
        { k: 'image', label: '圖片', type: 'select', options: slotOptions(p, ['image']) },
        { k: 'tag1', label: '標籤 1', type: 'select', options: slotOptions(p, ['select', 'number', 'text']), half: true },
        { k: 'tag2', label: '標籤 2', type: 'select', options: slotOptions(p, ['select', 'number', 'text']), half: true },
        { k: 'main', label: '主要文字', type: 'select', options: slotOptions(p, ['text', 'select', 'number']) },
        { k: 'sub', label: '次要文字', type: 'select', options: slotOptions(p, ['text', 'select', 'number']) },
      ], k);
      if (v) { s.card = v; save(p); redraw(); }
    } else if (row) slideshow(p, shotsOf(p).indexOf(row));
  };
}
function slideshow(p, start) {
  const shots = shotsOf(p); if (!shots.length) return;
  const nums = numbering(p), k = p.settings.card;
  let i = Math.max(0, start), timer, mode = 'manual', playing = false, every = 3;
  const o = document.createElement('div'); o.className = 'show'; document.body.append(o);
  const draw = () => {
    const r = shots[i];
    o.innerHTML = `<div class="stop"><button data-s="close" title="關閉">${icon('close')}</button><b>放映模式</b><button data-s="list">${icon('menu')}切換鏡頭</button></div>
      <div class="stage" data-s="next">${r.c[k.image] ? `<img data-img="${r.c[k.image]}">` : ''}
        ${i > 0 ? `<button class="nav l" data-s="prev">${icon('chevron_left')}</button>` : ''}${i < shots.length - 1 ? `<button class="nav r" data-s="next">${icon('chevron_right')}</button>` : ''}</div>
      <div class="cap"><div>${esc(r.c[k.main] || '')}</div>${[k.tag1, k.tag2].map(t => r.c[t]).filter(v => v != null && v !== '').map(v => `<span>${esc(v)}</span>`).join('')}<small>鏡頭 ${nums.get(r.id)} · ${i + 1} / ${shots.length}</small></div>
      <div class="prog"><i style="width:${(i + 1) / shots.length * 100}%"></i></div>
      <div class="sbar"><b>切換模式</b>
        <button data-s="manual" class="${mode === 'manual' ? 'on' : ''}">${icon('touch_app')}手動切換</button>
        <button data-s="auto" class="${mode === 'auto' ? 'on' : ''}">${icon('autorenew')}自動切換</button>
        <b>切換於</b>${mode === 'manual' ? '<span>滑鼠左鍵 / 空白鍵 / 方向鍵</span>'
          : `<select data-every>${[['dur', '依鏡頭時長'], [1, '1 秒'], [2, '2 秒'], [3, '3 秒'], [5, '5 秒'], [10, '10 秒']].map(([v, l]) => `<option value="${v}" ${String(every) === String(v) ? 'selected' : ''}>${l}</option>`).join('')}</select>
            <button class="go" data-s="play">${playing ? '暫停' : '開始放映'}</button>`}</div>`;
    hydrate(o);
    clearTimeout(timer);
    if (playing) timer = setTimeout(() => { if (i < shots.length - 1) i++; else playing = false; draw(); }, (every === 'dur' ? Number(r.c.dur) || 3 : Number(every)) * 1000);
  };
  const close = () => { clearTimeout(timer); document.removeEventListener('keydown', key, true); closePop(); o.remove(); };
  const go = (a, el) => {
    if (a === 'prev') i = Math.max(0, i - 1);
    else if (a === 'next') i = Math.min(shots.length - 1, i + 1);
    else if (a === 'manual') { mode = 'manual'; playing = false; }
    else if (a === 'auto') mode = 'auto';
    else if (a === 'play') playing = !playing;
    else if (a === 'close') return close();
    else if (a === 'list') {
      const d = popover(el, shots.map((r, n) => `<button class="item ${n === i ? 'on' : ''}" data-n="${n}">鏡頭 ${nums.get(r.id)}　${esc(String(r.c[k.main] || '').slice(0, 20))}</button>`).join(''), 'below', 'opts onshow');
      d.onclick = e => { const b = e.target.closest('.item'); if (b) { i = Number(b.dataset.n); closePop(); draw(); } };
      return;
    }
    draw();
  };
  const key = e => { const a = { ArrowLeft: 'prev', ArrowUp: 'prev', ArrowRight: 'next', ArrowDown: 'next', ' ': 'next', Escape: 'close' }[e.key]; if (a) { e.preventDefault(); e.stopPropagation(); go(a); } };
  o.onclick = e => { const el = e.target.closest('[data-s]'); if (el) go(el.dataset.s, el); };
  o.onchange = e => { if ('every' in e.target.dataset) { every = e.target.value === 'dur' ? 'dur' : Number(e.target.value); draw(); } };
  document.addEventListener('keydown', key, true);
  draw();
}

// ====================== 拍攝計畫 ======================
const PERIODS = ['', '白天', '夜晚', '日出', '清晨', '中午', '下午', '傍晚', '黃昏'];
const INOUT = ['', '內景', '外景', '內外景'];
let planSel = '';   // 手機版:目前顯示哪個計畫
function viewPlan(p) {
  const nums = numbering(p), k = p.settings.planCard;
  const val = (r, key) => key && colOf(p, key) ? (r.c[key] ?? '') : '';
  const shot = r => `<div class="pshot ${r.done ? 'done' : ''}" draggable="true" data-id="${r.id}">
      <button class="selc ${r.done ? 'on' : ''}" data-act="done" title="已拍完">${r.done ? icon('check') : ''}</button>
      <div class="mini">${val(r, k.image) ? `<img data-img="${val(r, k.image)}">` : '未新增圖片'}</div>
      <div class="t"><small>鏡頭 ${nums.get(r.id)}</small><b>${esc(val(r, k.main))}</b><div>${esc(val(r, k.sub))}</div></div>
      <button class="sbtn mv" data-act="moveto" title="移至">${icon('drive_file_move')}</button></div>`;
  const valid = new Set(p.plans.map(x => x.id));
  const of = id => shotsOf(p).filter(r => (valid.has(r.plan) ? r.plan : '') === id);
  if (!valid.has(planSel)) planSel = '';
  const col = (id, head, rows, emptyMsg) => `<div class="pcol ${id === planSel ? 'cur' : ''}" data-plan="${id}">${head}${rows.map(shot).join('') || `<div class="none">${emptyMsg}</div>`}</div>`;
  main.innerHTML = `<div class="toolbar"><h2>制定拍攝計畫</h2><button class="btn primary" data-act="newplan">${icon('add')}新建拍攝計畫</button><span class="grow"></span>
      <button class="btn" data-act="display">${icon('grid_view')}顯示設定</button></div>
    <div class="plan">
      <div class="prail">${[{ id: '', name: '未規劃鏡頭' }, ...p.plans].map(pl => `<button class="${pl.id === planSel ? 'on' : ''}" data-act="rail" data-plan="${pl.id}">${esc(pl.name)}<small>${of(pl.id).length}</small></button>`).join('')}
        <button class="add" data-act="newplan" title="新建拍攝計畫">${icon('add')}</button></div>
      ${col('', `<div class="ph"><b>未規劃鏡頭</b><span class="scount">${of('').length}</span></div>`, of(''), '所有鏡頭都已規劃')}
      ${p.plans.map(pl => { const rows = of(pl.id); const when = [pl.date, pl.time].filter(Boolean).join(' '); return col(pl.id, `<div class="ph"><b>${esc(pl.name)}</b><span class="scount">${rows.length}</span><span class="grow"></span>
          <button class="sbtn" data-act="editplan" title="編輯">${icon('edit')}</button><button class="sbtn" data-act="planmenu">${icon('more_horiz')}</button></div>
        <div class="pd ${when ? '' : 'warn'}">${icon('schedule')}${when ? esc(when) : '未指定拍攝時間'}${[pl.period, pl.inout, pl.place].filter(Boolean).map(x => ` · ${esc(x)}`).join('')}${rows.length ? ` · ${fmtDur(totalDur(rows))}` : ''}</div>`, rows, '你可以將未規劃的鏡頭拖曳到此處'); }).join('')}
    </div>`;
  hydrate(main);
  const redraw = () => viewPlan(p);
  const planOf = el => p.plans.find(x => x.id === el.closest('.pcol')?.dataset.plan);
  const planForm = (title, v, ok) => formDialog(title, [
    { k: 'name', label: '拍攝場次', required: true, placeholder: '請填寫要拍攝場次的編號或名稱' },
    { k: 'period', label: '時段', type: 'select', options: PERIODS.map(x => [x, x || '請選擇']), half: true },
    { k: 'inout', label: '內 / 外景', type: 'select', options: INOUT.map(x => [x, x || '請選擇']), half: true },
    { k: 'date', label: '計畫拍攝日期', type: 'date', half: true },
    { k: 'time', label: '計畫拍攝時間', type: 'time', half: true },
    { k: 'place', label: '拍攝地點', placeholder: '請填寫地址' },
  ], v, ok);
  main.onclick = async e => {
    const b = e.target.closest('[data-act]'), act = b?.dataset.act;
    if (act === 'newplan') { const v = await planForm('新建拍攝計畫', {}, '建立'); if (v && v.name.trim()) { const pl = { id: uid(), ...v }; p.plans.push(pl); planSel = pl.id; save(p); redraw(); } }
    else if (act === 'rail') { planSel = b.dataset.plan; redraw(); }
    else if (act === 'moveto') {
      const r = p.rows.find(x => x.id === b.closest('.pshot').dataset.id);
      menu(b, [{ id: '', name: '未規劃鏡頭' }, ...p.plans].filter(pl => pl.id !== (valid.has(r.plan) ? r.plan : '')).map(pl => ['', '移至 ' + pl.name, () => { r.plan = pl.id || null; save(p); redraw(); }]));
    }
    else if (act === 'editplan') { const pl = planOf(b); const v = await planForm('編輯拍攝計畫', pl, '確認'); if (v && v.name.trim()) { Object.assign(pl, v); save(p); redraw(); } }
    else if (act === 'planmenu') { const pl = planOf(b); menu(b, [['delete', '刪除計畫', async () => {
      if (!await confirmBox('提示', '確定要刪除這個計畫嗎?計畫內的鏡頭會回到未規劃', '確認', true)) return;
      p.plans.splice(p.plans.indexOf(pl), 1); p.rows.forEach(r => { if (r.plan === pl.id) r.plan = null; }); save(p); redraw();
    }]]); }
    else if (act === 'done') { const r = p.rows.find(x => x.id === b.closest('.pshot').dataset.id); r.done = !r.done; save(p); redraw(); }
    else if (act === 'display') {
      const v = await formDialog('顯示設定', [
        { k: 'image', label: '圖片', type: 'select', options: slotOptions(p, ['image']) },
        { k: 'main', label: '主要文字', type: 'select', options: slotOptions(p, ['text', 'select', 'number']) },
        { k: 'sub', label: '次要文字', type: 'select', options: slotOptions(p, ['text', 'select', 'number']) },
      ], k);
      if (v) { p.settings.planCard = v; save(p); redraw(); }
    }
  };
  let dragId = null;
  main.ondragstart = e => { const s = e.target.closest?.('.pshot'); if (!s) return; dragId = s.dataset.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragId); };
  main.ondragover = e => { const c = e.target.closest('.pcol'); if (!dragId || !c) return; e.preventDefault(); $$('.pcol.over', main).forEach(x => x.classList.remove('over')); c.classList.add('over'); };
  main.ondrop = e => {
    const c = e.target.closest('.pcol'); if (!dragId || !c) return;
    e.preventDefault();
    const r = p.rows.find(x => x.id === dragId);
    r.plan = c.dataset.plan || null;
    dragId = null; save(p); redraw();
  };
  main.ondragend = () => { dragId = null; $$('.pcol.over', main).forEach(x => x.classList.remove('over')); };
}

// ====================== 拍攝通告 ======================
let callStep = 1;
const ROLES = ['導演', '製片', '攝影', '聯絡人', '副導演', '燈光', '收音', '美術', '造型', '演員', '場務'];
function viewCall(p) {
  const c = p.call;
  const f = (k, label, type = 'text', ph = '', req = false) => `<div class="frow"><label>${req ? '<b class="req">*</b>' : ''}${label}</label><input class="field" type="${type}" data-k="${k}" value="${esc(c[k])}" placeholder="${esc(ph)}"></div>`;
  const ta = (k, label, ph = '') => `<div class="frow"><label>${label}</label><textarea class="field" data-k="${k}" placeholder="${esc(ph)}">${esc(c[k])}</textarea></div>`;
  const steps = ['基本資訊', '完善通告', '計畫與日程'];
  const body = callStep === 1 ? `
      <section><aside><b>基本屬性</b><small>建議單日的拍攝計畫至少出具一張拍攝通告</small></aside><div>
        ${f('title', '通告標題', 'text', '輸入通告標題', true)}${f('date', '拍攝日期', 'date', '', true)}${f('first', '第一鏡時間', 'time')}
        ${f('place', '拍攝地點', 'text', '輸入拍攝地點')}${f('weather', '天氣', 'text', '輸入天氣資訊')}${f('note', '備註', 'text', '輸入通告的備註資訊')}</div></section>
      <section><aside><b>人員資訊</b><small>如有多位可以用「、」隔開</small></aside><div>
        <datalist id="roles">${ROLES.map(r => `<option value="${r}">`).join('')}</datalist>
        ${c.crew.map((m, i) => `<div class="crew" data-i="${i}"><input class="field" list="roles" data-c="role" placeholder="未選擇人員" value="${esc(m.role)}"><input class="field" data-c="name" placeholder="請輸入" value="${esc(m.name)}"><button class="sbtn" data-act="delcrew" title="刪除">${icon('delete')}</button></div>`).join('')}
        <button class="sbtn rnd" data-act="addcrew" title="新增人員">${icon('add')}</button></div></section>`
    : callStep === 2 ? `
      <section><aside><b>集合與後勤</b><small>讓劇組知道何時何地集合、吃什麼、怎麼去</small></aside><div>
        ${f('meet', '集合時間', 'time')}${f('meetPlace', '集合地點', 'text', '輸入集合地點')}${f('meal', '餐飲安排', 'text', '例:午餐 12:30 便當')}${f('traffic', '交通安排', 'text', '例:自行前往 / 公司出發')}</div></section>
      <section><aside><b>注意事項</b><small>服裝、器材、安全提醒等</small></aside><div>${ta('notice', '注意事項', '輸入注意事項')}</div></section>`
    : `
      <section><aside><b>拍攝計畫</b><small>勾選這張通告要拍的計畫;不勾則列出全部鏡頭</small></aside><div>
        ${p.plans.length ? p.plans.map(pl => `<label class="check"><input type="checkbox" data-plan="${pl.id}" ${c.planIds.includes(pl.id) ? 'checked' : ''}>${esc(pl.name)}<small>${[pl.date, pl.time, pl.place].filter(Boolean).map(esc).join(' · ')}</small></label>`).join('') : '<div class="mute">還沒有拍攝計畫,可到「拍攝計畫」建立</div>'}</div></section>
      <section><aside><b>日程</b><small>當天的時間表</small></aside><div>
        ${c.schedule.map((m, i) => `<div class="crew" data-i="${i}"><input class="field" type="time" data-s="time" value="${esc(m.time)}"><input class="field" data-s="item" placeholder="事項" value="${esc(m.item)}"><button class="sbtn" data-act="delsch" title="刪除">${icon('delete')}</button></div>`).join('')}
        <button class="sbtn rnd" data-act="addsch" title="新增日程">${icon('add')}</button></div></section>`;
  main.innerHTML = `<div class="toolbar"><h2>發布拍攝通告</h2></div>
    <div class="wizard"><div class="steps">${steps.map((t, i) => `<button data-step="${i + 1}" class="${callStep === i + 1 ? 'on' : ''}"><i>${i + 1}</i>${t}</button>`).join('<span></span>')}</div>
      ${body}
      <div class="wnav">${callStep > 1 ? `<button class="btn" data-step="${callStep - 1}">上一步</button>` : ''}<span class="grow"></span>
        ${callStep < 3 ? `<button class="btn primary" data-step="${callStep + 1}">下一步</button>` : `<a class="btn primary" href="#/p/${p.id}/export" data-act="toexport">${icon('ios_share')}預覽與匯出</a>`}</div></div>`;
  main.oninput = e => {
    const t = e.target;
    if (t.dataset.k) c[t.dataset.k] = t.value;
    else if (t.dataset.c) c.crew[t.closest('.crew').dataset.i][t.dataset.c] = t.value;
    else if (t.dataset.s) c.schedule[t.closest('.crew').dataset.i][t.dataset.s] = t.value;
    else if (t.dataset.plan) c.planIds = t.checked ? [...c.planIds, t.dataset.plan] : c.planIds.filter(x => x !== t.dataset.plan);
    else return;
    queueSave(p);
  };
  main.onclick = e => {
    const step = e.target.closest('[data-step]');
    if (step) { callStep = Number(step.dataset.step); return viewCall(p); }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'addcrew') c.crew.push({ role: '', name: '' });
    else if (act === 'delcrew') c.crew.splice(e.target.closest('.crew').dataset.i, 1);
    else if (act === 'addsch') c.schedule.push({ time: '', item: '' });
    else if (act === 'delsch') c.schedule.splice(e.target.closest('.crew').dataset.i, 1);
    else { if (act === 'toexport') exportOpt.type = 'call'; return; }
    save(p); viewCall(p);
  };
}

// ====================== 匯出 ======================
const exportOpt = { type: 'board', format: 'pdf', orient: 'landscape', font: 'm', img: 's', maxCols: 6, color: '#1c1e24' };
const FONT_PX = { s: 11, m: 12.5, l: 14.5 }, IMG_PX = { s: 120, l: 200, xl: 300 };
function shotTable(p, rows, nums, cols) {
  return `<table class="ptable"><thead><tr><th>鏡號</th>${cols.map(c => `<th>${esc(c.label)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => r.kind === 'scene'
    ? `<tr class="pscene"><td colspan="${cols.length + 1}">${esc(sceneNos(p).get(r.id))} ${esc(p.settings.sceneSuffix)}　${esc(r.title)}　${p.sceneTags.map(t => r.tags[t.key] ? `${esc(t.label)}:${esc(r.tags[t.key])}` : '').filter(Boolean).join('　')}</td></tr>`
    : `<tr><td>${nums.get(r.id)}</td>${cols.map(c => c.type === 'image' ? `<td class="pi">${r.c[c.key] ? `<img data-img="${r.c[c.key]}">` : ''}</td>` : `<td>${esc(r.c[c.key])}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}
function paperHTML(p, o) {
  const nums = numbering(p), cols = p.columns.filter(c => c.visible).slice(0, Math.max(1, o.maxCols - 1));
  const logo = localStorage.getItem('shotdesk.logo');
  const head = (title, sub) => `<div class="phead"><div><h1>${esc(title)}</h1><div class="sub">${sub}</div></div>${logo ? `<img class="logo" src="${logo}">` : ''}</div>`;
  const stats = `${shotsOf(p).length} 個鏡頭 · 總時長 ${fmtDur(totalDur(p.rows))}`;
  if (o.type === 'board') return head(p.name, '分鏡表 · ' + stats) + shotTable(p, p.rows, nums, cols);
  const k = p.settings.card;
  if (o.type === 'cards') return head(p.name, '故事板 · ' + stats) + `<div class="pcards" style="--n:${Math.min(6, o.maxCols)};--ratio:${p.settings.ratio}">${shotsOf(p).map(r => `<div class="pc">${r.c[k.image] ? `<img data-img="${r.c[k.image]}">` : '<div class="ph0"></div>'}<div class="tx"><b>鏡頭 ${nums.get(r.id)}</b> ${[k.tag1, k.tag2].map(t => r.c[t]).filter(Boolean).map(esc).join(' · ')}\n${esc(r.c[k.main] || '')}${r.c[k.sub] ? '\n' + esc(r.c[k.sub]) : ''}</div></div>`).join('')}</div>`;
  const valid = new Set(p.plans.map(x => x.id));
  const of = id => shotsOf(p).filter(r => (valid.has(r.plan) ? r.plan : '') === id);
  const planBlock = pl => { const rows = of(pl.id); return rows.length || pl.id ? `<h2>${esc(pl.name)}${[pl.date, pl.time, pl.period, pl.inout, pl.place].filter(Boolean).map(x => ' · ' + esc(x)).join('')} · ${rows.length} 個鏡頭 · ${fmtDur(totalDur(rows))}</h2>${shotTable(p, rows, nums, cols)}` : ''; };
  if (o.type === 'plan') return head(p.name, '拍攝計畫 · ' + stats) + [...p.plans, { id: '', name: '未規劃鏡頭' }].map(planBlock).join('');
  const c = p.call, picked = p.plans.filter(pl => c.planIds.includes(pl.id));
  const kv = pairs => `<div class="kv">${pairs.filter(([, v, keep]) => v || keep).map(([l, v, , wide]) => `<div>${l}</div><div class="${wide ? 'wide' : ''}">${esc(v)}</div>`).join('')}</div>`;
  return head(c.title || p.name + ' 拍攝通告', esc(p.name))
    + kv([['拍攝日期', c.date, 1], ['第一鏡時間', c.first, 1], ['拍攝地點', c.place, 1], ['天氣', c.weather, 1], ['集合時間', c.meet], ['集合地點', c.meetPlace], ['餐飲安排', c.meal], ['交通安排', c.traffic], ['備註', c.note, 0, 1], ['注意事項', c.notice, 0, 1]])
    + `<h2>人員</h2><table class="ptable"><thead><tr><th style="width:25%">職務</th><th>姓名</th></tr></thead><tbody>${c.crew.filter(m => m.role || m.name).map(m => `<tr><td>${esc(m.role)}</td><td>${esc(m.name)}</td></tr>`).join('')}</tbody></table>`
    + (c.schedule.length ? `<h2>日程</h2><table class="ptable"><thead><tr><th style="width:25%">時間</th><th>事項</th></tr></thead><tbody>${c.schedule.map(m => `<tr><td>${esc(m.time)}</td><td>${esc(m.item)}</td></tr>`).join('')}</tbody></table>` : '')
    + (c.appendPlans ? (picked.length ? picked.map(planBlock).join('') : `<h2>當日鏡頭 · ${stats}</h2>${shotTable(p, shotsOf(p), nums, cols)}`) : '');
}
function download(name, blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function viewExport(p) {
  const o = exportOpt;
  const sel = (k, opts) => `<select class="field" data-k="${k}">${opts.map(([v, l]) => `<option value="${v}" ${String(o[k]) === String(v) ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  const logo = localStorage.getItem('shotdesk.logo');
  main.innerHTML = `<style>@page{size:A4 ${o.orient};margin:10mm}</style><div class="export">
    <aside class="noprint">
      <h4>內容選擇</h4>
      ${[['board', '分鏡'], ['cards', '故事板'], ['plan', '拍攝計畫'], ['call', '拍攝通告']].map(([v, l]) => `<label class="radio"><input type="radio" name="type" data-k="type" value="${v}" ${o.type === v ? 'checked' : ''}>${l}</label>`).join('')}
      ${o.type === 'call' ? `<div class="switchrow">在通告後附上相關拍攝計畫<button class="switch ${p.call.appendPlans ? 'on' : ''}" data-act="append"></button></div>` : ''}
      <h4>匯出設定</h4>${sel('format', [['pdf', 'PDF 檔'], ['excel', 'Excel 檔']])}
      <h4>頁面設定</h4>
      <div class="four"><label>${sel('orient', [['landscape', '橫'], ['portrait', '直']])}紙張方向</label><label>${sel('font', [['s', '小'], ['m', '中'], ['l', '大']])}文字大小</label>
        <label>${sel('img', [['s', '小'], ['l', '大'], ['xl', '特大']])}圖片大小</label><label><input class="field" type="number" min="2" max="14" data-k="maxCols" value="${o.maxCols}">最大欄數</label></div>
      <div class="two"><label><input type="color" data-k="color" value="${o.color}">表頭顏色</label>
        <label><span class="logobox">${logo ? `<img src="${logo}"><button class="sbtn" data-act="logodel" title="移除">${icon('close')}</button>` : `<button class="btn sm" data-act="logo">上傳</button>`}</span>LOGO</label></div>
      <button class="btn primary big" data-act="export">${icon('ios_share')}匯出</button>
      <button class="btn" data-act="csv">${icon('table_view')}下載 CSV</button>
      <button class="btn" data-act="json">${icon('download')}下載備份檔</button>
    </aside>
    <div class="paper ${o.orient}" style="--pw:${IMG_PX[o.img]}px;--pf:${FONT_PX[o.font]}px;--pc:${o.color}">${paperHTML(p, o)}</div></div>`;
  hydrate(main);
  main.onchange = e => { const k = e.target.dataset.k; if (k) { o[k] = k === 'maxCols' ? Math.max(2, Number(e.target.value) || 6) : e.target.value; viewExport(p); } };
  main.onclick = async e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'append') { p.call.appendPlans = !p.call.appendPlans; save(p); viewExport(p); }
    else if (act === 'logo') pickFiles(false, async f => { if (!f[0]) return; localStorage.setItem('shotdesk.logo', 'data:image/png;base64,' + await b64(f[0])); viewExport(p); });
    else if (act === 'logodel') { localStorage.removeItem('shotdesk.logo'); viewExport(p); }
    else if (act === 'export' && o.format === 'pdf') {
      await Promise.all($$('.paper img', main).map(i => i.complete && i.src ? 0 : new Promise(r => { i.onload = i.onerror = r; setTimeout(r, 4000); })));
      window.print();
    } else if (act === 'export') {
      const paper = $('.paper', main).cloneNode(true);
      $$('img', paper).forEach(i => i.remove());
      download(`${p.name}.xls`, new Blob([`﻿<html><head><meta charset="utf-8"></head><body>${paper.innerHTML.replace(/<table/g, '<table border="1"')}</body></html>`], { type: 'application/vnd.ms-excel' }));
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

// ====================== boot ======================
(async () => {
  projects = (await idb.all('projects')).map(normalize);
  render();
  if (cloud.cfg) sync();
  window.addEventListener('focus', () => scheduleSync(500));
  setInterval(() => { if (document.visibilityState === 'visible') scheduleSync(0); }, 30000); // 讓 agent 透過 MCP 改的內容自動出現
  window.addEventListener('beforeunload', () => { if (pending) save(pending); });
})();
