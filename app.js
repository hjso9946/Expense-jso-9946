/* 记账本 · 主逻辑（数据默认全在 localStorage、零外域请求；云同步为可选，默认关闭） */
'use strict';

const WD = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const LS_TX = 'exp_tx_v1';
const LS_MEM = 'exp_mem_v1';
const LS_RULES = 'exp_rules_v1';
const LS_BUDGET = 'exp_budget_v1';
const LS_DEL = 'exp_del_v1';
const LS_MAP = 'exp_map_v1';
const LS_META = 'exp_meta_v1';
const LS_SYNC = 'exp_sync_v1';
const LS_SYNC_STATE = 'exp_sync_state_v1';
const LS_REM = 'exp_rem_v1';
const LS_REM_SHOWN = 'exp_rem_shown_v1';
/* 云同步默认关闭：不开启就零外网请求、数据只存本机。
   开启后账目只进你自己的【私有】数据仓库（Expense-data），绝不进公开代码仓库。 */
const SYNC_DEFAULT = {
  owner: 'hjso9946',
  repo: 'Expense-data',
  path: 'sync.json',
  token: '',
  enabled: false
};

/* ---------- 基础工具 ---------- */
function $(s, el) { return (el || document).querySelector(s); }
function $all(s, el) { return Array.from((el || document).querySelectorAll(s)); }

function toast(m) {
  let t = $('#toast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'toast';
    t.className = 'toast';
    document.body.appendChild(t);
  }
  t.textContent = m;
  t.classList.add('show');
  clearTimeout(t._t);
  t._t = setTimeout(() => t.classList.remove('show'), 1800);
}

function weekdayOf(ds) {
  try { return WD[new Date(ds + 'T12:00:00').getDay()]; } catch (e) { return ''; }
}
function fmtDate(ds) { return (ds || '') + ' ' + weekdayOf(ds); }
function todayISO() { return new Date().toISOString().slice(0, 10); }
function thisMonth() { return todayISO().slice(0, 7); }
function monthShift(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}
function daysInMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(y, m, 0).getDate();
}
function uid(p) { return (p || 'x') + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
function fmtMoney(n) {
  const v = Math.round((+n || 0) * 100) / 100;
  return (v % 1 === 0) ? String(v) : v.toFixed(2);
}

/* ---------- 存储层 ---------- */
function loadLS(key, def) {
  try {
    const v = JSON.parse(localStorage.getItem(key) || 'null');
    return v == null ? def : v;
  } catch (e) { return def; }
}
function saveLS(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); }
  catch (e) { toast('存储失败（可能超出容量），请先导出备份'); }
}

function loadTx() { const a = loadLS(LS_TX, []); return Array.isArray(a) ? a : []; }
function saveTx(list) { saveLS(LS_TX, list); schedulePush(); }

function loadMem() { return loadLS(LS_MEM, {}); }
function saveMem(m) { saveLS(LS_MEM, m); schedulePush(); }

function loadRules() { return loadLS(LS_RULES, { version: 0, keywords: [] }); }
function saveRules(r) { saveLS(LS_RULES, r); schedulePush(); }

function loadBudget() { return loadLS(LS_BUDGET, { default: 3000, months: {} }); }
function saveBudget(b) { saveLS(LS_BUDGET, b); schedulePush(); }

function loadDeletes() { return loadLS(LS_DEL, {}); }
function saveDeletes(d) { saveLS(LS_DEL, d); schedulePush(); }
function markDeleted(key) {
  if (!key) return;
  const d = loadDeletes();
  d[key] = new Date().toISOString();
  saveDeletes(d);
}
function gcDeletes() {
  const d = loadDeletes();
  const cutoff = Date.now() - 30 * 86400000;
  let changed = false;
  Object.keys(d).forEach(k => {
    const t = Date.parse(d[k] || '') || 0;
    if (t && t < cutoff) { delete d[k]; changed = true; }
  });
  if (changed) saveDeletes(d);
}
function txDelKey(id) { return 't:' + id; }

function loadMap() { return loadLS(LS_MAP, {}); }
function saveMap(m) { saveLS(LS_MAP, m); schedulePush(); }

function loadMeta() { return loadLS(LS_META, {}); }
function saveMeta(m) { saveLS(LS_META, m); schedulePush(); }

function loadCats() { const a = loadLS('exp_cats_v1', []); return Array.isArray(a) ? a : []; }
function saveCats(a) { saveLS('exp_cats_v1', a); schedulePush(); }
/** 自定义充值类型选项（代送 / 陪玩 / 代打…，按现金充值入账，仅本机） */
function loadKinds() { const a = loadLS('exp_kinds_v1', []); return Array.isArray(a) ? a : []; }
function saveKinds(a) { saveLS('exp_kinds_v1', a); }
/** 内置 + 自定义分类 */
function allCategories() { return CATEGORIES.concat(loadCats()); }
/** 分类配色：内置取 CAT_COLORS，自定义按名称散列到调色板（稳定不变） */
const CAT_PALETTE = ['#ffd166', '#06d6a0', '#118ab2', '#ef476f', '#f4a261', '#2ec4b6', '#9b5de5', '#f15bb5'];
function catColor(c) {
  if (CAT_COLORS[c]) return CAT_COLORS[c];
  if (c === PEND_CAT) return '#64748b';
  let h = 0;
  for (let i = 0; i < c.length; i++) h = (h * 31 + c.charCodeAt(i)) >>> 0;
  return CAT_PALETTE[h % CAT_PALETTE.length];
}

/* 显示用分类：还没确认分类的行显示「待分类」，不与真·「其他」混淆 */
const PEND_CAT = '待分类';
function dispCat(t) {
  return t.catSource === 'unclassified' ? PEND_CAT : (t.category || '其他');
}

function trainOn() { return loadMeta().train !== false; }

/* 训练：记住收款方分类 */
function trainPayee(payee, category) {
  const p = normalizePayee(payee);
  if (!p || !category || category === '其他') return;
  const mem = loadMem();
  const cur = mem[p] || { count: 0 };
  mem[p] = {
    category: category,
    count: (cur.count || 0) + 1,
    lastSeen: todayISO(),
    origin: 'manual'
  };
  saveMem(mem);
}

/* ---------- 规则种子合并 ---------- */
async function mergeSeedRules() {
  let seed = null;
  try {
    const res = await fetch('rules.json', { cache: 'no-store' });
    if (res.ok) seed = await res.json();
  } catch (e) { /* file:// 或离线：改用内嵌种子 */ }
  if (!seed && window.RULES_SEED) seed = window.RULES_SEED;
  if (!seed) return;
  const cur = loadRules();
  if (seed.version > (cur.version || 0)) {
    saveRules({ version: seed.version, updated: seed.updated || '', keywords: seed.keywords || [] });
  } else if (!cur.keywords || !cur.keywords.length) {
    saveRules({ version: seed.version || 1, updated: seed.updated || '', keywords: seed.keywords || [] });
  }
}

/* ---------- Tab 切换 ---------- */
function initTabs() {
  const tabs = $('#tabs');
  tabs.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-t]');
    if (!btn) return;
    $all('#tabs button').forEach(b => b.classList.toggle('on', b === btn));
    $all('.tab-pane').forEach(p => { p.hidden = true; });
    const pane = $('#tab-' + btn.dataset.t);
    if (pane) pane.hidden = false;
    if (btn.dataset.t === 'list') renderList();
    if (btn.dataset.t === 'queue') renderQueue();
    if (btn.dataset.t === 'stats') renderStats();
    if (btn.dataset.t === 'game') { gmView = 'games'; renderGame(); }
    if (btn.dataset.t === 'add' && !editingId) resetForm();
  });
}
function switchTab(name) {
  const btn = $('#tabs button[data-t="' + name + '"]');
  if (btn) { btn.click(); return; }
  // 无底栏按钮的页（导入 / 待分类）：直接切面板，底栏高亮归「明细」
  $all('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.t === 'list'));
  $all('.tab-pane').forEach(p => { p.hidden = true; });
  const pane = $('#tab-' + name);
  if (pane) pane.hidden = false;
  if (name === 'queue') renderQueue();
  if (name === 'import') refreshUndoBtn();
}

/* ---------- 明细列表 ---------- */
let listFilterCat = '';
function initList() {
  $('#listMonth').value = thisMonth();
  $('#btnThisMonth').onclick = () => { $('#listMonth').value = thisMonth(); renderList(); };
  $('#listMonth').onchange = renderList;
  $('#listSearch').oninput = renderList;
  if ($('#listPrev')) $('#listPrev').onclick = () => { $('#listMonth').value = monthShift($('#listMonth').value || thisMonth(), -1); renderList(); };
  if ($('#listNext')) $('#listNext').onclick = () => { $('#listMonth').value = monthShift($('#listMonth').value || thisMonth(), 1); renderList(); };

  renderListCatChips();
}

/** 待分类角标（明细顶部入口 chip） */
function updateQueueBadge() {
  const el = $('#qBadge');
  if (!el) return;
  const n = queueTx().length;
  el.textContent = n;
  el.style.display = n ? '' : 'none';
}

/** 常用收款方快捷填充（记一笔页，按最近使用取前 5） */
let quickPayeeList = [];
function renderQuickPayees() {
  const host = $('#quickPayees');
  if (!host) return;
  const mem = loadMem();
  const txs = loadTx().slice().sort((a, b) => (b.date + (b.time || '')).localeCompare(a.date + (a.time || '')));
  const seen = {};
  quickPayeeList = [];
  for (const t of txs) {
    const p = t.payee;
    if (!p || seen[p]) continue;
    seen[p] = 1;
    const m = mem[normalizePayee(p)];
    quickPayeeList.push({ p: p, cat: (m && m.category) || t.category || '其他' });
    if (quickPayeeList.length >= 5) break;
  }
  host.innerHTML = quickPayeeList.length
    ? quickPayeeList.map((x, i) => '<button type="button" class="chip" data-i="' + i + '">⚡ ' + esc(x.p) + '</button>').join('')
    : '<span class="chart-note">常在这记的收款方会出现在这里，点一下快速填</span>';
  host.onclick = (e) => {
    const b = e.target.closest('button[data-i]');
    if (!b) return;
    const x = quickPayeeList[+b.dataset.i];
    if (!x) return;
    $('#fPayee').value = x.p;
    fillCatSelect($('#fCat'), allCategories().indexOf(x.cat) >= 0 ? x.cat : '其他');
    $('#fAmount').focus();
  };
}

function renderListCatChips() {
  const chipHost = $('#listCatChips');
  chipHost.innerHTML = '';
  const mk = (label, val) => {
    const b = document.createElement('button');
    b.className = 'chip' + (val === listFilterCat ? ' on' : '');
    b.textContent = (val ? catIcon(val) + ' ' : '') + label;
    b.onclick = () => { listFilterCat = val; renderListCatChips(); renderList(); };
    chipHost.appendChild(b);
  };
  mk('全部', '');
  mk(PEND_CAT, PEND_CAT);
  allCategories().forEach(c => mk(c, c));
}

/** 分类集变化后刷新所有依赖分类的 UI（列表 chips / 记账下拉） */
function refreshCatUIs() {
  renderListCatChips();
  const sel = $('#fCat');
  if (sel) {
    const cur = sel.value;
    fillCatSelect(sel, allCategories().indexOf(cur) >= 0 ? cur : '其他');
  }
}

function txSortDesc(a, b) {
  const ka = a.date + ' ' + (a.time || '');
  const kb = b.date + ' ' + (b.time || '');
  return kb.localeCompare(ka);
}

function filteredTx() {
  const ym = $('#listMonth').value || thisMonth();
  const q = ($('#listSearch').value || '').trim().toLowerCase();
  return loadTx().filter(t => {
    if (t.date.slice(0, 7) !== ym) return false;
    if (listFilterCat && dispCat(t) !== listFilterCat) return false;
    if (q && (t.payee + ' ' + (t.note || '') + ' ' + (t.item || '')).toLowerCase().indexOf(q) < 0) return false;
    return true;
  }).sort(txSortDesc);
}

/* 分类 emoji 图标（市面记账 App 一眼认出分类） */
const CAT_ICONS = { '餐饮': '🍜', '交通': '🚇', '购物': '🛍️', '居家': '🏠', '通讯': '📱', '娱乐': '🎮', '医疗健康': '💊', '教育学习': '📚', '人情往来': '🧧', '其他': '📦', '待分类': '❓' };
function catIcon(cat) { return CAT_ICONS[cat] || '🏷️'; }

function catChip(cat) {
  const color = catColor(cat);
  return '<span class="cat-chip" style="color:' + color + ';border-color:' + color + '55;background:' + color + '1c">' + catIcon(cat) + ' ' + cat + '</span>';
}

function renderList() {
  renderListSummary();
  updateQueueBadge();
  const list = filteredTx();
  const host = $('#listBody');
  if (!list.length) {
    host.innerHTML = '<div class="empty">这个月还没有记录<br/>「记一笔」手动记，或「导入」微信/支付宝账单</div>';
    return;
  }
  // 按日期分组
  const groups = {};
  list.forEach(t => { (groups[t.date] = groups[t.date] || []).push(t); });
  const dates = Object.keys(groups).sort().reverse();
  let html = '';
  dates.forEach(d => {
    const items = groups[d];
    const dayOut = items.filter(t => t.direction === 'out' && !t.excluded).reduce((s, t) => s + t.amount, 0);
    const dayIn = items.filter(t => t.direction === 'in' && !t.excluded).reduce((s, t) => s + t.amount, 0);
    html += '<div class="day-head"><span>' + fmtDate(d) + '</span><span class="day-sum">支 ' + fmtMoney(dayOut) +
      (dayIn ? ' · 收 ' + fmtMoney(dayIn) : '') + '</span></div>';
    items.forEach(t => {
      html += '<div class="tx-row" data-id="' + t.id + '"' + (t.excluded ? ' style="opacity:.55"' : '') + '>' +
        '<div class="tx-main">' +
        '<div class="tx-payee">' + esc(t.payee) + (t.item && t.item !== t.payee ? '<span class="tx-item">' + esc(t.item) + '</span>' : '') + '</div>' +
        '<div class="tx-meta">' + (t.excluded ? '<span class="cat-chip" style="color:var(--muted);border-color:var(--muted)">不计入</span>' : '') + (t.time || '') + catChip(dispCat(t)) + srcBadge(t.source) + '</div>' +
        '</div>' +
        '<div class="tx-amt ' + (t.direction === 'in' ? 'in' : '') + '">' + (t.direction === 'in' ? '+' : '-') + fmtMoney(t.amount) + '</div>' +
        '<button class="del" data-act="edit" title="编辑">✎</button>' +
        '<button class="del" data-act="del" title="删除">✕</button>' +
        '</div>';
    });
  });
  host.innerHTML = html;
  host.onclick = (e) => {
    const row = e.target.closest('.tx-row');
    if (!row || !row.dataset.id) return;
    const btn = e.target.closest('button[data-act]');
    if (btn) {
      if (btn.dataset.act === 'edit') startEdit(row.dataset.id);
      if (btn.dataset.act === 'del') deleteTx(row.dataset.id);
      return;
    }
    startEdit(row.dataset.id); // 整行点一下 = 编辑（市面 App 惯例）
  };
}

/** 明细页 · 分类小计卡：所选分类当月总计 + 近 6 个月月趋势（listFilterCat='' 表示全部） */
function renderListSummary() {
  const ym = $('#listMonth').value || thisMonth();
  const cat = listFilterCat;
  const inScope = t => t.date.slice(0, 7) === ym && (!cat || dispCat(t) === cat);
  const rows = loadTx().filter(t => inScope(t) && !t.excluded);
  const out = rows.filter(t => t.direction === 'out');
  const inc = rows.filter(t => t.direction === 'in');
  const total = out.reduce((s, t) => s + t.amount, 0);
  const totalIn = inc.reduce((s, t) => s + t.amount, 0);

  $('#sumCat').innerHTML = (cat ? catChip(cat) : '<span style="color:#8b9bb0">全部分类</span>') +
    ' <span style="color:#8b9bb0">· ' + ym + '</span>';

  // 当月小计：总计 / 笔数 / 笔均 / 日均（口径同统计页：当月已过天数）
  const today = todayISO();
  const daysPassed = (ym === today.slice(0, 7)) ? (+today.slice(8)) : daysInMonth(ym);
  const avgDay = daysPassed ? total / daysPassed : 0;
  const avgTx = out.length ? total / out.length : 0;
  $('#sumTotal').textContent = fmtMoney(total);
  $('#sumSub').textContent = out.length + ' 笔 · 笔均 ' + fmtMoney(Math.round(avgTx * 100) / 100) +
    ' · 日均 ' + fmtMoney(Math.round(avgDay * 100) / 100) +
    (totalIn ? ' · 收入 ' + fmtMoney(totalIn) : '');

  // 近 6 个月该分类（或全部）月度支出趋势
  // 窗口锚定：选中月在「当前月往前 6 个月内」时窗口固定贴当前月（点柱切换时柱子不移位），否则窗口跟随选中月
  const nowYm = thisMonth();
  const windowEnd = (ym >= monthShift(nowYm, -5) && ym <= nowYm) ? nowYm : ym;
  const series = [];
  for (let k = 5; k >= 0; k--) {
    const m = monthShift(windowEnd, -k);
    const mo = loadTx().filter(t => t.date.slice(0, 7) === m && t.direction === 'out' && !t.excluded &&
      (!cat || dispCat(t) === cat)).reduce((s, t) => s + t.amount, 0);
    series.push({ label: m.slice(2), v: mo, m: m });
  }
  let selIdx = series.findIndex(s => s.m === ym);
  if (selIdx < 0) selIdx = series.length - 1;
  drawBars($('#catTrendBars'), series, {
    height: 160,
    showVals: true,
    colorFn: (x, i) => i === selIdx ? (cat ? catColor(cat) : '#5b9dff') : 'rgba(91,157,255,.35)',
    onClick: (i, item) => {
      if (item && item.m && item.m !== ym) {
        $('#listMonth').value = item.m;
        renderList();
      }
    }
  });
  $('#sumTrendVals').textContent = '近 6 个月月趋势 · 点柱子切换月份';

  // 环比（同口径上月）
  const prevYm = monthShift(ym, -1);
  const prevTotal = loadTx().filter(t => t.date.slice(0, 7) === prevYm && t.direction === 'out' &&
    (!cat || dispCat(t) === cat)).reduce((s, t) => s + t.amount, 0);
  const momEl = $('#sumMom');
  if (prevTotal > 0) {
    const delta = Math.round((total - prevTotal) / prevTotal * 100);
    let txt = '环比上月 ' + fmtMoney(prevTotal) + '：' + (delta >= 0 ? '+' : '') + delta + '%';
    if (cat) {
      const monthOut = loadTx().filter(t => t.date.slice(0, 7) === ym && t.direction === 'out')
        .reduce((s, t) => s + t.amount, 0);
      txt += monthOut ? '（占本月总支出 ' + Math.round(total / monthOut * 100) + '%）' : '';
    }
    momEl.textContent = txt;
    momEl.style.color = delta <= 0 ? '#3dd68c' : '#f07178';
  } else {
    momEl.textContent = '上月无数据';
    momEl.style.color = '#8b9bb0';
  }
}

function srcBadge(s) {
  const map = { wechat: ['微信', '#3dd68c'], alipay: ['支付宝', '#5b9dff'], manual: ['手动', '#8b9bb0'], other: ['导入', '#f5a524'] };
  const m = map[s] || map.other;
  return '<span class="src-chip" style="color:' + m[1] + '">' + m[0] + '</span>';
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function deleteTx(id) {
  const t = loadTx().find(x => x.id === id);
  if (!t) return;
  if (!confirm('删除这笔「' + t.payee + ' -' + fmtMoney(t.amount) + '」？')) return;
  saveTx(loadTx().filter(x => x.id !== id));
  markDeleted(txDelKey(id));
  renderList();
  toast('已删除');
}

/* ---------- 记一笔 / 编辑 ---------- */
let editingId = null;
let formDir = 'out';

function fillCatSelect(sel, val) {
  sel.innerHTML = '';
  allCategories().forEach(c => {
    const o = document.createElement('option');
    o.value = c;
    o.textContent = c;
    if (c === val) o.selected = true;
    sel.appendChild(o);
  });
}

function resetForm() {
  editingId = null;
  formDir = 'out';
  $('#formTitle').textContent = '记一笔';
  $all('#dirSeg button').forEach(b => b.classList.toggle('on', b.dataset.v === 'out'));
  $('#fAmount').value = '';
  $('#fPayee').value = '';
  $('#fItem').value = '';
  $('#fDate').value = todayISO();
  $('#fTime').value = new Date().toTimeString().slice(0, 5);
  fillCatSelect($('#fCat'), '餐饮');
  $('#fNote').value = '';
  $('#fTrain').checked = true;
  $('#fExclude').checked = false;
  $('#btnCancelEdit').hidden = true;
  renderQuickPayees();
}

function startEdit(id) {
  const t = loadTx().find(x => x.id === id);
  if (!t) return;
  editingId = id;
  formDir = t.direction;
  switchTab('add');
  $('#formTitle').textContent = '编辑记录';
  $all('#dirSeg button').forEach(b => b.classList.toggle('on', b.dataset.v === t.direction));
  $('#fAmount').value = t.amount;
  $('#fPayee').value = t.payee;
  $('#fItem').value = t.item || '';
  $('#fDate').value = t.date;
  $('#fTime').value = t.time || '';
  fillCatSelect($('#fCat'), t.category || '其他');
  $('#fNote').value = t.note || '';
  $('#fTrain').checked = true;
  $('#fExclude').checked = !!t.excluded;
  $('#btnCancelEdit').hidden = false;
}

function initForm() {
  fillCatSelect($('#fCat'), '餐饮');
  $('#dirSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]');
    if (!b) return;
    formDir = b.dataset.v;
    $all('#dirSeg button').forEach(x => x.classList.toggle('on', x === b));
  });
  $('#btnCancelEdit').onclick = () => { resetForm(); switchTab('list'); };
  function doSave(stay) {
    const amount = parseFloat($('#fAmount').value);
    if (!(amount > 0)) { toast('请填金额'); return; }
    const payee = $('#fPayee').value.trim() || '未知收款方';
    const cat = $('#fCat').value;
    const now = Date.now();
    const wasEdit = !!editingId;
    if (wasEdit) {
      const list = loadTx();
      const i = list.findIndex(x => x.id === editingId);
      if (i >= 0) {
        const oldCat = list[i].category;
        list[i] = Object.assign({}, list[i], {
          amount: amount, payee: payee, item: $('#fItem').value.trim(),
          date: $('#fDate').value || todayISO(), time: $('#fTime').value || '',
          direction: formDir, category: cat, note: $('#fNote').value.trim(),
          excluded: $('#fExclude').checked ? true : undefined,
          catSource: 'manual', updatedAt: now
        });
        if (cat !== oldCat && $('#fTrain').checked && trainOn()) trainPayee(payee, cat);
        saveTx(list);
        toast('已保存修改');
      }
    } else {
      const t = {
        id: uid('m'), date: $('#fDate').value || todayISO(), time: $('#fTime').value || '',
        payee: payee, item: $('#fItem').value.trim(), amount: amount, direction: formDir,
        category: cat, catSource: 'manual', catConfidence: 1,
        excluded: $('#fExclude').checked ? true : undefined,
        note: $('#fNote').value.trim(), source: 'manual', srcTxId: '',
        method: '', status: '', importBatch: '', createdAt: now, updatedAt: now
      };
      saveTx(loadTx().concat([t]));
      if ($('#fTrain').checked && trainOn()) trainPayee(payee, cat);
      toast(stay ? '已记一笔，继续～' : '已记一笔');
    }
    resetForm();
    if (!stay || wasEdit) switchTab('list'); // 保存并继续记：留在表单连着记（编辑保存仍回明细）
  }
  $('#btnSave').onclick = () => doSave(false);
  if ($('#btnSaveMore')) $('#btnSaveMore').onclick = () => doSave(true);
}

/* ---------- 导入 ---------- */
let pendingRows = [];   // 待提交草稿（含分类结果）
let pendingMapCtx = null; // 手动映射上下文

function initImport() {
  const dz = $('#dropZone');
  const fi = $('#fileInput');
  $('#btnPick').onclick = () => fi.click();
  fi.onchange = () => { handleFiles(fi.files); fi.value = ''; };
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('over'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('over'));
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    dz.classList.remove('over');
    handleFiles(e.dataTransfer.files);
  });
  $('#btnCommit').onclick = commitImport;
  $('#btnMapOk').onclick = commitMapping;
  $('#btnUndoImport').onclick = undoLastImport;
  refreshUndoBtn();
}

function refreshUndoBtn() {
  const meta = loadMeta();
  $('#btnUndoImport').hidden = !meta.lastBatch;
}

async function handleFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  let allRows = [];
  let infos = [];
  for (const f of files) {
    try {
      const buf = await f.arrayBuffer();
      const res = await parseBillFile(buf, f.name);
      if (res.needsMapping) {
        // 之前手动映射过同来源 → 自动套用
        const saved = loadMap()[res.source];
        if (saved && saved.time != null && saved.amount != null) {
          const rows = parseWithMapping(res.rows, saved, res.source);
          if (rows.length) {
            infos.push(f.name + '（' + sourceName(res.source) + ' · 已套用保存的列映射）→ ' + rows.length + ' 笔');
            allRows = allRows.concat(rows);
            continue;
          }
        }
        showMappingUI(res, f.name);
        return; // 映射完成后继续
      }
      if (!res.ok) { toast(f.name + '：' + res.error); continue; }
      infos.push(f.name + '（' + sourceName(res.source) + ' · ' + res.encoding +
        (res.fromZip ? ' · zip:' + res.fromZip : '') + '）→ ' + res.rows.length + ' 笔');
      allRows = allRows.concat(res.rows);
    } catch (e) {
      toast(f.name + ' 解析失败：' + (e.message || e));
    }
  }
  if (!allRows.length) { $('#importInfo').textContent = infos.join('；') || '没有解析到记录'; return; }
  $('#importInfo').textContent = infos.join('；');
  preparePreview(allRows);
}

function sourceName(s) {
  return { wechat: '微信', alipay: '支付宝', other: '未知来源', manual: '手动' }[s] || s;
}

function preparePreview(rows) {
  const mem = loadMem();
  const rules = loadRules();
  const existing = new Set(loadTx().map(txDedupeKey));
  const del = loadDeletes();
  pendingRows = [];
  let dup = 0;
  rows.forEach(t => {
    const key = txDedupeKey(t);
    if (existing.has(key) || del[txDelKey(t.id)]) { dup++; return; }
    const cls = classifyTx(t, rules.keywords, mem);
    pendingRows.push(Object.assign({}, t, {
      category: cls.category, catSource: cls.catSource,
      catConfidence: cls.catConfidence, reason: cls.reason
    }));
  });
  $('#pvDupNote').textContent = dup ? ('已自动跳过 ' + dup + ' 笔重复记录') : '';
  // 需要人工确认的行排前面（无建议 → 有建议 → 已自动分类），一眼看到该处理哪些
  const rank = t => t.catSource === 'unclassified' ? 0 : t.catSource === 'heuristic' ? 1 : 2;
  pendingRows.sort((a, b) => rank(a) - rank(b) || b.amount - a.amount);
  renderPreview();
}

function renderPreview() {
  const box = $('#previewBox');
  box.hidden = false;
  $('#pvCount').textContent = pendingRows.length;
  const host = $('#pvRows');
  host.innerHTML = pendingRows.map((t, i) => {
    return '<div class="pv-row" data-i="' + i + '">' +
      '<div class="tx-main">' +
      '<div class="tx-payee">' + esc(t.payee) + '</div>' +
      '<div class="tx-meta">' + t.date + ' ' + (t.time || '') + ' · ' + sourceName(t.source) +
      (t.reason ? ' · <span class="reason">' + esc(t.reason) + '</span>' : '') + '</div>' +
      '</div>' +
      '<div class="tx-amt' + (t.direction === 'in' ? ' in' : '') + '">' + (t.direction === 'in' ? '+' : '-') + fmtMoney(t.amount) + '</div>' +
      '<select class="pv-cat">' +
      (t.catSource === 'unclassified' ? '<option value="" selected disabled>选分类…</option>' : '') +
      allCategories().map(c =>
        '<option value="' + c + '"' + (c === t.category && t.catSource !== 'unclassified' ? ' selected' : '') + '>' + c + '</option>').join('') +
      '</select>' +
      '<label class="train-row small"><input type="checkbox" class="pv-train" checked/>记住</label>' +
      '</div>';
  }).join('') || '<div class="empty">没有可导入的记录</div>';

  host.onchange = (e) => {
    const row = e.target.closest('.pv-row');
    if (!row) return;
    const i = +row.dataset.i;
    if (e.target.classList.contains('pv-cat')) {
      pendingRows[i].userCat = e.target.value;
      pendingRows[i].userTrain = $('.pv-train', row).checked;
    }
    if (e.target.classList.contains('pv-train')) {
      pendingRows[i].userTrain = e.target.checked;
    }
  };
}

function commitImport() {
  if (!pendingRows.length) { toast('没有可导入的记录'); return; }
  const batch = 'b' + new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const now = Date.now();
  const list = loadTx();
  pendingRows.forEach(t => {
    let category = t.category, catSource = t.catSource;
    if (t.userCat && t.userCat !== t.category) {
      category = t.userCat;
      catSource = 'manual';
    }
    const rec = {
      id: t.id || uid('w'),
      date: t.date, time: t.time, payee: t.payee, item: t.item,
      typ: t.typ || '', // 交易类型/交易分类（游戏路由认「转账/扫二维码」语境用）
      amount: t.amount, direction: t.direction,
      category: category, catSource: catSource, catConfidence: t.catConfidence || 0,
      note: t.note, source: t.source, srcTxId: t.srcTxId,
      method: t.method, status: t.status,
      importBatch: batch, createdAt: now, updatedAt: now
    };
    list.push(rec);
    const wantsTrain = t.userTrain !== false;
    if ((catSource === 'manual' || t.userCat) && wantsTrain && trainOn()) {
      trainPayee(rec.payee, category);
    }
  });
  saveTx(list);
  // 统一导入：日常全量已进账，这里跑游戏路由——游戏行/疑似行全部进「待归档」，由用户在游戏 tab 逐笔确认归档
  const route = gmRouteFromBatch(list.filter(t => t.importBatch === batch));
  const meta = loadMeta();
  meta.lastBatch = batch;
  saveMeta(meta);
  pendingRows = [];
  $('#previewBox').hidden = true;
  $('#importInfo').textContent = '已导入 ' + list.filter(t => t.importBatch === batch).length + ' 笔（批次 ' + batch + '）';
  refreshUndoBtn();
  toast('导入完成' + (route.pend
    ? '：游戏/疑似游戏 ' + route.pend + ' 笔进「待归档」（「游戏」tab 逐笔确认归档，不自动入账）'
    : ''));
  switchTab('list');
}

function undoLastImport() {
  const meta = loadMeta();
  if (!meta.lastBatch) return;
  if (!confirm('撤销上次导入（批次 ' + meta.lastBatch + '）的全部记录？')) return;
  const batch = meta.lastBatch;
  const list = loadTx();
  const keep = [];
  const goneKeys = [];
  list.forEach(t => {
    if (t.importBatch === batch) { markDeleted(txDelKey(t.id)); goneKeys.push(t.srcTxId || t.id); }
    else keep.push(t);
  });
  saveTx(keep);
  // 该批账单自动识别出的预存一并撤掉（防重新导入后双算）
  if (goneKeys.length) {
    const g = loadGame();
    const before = g.entries.length;
    g.entries = g.entries.filter(e => !(e.kind === 'deposit' && e.srcTxId && goneKeys.indexOf(e.srcTxId) >= 0));
    if (g.entries.length !== before) saveGame(g);
  }
  meta.lastBatch = '';
  saveMeta(meta);
  refreshUndoBtn();
  renderList();
  toast('已撤销该次导入');
}

/* 手动列映射 UI */
function showMappingUI(res, fileName) {
  pendingMapCtx = res;
  const box = $('#mapBox');
  box.hidden = false;
  $('#previewBox').hidden = true;
  $('#importInfo').textContent = fileName + '：没认出表头（' + sourceName(res.source) + ' · ' + res.encoding + '），请手动对应列';

  // 预览前 5 行
  const sample = res.rows.slice(0, 5);
  $('#mapPreview').innerHTML = '<table><tr>' +
    sample[0].map((_, i) => '<th>列' + (i + 1) + '</th>').join('') + '</tr>' +
    sample.map(r => '<tr>' + r.map(c => '<td>' + esc(String(c).slice(0, 18)) + '</td>').join('') + '</tr>').join('') +
    '</table>';

  const fields = [
    ['time', '时间 *'], ['payee', '收款方'], ['amount', '金额 *'], ['dir', '收/支'],
    ['txId', '单号'], ['status', '状态'], ['method', '支付方式'], ['item', '商品'], ['note', '备注']
  ];
  const cols = (res.rows[0] || []).length;
  $('#mapFields').innerHTML = fields.map(([f, label]) => {
    return '<div class="field"><label>' + label + '</label><select data-f="' + f + '">' +
      '<option value="">（无）</option>' +
      Array.from({ length: cols }, (_, i) => '<option value="' + i + '">列' + (i + 1) + '</option>').join('') +
      '</select></div>';
  }).join('');
}

function commitMapping() {
  const res = pendingMapCtx;
  if (!res) return;
  const map = {};
  $all('#mapFields select').forEach(s => {
    if (s.value !== '') map[s.dataset.f] = +s.value;
  });
  if (map.time == null || map.amount == null) { toast('必须映射「时间」和「金额」'); return; }
  // 持久化映射
  const maps = loadMap();
  maps[res.source] = map;
  saveMap(maps);
  const rows = parseWithMapping(res.rows, map, res.source);
  $('#mapBox').hidden = true;
  if (!rows.length) { toast('按此映射没有解析到记录'); return; }
  preparePreview(rows);
}

/* ---------- 待分类队列 ---------- */
function queueTx() {
  return loadTx().filter(t => t.catSource === 'unclassified' || t.catSource === 'heuristic')
    .sort((a, b) => b.amount - a.amount);
}

function renderQueue() {
  const list = queueTx();
  $('#qCount').textContent = list.length;
  updateQueueBadge();
  const host = $('#queueBody');
  if (!list.length) {
    host.innerHTML = '<div class="empty">没有待分类的记录，太棒了 🎉</div>';
    return;
  }
  // 按收款方分组（组按合计金额降序），支持整组一键归类
  const groups = {};
  list.forEach(t => { (groups[t.payee] = groups[t.payee] || []).push(t); });
  const payees = Object.keys(groups).sort((a, b) =>
    groups[b].reduce((s, t) => s + t.amount, 0) - groups[a].reduce((s, t) => s + t.amount, 0));
  const catSel = (cls, sel) => '<select class="' + cls + '"><option value=""' + (sel ? '' : ' selected') + ' disabled>选分类…</option>' +
    allCategories().map(c => '<option value="' + c + '"' + (c === sel ? ' selected' : '') + '>' + c + '</option>').join('') +
    '<option value="__add__">＋ 新建分类…</option></select>';
  host.innerHTML = payees.map(p => {
    const rows = groups[p];
    const sum = rows.reduce((s, t) => s + t.amount, 0);
    const gSug = rows[0].catSource === 'heuristic' && rows[0].category !== '其他' ? rows[0].category : '';
    return '<div class="q-group" data-payee="' + esc(p) + '">' +
      '<div class="q-ghead"><div class="tx-payee">' + esc(p) + '</div>' +
      '<div class="tx-meta">' + rows.length + ' 笔 · 合计 ' + fmtMoney(sum) + ' 元</div>' +
      '<div class="q-gact">' + catSel('q-gcat', gSug) +
      '<button class="chip" data-act="gall">整组归入</button></div></div>' +
      rows.map(t => {
        const sug = t.catSource === 'heuristic' && t.category !== '其他'
          ? '<span class="sug">建议：' + t.category + (t.reason ? '（' + esc(t.reason) + '）' : '') + '</span>'
          : '<span class="sug none">无建议</span>';
        return '<div class="q-row" data-id="' + t.id + '">' +
          '<div class="tx-main">' +
          '<div class="tx-payee">' + esc(t.payee) + '</div>' +
          '<div class="tx-meta">' + t.date + ' ' + (t.time || '') + ' · ' + fmtMoney(t.amount) + '元 ' + sug + '</div>' +
          (t.item && t.item !== t.payee ? '<div class="tx-meta">商品：' + esc(t.item) + '</div>' : '') +
          '</div>' +
          catSel('q-cat', t.catSource === 'heuristic' && t.category !== '其他' ? t.category : '') +
          '<button class="chip" data-act="save">保存</button>' +
          '<button class="chip" data-act="skip">归其他</button>' +
          '</div>';
      }).join('') +
      '</div>';
  }).join('');

  // 下拉里「＋ 新建分类…」：当场加分类并给当前下拉选上（同设置页「添加分类」）
  host.onchange = (e) => {
    const sel = e.target.closest('select');
    if (!sel || sel.value !== '__add__') return;
    const name = (window.prompt('新分类名称（如：宠物）') || '').trim();
    if (!name) { sel.value = ''; return; }
    if (allCategories().indexOf(name) >= 0) { toast('「' + name + '」已存在'); sel.value = name; return; }
    saveCats(loadCats().concat([name]));
    host.querySelectorAll('select').forEach(s => {
      if (Array.prototype.some.call(s.options, o => o.value === name)) return;
      const opt = document.createElement('option');
      opt.value = name; opt.textContent = name;
      s.insertBefore(opt, s.querySelector('option[value="__add__"]'));
    });
    sel.value = name;
    refreshCatUIs();
    toast('已添加分类：' + name);
  };

  host.onclick = (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    // 整组归入：同收款方全部待分类行一起归
    if (btn.dataset.act === 'gall') {
      const g = btn.closest('.q-group');
      const payee = g.dataset.payee;
      const cat = g.querySelector('.q-gcat').value;
      if (!cat) { toast('先选分类'); return; }
      const list = loadTx();
      let n = 0;
      list.forEach(x => {
        if (x.payee === payee && (x.catSource === 'unclassified' || x.catSource === 'heuristic')) {
          x.category = cat;
          x.catSource = 'manual';
          x.updatedAt = Date.now();
          n++;
        }
      });
      saveTx(list);
      if (n && trainOn()) trainPayee(payee, cat);
      toast('「' + payee + '」' + n + ' 笔全部归入「' + cat + '」');
      renderQueue();
      return;
    }
    const row = btn.closest('.q-row');
    const id = row.dataset.id;
    const t = loadTx().find(x => x.id === id);
    if (!t) return;
    if (btn.dataset.act === 'save') {
      const cat = $('.q-cat', row).value;
      if (!cat) { toast('先选分类'); return; }
      updateTxCategory(id, cat, true);
    } else {
      // 归其他：确认后归入「其他」（不训练记忆）
      if (!confirm('把这笔归入「其他」（不再出现在待分类）？')) return;
      updateTxCategory(id, '其他', false, 'manual');
    }
    renderQueue();
  };
}

function updateTxCategory(id, cat, train, forceSource) {
  const list = loadTx();
  const i = list.findIndex(x => x.id === id);
  if (i < 0) return;
  list[i].category = cat;
  list[i].catSource = forceSource || 'manual';
  list[i].updatedAt = Date.now();
  saveTx(list);
  if (train && trainOn()) trainPayee(list[i].payee, cat);
  toast('已归类：' + cat);
}

$('#btnAcceptAll') && ($('#btnAcceptAll').onclick = () => {
  const list = loadTx();
  let n = 0;
  list.forEach(t => {
    if ((t.catSource === 'unclassified' || t.catSource === 'heuristic') && t.catSource === 'heuristic' && t.category !== '其他') {
      t.catSource = 'manual';
      t.updatedAt = Date.now();
      if (trainOn()) trainPayee(t.payee, t.category);
      n++;
    }
  });
  saveTx(list);
  toast(n ? ('已接受 ' + n + ' 条建议') : '没有可接受的建议');
  renderQueue();
});

/* ---------- 统计 ---------- */
let stSource = 'all'; // 来源筛选：all | wechat | alipay | manual | other
function monthTx(ym) {
  return loadTx().filter(t => t.date.slice(0, 7) === ym && !t.excluded); // 「该笔支出不计算在内」的行不进统计
}
function budgetFor(ym) {
  const b = loadBudget();
  return b.months && b.months[ym] != null ? +b.months[ym] : +b.default || 0;
}

function renderStats() {
  const ym = $('#stMonth').value || thisMonth();
  $('#stMonth').value = ym;
  const allTx = monthTx(ym);
  const tx = stSource === 'all' ? allTx : allTx.filter(t => t.source === stSource);
  const out = tx.filter(t => t.direction === 'out');
  const income = tx.filter(t => t.direction === 'in');
  const total = out.reduce((s, t) => s + t.amount, 0);
  const totalIn = income.reduce((s, t) => s + t.amount, 0);
  const budget = budgetFor(ym);
  const dim = daysInMonth(ym);
  const today = todayISO();
  const daysPassed = (ym === today.slice(0, 7)) ? (+today.slice(8)) : dim;
  const avg = daysPassed ? total / daysPassed : 0;

  // 来源筛选 chips（全部 + 本月出现过的来源）
  const srcCount = {};
  allTx.forEach(t => { if (t.direction === 'out') srcCount[t.source] = (srcCount[t.source] || 0) + t.amount; });
  const srcOptions = ['all'].concat(Object.keys(srcCount).sort((a, b) => srcCount[b] - srcCount[a]));
  $('#stSrcChips').innerHTML = srcOptions.map(s => {
    const label = s === 'all' ? '全部' : sourceName(s);
    const sub = s === 'all' ? '' : ' ' + fmtMoney(srcCount[s] || 0);
    return '<button class="chip' + (stSource === s ? ' on' : '') + '" data-src="' + s + '">' + label + sub + '</button>';
  }).join('');
  $('#stSrcChips').onclick = (e) => {
    const btn = e.target.closest('button[data-src]');
    if (!btn) return;
    stSource = btn.dataset.src;
    renderStats();
  };

  $('#stTitle').textContent = ym + ' 月度统计' +
    (stSource !== 'all' ? ' · ' + sourceName(stSource) : '') +
    (totalIn ? '（收入 ' + fmtMoney(totalIn) + '）' : '');
  $('#stTotal').textContent = fmtMoney(total);
  $('#stBudget').textContent = budget ? fmtMoney(budget) : '未设置';
  $('#stAvg').textContent = fmtMoney(Math.round(avg * 100) / 100);

  // 环比
  const prev = monthTx(monthShift(ym, -1));
  const prevTotal = prev.filter(t => t.direction === 'out').reduce((s, t) => s + t.amount, 0);
  const badge = $('#stBadge');
  if (prevTotal > 0) {
    const delta = Math.round((total - prevTotal) / prevTotal * 100);
    badge.textContent = (delta >= 0 ? '环比 +' : '环比 ') + delta + '%（上月 ' + fmtMoney(prevTotal) + '）';
    badge.className = 'badge ' + (delta <= 0 ? 'ok' : delta <= 20 ? 'warn' : 'bad');
  } else {
    badge.textContent = '上月无数据';
    badge.className = 'badge';
  }

  // 预算进度
  const prog = $('#stProg');
  const note = $('#stProgNote');
  if (budget > 0) {
    const pct = Math.min(100, total / budget * 100);
    prog.style.width = pct + '%';
    prog.className = 'prog-in ' + (pct < 80 ? 'ok' : pct <= 100 ? 'warn' : 'bad');
    note.textContent = '已用 ' + Math.round(pct) + '% · ' + (total > budget ? ('超支 ' + fmtMoney(total - budget) + ' 元') : ('剩余 ' + fmtMoney(budget - total) + ' 元'));
  } else {
    prog.style.width = '0%';
    note.textContent = '未设置预算（设置里可设）';
  }

  // 现金流预测（当月未过完时按最近花钱速度推算月底）
  const fc = $('#stForecast');
  if (ym === today.slice(0, 7) && daysPassed < dim) {
    let histOut = 0, histDays = 0;
    for (let k = 1; k <= 3; k++) {
      const m = monthShift(ym, -k);
      const mo = monthTx(m).filter(t => t.direction === 'out' &&
        (stSource === 'all' || t.source === stSource)).reduce((s, t) => s + t.amount, 0);
      histOut += mo;
      histDays += daysInMonth(m);
    }
    const pace = histDays ? histOut / histDays : avg;
    const proj = total + pace * (dim - daysPassed);
    let msg = '现金流预测：按最近 ' + (histDays ? '3 个月' : '本月') + '的花钱速度，月底预计花 ' +
      fmtMoney(Math.round(proj)) + ' 元（已花 ' + fmtMoney(total) + '，剩 ' + (dim - daysPassed) + ' 天）';
    if (budget > 0) {
      msg += proj > budget ? (' · 预计超预算 ' + fmtMoney(Math.round(proj - budget)) + ' 元')
        : (' · 预计在预算内（余 ' + fmtMoney(Math.round(budget - proj)) + ' 元）');
    }
    fc.textContent = msg;
  } else {
    fc.textContent = '';
  }

  // 每日支出柱状图
  const daily = [];
  for (let d = 1; d <= dim; d++) {
    const ds = ym + '-' + String(d).padStart(2, '0');
    const dayOut = out.filter(t => t.date === ds).reduce((s, t) => s + t.amount, 0);
    daily.push({ label: String(d), v: dayOut });
  }
  const dailyBudget = budget ? budget / dim : 0;
  drawBars($('#dayBars'), daily, { target: dailyBudget, height: 200, showVals: true });

  // 分类占比 + 饼图（未确认分类的行单列「待分类」，不混进「其他」）
  const byCat = {};
  const cntCat = {};
  out.forEach(t => {
    const c = dispCat(t);
    byCat[c] = (byCat[c] || 0) + t.amount;
    cntCat[c] = (cntCat[c] || 0) + 1;
  });
  const cats = Object.keys(byCat).sort((a, b) => byCat[b] - byCat[a]);
  drawPie($('#catPie'), cats.map(c => ({
    label: c, v: byCat[c], color: catColor(c)
  })), { height: 200 });
  $('#catBreak').innerHTML = cats.length ? cats.map(c => {
    const pct = total ? byCat[c] / total * 100 : 0;
    const color = catColor(c);
    return '<div class="cb-row" data-cat="' + esc(c) + '" style="cursor:pointer">' +
      '<div class="cb-label">' + catChip(c) + '</div>' +
      '<div class="cb-bar"><div class="cb-in" style="width:' + pct.toFixed(1) + '%;background:' + color + '"></div></div>' +
      '<div class="cb-val">' + fmtMoney(byCat[c]) + ' · ' + Math.round(pct) + '% · ' + cntCat[c] + '笔</div>' +
      '</div>';
  }).join('') : '<div class="empty">暂无数据</div>';

  // 近 30 天趋势
  const trend = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const ds = d.toISOString().slice(0, 10);
    const dayOut = loadTx().filter(t => t.date === ds && t.direction === 'out' && !t.excluded &&
      (stSource === 'all' || t.source === stSource)).reduce((s, t) => s + t.amount, 0);
    trend.push({ label: ds.slice(5), v: dayOut });
  }
  drawLine($('#trendLine'), trend, { height: 200, target: dailyBudget || undefined, color: '#5b9dff', empty: '暂无数据' });

  // 近 3 个月
  const rows = [];
  for (let k = 2; k >= 0; k--) {
    const m = monthShift(ym, -k);
    const mtx = monthTx(m).filter(t => stSource === 'all' || t.source === stSource);
    const mo = mtx.filter(t => t.direction === 'out').reduce((s, t) => s + t.amount, 0);
    const mi = mtx.filter(t => t.direction === 'in').reduce((s, t) => s + t.amount, 0);
    rows.push({ m: m, out: mo, inc: mi });
  }
  $('#momBody').innerHTML = rows.map((r, i) => {
    let mom = '—';
    let cls = '';
    if (i > 0 && rows[i - 1].out > 0) {
      const delta = Math.round((r.out - rows[i - 1].out) / rows[i - 1].out * 100);
      mom = (delta >= 0 ? '+' : '') + delta + '%';
      cls = delta <= 0 ? 'ok' : 'bad';
    }
    return '<tr class="' + cls + '"><td>' + r.m + '</td><td class="num">' + fmtMoney(r.out) +
      '</td><td class="num">' + (r.inc ? fmtMoney(r.inc) : '—') + '</td><td class="num">' + mom + '</td></tr>';
  }).join('');

  renderFinAdvice(ym, out, total, totalIn);
}

/* ---------- 理财分配建议（50/30/20 + 恩格尔系数，纯本地参考） ---------- */
function renderFinAdvice(ym, out, total, totalIn) {
  const box = $('#finAdvice');
  const baseEl = $('#finBase');
  const saveEl = $('#finSave');
  if (!box) return;

  // 收入基数：本月收入；没有就用近 3 月平均收入
  let base = totalIn, baseLabel = '本月收入';
  if (!base) {
    let sum = 0, n = 0;
    for (let k = 1; k <= 3; k++) {
      const mi = monthTx(monthShift(ym, -k)).filter(t => t.direction === 'in').reduce((s, t) => s + t.amount, 0);
      if (mi > 0) { sum += mi; n++; }
    }
    if (n) { base = sum / n; baseLabel = '近 ' + n + ' 个月平均收入'; }
  }

  const catSum = {};
  out.forEach(t => { const c = t.category || '其他'; catSum[c] = (catSum[c] || 0) + t.amount; });
  const food = catSum['餐饮'] || 0;
  const transport = catSum['交通'] || 0;
  const fun = catSum['娱乐'] || 0;
  const need = ['餐饮', '居家', '交通', '通讯', '医疗健康'].reduce((s, c) => s + (catSum[c] || 0), 0);
  const want = ['购物', '娱乐', '人情往来', '教育学习', '其他'].reduce((s, c) => s + (catSum[c] || 0), 0);

  if (base > 0) {
    baseEl.textContent = '按' + baseLabel + ' ' + fmtMoney(Math.round(base)) + ' 元计算';
    const rows = [
      { label: '餐饮', v: food, max: 30 },
      { label: '交通', v: transport, max: 10 },
      { label: '娱乐（含游戏）', v: fun, max: 10 },
      { label: '必要支出合计', v: need, max: 50 },
      { label: '想要支出合计', v: want, max: 30 }
    ];
    box.innerHTML = rows.map(r => {
      const pct = r.v / base * 100;
      const over = pct > r.max;
      return '<div class="fin-row">' +
        '<div class="fin-top"><span class="fin-label">' + r.label + '<em>建议 ≤' + r.max + '%</em></span>' +
        '<span class="fin-val ' + (over ? 'bad' : 'ok') + '">' + pct.toFixed(1) + '% · ' + fmtMoney(r.v) + ' 元</span></div>' +
        '<div class="fin-bar"><div class="fin-in ' + (over ? 'bad' : 'ok') + '" style="width:' + Math.min(100, pct / r.max * 100).toFixed(1) + '%"></div></div>' +
        '</div>';
    }).join('');
    const save = Math.round(base * 0.2);
    saveEl.innerHTML =
      '<div>💰 每月建议定存 <b>' + fmtMoney(save) + '</b> 元（收入的 20%）</div>' +
      '<div>🛟 应急金先攒 <b>' + fmtMoney(Math.round(total * 3)) + '–' + fmtMoney(Math.round(total * 6)) + '</b> 元（3–6 个月开支）</div>' +
      '<div>🎮 游戏充值建议 <b>≤' + fmtMoney(Math.round(base * 0.05)) + '</b> 元/月（收入的 5%）</div>';
  } else {
    baseEl.textContent = '没找到收入记录（记一笔工资就能给出按收入的分配建议）';
    const pct = total ? food / total * 100 : 0;
    box.innerHTML = '<div class="fin-row">' +
      '<div class="fin-top"><span class="fin-label">餐饮占支出<em>恩格尔系数 &lt;30% 为富裕</em></span>' +
      '<span class="fin-val ' + (pct > 30 ? 'bad' : 'ok') + '">' + pct.toFixed(1) + '% · ' + fmtMoney(food) + ' 元</span></div>' +
      '<div class="fin-bar"><div class="fin-in ' + (pct > 30 ? 'bad' : 'ok') + '" style="width:' + Math.min(100, pct / 30 * 100).toFixed(1) + '%"></div></div>' +
      '</div>';
    saveEl.innerHTML = '';
  }
}

function initStats() {
  $('#stMonth').value = thisMonth();
  $('#stPrev').onclick = () => { $('#stMonth').value = monthShift($('#stMonth').value, -1); renderStats(); };
  $('#stNext').onclick = () => { $('#stMonth').value = monthShift($('#stMonth').value, 1); renderStats(); };
  $('#stMonth').onchange = renderStats;
  // 分类占比行点击 → 跳明细按该分类筛选（下钻）
  const cbHost = $('#catBreak');
  if (cbHost) cbHost.addEventListener('click', (e) => {
    const row = e.target.closest('[data-cat]');
    if (!row) return;
    listFilterCat = row.dataset.cat;
    $('#listMonth').value = $('#stMonth').value || thisMonth();
    switchTab('list');
    renderListCatChips();
    renderList();
  });
  $('#btnYear').onclick = () => openYearReport();
  $('#btnFin').onclick = () => {
    const card = $('#finCard');
    card.hidden = !card.hidden;
    $('#btnFin').textContent = card.hidden ? '💡 理财分配建议' : '💡 收起建议';
  };
}

/* ---------- 年度账单 ---------- */
/** 汇总某一年的账目：总额/月度/分类/商家/年度之最 */
function yearStats(year) {
  const ys = String(year);
  const tx = loadTx().filter(t => (t.date || '').slice(0, 4) === ys && !t.excluded);
  const out = tx.filter(t => t.direction === 'out');
  const inc = tx.filter(t => t.direction === 'in');
  const totalOut = out.reduce((s, t) => s + t.amount, 0);
  const totalIn = inc.reduce((s, t) => s + t.amount, 0);
  const months = [];
  for (let m = 1; m <= 12; m++) {
    const mm = String(m).padStart(2, '0');
    months.push({
      label: m + '月',
      v: +out.filter(t => (t.date || '').slice(5, 7) === mm).reduce((s, t) => s + t.amount, 0).toFixed(2)
    });
  }
  const byCat = {};
  out.forEach(t => { const c = dispCat(t); byCat[c] = (byCat[c] || 0) + t.amount; });
  const cats = Object.keys(byCat).map(c => ({ label: c, v: +byCat[c].toFixed(2), color: catColor(c) })).sort((a, b) => b.v - a.v);
  const byPayee = {};
  out.forEach(t => {
    const p = t.payee || '（无名）';
    const g = byPayee[p] = byPayee[p] || { payee: p, count: 0, total: 0 };
    g.count++; g.total += t.amount;
  });
  const payees = Object.keys(byPayee).map(k => {
    const g = byPayee[k]; g.total = +g.total.toFixed(2); return g;
  }).sort((a, b) => b.total - a.total);
  // 年度之最
  const maxTx = out.slice().sort((a, b) => b.amount - a.amount)[0] || null;
  const withV = months.filter(m => m.v > 0);
  const maxMonth = withV.slice().sort((a, b) => b.v - a.v)[0] || null;
  const minMonth = withV.slice().sort((a, b) => a.v - b.v)[0] || null;
  const byDay = {};
  out.forEach(t => { byDay[t.date] = (byDay[t.date] || 0) + t.amount; });
  let maxDay = null;
  Object.keys(byDay).forEach(d => {
    if (!maxDay || byDay[d] > maxDay.v) maxDay = { date: d, v: +byDay[d].toFixed(2) };
  });
  const mostVisit = payees.slice().sort((a, b) => b.count - a.count)[0] || null;
  const byMonthCount = {};
  tx.forEach(t => { const mm = (t.date || '').slice(5, 7); byMonthCount[mm] = (byMonthCount[mm] || 0) + 1; });
  let busiest = null;
  Object.keys(byMonthCount).forEach(mm => {
    if (!busiest || byMonthCount[mm] > busiest.count) busiest = { month: parseInt(mm, 10), count: byMonthCount[mm] };
  });
  const night = out.filter(t => {
    const h = parseInt((t.time || '').slice(0, 2), 10);
    return !isNaN(h) && (h >= 22 || h < 5);
  });
  return {
    year: ys, txCount: tx.length,
    totalOut: +totalOut.toFixed(2), totalIn: +totalIn.toFixed(2),
    months, cats, payees, maxTx, maxMonth, minMonth, maxDay, mostVisit, busiest,
    nightCount: night.length, nightTotal: +night.reduce((s, t) => s + t.amount, 0).toFixed(2)
  };
}

/** 年度之最条目（报告与海报共用） */
function yearFunFacts(s) {
  const f = [];
  if (s.maxTx) f.push({ k: '最贵的一笔', v: (s.maxTx.payee || '（无名）') + (s.maxTx.item ? ' · ' + s.maxTx.item : '') + ' ¥' + fmtMoney(s.maxTx.amount) + '（' + s.maxTx.date + '）' });
  if (s.maxMonth) f.push({ k: '花钱最多的月份', v: s.maxMonth.label + ' ¥' + fmtMoney(s.maxMonth.v) });
  if (s.minMonth) f.push({ k: '最省的月份', v: s.minMonth.label + ' ¥' + fmtMoney(s.minMonth.v) });
  if (s.maxDay) f.push({ k: '单日最高消费', v: s.maxDay.date + ' ¥' + fmtMoney(s.maxDay.v) });
  if (s.mostVisit) f.push({ k: '最常去的商家', v: s.mostVisit.payee + '（' + s.mostVisit.count + ' 次）' });
  if (s.busiest) f.push({ k: '记账最勤的月份', v: s.busiest.month + ' 月（' + s.busiest.count + ' 笔）' });
  if (s.nightCount) f.push({ k: '夜猫子时刻（22 点后）', v: s.nightCount + ' 笔 · ¥' + fmtMoney(s.nightTotal) });
  return f;
}

let _yearOv = null;
function openYearReport(preferYear) {
  const years = Array.from(new Set(loadTx().map(t => (t.date || '').slice(0, 4)).filter(y => /^\d{4}$/.test(y)))).sort().reverse();
  if (!years.length) { toast('还没有账目数据，先导入账单'); return; }
  const y = String(preferYear || (years.indexOf(String(new Date().getFullYear())) >= 0 ? new Date().getFullYear() : years[0]));
  if (!_yearOv) {
    _yearOv = document.createElement('div');
    _yearOv.id = 'yearOv';
    _yearOv.style.cssText = 'position:fixed;inset:0;z-index:200;background:var(--bg);overflow-y:auto;display:none;padding-top:max(env(safe-area-inset-top,0px),48px)';
    document.body.appendChild(_yearOv);
  }
  renderYearReport(y, years);
  _yearOv.style.display = 'block';
}
function closeYearReport() { if (_yearOv) _yearOv.style.display = 'none'; }

function renderYearReport(y, years) {
  const s = yearStats(y);
  const ov = _yearOv;
  const facts = yearFunFacts(s);
  const total = s.totalOut;
  const top10 = s.payees.slice(0, 10);
  ov.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'wrap';
  wrap.innerHTML =
    '<div class="datebar" style="margin-top:14px">' +
      '<button id="yrClose">← 返回</button>' +
      '<div class="chips" id="yrChips" style="flex:1;justify-content:center">' +
        years.map(yy => '<span class="chip' + (yy === y ? ' on' : '') + '" data-y="' + yy + '">' + yy + '</span>').join('') +
      '</div>' +
      '<button id="yrSave">存成图片</button>' +
    '</div>' +
    '<div class="hero">' +
      '<div class="date">' + y + ' 年度账单</div>' +
      '<div class="kcal-big"><span>' + fmtMoney(s.totalOut) + '</span><em>元</em></div>' +
      '<div class="kcal-sub">年度支出 · 收入 ' + fmtMoney(s.totalIn) + ' 元 · 结余 ' + fmtMoney(s.totalIn - s.totalOut) + ' 元</div>' +
      '<div class="badge">' + s.txCount + ' 笔记录</div>' +
    '</div>' +
    '<div class="card"><h2>每月支出</h2><canvas id="yrBars"></canvas>' +
      '<div class="chart-note">橙色是花得最多的月份；想看某月明细，回统计页切月份</div></div>' +
    '<div class="card"><h2>分类占比</h2><canvas id="yrPie"></canvas><div id="yrCats"></div></div>' +
    '<div class="card"><h2>Top 10 商家</h2>' +
      '<table><tr><th>#</th><th>商家</th><th style="text-align:right">次数</th><th style="text-align:right">支出</th></tr>' +
      (top10.length ? top10.map((p, i) =>
        '<tr><td style="color:var(--muted)">' + (i + 1) + '</td><td>' + esc(p.payee) + '</td><td class="num">' + p.count + ' 次</td><td class="num">¥' + fmtMoney(p.total) + '</td></tr>'
      ).join('') : '<tr><td colspan="4" class="empty">暂无</td></tr>') +
      '</table></div>' +
    '<div class="card"><h2>年度之最</h2>' +
      (facts.length ? facts.map(f =>
        '<div style="padding:9px 2px;border-top:1px solid var(--line)">' +
          '<div style="font-size:11px;color:var(--muted)">' + esc(f.k) + '</div>' +
          '<div style="font-size:14px;font-weight:600;margin-top:2px">' + esc(f.v) + '</div>' +
        '</div>'
      ).join('') : '<div class="empty">暂无</div>') +
    '</div>' +
    '<div class="foot">数据仅存本机 · 年度账单生成于 ' + todayISO() + '</div>';
  ov.appendChild(wrap);

  $('#yrClose').onclick = closeYearReport;
  $('#yrSave').onclick = () => exportYearPoster(y);
  $('#yrChips').onclick = (e) => {
    const c = e.target.closest('.chip');
    if (c && c.dataset.y) renderYearReport(c.dataset.y, years);
  };

  requestAnimationFrame(() => {
    drawBars($('#yrBars'), s.months, { height: 200, showVals: true, colorFn: (x) => (s.maxMonth && x.label === s.maxMonth.label) ? '#f5a524' : '#5b9dff' });
    drawPie($('#yrPie'), s.cats, { height: 220 });
    $('#yrCats').innerHTML = s.cats.map(c => {
      const pct = total > 0 ? (c.v / total * 100) : 0;
      return '<div class="cb-row"><div class="cb-label">' + esc(c.label) + '</div>' +
        '<div class="cb-bar"><div class="cb-in" style="width:' + pct.toFixed(1) + '%;background:' + c.color + '"></div></div>' +
        '<div class="cb-val">¥' + fmtMoney(c.v) + ' · ' + Math.round(pct) + '%</div></div>';
    }).join('');
  });
}

/** 年度账单海报：手绘 canvas → 下载 PNG（数据不出本机） */
function exportYearPoster(y) {
  const s = yearStats(y);
  if (!s.txCount) { toast(y + ' 年没有账目'); return; }
  const W = 720, H = 1380;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d');
  const facts = yearFunFacts(s).slice(0, 7);
  ctx.fillStyle = '#0f1419'; ctx.fillRect(0, 0, W, H);

  // 标题
  ctx.textAlign = 'center'; ctx.fillStyle = '#e7eef7'; ctx.font = 'bold 42px sans-serif';
  ctx.fillText(y + ' 年度账单', W / 2, 92);
  ctx.fillStyle = '#8b9bb0'; ctx.font = '18px sans-serif';
  ctx.fillText('记账本 · 数据仅存本机', W / 2, 126);

  // 总支出 + 三栏小数
  ctx.fillStyle = '#8b9bb0'; ctx.font = '20px sans-serif';
  ctx.fillText('年度支出（元）', W / 2, 200);
  ctx.fillStyle = '#e7eef7'; ctx.font = 'bold 64px sans-serif';
  ctx.fillText(fmtMoney(s.totalOut), W / 2, 272);
  [['收入', fmtMoney(s.totalIn)], ['结余', fmtMoney(s.totalIn - s.totalOut)], ['记账', s.txCount + ' 笔']].forEach((c, i) => {
    const cx = W * (i + 0.5) / 3;
    ctx.fillStyle = '#8b9bb0'; ctx.font = '17px sans-serif';
    ctx.fillText(c[0], cx, 332);
    ctx.fillStyle = '#e7eef7'; ctx.font = 'bold 24px sans-serif';
    ctx.fillText(c[1], cx, 366);
  });

  // 每月支出柱图
  ctx.textAlign = 'left'; ctx.fillStyle = '#8b9bb0'; ctx.font = '18px sans-serif';
  ctx.fillText('每月支出', 40, 436);
  const bx0 = 40, by0 = 458, bw0 = W - 80, bh0 = 180;
  const maxM = Math.max.apply(null, s.months.map(m => m.v).concat([100])) * 1.15;
  const gap = 8, barW = (bw0 - gap * 11) / 12;
  s.months.forEach((m, i) => {
    const h = (m.v / maxM) * bh0;
    const x = bx0 + i * (barW + gap);
    const isMax = s.maxMonth && m.label === s.maxMonth.label;
    ctx.fillStyle = isMax ? '#f5a524' : '#5b9dff';
    ctx.fillRect(x, by0 + bh0 - Math.max(h, 2), barW, Math.max(h, 2));
    ctx.fillStyle = '#8b9bb0'; ctx.font = '12px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(String(i + 1), x + barW / 2, by0 + bh0 + 18);
    if (m.v > 0 && (isMax || (s.minMonth && m.label === s.minMonth.label))) {
      ctx.fillStyle = '#e6edf5'; ctx.font = '11px sans-serif';
      ctx.fillText(fmtMoney(m.v), x + barW / 2, by0 + bh0 - Math.max(h, 2) - 6);
    }
  });

  // 分类 Top5
  ctx.textAlign = 'left'; ctx.fillStyle = '#8b9bb0'; ctx.font = '18px sans-serif';
  ctx.fillText('分类 Top5', 40, 706);
  s.cats.slice(0, 5).forEach((c, i) => {
    const ry = 732 + i * 42;
    const pct = s.totalOut > 0 ? (c.v / s.totalOut * 100) : 0;
    ctx.fillStyle = 'rgba(255,255,255,.07)'; ctx.fillRect(160, ry + 2, 320, 12);
    ctx.fillStyle = c.color; ctx.fillRect(160, ry + 2, 320 * Math.min(pct / 100, 1), 12);
    ctx.fillStyle = '#e7eef7'; ctx.font = '16px sans-serif';
    ctx.fillText(c.label, 40, ry + 13);
    ctx.fillStyle = '#8b9bb0'; ctx.font = '14px sans-serif';
    ctx.fillText('¥' + fmtMoney(c.v) + ' · ' + Math.round(pct) + '%', 500, ry + 13);
  });

  // 年度之最
  ctx.fillStyle = '#8b9bb0'; ctx.font = '18px sans-serif';
  ctx.fillText('年度之最', 40, 1010);
  facts.forEach((f, i) => {
    const fy = 1042 + i * 38;
    let v = f.v;
    if (v.length > 26) v = v.slice(0, 25) + '…';
    ctx.fillStyle = '#8b9bb0'; ctx.font = '15px sans-serif';
    ctx.fillText(f.k, 40, fy);
    ctx.fillStyle = '#e7eef7'; ctx.font = 'bold 16px sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(v, W - 40, fy);
    ctx.textAlign = 'left';
  });

  ctx.fillStyle = '#8b9bb0'; ctx.font = '15px sans-serif'; ctx.textAlign = 'center';
  ctx.fillText('记账本 Expense Tracker · 生成于 ' + todayISO(), W / 2, H - 30);

  cv.toBlob(b => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(b);
    a.download = '年度账单-' + y + '.png';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast('年度账单已存图');
  }, 'image/png');
}

/* ---------- 设置 ---------- */
function renderCatManage() {
  const custom = loadCats();
  const box = $('#catChipsBox');
  box.innerHTML = CATEGORIES.map(c =>
    '<span class="chip" style="opacity:.75;cursor:default">' + c + '</span>'
  ).join('') + custom.map(c =>
    '<span class="chip on">' + esc(c) + '<button class="cat-del" data-cat="' + esc(c) + '" title="删除分类">✕</button></span>'
  ).join('');
  box.onclick = (e) => {
    const btn = e.target.closest('button[data-cat]');
    if (!btn) return;
    const name = btn.dataset.cat;
    const used = loadTx().filter(t => t.category === name).length;
    if (!confirm('删除自定义分类「' + name + '」？' + (used ? '（有 ' + used + ' 笔记录用到它，删除后这些记录归入「其他」）' : ''))) return;
    saveCats(loadCats().filter(c => c !== name));
    if (used) {
      const list = loadTx();
      list.forEach(t => {
        if (t.category === name) { t.category = '其他'; t.updatedAt = Date.now(); }
      });
      saveTx(list);
    }
    // 记忆里指向该分类的条目一并清掉，避免复活幽灵分类
    const mem = loadMem();
    let memChanged = false;
    Object.keys(mem).forEach(k => {
      if (mem[k] && mem[k].category === name) { delete mem[k]; memChanged = true; }
    });
    if (memChanged) saveMem(mem);
    renderCatManage();
    refreshCatUIs();
    toast('已删除分类：' + name);
  };
}

/** 设置页 · 云同步状态与表单回填 */
function renderSyncUI() {
  const cfg = loadSyncCfg();
  const st = $('#syncStatus');
  if (!st) return;
  const state = getSyncState();
  if (!cfg.enabled) {
    st.textContent = '未开启 · 数据只存本机，不发任何外网请求';
    st.style.color = '';
  } else if (!cfg.token) {
    st.textContent = '已开启但缺 Token · 请填写后保存';
    st.style.color = '#f5a524';
  } else {
    let line = '已开启 · 仓库 ' + cfg.owner + '/' + cfg.repo + '（私有）';
    if (state && state.msg) line += ' · ' + state.msg;
    st.textContent = line;
    st.style.color = (state && state.state === 'err') ? '#f07178' : '#3dd68c';
  }
  $('#syncToken').value = cfg.token || '';
  $('#syncRepo').value = cfg.owner + '/' + cfg.repo;
}

function initSettings() {
  renderCatManage();
  $('#btnAddCat').onclick = () => {
    const name = ($('#newCatName').value || '').trim();
    if (!name) { toast('请输入分类名'); return; }
    if (allCategories().indexOf(name) >= 0) { toast('「' + name + '」已存在'); return; }
    saveCats(loadCats().concat([name]));
    $('#newCatName').value = '';
    renderCatManage();
    refreshCatUIs();
    toast('已添加分类：' + name);
  };
  const b = loadBudget();
  $('#setBudget').value = b.default || '';
  $('#setTrain').checked = trainOn();
  $('#setTrain').onchange = () => {
    const meta = loadMeta();
    meta.train = $('#setTrain').checked;
    saveMeta(meta);
    toast($('#setTrain').checked ? '已开启自动学习' : '已关闭自动学习');
  };
  $('#btnSaveBudget').onclick = () => {
    const nb = loadBudget();
    const v = parseFloat($('#setBudget').value);
    if (v > 0) nb.default = v;
    const bm = $('#setBudgetMonth').value;
    const bv = parseFloat($('#setBudgetMonthVal').value);
    if (bm && bv > 0) { nb.months = nb.months || {}; nb.months[bm] = bv; }
    saveBudget(nb);
    toast('预算已保存');
  };
  $('#btnReclassify').onclick = () => {
    const rules = loadRules(), mem = loadMem();
    const list = loadTx();
    let n = 0;
    list.forEach(t => {
      if (t.catSource === 'unclassified' || t.catSource === 'heuristic') {
        const cls = classifyTx(t, rules.keywords, mem);
        // 规则/记忆命中 → 直接收编；启发式 → 更新建议；仍无解 → 保留原状
        if (cls.catSource !== 'unclassified') {
          t.category = cls.category; t.catSource = cls.catSource;
          t.catConfidence = cls.catConfidence; t.reason = cls.reason;
          t.updatedAt = Date.now();
          n++;
        }
      }
    });
    saveTx(list);
    toast(n ? ('重新归类了 ' + n + ' 笔') : '没有可重新归类的记录');
    renderQueue();
  };
  $('#btnExport').onclick = exportBackup;
  if ($('#btnExportCsv')) $('#btnExportCsv').onclick = exportCsv;
  /* 外观：跟随系统 / 浅色 / 深色 */
  const themeSeg = $('#themeSeg');
  if (themeSeg) {
    const cur = loadLS('exp_theme_v1', 'auto');
    $all('#themeSeg button').forEach(b => b.classList.toggle('on', b.dataset.v === cur));
    themeSeg.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-v]');
      if (!b) return;
      $all('#themeSeg button').forEach(x => x.classList.toggle('on', x === b));
      saveLS('exp_theme_v1', b.dataset.v);
      applyTheme(b.dataset.v);
    });
  }
  $('#btnImportBackup').onclick = () => $('#backupInput').click();
  $('#backupInput').onchange = (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => importBackup(String(reader.result));
    reader.readAsText(f);
    e.target.value = '';
  };
  $('#btnExportUnknown').onclick = exportUnknownPayees;
  $('#btnClear').onclick = () => {
    const syncOn = loadSyncCfg().enabled;
    if (!confirm('确定清空全部数据？此操作不可恢复（建议先导出备份）' + (syncOn ? '\n注意：开着云同步的话，云端数据之后还会同步回来。' : ''))) return;
    if (!confirm('再次确认：真的要删除所有账目、记忆和规则缓存吗？')) return;
    [LS_TX, LS_MEM, LS_RULES, LS_BUDGET, LS_DEL, LS_MAP, LS_META, 'exp_cats_v1', LS_GAME].forEach(k => localStorage.removeItem(k));
    location.reload();
  };

  /* 云同步 UI */
  renderSyncUI();
  window.addEventListener('exp-sync-state', renderSyncUI);
  $('#btnSyncSave').onclick = () => {
    const tok = $('#syncToken').value.trim();
    const repo = $('#syncRepo').value.trim();
    const cfg = loadSyncCfg();
    if (repo && repo.indexOf('/') > 0) {
      const p = repo.split('/');
      cfg.owner = p[0].trim();
      cfg.repo = p[1].trim();
    }
    cfg.token = tok;
    cfg.enabled = true;
    saveSyncCfg(cfg);
    renderSyncUI();
    startSyncLoop();
    syncNow(true);
  };
  $('#btnSyncNow').onclick = () => {
    const cfg = loadSyncCfg();
    if (!cfg.enabled) { toast('先保存并开启同步'); return; }
    syncNow(true);
  };
  $('#btnSyncOff').onclick = () => {
    const cfg = loadSyncCfg();
    cfg.enabled = false;
    saveSyncCfg(cfg);
    stopSyncLoop();
    renderSyncUI();
    toast('已关闭同步（数据只存本机）');
  };
}

function downloadJSON(obj, name) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function exportBackup() {
  downloadJSON({
    app: 'expense-tracker', version: 1, exportedAt: new Date().toISOString(),
    data: {
      tx: loadTx(), payees: loadMem(), rules: loadRules(),
      budget: loadBudget(), deletes: loadDeletes(), mappings: loadMap(), meta: loadMeta(),
      cats: loadCats(), game: loadGame()
    }
  }, '记账备份-' + todayISO().replace(/-/g, '') + '.json');
  toast('备份已导出');
}

/** 导出 CSV（Excel / 表格可直接打开，带 BOM） */
function exportCsv() {
  const rows = loadTx().slice().sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')));
  const q = s => '"' + String(s == null ? '' : s).replace(/"/g, '""') + '"';
  const head = ['日期', '时间', '方向', '收款方', '商品/用途', '金额', '分类', '备注', '来源', '不计入'];
  const lines = [head.map(q).join(',')];
  rows.forEach(t => lines.push([
    t.date, t.time || '', t.direction === 'in' ? '收入' : '支出',
    t.payee, t.item || '', t.amount, dispCat(t), t.note || '', t.source || '', t.excluded ? '是' : ''
  ].map(q).join(',')));
  const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = '记账明细-' + todayISO().replace(/-/g, '') + '.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast('CSV 已导出');
}

/** 外观：auto 跟随系统 / light / dark */
function applyTheme(mode) {
  let m = mode || 'auto';
  if (m === 'auto') {
    m = (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) ? 'light' : 'dark';
  }
  document.documentElement.setAttribute('data-theme', m);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', m === 'light' ? '#f2f4f8' : '#0f1419');
}

/** 合并删除墓碑：同一 key 取较新的删除时间（删除不会被同步/导入复活） */
function mergeDeletes(local, remote) {
  const out = Object.assign({}, local || {});
  Object.keys(remote || {}).forEach(k => {
    const a = out[k], b = remote[k];
    if (!a || (b && b > a)) out[k] = b;
  });
  return out;
}

/** 备份/云端数据合并（导入备份与云同步共用一套规则），返回新增笔数 */
function mergeBackupData(d) {
  // 先并删除墓碑，再合并数据：已删除的记录不会被带回
  if (d.deletes) saveDeletes(mergeDeletes(loadDeletes(), d.deletes));
  const del = loadDeletes();
  // 本地已有但已被删除（本机删的或云端墓碑传过来的）→ 一并剔除，删除会传播到所有设备
  const list = loadTx().filter(t => !(t && t.id && del[txDelKey(t.id)]));
  const seen = new Set(list.map(txDedupeKey));
  let added = 0;
  (d.tx || []).forEach(t => {
    if (!t) return;
    if (t.id && del[txDelKey(t.id)]) return;
    const key = txDedupeKey(t);
    if (!seen.has(key)) { seen.add(key); list.push(t); added++; }
  });
  saveTx(list);
  // 记忆合并（count 取大）
  const mem = loadMem();
  Object.keys(d.payees || {}).forEach(k => {
    const a = mem[k], b = d.payees[k];
    if (!a) mem[k] = b;
    else mem[k] = { category: b.category || a.category, count: Math.max(a.count || 0, b.count || 0), lastSeen: (b.lastSeen > a.lastSeen ? b.lastSeen : a.lastSeen), origin: 'manual' };
  });
  saveMem(mem);
  if (d.rules && d.rules.version > loadRules().version) saveRules(d.rules);
  if (d.budget) saveBudget(Object.assign(loadBudget(), d.budget));
  // 自定义分类合并（并集）
  if (Array.isArray(d.cats)) {
    const merged = loadCats();
    d.cats.forEach(c => { if (merged.indexOf(c) < 0 && CATEGORIES.indexOf(c) < 0) merged.push(c); });
    saveCats(merged);
    renderCatManage();
    refreshCatUIs();
  }
  return added;
}

function importBackup(text) {
  let doc;
  try { doc = JSON.parse(text); } catch (e) { toast('备份文件不是有效 JSON'); return; }
  const d = doc && (doc.data || doc);
  if (!d || !Array.isArray(d.tx)) { toast('备份格式不对'); return; }
  const added = mergeBackupData(d);
  // 游戏账本合并（游戏/账号/流水按 id 并集，不覆盖本地）
  let gameAdded = 0;
  if (d.game && Array.isArray(d.game.entries)) {
    const g = loadGame();
    (d.game.games || []).forEach(x => {
      if (!x || !x.id || !x.name) return;
      const ex = g.games.find(y => y.id === x.id);
      if (!ex) { g.games.push(x); return; }
      (Array.isArray(x.accounts) ? x.accounts : []).forEach(a => { if (a && a.id && !ex.accounts.some(y => y.id === a.id)) ex.accounts.push(a); });
    });
    (d.game.entries || []).forEach(x => {
      if (!x || !x.id || g.entries.some(y => y.id === x.id)) return;
      const e2 = Object.assign({}, x); // 旧扁平备份补默认归属，别让流水进不了任何游戏
      if (!e2.cashflow && !e2.gameId && g.games[0]) e2.gameId = g.games[0].id;
      if (!e2.cashflow && !e2.accountId && g.games[0] && g.games[0].accounts && g.games[0].accounts[0]) {
        e2.accountId = g.games[0].accounts[0].id;
        e2.accountName = e2.accountName || g.games[0].accounts[0].name;
      }
      g.entries.push(e2);
      gameAdded++;
    });
    // 旧版扁平备份兼容：渠道/选项并入第一个游戏
    const g0 = g.games[0];
    (d.game.channels || []).forEach(x => { if (x && x.id && !g0.channels.some(y => y.id === x.id)) g0.channels.push(x); });
    (d.game.bonuses || []).forEach(x => { if (x && x.id && !g0.bonuses.some(y => y.id === x.id)) g0.bonuses.push(x); });
    // 已删除的账单预存键并集（防止导入备份后误判预存复活）
    (Array.isArray(d.game.depSkip) ? d.game.depSkip : []).forEach(k => {
      g.depSkip = g.depSkip || [];
      if (k && g.depSkip.indexOf(k) < 0) g.depSkip.push(k);
    });
    // 待归档队列并集（id 并集）+ 已忽略墓碑并集
    (Array.isArray(d.game.pend) ? d.game.pend : []).forEach(p => {
      if (!p || !p.id) return;
      g.pend = g.pend || [];
      if (!g.pend.some(y => y.id === p.id)) g.pend.push(p);
    });
    Object.keys(d.game.pendSkip || {}).forEach(k => {
      g.pendSkip = g.pendSkip || {};
      if (!g.pendSkip[k]) g.pendSkip[k] = d.game.pendSkip[k];
    });
    saveGame(g);
  }
  // 游戏账本的笔数要单独说（日常账目为 0 时只报「新增 0 笔」像没反应）
  toast((added || gameAdded)
    ? '导入完成：日常账目新增 ' + added + ' 笔' + (d.game ? ' · 游戏账本新增 ' + gameAdded + ' 笔（在「游戏」tab 查看）' : '') + '（跳过重复）'
    : '导入完成：没有新记录（这份备份的记录之前已经导入过）');
  renderList();
}

/* ---------- 云端同步（GitHub 私有仓库 sync.json，可选，默认关闭） ----------
   不开启：零外网请求，数据只存本机。
   开启：账目只进你自己的私有仓库（Expense-data），手机/电脑任意网络互通。 */
function loadSyncCfg() {
  try {
    const c = JSON.parse(localStorage.getItem(LS_SYNC) || 'null');
    const cfg = Object.assign({}, SYNC_DEFAULT, c || {});
    // 安全迁移：账目绝不能进公开代码仓库，指向公开仓库的配置自动改回私有数据仓库
    if (cfg.repo === 'Expense-jso-9946' || cfg.repo === 'expense-tracker') {
      cfg.repo = 'Expense-data';
      try { localStorage.setItem(LS_SYNC, JSON.stringify(cfg)); } catch (e2) {}
    }
    return cfg;
  } catch (e) {
    return Object.assign({}, SYNC_DEFAULT);
  }
}
function saveSyncCfg(cfg) {
  localStorage.setItem(LS_SYNC, JSON.stringify(cfg));
}

function b64utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  bytes.forEach(b => { bin += String.fromCharCode(b); });
  return btoa(bin);
}
function unb64utf8(b64) {
  const bin = atob(b64.replace(/\n/g, ''));
  const bytes = Uint8Array.from(bin, ch => ch.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function collectCloudDoc() {
  return {
    v: 1,
    updated: new Date().toISOString(),
    data: {
      tx: loadTx(), payees: loadMem(), rules: loadRules(),
      budget: loadBudget(), deletes: loadDeletes(), mappings: loadMap(), meta: loadMeta(),
      cats: loadCats()
    }
  };
}

async function ghApi(path, opts) {
  opts = opts || {};
  const cfg = loadSyncCfg();
  const headers = {
    'Accept': 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  if (cfg.token) headers['Authorization'] = 'Bearer ' + cfg.token;
  if (opts.body) headers['Content-Type'] = 'application/json';
  return fetch('https://api.github.com' + path, {
    method: opts.method || 'GET',
    headers: headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    cache: 'no-store' // 必须绕开 HTTP 缓存：GET sha 若命中缓存会一直 409
  });
}

function setSyncState(state, msg) {
  localStorage.setItem(LS_SYNC_STATE, JSON.stringify({
    state: state,
    msg: msg || '',
    at: Date.now()
  }));
  window.dispatchEvent(new CustomEvent('exp-sync-state', { detail: { state, msg } }));
}
function getSyncState() {
  try { return JSON.parse(localStorage.getItem(LS_SYNC_STATE) || 'null'); } catch (e) { return null; }
}

async function syncPull(showToast) {
  const cfg = loadSyncCfg();
  const rawUrl = 'https://raw.githubusercontent.com/' + cfg.owner + '/' + cfg.repo + '/main/' + cfg.path;
  // 优先 raw；私有仓库 raw 一律 404，须退到 API 用 Token 读
  try {
    let doc = null;
    try {
      const res = await fetch(rawUrl + '?t=' + Date.now(), { cache: 'no-store' });
      if (res.ok) {
        doc = await res.json();
      } else if (res.status !== 404) {
        throw new Error('pull ' + res.status);
      }
    } catch (e) { /* raw 不可用（网络失败/私有仓库 404）：退到 API */ }
    if (doc === null) {
      const res = await ghApi('/repos/' + cfg.owner + '/' + cfg.repo + '/contents/' + cfg.path);
      if (res.status === 404) doc = null;
      else if (!res.ok) {
        const t = await res.text();
        throw new Error('pull ' + res.status + ' ' + t.slice(0, 100));
      } else {
        const meta = await res.json();
        doc = JSON.parse(unb64utf8(meta.content));
      }
    }
    if (!doc) {
      if (showToast) toast('云端还没有数据，点「立即同步」上传');
      setSyncState('empty', '云端暂无数据');
      return false;
    }
    applyCloudDoc(doc);
    setSyncState('ok', '已同步 ' + new Date().toLocaleTimeString());
    if (showToast) toast('已拉取云端数据');
    return true;
  } catch (e) {
    setSyncState('err', String(e.message || e).slice(0, 80));
    if (showToast) toast('同步失败：' + (e.message || e));
    return false;
  }
}

async function syncPush(showToast) {
  const cfg = loadSyncCfg();
  if (!cfg.token) {
    setSyncState('need', '缺 Token，无法上传');
    if (showToast) toast('请先填 GitHub Token');
    return false;
  }
  try {
    const doc = collectCloudDoc();
    const content = b64utf8(JSON.stringify(doc, null, 2));
    // PUT 必须带当前 sha；两台设备同时上传会撞车（409），自动取新 sha 重试
    let res = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      let sha = undefined;
      const get = await ghApi('/repos/' + cfg.owner + '/' + cfg.repo + '/contents/' + cfg.path);
      if (get.ok) {
        const meta = await get.json();
        sha = meta.sha;
      } else if (get.status !== 404) {
        const t = await get.text();
        throw new Error('push ' + get.status + ' ' + t.slice(0, 100));
      }
      res = await ghApi('/repos/' + cfg.owner + '/' + cfg.repo + '/contents/' + cfg.path, {
        method: 'PUT',
        body: {
          message: 'sync expense data ' + new Date().toISOString(),
          content: content,
          sha: sha
        }
      });
      if (res.ok || res.status !== 409) break;
    }
    if (!res.ok) {
      const t = await res.text();
      throw new Error('push ' + res.status + ' ' + t.slice(0, 100));
    }
    setSyncState('ok', '已上传 ' + new Date().toLocaleTimeString());
    if (showToast) toast('已上传云端');
    return true;
  } catch (e) {
    const m = String(e.message || e);
    setSyncState('err', m.slice(0, 80));
    if (showToast) toast('上传失败：' + m);
    return false;
  }
}

async function syncNow(showToast) {
  await syncPull(false);
  await syncPush(showToast);
}

let _syncTimer = null;
function startSyncLoop() {
  stopSyncLoop();
  const cfg = loadSyncCfg();
  // 严格可选：不开同步（或没 Token）就绝不发外网请求
  if (!cfg.enabled || !cfg.token) return;
  syncPull(false);
  _syncTimer = setInterval(() => { syncPull(false); }, 20000);
}
function stopSyncLoop() {
  if (_syncTimer) {
    clearInterval(_syncTimer);
    _syncTimer = null;
  }
}

let _pushDebounce = null;
let _applyingCloud = false;
function schedulePush() {
  if (_applyingCloud) return; // 合并云端数据时不回推，避免拉一次推一次
  const cfg = loadSyncCfg();
  if (!cfg.enabled || !cfg.token) return;
  clearTimeout(_pushDebounce);
  _pushDebounce = setTimeout(() => { syncPush(false); }, 1500);
}

function applyCloudDoc(doc) {
  if (!doc) return false;
  const d = doc.data || doc;
  if (!d || !Array.isArray(d.tx)) return false;
  _applyingCloud = true;
  try { mergeBackupData(d); } finally { _applyingCloud = false; }
  renderList();
  renderQueue();
  renderListCatChips();
  return true;
}

function exportUnknownPayees() {
  const list = queueTx();
  const groups = {};
  list.forEach(t => {
    const p = normalizePayee(t.payee);
    const g = groups[p] = groups[p] || { payee: p, count: 0, total: 0, hours: [], amounts: [], samples: [] };
    g.count++;
    g.total += t.amount;
    if (t.time) g.hours.push(parseInt(t.time.slice(0, 2), 10));
    g.amounts.push(t.amount);
    if (g.samples.length < 5) g.samples.push({ date: t.date, time: t.time, amount: t.amount, source: t.source });
  });
  const payees = Object.keys(groups).map(k => {
    const g = groups[k];
    g.avg = Math.round(g.total / g.count * 100) / 100;
    g.total = Math.round(g.total * 100) / 100;
    return g;
  });
  if (!payees.length) { toast('没有陌生收款方，都归好类了'); return; }
  downloadJSON({
    app: 'expense-tracker', kind: 'unknown-payees', exportedAt: new Date().toISOString(),
    payees: payees
  }, '陌生收款方-' + todayISO().replace(/-/g, '') + '.json');
  toast('已导出 ' + payees.length + ' 个陌生收款方');
}

/* ---------- 图表（复用卡路里手写 Canvas） ---------- */
function drawLine(canvas, series, opts) {
  opts = opts || {};
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 640;
  const cssH = opts.height || 240;
  canvas.width = cssW * dpr;
  canvas.height = cssH * dpr;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  const data = series || [];
  const vals = data.map(x => +x.v).filter(v => !isNaN(v));
  if (!data.length || !vals.length) {
    ctx.fillStyle = '#8b9bb0';
    ctx.font = '13px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(opts.empty || '暂无数据', cssW / 2, cssH / 2);
    return;
  }
  let minV = Math.min.apply(null, vals);
  let maxV = Math.max.apply(null, vals);
  if (opts.yMin != null) minV = Math.min(minV, opts.yMin);
  if (opts.yMax != null) maxV = Math.max(maxV, opts.yMax);
  const pad = Math.max(1, (maxV - minV) * 0.2) || 1;
  minV -= pad; maxV += pad;
  const padL = 40, padR = 12, padT = 14, padB = 30;
  const W = cssW - padL - padR, H = cssH - padT - padB;

  ctx.strokeStyle = '#2a3542';
  ctx.fillStyle = '#8b9bb0';
  ctx.font = '10px sans-serif';
  for (let i = 0; i <= 4; i++) {
    const y = padT + H * (i / 4);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + W, y); ctx.stroke();
    const v = maxV - (maxV - minV) * (i / 4);
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    ctx.fillText(String(Math.round(v * 10) / 10), padL - 6, y);
  }
  if (opts.target != null) {
    const ty = padT + H - ((opts.target - minV) / (maxV - minV)) * H;
    if (ty >= padT && ty <= padT + H) {
      ctx.strokeStyle = '#8b9bb0';
      ctx.setLineDash([6, 4]);
      ctx.beginPath(); ctx.moveTo(padL, ty); ctx.lineTo(padL + W, ty); ctx.stroke();
      ctx.setLineDash([]);
    }
  }
  const pt = (i) => {
    const x = data.length === 1 ? padL + W / 2 : padL + (W * i / (data.length - 1));
    const y = padT + H - (((+data[i].v || 0) - minV) / (maxV - minV)) * H;
    return [x, y];
  };
  if (data.length > 1) {
    ctx.strokeStyle = opts.color || '#5b9dff';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    data.forEach((_, i) => {
      const p = pt(i);
      if (i === 0) ctx.moveTo(p[0], p[1]);
      else ctx.lineTo(p[0], p[1]);
    });
    ctx.stroke();
  }
  data.forEach((d, i) => {
    const p = pt(i);
    ctx.fillStyle = opts.color || '#5b9dff';
    ctx.beginPath(); ctx.arc(p[0], p[1], 4, 0, Math.PI * 2); ctx.fill();
    // 每个节点都标具体数值（用户要求）
    if (opts.showVals !== false) {
      ctx.fillStyle = opts.valColor || '#c9d4e2';
      ctx.font = '9px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(String(Math.round((+d.v || 0) * 10) / 10), p[0], p[1] - 7);
    }
    const every = Math.max(1, Math.ceil(data.length / 7));
    if (i % every === 0 || i === data.length - 1) {
      ctx.fillStyle = '#8b9bb0';
      ctx.font = '9px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(d.label || '', p[0], cssH - 10);
    }
  });
}

function drawBars(canvas, series, opts) {
  opts = opts || {};
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 640;
  const cssH = opts.height || 240;
  canvas.width = cssW * dpr;
  canvas.height = cssH * dpr;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  const data = series || [];
  if (!data.length) return;
  const target = opts.target || 0;
  const maxV = Math.max(target, ...data.map(x => x.v || 0), 100) * 1.15;
  const padL = 36, padR = 8, padT = 12, padB = 28;
  const W = cssW - padL - padR, H = cssH - padT - padB;
  const n = data.length;
  const gap = 3;
  const bw = Math.max(4, (W - gap * (n - 1)) / n);

  ctx.strokeStyle = '#2a3542';
  ctx.fillStyle = '#8b9bb0';
  ctx.font = '10px sans-serif';
  for (let i = 0; i <= 4; i++) {
    const y = padT + H * (i / 4);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + W, y); ctx.stroke();
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    ctx.fillText(String(Math.round(maxV * (1 - i / 4))), padL - 6, y);
  }
  data.forEach((x, i) => {
    const val = x.v || 0;
    const h = (val / maxV) * H;
    const bx = padL + i * (bw + gap);
    const by = padT + H - h;
    if (x.v == null) {
      ctx.fillStyle = '#2a3542';
      ctx.fillRect(bx, padT + H - 2, bw, 2);
    } else {
      if (opts.colorFn) ctx.fillStyle = opts.colorFn(x, i);
      else if (!target) ctx.fillStyle = '#5b9dff';
      else {
        const diff = x.v - target;
        ctx.fillStyle = diff <= 0 ? '#3dd68c' : (diff <= target * 0.15 ? '#f5a524' : '#f07178');
      }
      if (h < 2) ctx.fillRect(bx, padT + H - 2, bw, 2);
      else ctx.fillRect(bx, by, bw, h);
    }
    if (opts.showVals) {
      ctx.fillStyle = val > 0 ? '#e6edf5' : '#5b6b7e';
      ctx.font = '10px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(fmtMoney(val), bx + bw / 2, (x.v == null ? padT + H : by) - 3);
    }
    if (n <= 14 || i % 3 === 0) {
      ctx.fillStyle = '#8b9bb0';
      ctx.font = '9px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(x.label, bx + bw / 2, cssH - 10);
    }
  });
  if (target > 0) {
    const ty = padT + H - (target / maxV) * H;
    ctx.strokeStyle = '#8b9bb0';
    ctx.setLineDash([6, 4]);
    ctx.beginPath(); ctx.moveTo(padL, ty); ctx.lineTo(padL + W, ty); ctx.stroke();
    ctx.setLineDash([]);
  }
  // 点击柱子：按列命中（含柱下标签区），回调 (i, 数据项)
  if (opts.onClick) {
    canvas.style.cursor = 'pointer';
    canvas.onclick = (e) => {
      const rect = canvas.getBoundingClientRect();
      const x = (e.clientX - rect.left) * (cssW / (rect.width || cssW));
      const i = Math.floor((x - padL) / (bw + gap));
      if (i >= 0 && i < n) opts.onClick(i, data[i]);
    };
  } else {
    canvas.style.cursor = '';
    canvas.onclick = null;
  }
}

/** 甜甜圈饼图：slices=[{label,v,color}]，扇区内标百分比，中心标总额 */
function drawPie(canvas, slices, opts) {
  opts = opts || {};
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 640;
  const cssH = opts.height || 220;
  canvas.width = cssW * dpr;
  canvas.height = cssH * dpr;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  const data = (slices || []).filter(s => s.v > 0);
  const total = data.reduce((s, x) => s + x.v, 0);
  if (!data.length || total <= 0) {
    ctx.fillStyle = '#8b9bb0';
    ctx.font = '13px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(opts.empty || '暂无数据', cssW / 2, cssH / 2);
    return;
  }
  const cx = cssW / 2, cy = cssH / 2;
  const R = Math.min(cssW, cssH) / 2 - 14;
  const r = R * 0.62;
  let angle = -Math.PI / 2;
  data.forEach(s => {
    const sweep = (s.v / total) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, R, angle, angle + sweep);
    ctx.closePath();
    ctx.fillStyle = s.color || '#8b9bb0';
    ctx.fill();
    const pct = s.v / total * 100;
    if (pct >= 6) { // 太薄的扇区不标，避免叠字
      const mid = angle + sweep / 2;
      const lr = (R + r) / 2;
      ctx.fillStyle = '#0f1419';
      ctx.font = 'bold 11px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(Math.round(pct) + '%', cx + Math.cos(mid) * lr, cy + Math.sin(mid) * lr);
    }
    angle += sweep;
  });
  // 中心挖空 + 总额
  ctx.globalCompositeOperation = 'destination-out';
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = '#e6edf5';
  ctx.font = 'bold 15px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(fmtMoney(total), cx, cy - 8);
  ctx.fillStyle = '#8b9bb0';
  ctx.font = '11px sans-serif';
  ctx.fillText(opts.centerLabel || '总支出', cx, cy + 12);
}

/* ---------- CSS（沿用卡路里暗色主题） ---------- */
(function injectCSS() {
  const css = `
:root{--bg:#0f1419;--card:#1a222c;--text:#e7eef7;--muted:#8b9bb0;--ok:#3dd68c;--warn:#f5a524;--bad:#f07178;--line:#2a3542;--accent:#5b9dff;--accent2:#7c6cff}
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;background:var(--bg);color:var(--text);padding:calc(14px + max(env(safe-area-inset-top), 48px)) calc(14px + env(safe-area-inset-right)) calc(40px + env(safe-area-inset-bottom)) calc(14px + env(safe-area-inset-left));-webkit-tap-highlight-color:transparent}
.wrap{max-width:520px;margin:0 auto}
.datebar{display:flex;gap:8px;align-items:center;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:10px 12px;margin-bottom:12px}
.datebar input{flex:1;background:rgba(255,255,255,.06);border:1px solid var(--line);color:var(--text);border-radius:10px;padding:10px;font-size:14px;outline:none;min-width:0}
.datebar button{border:0;background:rgba(91,157,255,.15);color:var(--accent);font-weight:700;border-radius:10px;padding:10px 12px;font-size:12px;cursor:pointer;white-space:nowrap}
.hero{text-align:center;padding:8px 0 14px}
.hero .date{color:var(--muted);font-size:13px}
.kcal-big{font-size:48px;font-weight:800;line-height:1.05;margin:4px 0 2px;letter-spacing:-1px}
.kcal-big em{font-style:normal;font-size:18px;font-weight:700;color:var(--muted);margin-left:6px}
.kcal-sub{font-size:14px;color:var(--muted);margin-bottom:10px}
.badge{display:inline-block;padding:6px 14px;border-radius:999px;font-size:13px;font-weight:600}
.badge.ok{background:rgba(61,214,140,.15);color:var(--ok)}
.badge.warn{background:rgba(245,165,36,.15);color:var(--warn)}
.badge.bad{background:rgba(240,113,120,.15);color:var(--bad)}
.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:16px;margin-bottom:14px}
.card h2{font-size:12px;color:var(--muted);font-weight:600;letter-spacing:.08em;text-transform:uppercase;margin-bottom:12px}
.grid{display:grid;gap:10px}
.g2{grid-template-columns:1fr 1fr}
table{width:100%;border-collapse:collapse;font-size:13px}
td,th{padding:9px 4px;text-align:left}
td.num{text-align:right;font-variant-numeric:tabular-nums}
th{color:var(--muted);font-weight:500;font-size:11px;border-bottom:1px solid var(--line)}
tr+tr td{border-top:1px solid var(--line)}
tr.ok td{color:var(--ok)} tr.bad td{color:var(--bad)}
.empty{color:var(--muted);text-align:center;padding:20px 0 !important}
.btn{border:0;border-radius:12px;padding:13px 14px;font-size:15px;font-weight:600;cursor:pointer;background:linear-gradient(135deg,var(--accent),var(--accent2));color:#fff;width:100%}
.btn:active{opacity:.85}
.btn.ghost{background:rgba(255,255,255,.06);color:var(--text)}
.btn.ghost.danger{background:rgba(240,113,120,.15);color:var(--bad)}
.chips{display:flex;flex-wrap:wrap;gap:8px}
.chip{background:rgba(91,157,255,.12);color:var(--accent);border:1px solid rgba(91,157,255,.25);border-radius:999px;padding:8px 11px;font-size:12px;cursor:pointer;user-select:none}
.chip.on{background:rgba(91,157,255,.3);color:#fff}
.cat-del{margin-left:6px;padding:0 2px;background:none;border:none;color:inherit;font-size:11px;cursor:pointer;opacity:.8}
.cat-del:hover{opacity:1}
.chip:active{transform:scale(.97)}
input[type=text],input[type=number],input[type=date],input[type=time],input[type=month],select{width:100%;background:rgba(255,255,255,.06);border:1px solid var(--line);color:var(--text);border-radius:12px;padding:12px;font-size:16px;outline:none}
select option{background:#fff;color:#111}
input:focus,select:focus{border-color:var(--accent)}
label{display:block;font-size:11px;color:var(--muted);margin:0 0 6px}
.field{margin-bottom:12px}
.seg{display:grid;grid-template-columns:repeat(2,1fr);gap:6px;background:rgba(255,255,255,.04);padding:4px;border-radius:12px}
.seg button{border:0;background:transparent;color:var(--muted);padding:10px 4px;border-radius:9px;font-size:13px;font-weight:600;cursor:pointer}
.seg button.on{background:rgba(91,157,255,.2);color:var(--accent)}
.tabs{display:grid;grid-template-columns:repeat(7,1fr);gap:5px;margin-bottom:14px}
.tabs button{border:0;background:rgba(255,255,255,.05);color:var(--muted);padding:11px 2px;border-radius:11px;font-size:11px;font-weight:600;cursor:pointer}
.tabs button.on{background:rgba(91,157,255,.18);color:var(--accent)}
.toast{position:fixed;left:50%;top:max(calc(56px + env(safe-area-inset-top, 0px)), 112px);transform:translateX(-50%) translateY(-80px);background:#222c38;color:#fff;padding:12px 18px;border-radius:12px;font-size:14px;transition:transform .25s;z-index:99;box-shadow:0 8px 24px rgba(0,0,0,.35);max-width:90vw}
.toast.show{transform:translateX(-50%) translateY(0)}
.del{color:var(--bad);background:none;border:0;font-size:16px;cursor:pointer;padding:4px 6px}
.foot{text-align:center;color:var(--muted);font-size:11px;margin-top:18px;opacity:.75;line-height:1.7}
canvas{width:100%;height:200px;display:block}
.legend{display:flex;gap:12px;flex-wrap:wrap;font-size:11px;color:var(--muted);margin-top:8px}
.legend i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:4px;vertical-align:-1px}
.chart-note{font-size:11px;color:var(--muted);margin-top:8px;line-height:1.6}
/* ⓘ 规则图标：点击才展开规则，页面不摆规则长文 */
.gm-info{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:50%;border:1px solid var(--muted);color:var(--muted);font-size:10px;font-style:italic;font-weight:700;cursor:pointer;user-select:none;vertical-align:middle;margin-left:6px;padding:0;line-height:1;background:none;flex:none}
.gm-info:hover{border-color:#5b9dff;color:#5b9dff}
.gm-info.on{border-color:#5b9dff;color:#5b9dff;background:rgba(91,157,255,.12)}
.gm-info-body{display:none;font-size:11px;color:var(--muted);margin-top:6px;line-height:1.7;padding:8px 10px;border-left:2px solid rgba(127,127,127,.35);background:rgba(127,127,127,.07);border-radius:6px}
.gm-info-body.open{display:block}
.gm-info-body b{color:inherit}
.day-head{display:flex;justify-content:space-between;align-items:center;padding:10px 2px 6px;font-size:12px;color:var(--muted);font-weight:600}
.day-sum{font-weight:500}
.tx-row{display:flex;align-items:center;gap:8px;padding:10px 2px;border-top:1px solid var(--line)}
.tx-main{flex:1;min-width:0}
.tx-payee{font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tx-item{font-size:11px;color:var(--muted);font-weight:400;margin-left:6px}
.tx-meta{font-size:11px;color:var(--muted);margin-top:3px;display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.tx-amt{font-size:15px;font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap}
.tx-amt.in{color:var(--ok)}
.cat-chip{display:inline-block;padding:2px 8px;border-radius:999px;font-size:10px;border:1px solid}
.src-chip{font-size:10px;opacity:.85}
.reason{opacity:.85;font-style:italic}
.pv-row{display:flex;align-items:center;gap:8px;padding:9px 2px;border-top:1px solid var(--line);flex-wrap:wrap}
.pv-cat,.q-cat{width:auto;min-width:88px;padding:8px;font-size:12px;border-radius:9px}
.train-row{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--muted);cursor:pointer;margin:2px 0}
.train-row input{width:auto}
.train-row.small{font-size:10px;white-space:nowrap}
.q-group{margin:10px 0 2px;border:1px solid var(--line);border-radius:12px;padding:6px 8px}
.q-ghead{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:4px 2px}
.q-gact{margin-left:auto;display:flex;gap:8px;align-items:center}
.q-row{display:flex;align-items:center;gap:8px;padding:9px 2px;border-top:1px solid var(--line);flex-wrap:wrap}
.sug{color:var(--warn)}
.sug.none{color:var(--muted)}
.drop{border:2px dashed var(--line);border-radius:16px;padding:26px 16px;text-align:center;color:var(--muted);font-size:13px;transition:border-color .2s,background .2s}
.drop.over{border-color:var(--accent);background:rgba(91,157,255,.08)}
.drop-icon{font-size:34px;margin-bottom:8px}
.prog{height:10px;background:rgba(255,255,255,.08);border-radius:999px;overflow:hidden;margin:4px 0}
.prog-in{height:100%;border-radius:999px;transition:width .3s;width:0}
.prog-in.ok{background:var(--ok)} .prog-in.warn{background:var(--warn)} .prog-in.bad{background:var(--bad)}
.cb-row{display:flex;align-items:center;gap:8px;margin-bottom:9px}
.cb-label{width:76px;flex-shrink:0}
.cb-bar{flex:1;height:10px;background:rgba(255,255,255,.07);border-radius:999px;overflow:hidden}
.cb-in{height:100%;border-radius:999px}
.cb-val{width:86px;text-align:right;font-size:11px;color:var(--muted);font-variant-numeric:tabular-nums}
.fin-row{margin-bottom:14px}
.fin-top{display:flex;justify-content:space-between;align-items:baseline;gap:10px;margin-bottom:6px}
.fin-label{font-size:13px;font-weight:600}
.fin-label em{font-style:normal;font-size:11px;font-weight:400;color:var(--muted);margin-left:6px}
.fin-val{font-size:12px;font-variant-numeric:tabular-nums;white-space:nowrap}
.fin-val.ok{color:var(--ok)} .fin-val.bad{color:var(--bad)}
.fin-bar{height:8px;background:rgba(255,255,255,.07);border-radius:999px;overflow:hidden}
.fin-in{height:100%;border-radius:999px;transition:width .3s}
.fin-in.ok{background:linear-gradient(90deg,#2ea043,#3fb950)} .fin-in.bad{background:linear-gradient(90deg,#c93c37,#e5534b)}
.fin-tip{margin:14px 0 10px;padding:12px 14px;background:rgba(91,157,255,.08);border:1px solid rgba(91,157,255,.18);border-radius:12px;font-size:13px;line-height:2.1}
.fin-tip b{color:#5b9dff;font-variant-numeric:tabular-nums}
.gm-row{display:flex;align-items:center;gap:8px;padding:9px 2px;border-top:1px solid var(--line);font-size:13px}
.gm-main{flex:1;min-width:0}
.gm-sub{font-size:11px;color:var(--muted);margin-top:2px}
.gm-amt{font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap;text-align:right}
.gm-amt.in{color:var(--ok)}
.opt-row{display:flex;align-items:center;gap:8px;padding:8px 2px;border-top:1px solid var(--line);font-size:12px}
/* ===== 市场级 UX 层（底部导航 / 浅色主题 / 触达）：覆盖在上面，不动旧规则 ===== */
.tabs{position:fixed;left:0;right:0;bottom:0;z-index:60;grid-template-columns:repeat(5,1fr);gap:0;margin:0;padding:6px 2px calc(6px + env(safe-area-inset-bottom));background:rgba(15,20,25,.94);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);border-top:1px solid var(--line)}
.tabs button{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;background:transparent;border-radius:12px;padding:5px 2px;font-size:10px;font-weight:600;min-height:50px}
.tabs .tab-ic{font-size:19px;line-height:1}
.tabs button.on{background:transparent;color:var(--accent)}
.tabs button.mid .tab-ic{display:flex;align-items:center;justify-content:center;width:42px;height:42px;margin-top:-18px;border-radius:50%;background:linear-gradient(135deg,var(--accent),var(--accent2));color:#fff;font-size:24px;font-weight:700;box-shadow:0 6px 16px rgba(91,157,255,.4)}
body{padding-bottom:calc(100px + env(safe-area-inset-bottom))}
.card{border-radius:18px}
.btn{border-radius:14px}
.chip{min-height:36px;display:inline-flex;align-items:center}
.tx-row{cursor:pointer;border-radius:12px;transition:background .15s}
.tx-row:active{background:rgba(127,127,127,.10)}
.q-badge{display:inline-block;min-width:18px;padding:1px 6px;border-radius:999px;background:rgba(240,113,120,.22);color:var(--bad);font-size:10px;font-weight:700;margin-left:2px}
.cb-label{width:100px}
#quickPayees .chip{border-color:rgba(245,165,36,.35);background:rgba(245,165,36,.12);color:var(--warn)}
/* 浅色主题（跟随系统 / 设置里可切） */
:root[data-theme=light]{--bg:#f2f4f8;--card:#ffffff;--text:#1c2430;--muted:#667085;--line:#e3e8ef;--ok:#0ca678;--warn:#e8930c;--bad:#e03131;--accent:#3b7ddd;--accent2:#6a5bff}
:root[data-theme=light] input[type=text],:root[data-theme=light] input[type=number],:root[data-theme=light] input[type=date],:root[data-theme=light] input[type=time],:root[data-theme=light] input[type=month],:root[data-theme=light] input[type=datetime-local],:root[data-theme=light] select,:root[data-theme=light] .btn.ghost,:root[data-theme=light] .seg{background:rgba(20,30,50,.05)}
:root[data-theme=light] .chip{background:rgba(59,125,221,.10);border-color:rgba(59,125,221,.28);color:var(--accent)}
:root[data-theme=light] .chip.on{background:rgba(59,125,221,.28);color:#fff}
:root[data-theme=light] .seg button.on{background:rgba(59,125,221,.16);color:var(--accent)}
:root[data-theme=light] .datebar input,:root[data-theme=light] .datebar button{background:rgba(20,30,50,.05)}
:root[data-theme=light] .tabs{background:rgba(255,255,255,.95)}
:root[data-theme=light] .prog,:root[data-theme=light] .cb-bar,:root[data-theme=light] .fin-bar{background:rgba(20,30,50,.08)}
:root[data-theme=light] .drop{background:rgba(20,30,50,.02)}
:root[data-theme=light] .drop.over{background:rgba(59,125,221,.08)}
:root[data-theme=light] .gm-info-body{background:rgba(20,30,50,.04);border-left-color:rgba(20,30,50,.2)}
:root[data-theme=light] .fin-tip{background:rgba(59,125,221,.07);border-color:rgba(59,125,221,.16)}
:root[data-theme=light] .fin-tip b{color:var(--accent)}
:root[data-theme=light] .toast{background:#1c2430}
:root[data-theme=light] #quickPayees .chip{background:rgba(232,147,12,.12);border-color:rgba(232,147,12,.30);color:var(--warn)}
`;
  const st = document.createElement('style');
  st.textContent = css;
  document.head.appendChild(st);
})();

/* ---------- PWA：注册 Service Worker + 安装提示 ---------- */
(function () {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    });
  }

  let deferred = null;
  const banner = document.createElement('div');
  banner.id = 'pwaInstall';
  banner.style.cssText = 'position:fixed;left:12px;right:12px;bottom:calc(84px + env(safe-area-inset-bottom));z-index:98;display:none;gap:10px;align-items:center;background:#222c38;border:1px solid #2a3542;border-radius:14px;padding:12px 14px;box-shadow:0 10px 30px rgba(0,0,0,.4)';
  banner.innerHTML = '<div style="flex:1;font-size:13px;color:#e6edf3">装到桌面，当软件用</div>' +
    '<button id="pwaYes" style="border:0;background:#5b9dff;color:#fff;border-radius:10px;padding:9px 14px;font-size:13px;cursor:pointer">安装</button>' +
    '<button id="pwaNo" style="border:0;background:transparent;color:#8b9bb0;padding:9px 10px;font-size:13px;cursor:pointer">不用</button>';
  document.body.appendChild(banner);

  const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) && !window.MSStream;
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;

  if (!isStandalone && isIOS && !localStorage.getItem('pwa_hint_dismissed')) {
    banner.querySelector('div').textContent = 'iPhone：Safari 分享 → 添加到主屏幕，当软件用';
    banner.querySelector('#pwaYes').textContent = '知道了';
    banner.style.display = 'flex';
    clearTimeout(banner._t); banner._t = setTimeout(() => { banner.style.display = 'none'; }, 6000); // 横幅几秒自动收起
    banner.querySelector('#pwaYes').onclick = () => {
      localStorage.setItem('pwa_hint_dismissed', '1');
      banner.style.display = 'none';
    };
    banner.querySelector('#pwaNo').onclick = () => {
      localStorage.setItem('pwa_hint_dismissed', '1');
      banner.style.display = 'none';
    };
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e;
    if (isStandalone || localStorage.getItem('pwa_hint_dismissed')) return;
    banner.querySelector('div').textContent = '装到桌面，当软件用（可离线打开）';
    banner.querySelector('#pwaYes').textContent = '安装';
    banner.style.display = 'flex';
    clearTimeout(banner._t); banner._t = setTimeout(() => { banner.style.display = 'none'; }, 6000); // 横幅几秒自动收起
    banner.querySelector('#pwaYes').onclick = async () => {
      if (deferred) {
        deferred.prompt();
        try { await deferred.userChoice; } catch (err) {}
        deferred = null;
      }
      banner.style.display = 'none';
      localStorage.setItem('pwa_hint_dismissed', '1');
    };
    banner.querySelector('#pwaNo').onclick = () => {
      banner.style.display = 'none';
      localStorage.setItem('pwa_hint_dismissed', '1');
    };
  });

  window.addEventListener('appinstalled', () => {
    banner.style.display = 'none';
    toast('已安装到桌面');
  });
})();

/* ---------- 提醒（横幅通知） ---------- */
/* 提醒设置仅存本台设备（不进备份、不进云同步）。
   系统允许通知时发系统横幅（装成 PWA 切到别的应用也可能收到）；
   不允许/失败时回退到页面内顶部横幅。 */
const REM_DEFAULT = { daily: false, time: '21:00', budget: false, fixed: [] };

function loadRem() {
  const r = loadLS(LS_REM, {}) || {};
  return {
    daily: !!r.daily,
    time: /^\d{2}:\d{2}$/.test(r.time || '') ? r.time : '21:00',
    budget: !!r.budget,
    fixed: Array.isArray(r.fixed) ? r.fixed.filter(f => f && f.day && f.text) : []
  };
}
function saveRem(r) { saveLS(LS_REM, r); scheduleDailyReminder(); }

function loadRemShown() {
  const s = loadLS(LS_REM_SHOWN, {}) || {};
  // GC：只保留最近 40 天的去重记录
  const cutoff = Date.now() - 40 * 86400000;
  let changed = false;
  Object.keys(s).forEach(d => {
    const t = Date.parse(d + 'T12:00:00') || 0;
    if (!t || t < cutoff) { delete s[d]; changed = true; }
  });
  if (changed) saveLS(LS_REM_SHOWN, s);
  return s;
}
function saveRemShown(s) { saveLS(LS_REM_SHOWN, s); }

/** 发一条提醒：优先系统横幅，不行就页面内顶部横幅 */
function showRemind(title, body) {
  const fallback = () => showRemindBanner(title, body);
  try {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') { fallback(); return; }
    const opts = { body: body, tag: 'exp-rem', icon: 'icon-96.png' };
    if (navigator.serviceWorker && navigator.serviceWorker.ready) {
      navigator.serviceWorker.ready
        .then(reg => reg.showNotification(title, opts))
        .catch(() => { try { new Notification(title, opts); } catch (e) { fallback(); } });
    } else {
      new Notification(title, opts);
    }
  } catch (e) { fallback(); }
}

/** 页面内顶部横幅（系统通知不可用时的兜底） */
function showRemindBanner(title, body) {
  let b = document.getElementById('remBanner');
  if (b) b.remove();
  b = document.createElement('div');
  b.id = 'remBanner';
  b.style.cssText = 'position:fixed;top:max(calc(12px + env(safe-area-inset-top,0px)), 62px);left:12px;right:12px;z-index:9999;' +
    'background:#1b2430;border:1px solid #2c3a4d;border-radius:12px;padding:12px 14px;box-shadow:0 8px 24px rgba(0,0,0,.45);';
  const t1 = document.createElement('div');
  t1.style.cssText = 'font-weight:600';
  t1.textContent = title;
  const t2 = document.createElement('div');
  t2.style.cssText = 'margin-top:4px;font-size:13px;color:#8b9bb0';
  t2.textContent = body;
  const btn = document.createElement('button');
  btn.className = 'btn ghost';
  btn.style.cssText = 'margin-top:10px;width:auto;padding:8px 16px';
  btn.textContent = '知道了';
  btn.onclick = () => b.remove();
  b.appendChild(t1); b.appendChild(t2); b.appendChild(btn);
  document.body.appendChild(b);
  b._t = setTimeout(() => { if (b.parentNode) b.remove(); }, 4500); // 横幅只留几秒自动消失，不挡视线
}

/** 每日「记账提醒」：当天没记账才提醒，一天最多一次 */
function fireDailyReminder() {
  const rem = loadRem();
  if (!rem.daily) return;
  const d = todayISO();
  const shown = loadRemShown();
  const s = shown[d] || {};
  if (s.daily) return;
  s.daily = true;
  shown[d] = s;
  saveRemShown(shown);
  const hasTxToday = loadTx().some(t => t && t.date === d);
  if (!hasTxToday) showRemind('记账提醒', '今天还没有记账哦，记一笔？');
}

/** 启动/回到页面/定时巡检：补发错过的每日提醒 + 预算与固定日子（全部一天一次去重） */
function checkReminders() {
  const rem = loadRem();
  if (!rem.daily && !rem.budget && !rem.fixed.length) return;
  const d = todayISO();
  const shown = loadRemShown();
  const s = shown[d] || {};
  let changed = false;

  // 每日记账：设定时间已过且当天没记过账 → 补发一次（页面关着错过定时也能提醒）
  if (rem.daily && !s.daily) {
    const p = (rem.time || '21:00').split(':').map(Number);
    const now = new Date();
    if (now.getHours() > p[0] || (now.getHours() === p[0] && now.getMinutes() >= p[1])) {
      s.daily = true; changed = true;
      const hasTxToday = loadTx().some(t => t && t.date === d);
      if (!hasTxToday) showRemind('记账提醒', '今天还没有记账哦，记一笔？');
    }
  }

  // 预算：本月支出达 80% / 100% 各提醒一天一次
  if (rem.budget) {
    const budget = budgetFor(thisMonth());
    if (budget > 0) {
      const spent = monthTx(thisMonth()).filter(t => t.direction === 'out').reduce((a, t) => a + t.amount, 0);
      const pct = spent / budget * 100;
      if (pct >= 100) {
        if (!s.budget100) {
          s.budget100 = true; s.budget80 = true; changed = true;
          showRemind('预算提醒', '本月已超支：花了 ' + fmtMoney(spent) + ' / 预算 ' + fmtMoney(budget) + ' 元');
        }
      } else if (pct >= 80 && !s.budget80) {
        s.budget80 = true; changed = true;
        showRemind('预算提醒', '本月预算已用 ' + Math.round(pct) + '%（' + fmtMoney(spent) + ' / ' + fmtMoney(budget) + ' 元）');
      }
    }
  }

  // 固定日子：今天是几号就提醒几号的条目（同一天多条各自去重）
  const day = new Date().getDate();
  (rem.fixed || []).forEach(f => {
    if (+f.day !== day) return;
    s.fixedKeys = Array.isArray(s.fixedKeys) ? s.fixedKeys : [];
    const key = f.day + '|' + f.text;
    if (s.fixedKeys.indexOf(key) >= 0) return;
    s.fixedKeys.push(key); changed = true;
    showRemind('固定提醒', f.text);
  });

  if (changed) { shown[d] = s; saveRemShown(shown); }
}

/** 到点定时器：只管每日记账提醒（预算/固定日子靠巡检），到点后自动排下一次 */
let _remTimer = null;
function scheduleDailyReminder() {
  clearTimeout(_remTimer);
  const rem = loadRem();
  if (!rem.daily) return;
  const p = (rem.time || '21:00').split(':').map(Number);
  const hh = isNaN(p[0]) ? 21 : p[0];
  const mm = isNaN(p[1]) ? 0 : p[1];
  const now = new Date();
  const next = new Date();
  next.setHours(hh, mm, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  _remTimer = setTimeout(() => {
    fireDailyReminder();
    scheduleDailyReminder();
  }, next - now);
}

function askNotifyPermission() {
  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') Notification.requestPermission();
  } catch (e) { /* 不支持就用页面内横幅 */ }
}

function renderRemFixedList() {
  const box = $('#remFixedList');
  if (!box) return;
  const r = loadRem();
  box.innerHTML = '';
  if (!r.fixed.length) {
    box.innerHTML = '<div class="chart-note">还没有固定提醒</div>';
    return;
  }
  r.fixed.forEach((f, i) => {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:8px;margin-top:6px';
    const txt = document.createElement('span');
    txt.style.cssText = 'flex:1;font-size:13px';
    txt.textContent = '每月 ' + f.day + ' 号 · ' + f.text;
    const del = document.createElement('button');
    del.className = 'btn ghost danger';
    del.style.cssText = 'width:auto;padding:6px 12px';
    del.textContent = '删';
    del.onclick = () => {
      const rr = loadRem();
      rr.fixed.splice(i, 1);
      saveRem(rr);
      renderRemFixedList();
      toast('已删除固定提醒');
    };
    row.appendChild(txt); row.appendChild(del);
    box.appendChild(row);
  });
}

/** 提醒系统初始化：设置页接线 + 定时/巡检启动 */
function initReminders() {
  const rem = loadRem();
  $('#remDaily').checked = rem.daily;
  $('#remTime').value = rem.time;
  $('#remBudget').checked = rem.budget;
  renderRemFixedList();

  const persist = () => saveRem({
    daily: $('#remDaily').checked,
    time: $('#remTime').value || '21:00',
    budget: $('#remBudget').checked,
    fixed: loadRem().fixed
  });
  $('#remDaily').onchange = () => {
    persist();
    if ($('#remDaily').checked) askNotifyPermission();
    toast($('#remDaily').checked ? '已开启每日记账提醒' : '已关闭每日记账提醒');
  };
  $('#remTime').onchange = () => {
    persist();
    toast('提醒时间已改为 ' + ($('#remTime').value || '21:00'));
  };
  $('#remBudget').onchange = () => {
    persist();
    toast($('#remBudget').checked ? '已开启预算提醒' : '已关闭预算提醒');
  };
  $('#btnRemTest').onclick = () => {
    askNotifyPermission(); // 点击手势内请求通知权限
    showRemind('测试横幅', '这是测试提醒。系统允许通知就弹系统横幅，否则显示这个页面内横幅。');
  };
  $('#btnRemAdd').onclick = () => {
    const day = parseInt($('#remFixedDay').value, 10);
    const text = ($('#remFixedText').value || '').trim();
    if (!day || day < 1 || day > 31) { toast('请输入 1-31 的日子'); return; }
    if (!text) { toast('请输入提醒内容'); return; }
    const r = loadRem();
    r.fixed.push({ day: day, text: text.slice(0, 20) });
    saveRem(r);
    $('#remFixedDay').value = '';
    $('#remFixedText').value = '';
    renderRemFixedList();
    toast('已添加：每月 ' + day + ' 号提醒');
  };

  scheduleDailyReminder();
  checkReminders();
  // 页面切回来 / 每 5 分钟巡检：兜住页面一直开着错过定时、或刚导入账单就超预算的情况
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkReminders(); });
  setInterval(checkReminders, 5 * 60000);
}

/* ---------- 游戏氪金计算器 ----------
   口径：只记真金白银的进出，点券/道具按标价折算（元标价）。
   结构：游戏 → 账号 → 流水（充值 / 回血 / 账号买卖）。
   平均折扣 = 净投入 ÷ 到手标价；
   净投入 = 充值实付 + 买号 − 回血现金 − 卖号（口径 2026-12-16 与用户确认）。
   配置与流水仅存本机（exp_game_v1），不进云同步。 */
const LS_GAME = 'exp_game_v1';
const GM_DEFAULT = {
  channels: [
    { id: 'gc-direct', name: '直充', rate: 1 },
    { id: 'gc-appstore', name: 'App Store直充', rate: 1 },
    { id: 'gc-qb', name: 'Q币', rate: 0.86, rule: { minFace: 30, coolDays: 7, weekMax: 4, deposit: 120 } },
    { id: 'gc-ptdd', name: '点券代充', rate: 1 },
    { id: 'gc-ds', name: '代送', rate: 1 }
  ],
  bonuses: [
    { id: 'gb-app1000', name: 'App Store 充 1000 送 100', kind: 'bonus', unit: 'pct', value: 10 },
    { id: 'gb-wz-gift', name: '王者充值送点券（活动档位约 6%，以活动页为准）', kind: 'bonus', unit: 'pct', value: 6 },
    { id: 'gb-camp-bind', name: '营地充值多送绑点（约 3%，以营地活动为准）', kind: 'bonus', unit: 'pct', value: 3 },
    { id: 'gb-ios-gift', name: 'iOS 充值中心档位赠送（约 5.5%）', kind: 'bonus', unit: 'pct', value: 5.5 }
  ]
};
/** 复制一套渠道+返利做新游戏模板（换新 id，互不牵连） */
function gmCopyCfg(src) {
  return {
    channels: (src.channels || []).map(c => JSON.parse(JSON.stringify(Object.assign({}, c, { id: uid('gc') })))),
    bonuses: (src.bonuses || []).map(b => JSON.parse(JSON.stringify(Object.assign({}, b, { id: uid('gb') }))))
  };
}
function loadGame() {
  const g = loadLS(LS_GAME, null);
  if (g && Array.isArray(g.games) && Array.isArray(g.entries)) {
    if ((g.version || 2) < 3) { g.version = 3; saveGame(g); } // v2→v3：旧流水无 fund = 旧单层，不追溯拆层
    return g;
  }
  // 首次使用 / 旧版扁平配置迁移：包成默认游戏
  const cfg = (g && Array.isArray(g.channels) && g.channels.length)
    ? { channels: g.channels, bonuses: (Array.isArray(g.bonuses) ? g.bonuses : []) }
    : GM_DEFAULT;
  const first = {
    id: 'g-main', name: '王者荣耀', sel: 'all',
    accounts: [{ id: 'a-main', name: '主账号' }],
    channels: JSON.parse(JSON.stringify(cfg.channels)),
    bonuses: JSON.parse(JSON.stringify(cfg.bonuses))
  };
  const entries = (g && Array.isArray(g.entries)) ? g.entries.map(e => Object.assign({}, e, {
    gameId: e.gameId || 'g-main', accountId: e.accountId || 'a-main', accountName: e.accountName || '主账号'
  })) : [];
  return { version: 3, selectedGame: 'g-main', games: [first], entries: entries };
}
function saveGame(g) { saveLS(LS_GAME, g); }
function gmCurGame(g) {
  let gm = g.games.find(x => x.id === g.selectedGame);
  if (!gm) { gm = g.games[0]; g.selectedGame = gm.id; }
  return gm;
}
function gmCurAcct(gm) {
  if (gm.sel && gm.sel !== 'all' && gm.accounts.some(a => a.id === gm.sel)) return gm.accounts.find(a => a.id === gm.sel);
  return null; // null = 全部账号
}
function gmRecordAcct(gm) { return gmCurAcct(gm) || gm.accounts[0] || null; }

/** 一笔充值的实付/到手（记账时存快照，之后改选项不影响历史） */
function gmCalcCharge(face, chan, bonuses) {
  let paid = face * (chan && chan.rate != null ? chan.rate : 1);
  let got = face;
  (bonuses || []).forEach(b => {
    const v = b.unit === 'pct' ? face * b.value / 100 : b.value;
    if (b.kind === 'cash') paid -= v; else got += v;
  });
  return { paid: Math.round(paid * 100) / 100, got: Math.round(got * 100) / 100 };
}
function gmRateText(r) { return r >= 1 ? '无折扣' : (Math.round(r * 1000) / 10) + ' 折'; }
function gmNowInput() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
}
function gmFmtDT(t) {
  const d = new Date(t), p = n => String(n).padStart(2, '0');
  return (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日 ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
function gmRuleText(r) {
  const parts = [];
  if (r.minFace || r.maxFace) parts.push('面值 ' + (r.minFace || 1) + '~' + (r.maxFace || '∞'));
  if (r.coolDays) parts.push('到账 ' + r.coolDays + ' 天冷却');
  if (r.weekMax) parts.push('近 7 天限 ' + r.weekMax + ' 笔');
  if (r.deposit) parts.push('押金 ' + r.deposit);
  return '代充规则：' + (parts.join(' · ') || '无');
}
function gmTotals(entries) {
  let netCash = 0, gotTotal = 0, charged = 0, used = 0, cashPaid = 0, walletCost = 0;
  let nCharge = 0, nGain = 0, nTrade = 0, nUse = 0;
  entries.forEach(e => {
    if (e.kind === 'charge') {
      // 钱包类充值：现金在预存那步已花，这里计 FIFO 成本快照；现金类/旧单层计实付
      const cost = (e.fund === 'qb' || e.fund === 'apple') ? ((e.cost && e.cost.total) || 0) : e.paid;
      netCash += cost; gotTotal += e.got; charged += cost;
      if (e.fund === 'qb' || e.fund === 'apple') walletCost += cost; else cashPaid += cost;
      nCharge++;
    }
    else if (e.kind === 'gain') { if (e.gainType === 'cash') netCash -= e.amount; else gotTotal += e.amount; nGain++; }
    else if (e.kind === 'trade') { if (e.tradeType === 'buy') netCash += e.amount; else netCash -= e.amount; nTrade++; }
    else if (e.kind === 'use') { used += e.amount; nUse++; }
  });
  return { netCash: Math.round(netCash * 100) / 100, gotTotal: Math.round(gotTotal * 100) / 100,
    charged: Math.round(charged * 100) / 100, used: Math.round(used * 100) / 100,
    remain: Math.round((gotTotal - used) * 100) / 100, nCharge, nGain, nTrade, nUse,
    cashPaid: Math.round(cashPaid * 100) / 100, walletCost: Math.round(walletCost * 100) / 100 };
}

/** FIFO 先买先花：layers（旧→新）就地消耗，回消耗明细与溢出面值 */
function gmFifoConsume(layers, face) {
  const used = [];
  let rest = face;
  for (let i = 0; i < layers.length && rest > 0; i++) {
    const L = layers[i];
    if (!(L.face > 0)) continue;
    const take = Math.min(L.face, rest);
    used.push({ rate: L.rate, face: Math.round(take * 100) / 100 });
    L.face = Math.round((L.face - take) * 100) / 100;
    rest = Math.round((rest - take) * 100) / 100;
  }
  return { used: used, overflow: rest };
}

/** 按档位折扣反推预存面值：降序取第一个使 paid/rate 为整数的 rate<1；反推不出按 1:1 记并标待核对 */
function gmInferFace(paid, rates) {
  const rs = (rates || []).filter(r => r > 0 && r < 1).sort((a, b) => b - a);
  for (let i = 0; i < rs.length; i++) {
    const face = paid / rs[i];
    if (Math.abs(face - Math.round(face)) < 0.001 && Math.round(face) > 0) return { face: Math.round(face), rate: rs[i], check: false };
  }
  return { face: Math.round(paid * 100) / 100, rate: 1, check: true };
}
/** 预存常用折扣档（反推到手面值用）：如实付 1.89 → 0.945 → 到账 2 Q币 */
const GM_DEP_TIERS = [0.98, 0.96, 0.95, 0.945, 0.93, 0.925, 0.92, 0.9, 0.85];

/** 钱包状态：按日期 FIFO 重放预存与钱包类充值（余额动态、可为负；流水成本以记账快照为准） */
function gmWalletState(entries) {
  const mk = () => ({ bal: 0, layers: [], depPaid: 0, depFace: 0, avgRate: 1 });
  const w = { qb: mk(), apple: mk() };
  const byTime = (a, b) => ((a.date || '') < (b.date || '') ? -1 : (a.date || '') > (b.date || '') ? 1 : (a.createdAt || 0) - (b.createdAt || 0));
  entries.filter(e => e.kind === 'deposit' && w[e.wallet]).slice().sort(byTime).forEach(e => {
    const s = w[e.wallet];
    s.depPaid += e.paid; s.depFace += e.face;
    s.layers.push({ rate: e.face > 0 ? e.paid / e.face : 1, face: e.face, date: e.date || '' });
  });
  let consumedQb = 0, consumedApple = 0;
  entries.filter(e => e.kind === 'charge' && (e.fund === 'qb' || e.fund === 'apple')).slice().sort(byTime).forEach(e => {
    gmFifoConsume(w[e.fund].layers, e.face || 0);
    if (e.fund === 'qb') consumedQb += e.face || 0; else consumedApple += e.face || 0;
  });
  [['qb', consumedQb], ['apple', consumedApple]].forEach(([k, consumed]) => {
    const s = w[k];
    s.layers = s.layers.filter(L => L.face > 0);
    s.avgRate = s.depFace > 0 ? s.depPaid / s.depFace : 1;
    s.depPaid = Math.round(s.depPaid * 100) / 100; s.depFace = Math.round(s.depFace * 100) / 100;
    s.bal = Math.round((s.depFace - consumed) * 100) / 100;
  });
  return w;
}

/** 全局总账（钱包卡）：总投入含未花预存（App Store/Q币 充值都算游戏花销） */
function gmGrandTotals(entries) {
  let depPaid = 0, depFace = 0, cashPaid = 0, recover = 0, buy = 0, sell = 0;
  entries.forEach(e => {
    if (e.kind === 'deposit') { depPaid += e.paid; depFace += e.face; }
    else if (e.kind === 'charge') { if (e.fund !== 'qb' && e.fund !== 'apple') cashPaid += e.paid; }
    else if (e.kind === 'gain') { if (e.gainType === 'cash') recover += e.amount; }
    else if (e.kind === 'trade') { if (e.tradeType === 'buy') buy += e.amount; else sell += e.amount; }
  });
  return { invest: Math.round((depPaid + cashPaid + buy - recover - sell) * 100) / 100,
    depPaid: Math.round(depPaid * 100) / 100, depFace: Math.round(depFace * 100) / 100,
    depRate: depFace > 0 ? depPaid / depFace : 1,
    cashPaid: Math.round(cashPaid * 100) / 100, recover: Math.round((recover + sell) * 100) / 100 };
}

/** 从支付账单识别预存（自动划分）：Q币 购买 / App Store（IAP 转账）充值行 → 预存记录
    识别规则收紧防误判（待账单实物校准）：Q币 行必须含 Q币/QQ充值；App Store 行必须是
    「App Store 充值」或独立的 IAP（转账）——裸「腾讯充值」多是点券直充现金消费、
    Apple.com/bill 多是买 App/iCloud，都不算预存。
    关联键 = 账单单号 srcTxId || 记录 id（撤销重导不双算）；更新只动金额，面值保留
    （可能被手工核对过）；手填（无 srcTxId）不动；删过的键进 depSkip 不再回来 */
function gmScanDeposits() {
  const txs = loadTx();
  const g = loadGame();
  const rates = [];
  g.games.forEach(x => (x.channels || []).forEach(c => { if (c.rate > 0 && c.rate < 1) rates.push(c.rate); }));
  const keys = gmBillExistingFps(g);
  const cnts = { fp: {}, no: {}, x: {} };
  let added = 0, updated = 0;
  txs.forEach(tx => {
    if (tx.direction === 'in') return;
    const s = ((tx.payee || '') + ' ' + (tx.item || '')).toLowerCase();
    let wallet = null;
    if (/q币|qq充值|购买q币/.test(s)) wallet = 'qb';
    else if (/\biap\b|app ?store.{0,5}充|充.{0,5}app ?store/.test(s)) wallet = 'apple';
    if (!wallet) return;
    const key = tx.srcTxId || tx.id;
    if (!key) return;
    if (g.depSkip && g.depSkip.indexOf(key) >= 0) return;
    const paid = Math.round((tx.amount || 0) * 100) / 100;
    if (!(paid > 0)) return;
    const exist = g.entries.find(e => e.kind === 'deposit' && e.srcTxId === key);
    if (exist) {
      if (exist.paid !== paid) {
        exist.paid = paid;
        exist.rate = exist.face > 0 ? Math.round((paid / exist.face) * 10000) / 10000 : 1;
        updated++;
      }
      return;
    }
    // v10：单号/指纹/日期+金额任一已入账就不再建（统一导入路由器、待归档归档过的别重复识别）
    const probe = { date: tx.date || todayISO(), wallet: wallet, paid: paid, billPaid: paid, no: String(tx.srcTxId || ''), fp: 'dep|' + (tx.date || todayISO()) + '|' + wallet + '|' + paid };
    if (gmBillDupHit(keys, probe, cnts)) return;
    // 到手面值：先从商品/备注文字认（Q币*2 / 2Q币 / 2个Q币 / 苹果卡10），认不出按常用折扣档反推（实付 1.89 → 到账 2 Q币），猜的标待核对
    const txt = (tx.payee || '') + ' ' + (tx.item || '');
    const qm = txt.match(/q\s*币\s*[×x*]\s*(\d+(?:\.\d+)?)/i)
      || txt.match(/q\s*币.{0,6}?(\d+)\s*个/i)
      || txt.match(/(\d+(?:\.\d+)?)\s*(?:个\s*)?q\s*币/i);
    const cardM = wallet === 'apple' ? txt.match(/(?:苹果卡|充值卡)\s*(\d+(?:\.\d+)?)/i) : null;
    let face, check;
    if (qm) { face = Math.round(parseFloat(qm[1]) * 100) / 100; check = false; }
    else if (cardM) { const n = parseFloat(cardM[1]); face = Math.round((n >= 10000 ? n / 100 : n) * 100) / 100; check = false; }
    else { face = gmInferFace(paid, GM_DEP_TIERS).face; check = true; }
    g.entries.push({
      id: uid('dep'), kind: 'deposit', wallet: wallet,
      face: face, paid: paid, rate: face > 0 ? Math.round((paid / face) * 10000) / 10000 : 1,
      check: check, note: (tx.payee || '').slice(0, 20),
      date: tx.date || todayISO(), srcTxId: key, billNo: String(tx.srcTxId || ''), createdAt: Date.now()
    });
    added++;
  });
  if (added || updated) saveGame(g);
  return { added: added, updated: updated };
}

/* ---------- 充值账单导入（游戏充值账单 → 预存/充值两层自动划分） ----------
    文件格式 JSON：{app:'expense-game-bill', version:1, game:'王者荣耀',
      rows:[{dt:'2026-12-17 14:14', product:'点券*1980', source:'Q币支付', amount:198}]}
    来源映射：Q币支付→扣 Q币 预存；微信支付/QQ钱包→现金直充；IAP/苹果→扣 App Store 预存
    （账单 IAP 行金额栏是「—」，现金成本按 Apple 扣款顺序自动算：预存批次先扣，溢出=直充原价 1:1）。
    面值从商品名认：点券*N / N点券 → N÷10 元；Q币*N → N 元预存；一元福利周 → 1 元；认不出标待核对。
    去重：只对已有记录按「日期+资金来源+面值+金额」指纹跳过；同一批里相同的行是真实多笔，都进。 */
const LS_BILL = 'exp_bill_v1'; // 待提交的账单预览（页面刷新不丢）
/** 文本账单 → rows（网页自己认行，不依赖 Claude）：TSV / CSV / 空格自由文本都行。
    每行认四样：日期时间、商品名、支付来源、金额（IAP 金额栏是「—」→ null）。
    表头行跳过。认出来的 rows 走同一套自动划分（商品名定类型、来源定资金）。 */
/** Apple 购买记录/收据原文 → 标准账单行（date 商品 IAP 金额）。
    认这些形状：日期头（"17 Dec 2026" / "2026年12月17日"）、商品行、"¥198.00" 金额行、
    "In-App Purchase / Subscription / Total ¥…" 元信息行；金额行和上一商品行配对成一行。
    不像 Apple 原文的（自己整理的标准行/导出账单）原样不动。 */
function gmNormalizeApple(text) {
  const t = String(text || '');
  if (!/in-app purchase|subscription|total\s*[¥￥$]|\d{1,2}\s+[A-Za-z]{3,4}\.?,?\s+\d{4}|\d{4}年\d{1,2}月\d{1,2}日/i.test(t)) return t;
  const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const out = [];
  let d = '', pend = '';
  t.split(/\r?\n/).forEach((raw) => {
    const line = raw.trim();
    if (!line) return;
    let m;
    if ((m = line.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/))) {
      out.push(line); d = m[1] + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[3]).padStart(2, '0'); pend = ''; return;
    }
    if ((m = line.match(/^(\d{1,2})\s+([A-Za-z]{3,4})\.?,?\s+(\d{4})\b/)) && MON[m[2].toLowerCase().slice(0, 3)]) {
      d = m[3] + '-' + String(MON[m[2].toLowerCase().slice(0, 3)]).padStart(2, '0') + '-' + String(m[1]).padStart(2, '0');
      pend = ''; return;
    }
    if ((m = line.match(/^(\d{4})年(\d{1,2})月(\d{1,2})日/))) {
      d = m[1] + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[3]).padStart(2, '0'); pend = ''; return;
    }
    if (/^(total|subtotal|合计|总额|小计|apple|收据|订单|order|购买于|app store|账户|apple id)/i.test(line)) { pend = ''; return; }
    if (/^(in-app purchase|subscription|订阅)/i.test(line)) return;
    const am = line.match(/[¥￥]\s*([\d,]+(?:\.\d+)?)/);
    const prod = (am ? (pend || line.replace(am[0], ' ')) : (pend ? pend + ' ' + line : line))
      .replace(/\s*(in-app purchase|subscription|订阅)\s*$/i, '')
      .replace(/[\s,，。;；|]+/g, ' ').trim();
    if (!am) { pend = prod; return; }
    pend = '';
    if (prod) out.push((d ? d + ' ' : '') + prod + ' IAP ' + am[1].replace(/,/g, ''));
  });
  return out.join('\n') || t;
}
function gmParseBillText(text, gameName) {
  const rows = [];
  String(gmNormalizeApple(text)).split(/\r?\n/).forEach((line) => {
    const raw = line.trim();
    if (!raw) return;
    if (/^(时间|日期|交易时间|商品|商品名|交易单号|序号|来源|支付方式|金额|合计|备注)/.test(raw) && !/\d{4}[-/]\d/.test(raw)) return; // 表头
    let rest = raw;
    // 按「匹配到的位置」挖掉字段（不能 replace 字符串——商品里可能有同样的数字/字样）
    const cut = (m) => {
      if (!m) return;
      rest = rest.slice(0, m.index) + ' ' + rest.slice(m.index + m[0].length);
    };
    const dtM = rest.match(/(\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?)/);
    const dt = dtM ? dtM[1] : '';
    cut(dtM);
    const srcM = rest.match(/(苹果应用内支付(?:（?IAP）?)?|app ?store|iap|微信支付|qq ?钱包|q币支付|qq ?充值|购买 ?q币|财付通|支付宝|零钱|银行卡|现金|余额)/i);
    const source = srcM ? srcM[1] : '';
    cut(srcM);
    let amount = null;
    const amM = rest.match(/(?:¥|￥)\s*([\d,]+(?:\.\d+)?)\s*$/) || rest.match(/([\d,]+(?:\.\d+)?)\s*$/);
    if (amM) {
      amount = parseFloat(amM[1].replace(/,/g, ''));
      // 金额前的 ¥/￥ 也一起挖掉
      rest = rest.slice(0, amM.index).replace(/[¥￥]\s*$/, '') + ' ' + rest.slice(amM.index + amM[0].length);
    }
    else if (/—|－|--/.test(rest)) { amount = null; rest = rest.replace(/—|－|--/g, ' '); }
    const product = rest.replace(/[\s,，。;；|]+/g, ' ').trim();
    if (!product && amount == null && !source) return;
    rows.push({ dt: dt, product: product, source: source, amount: amount });
  });
  if (!rows.length) return { error: '没认出账单行（每行要有 日期 + 商品 + 来源 + 金额）' };
  return { app: 'expense-game-bill', version: 1, game: gameName || '', rows: rows };
}
/** 微信 xlsx / 支付宝 csv 真实导出（二维行）→ 账单 rows：认表头列名映射，只留游戏相关行
    （非游戏行不进 rows——导入即「自动区分」）。微信列：交易时间/交易类型/交易对方/商品/收/支/
    金额(元)/支付方式/当前状态/交易单号；支付宝列：交易时间/交易分类/交易对方/商品说明/收/支/
    金额/收/付款方式/交易状态/交易订单号。杂项列名（时间/商品/来源/金额）兜底自己粘的表。 */
function gmBillRowsFromExport(rows2d, gameName) {
  const HI = ['时间', '日期', '交易时间', '创建时间'];
  const PI = ['商品', '商品名', '商品说明', '说明'];
  const SI = ['来源', '支付方式', '收/付款方式', '付款方式'];
  const AI = ['金额', '金额(元)', '金额元', '金额（元）'];
  // 只做「去空白后全等」匹配（不能用包含——分类名「其他」会撞上「金额元」的「元」）
  const has = (cell, arr) => {
    const c = cell.replace(/[\s()（）]/g, '');
    return arr.some(a => c === a.replace(/[\s()（）]/g, ''));
  };
  const rows = [];
  let map = null; // 表头行认出的列索引，后续数据行沿用（数据行里没有列名可认）
  // 微信 xlsx 的时间列是 Excel 序列号（46373.605…）：认序列号并转成文本日期
  const isDT = (v) => {
    const s = String(v || '').trim();
    return /\d{4}[-/]\d/.test(s) || (/^\d{4,5}(?:\.\d+)?$/.test(s) && parseFloat(s) > 20000 && parseFloat(s) < 80000);
  };
  const normDT = (v) => {
    const s = String(v || '').trim();
    if (/^\d{4,5}(?:\.\d+)?$/.test(s)) {
      const n = parseFloat(s);
      if (n > 20000 && n < 80000) { const d = excelSerialToDT(n); return d.date + ' ' + d.time; }
    }
    return s;
  };
  (rows2d || []).forEach((cells) => {
    if (!cells || !cells.length) return;
    const cs = cells.map(c => (c == null ? '' : (typeof c === 'number' ? String(c) : String(c).trim())));
    let dt = '', product = '', source = '', amount = null, cp = '', dir = '', status = '', typ = '', no = '';
    // 表头行：认语义列名，建列映射（含可选列），然后跳过
    let iH = -1, iP = -1, iS = -1, iA = -1;
    cs.forEach((c, j) => {
      if (iH < 0 && has(c, HI)) iH = j;
      else if (iP < 0 && has(c, PI)) iP = j;
      else if (iS < 0 && has(c, SI)) iS = j;
      else if (iA < 0 && has(c, AI)) iA = j;
    });
    if (iH >= 0 && iA >= 0 && !/\d{4}[-/]\d/.test(cs[iH] || '')) {
      const find = (arr) => { let j = -1; cs.forEach((c, k) => { if (j < 0 && has(c, arr)) j = k; }); return j; };
      map = {
        iH: iH, iP: iP, iS: iS, iA: iA,
        iTyp: find(['交易类型', '分类', '交易分类']),
        iDir: find(['收/支', '收支']),
        iStat: find(['当前状态', '交易状态', '状态']),
        iCp: find(['交易对方', '对方', '收款方']),
        iNo: find(['交易单号', '交易订单号'])
      };
      return;
    }
    let matched = false;
    if (map && isDT(cs[map.iH])) {
      // 有列映射：按表头位置取值（微信 xlsx / 支付宝 csv）
      matched = true;
      dt = normDT(cs[map.iH]);
      product = map.iP >= 0 ? cs[map.iP] : '';
      source = map.iS >= 0 ? cs[map.iS] : '';
      amount = map.iA >= 0 && cs[map.iA] !== '' ? cs[map.iA] : null;
      if (map.iTyp >= 0) typ = cs[map.iTyp];
      if (map.iDir >= 0) dir = cs[map.iDir];
      if (map.iStat >= 0) status = cs[map.iStat];
      if (map.iCp >= 0) cp = cs[map.iCp];
      if (map.iNo >= 0) no = cs[map.iNo];
    } else if (isDT(cs[0]) && /\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(normDT(cs[0]))) {
      // 无列映射的自由表格：第 1 格像日期就当 时间/商品/来源/金额
      matched = true;
      dt = normDT(cs[0]);
      if (cs.length >= 12 && /^(支出|收入|其他)$/.test(cs[5] || '')) {
        // 12 列导出形状（支付宝明细去表头粘贴）：按支付宝列序取（cs[1] 是分类列，不是商品）
        product = cs[4] || ''; source = cs[7] || ''; amount = cs[6] !== '' ? cs[6] : null;
        cp = cs[2] || ''; dir = cs[5] || ''; status = cs[8] || ''; no = cs[9] || '';
      } else {
        product = cs[1] || ''; source = cs[2] || ''; amount = cs[3] !== '' ? cs[3] : null;
      }
    }
    if (!matched) return;
    // 有交易对方/收/支/状态上下文的行是真实导出行（必须游戏相关才进）
    const isExport = !!(cp || dir || status);
    let prod = product;
    if (isExport && typ && prod.indexOf(typ) < 0) prod = (typ + ' ' + prod).trim();
    rows.push({ dt: dt, product: prod, source: source, amount: amount, cp: cp, dir: dir, status: status, no: no, mustGame: isExport });
  });
  if (!rows.length) return { error: '没认出账单行（需要 日期 + 商品 + 金额 列）' };
  return { app: 'expense-game-bill', version: 1, game: gameName || '', rows: rows };
}
function gmParseBillRows(doc) {
  const rows = (doc && doc.rows) || [];
  const gameName = (doc && doc.game) || '';
  if (!Array.isArray(rows) || !rows.length) return { error: '文件里没有 rows 行' };
  const out = [];
  rows.forEach((r, i) => {
    if (!r) return;
    const dt = String(r.dt || '').trim().replace(/\//g, '-');
    const m = dt.match(/(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?/);
    const date = m ? (m[1] + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[3]).padStart(2, '0')) : todayISO();
    const time = m && m[4] ? (String(m[4]).padStart(2, '0') + ':' + m[5]) : '';
    const product = String(r.product || '').trim();
    const src = String(r.source || '');
    // 真实导出行带的上下文（交易对方/收/支/状态）
    const cp = String(r.cp || r.party || ''); // 交易对方
    const dir = String(r.dir || '');          // 收/支
    const status = String(r.status || '');
    // 退款/关闭/不计收支：不入账（支付宝退款、微信已全额退款都在这挡）
    if (/退款|关闭|失败/.test(status) || /不计/.test(dir)) {
      out.push({ i: i, skip: '状态「' + (status || dir) + '」不计', date: date, time: time, product: product, source: src, amount: r.amount, dir: dir }); return;
    }
    const hit = (s) => /q\s*币|q\s*号|点券|app\s*store|苹果卡|苹果.{0,3}(?:充值|应用)|iap|王者|皮肤|天幕|代送|包花|直拍|steam|valve|充值卡|营地|心悦|和平精英|英雄联盟|游戏充值/i.test(s || '');
    if (r.mustGame && !hit(product + ' ' + cp + ' ' + src)) {
      out.push({ i: i, skip: '非游戏消费（默认不记）', date: date, time: time, product: product, source: src, amount: r.amount, dir: dir }); return;
    }
    // Steam 游戏购买 / 实物周边 / 代改服务：游戏相关但不是「充值进游戏」→ 默认不记（预览可勾回来）
    if (/steam|valve|周边|明信片|手办|代改|战区|改定位|盲盒|zrzp/i.test(product + ' ' + cp)) {
      out.push({ i: i, skip: '非充值类（Steam 购买/周边/服务，默认不记）', date: date, time: time, product: product, source: src, amount: r.amount, dir: dir }); return;
    }
    // 来源独立匹配防互串（「Q币支付」含「币」，「苹果应用内支付」不含 IAP 字样）
    let wallet = null, kind = 'charge';
    if (/q\s*币|qq ?充值|购买 ?q币/i.test(src + ' ' + product)) wallet = 'qb';
    else if (/iap|app ?store|苹果卡|苹果.{0,3}(?:充值|应用)/i.test(src + ' ' + product + ' ' + cp)) wallet = 'apple'; // 「苹果16pro 手机壳」「苹果qq」不算
    else if (/(^|[^路交])充值卡/i.test(product)) wallet = 'apple'; // App Store 充值卡 = App Store 预存
    else if (/微信|qq ?钱包|现金|余额|qpay|支付宝|零钱|余额宝|花呗|银行|储蓄卡|信用卡/i.test(src + ' ' + cp)) { /* 现金侧 */ }
    else if (!r.mustGame) { out.push({ i: i, skip: '来源「' + src + '」认不出', date: date, time: time, product: product, source: src, amount: r.amount, dir: dir }); return; }
    // 回血/卖号：收入 + 游戏语境（卖皮肤/出天幕/卖号…）
    if (/收入|退款入/.test(dir) && hit(product + ' ' + cp)) {
      const amtRaw0 = r.amount;
      const paid0 = amtRaw0 == null ? NaN : Math.round(parseFloat(String(amtRaw0).replace(/[¥￥,\s]/g, '')) * 100) / 100;
      if (!isNaN(paid0)) {
        out.push({ i: i, date: date, time: time, product: product, source: src, amount: amtRaw0, kind: 'sell', face: 0, billFace: 0, check: false, wallet: null, paid: paid0, billPaid: paid0, dep: false, dir: dir });
        return;
      }
    }
    // 面值：商品名编码（点券*1980=198、60点券*1=6、Q币*30=30 预存）
    let face = null, check = false, dep = false;
    const qm = product.match(/q\s*币\s*[×x*]\s*(\d+(?:\.\d+)?)/i)
      || product.match(/q\s*币.{0,6}?(\d+)\s*个/i)                 // 「Q币在线充值10个」
      || product.match(/(\d+(?:\.\d+)?)\s*(?:个\s*)?q\s*币/i);     // 「2Q币直充」「1Q币」
    const pm = product.match(/(\d+(?:\.\d+)?)\s*点券/) || product.match(/点券\s*[×x*]\s*(\d+(?:\.\d+)?)/);
    const cardM = product.match(/(?:苹果卡|充值卡)\s*(\d+(?:\.\d+)?)/i); // 苹果卡100000 / 充值卡10元
    if (qm) { face = Math.round(parseFloat(qm[1]) * 100) / 100; dep = true; wallet = 'qb'; }
    else if (cardM) {
      const n = parseFloat(cardM[1]);
      face = Math.round((n >= 10000 ? n / 100 : n) * 100) / 100; // 苹果卡100000=面值1000（分），10 元卡=10
      dep = true; wallet = 'apple';
    }
    else if (pm) face = Math.round(parseFloat(pm[1]) / 10 * 100) / 100;
    else if (/一元福利/.test(product)) face = 1;
    // 闲鱼 Q币代充认不出个数（Q号快充）：按 1:1 记面值待核对（要带 Q币/Q号 语境，防「快充底座」这类充电器误入）
    if (face == null && /q\s*币|q\s*号/i.test(product) && !/点券/.test(product) && /直充|充值|快充|代充/.test(product)) {
      face = 0; dep = true; wallet = 'qb'; check = true;
    }
    if (face == null) { face = 0; check = true; }
    if (dep) kind = 'deposit';
    const amtRaw = r.amount;
    let paid = amtRaw == null || amtRaw === '' || String(amtRaw) === '—' ? null : Math.round(parseFloat(String(amtRaw).replace(/[¥￥,\s]/g, '')) * 100) / 100;
    if (paid == null || isNaN(paid)) {
      if (wallet === 'apple' && kind === 'charge') paid = null; // IAP 金额未知，提交时按批次 FIFO 反推
      else { out.push({ i: i, skip: '金额栏空，无法入账', date: date, time: time, product: product, source: src, amount: amtRaw, dir: dir }); return; }
    }
    if (dep && !(face > 0)) { // 面值认不出的预存：按折扣档反推（实付 1.89 → 猜到账 2 Q币，待核对），反推不出按 1:1 记
      face = gmInferFace(paid || 0, GM_DEP_TIERS).face;
      if (!(face > 0)) face = Math.round((paid || 0) * 100) / 100;
      check = true;
    } else if (kind === 'charge' && !(face > 0) && paid != null && paid > 0) {
      // 商品名里没有面值/原价（App Store 328、皮肤代送这类）：按实付 1:1 记，待核对（填了原价折扣才计）
      face = paid; check = true;
    }
    // billPaid=账单原价（指纹/去重用，IAP 记 null='na'）；paid=实付口径
    // billFace=商品名认出的面值（去重指纹用它，改面值不改变「这行是哪笔」）；face=当前面值（可被预览修正）
    out.push({ i: i, date: date, time: time, product: product, source: src, amount: amtRaw, face: face, billFace: face, check: check, wallet: wallet, kind: kind, paid: paid, billPaid: paid, dep: dep, dir: dir });
  });
  // 归属：Q币*30 是预存（无游戏）；充值默认文件头 game，商品名带「XX充值」前缀才换游戏
  out.forEach(x => {
    if (x.skip || x.kind === 'deposit' || x.kind === 'sell') { x.gameName = ''; return; }
    x.gameName = gameName;
    const pref = x.product.match(/^(.{1,8}?)充值/);
    if (pref && pref[1]) x.gameName = pref[1];
    if (!x.gameName) x.skip = '不知道记到哪个游戏（文件里补 game 字段）';
  });
  return { rows: out };
}
/** 指纹：预存=日期|钱包|实付；充值=日期|资金|面值|金额（IAP 金额记 'na'）。
    到账时间只作批内 tie-break 存 createdAt，不进指纹——已有记录存的到账时间可能跟账单行不同，
    进指纹会挡不住重导。同日同面值同金额的多笔靠 createdAt 排先后，重导也按同序对上。 */
function gmBillFp(x) {
  const bp = x.billPaid != null ? x.billPaid : x.paid;
  const bf = x.billFace != null ? x.billFace : x.face;
  if (x.kind === 'sell') return 'sell|' + x.date + '|' + bp;
  if (x.kind === 'deposit') return 'dep|' + x.date + '|' + x.wallet + '|' + bp;
  return 'chg|' + x.date + '|' + (x.wallet || 'cash') + '|' + bf + '|' + (bp == null ? 'na' : bp);
}
function gmBillExistingFps(g) {
  // 收「键 → 已有笔数」：同键多笔（真实多次购买）逐笔挡，多出来的行才进。
  // 三套键一起算：fp（分析指纹）/ no（账单单号——改类型改面值也不变，最强）/ x（日期+账单金额，老数据没单号时兜底）
  const keys = { fp: {}, no: {}, x: {} };
  const bump = (m, k) => { if (k) m[k] = (m[k] || 0) + 1; };
  g.entries.forEach(e => {
    const bp0 = e.billPaid != null ? e.billPaid : e.paid;
    if (e.billNo) bump(keys.no, String(e.billNo));
    if (bp0 != null) bump(keys.x, (e.date || '') + '|' + Math.round(bp0 * 100) / 100);
    if (e.kind === 'deposit') {
      bump(keys.fp, 'dep|' + (e.date || '') + '|' + e.wallet + '|' + bp0);
    }
    else if (e.kind === 'trade' && e.tradeType === 'sell' && e.billPaid != null) {
      bump(keys.fp, 'sell|' + (e.date || '') + '|' + e.billPaid);
    }
    else if (e.kind === 'charge') {
      // 指纹用账单原价 billPaid（IAP 记 'na'）；手填 wallet 类没这字段 → 'na'，不跟账单行撞
      const bp = e.billPaid != null ? e.billPaid : (e.fund === 'qb' || e.fund === 'apple') ? 'na' : e.paid;
      const bf = e.billFace != null ? e.billFace : e.face;
      bump(keys.fp, 'chg|' + (e.date || '') + '|' + (e.fund || 'cash') + '|' + bf + '|' + bp);
    }
  });
  return keys;
}
/** 行的三套去重键 → 是否与已有记录对上（no > fp > x 全部按「同键多笔逐笔挡」计数） */
function gmBillDupHit(keys, r, cnts) {
  const nk = r.no ? String(r.no) : '';
  const bpv = r.billPaid != null ? r.billPaid : r.paid;
  const xk = bpv == null ? '' : (r.date + '|' + Math.round(bpv * 100) / 100);
  if (nk) cnts.no[nk] = (cnts.no[nk] || 0) + 1;
  cnts.fp[r.fp] = (cnts.fp[r.fp] || 0) + 1;
  if (xk) cnts.x[xk] = (cnts.x[xk] || 0) + 1;
  return (nk && cnts.no[nk] <= (keys.no[nk] || 0)) ||
    (cnts.fp[r.fp] <= (keys.fp[r.fp] || 0)) ||
    (xk && cnts.x[xk] <= (keys.x[xk] || 0));
}
function gmBillAnalyze(doc) {
  const p = gmParseBillRows(doc);
  if (p.error) return p;
  const g = loadGame();
  const keys = gmBillExistingFps(g);
  // 同键多笔（真实多次购买）：已有 N 笔挡前 N 行，多出来的进——批内重复不是 dup
  const cnts = { fp: {}, no: {}, x: {} };
  const rows = p.rows.map(x => {
    const r = Object.assign({}, x);
    const src = ((doc && doc.rows) || [])[x.i] || {};
    const pk = src.pick || {};
    if (src.__ck != null) r.__ck = src.__ck;
    if (src.no) r.no = src.no; // 账单单号：改类型改面值也不变，去重最强键
    if (src.__ck === true && r.skip) {
      // 人工勾回的跳过行（账单看不出游戏的闲鱼回血这类）：类型默认 收入→回血、支出→充值
      r.skip = null;
      r.kind = pk.kind || (/收入/.test(r.dir || '') ? 'sell' : 'charge');
      if (!(r.paid > 0)) {
        const pv = parseFloat(String(r.amount).replace(/[¥￥,\s]/g, ''));
        if (!isNaN(pv)) { r.paid = r.billPaid = Math.round(pv * 100) / 100; }
      }
      if (r.kind !== 'sell' && !(r.face > 0)) { r.face = r.paid || 0; r.billFace = r.face; r.check = true; }
      if (r.kind === 'deposit') r.dep = true;
    } else if (!r.skip && pk.kind) {
      // 人工改类型（App Store 大额标成预存、充值改回血…）
      r.kind = pk.kind;
      r.dep = pk.kind === 'deposit';
      if (r.kind === 'sell') { r.face = r.billFace = 0; }
    }
    if (r.kind !== 'sell' && !r.wallet) {
      // 勾回行来源没走过钱包匹配：补猜（Q币支付→qb、IAP/苹果→apple、微信/余额→现金）
      const s = (r.source || '') + ' ' + (r.product || '') + ' ' + (r.cp || '');
      if (/q\s*币|qq ?充值|购买 ?q币/i.test(s)) r.wallet = 'qb';
      else if (/iap|app ?store|苹果卡|苹果.{0,3}(?:充值|应用)/i.test(s)) r.wallet = 'apple'; // 同主规则：「苹果qq」「苹果16pro 手机壳」不算
    }
    if (pk.wallet) r.wallet = pk.wallet === 'cash' ? null : pk.wallet; // 人工定资金（待归档归档时）
    if (pk.face > 0) { r.face = pk.face; r.billFace = r.billFace != null ? r.billFace : pk.face; r.check = false; } // 人工填原价/面值
    if (pk.gameId) r.pickGameId = pk.gameId;
    if (pk.acctId) r.pickAcctId = pk.acctId;
    if (pk.klabel) r.klabel = pk.klabel; // 自定义类型名（代送/陪玩/代打…）
    r.fp = gmBillFp(r);
    if (r.skip) { r.dup = false; return r; }
    r.dup = gmBillDupHit(keys, r, cnts); // no > fp > x 三键任一对上就算重（改类型/改面值也挡得住）
    return r;
  });
  return { rows: rows, game: doc && doc.game };
}
function gmBillPreviewRender() {
  const doc = loadLS(LS_BILL, null);
  const box = $('#gmBillPreview');
  if (!doc) { box.hidden = true; return; }
  const an = gmBillAnalyze(doc);
  if (an.error) { box.hidden = true; toast(an.error); return; }
  box.hidden = false;
  const g = loadGame();
  // 用户口径：商品名定类型、来源定资金——标题直接写明白
  const rowTitle = (r) => r.kind === 'sell' ? '回血·卖号/卖道具'
    : r.kind === 'deposit'
    ? (r.wallet === 'qb' ? '预存·买 Q币（有折扣）' : 'App Store 预存')
    : (r.wallet === 'qb' ? '充值·用 Q币支付（扣 Q币 余额）'
      : r.wallet === 'apple' ? 'App Store 实际充值（预存先扣，不够走现金）'
      : '充值·现金直充');
  const kindSel = (r) => '<select class="gm-bill-kind" data-i="' + r.i + '" title="类型（自动分类，可改）">' +
    [['deposit', '预存'], ['charge', '充值'], ['sell', '回血']].map(([k, t]) =>
      '<option value="' + k + '"' + (r.kind === k ? ' selected' : '') + '>' + t + '</option>').join('') + '</select>';
  // 游戏/账号人工归档（预存是钱包级不归属游戏）
  const selRow = (r) => {
    const gms = g.games || [];
    const pick = ((((doc.rows || [])[r.i] || {}).pick) || {});
    const ks = kindSel(r);
    if (r.kind === 'deposit') return '<div class="gm-sub">' + ks + '</div>';
    if (r.kind === 'sell') return '<div class="gm-sub">' + ks + ' · 回血只算现金流，不用选游戏/账号</div>';
    const gm0 = gms.find(x => x.id === pick.gameId) || gms.find(x => x.name === r.gameName) || gms.find(x => x.id === g.selectedGame) || gms[0] || { id: '', accounts: [] };
    const accts = gm0.accounts || [];
    const aid = pick.acctId || (accts[0] || {}).id || '';
    return '<div class="gm-sub">' + ks +
      '<select class="gm-bill-game" data-i="' + r.i + '" title="归属哪个游戏（人工核对）">' + gms.map(x => '<option value="' + x.id + '"' + (x.id === gm0.id ? ' selected' : '') + '>' + esc(x.name) + '</option>').join('') + '</select>' +
      '<select class="gm-bill-acct" data-i="' + r.i + '" title="归属哪个账号">' + accts.map(x => '<option value="' + x.id + '"' + (x.id === aid ? ' selected' : '') + '>' + esc(x.name) + '</option>').join('') + '</select></div>';
  };
  // 原价/面值：填标价折扣才计进总折扣（皮肤原价 138.8 实付 110 → 79.3 折）
  const faceCell = (r) => {
    if (r.kind === 'sell') return '回血 ' + (r.paid == null ? '—' : fmtMoney(r.paid));
    const rate = r.face > 0 && r.paid > 0 && r.kind === 'charge' ? ' <b>≈' + (Math.round((r.paid / r.face) * 1000) / 10) + ' 折</b>' : '';
    return '原价/面值 <input type="number" class="gm-bill-face" data-i="' + r.i + '" step="0.01" value="' + (r.face > 0 ? r.face : '') + '" placeholder="' + (r.kind === 'deposit' ? '到账面值' : '原价') + '" style="width:64px;padding:4px;font-size:12px" title="' + (r.kind === 'deposit' ? '预存有折扣：实付 1.89 → 填 2（到账 Q币/元）' : '到手标价（皮肤原价 / 点券面值）。填了，实付÷原价的折扣才计进总折扣') + '"/>' + rate;
  };
  const willIn = (r) => r.dup ? r.__ck === true : (r.skip ? false : r.__ck !== false);
  const skipRows = [], mainRows = [];
  an.rows.forEach((r, i) => { (r.skip ? skipRows : mainRows).push([r, i]); });
  let depN = 0, chgN = 0, sellN = 0, dupN = 0, willN = 0;
  const rowHtml = ([r, i]) => {
    const ck = r.dup ? r.__ck === true : r.__ck !== false;
    if (r.dup) dupN++;
    if (willIn(r)) { willN++; if (r.kind === 'sell') sellN++; else if (r.kind === 'deposit') depN++; else chgN++; }
    const wallet = r.kind === 'charge' && r.wallet;
    const amtCell = wallet
      ? '<span class="gm-bill-cost" data-i="' + i + '">按批次算…</span>'
      : (r.paid == null ? '—' : fmtMoney(r.paid));
    return '<div class="gm-row"><div class="gm-main"><div><label class="train-row" style="display:inline-flex;margin:0"><input type="checkbox" class="gm-bill-ck" data-i="' + i + '"' + (ck ? ' checked' : '') + '/> ' +
      rowTitle(r) + ' · ' + esc(r.product || '') +
      (r.check ? ' · <span style="opacity:.7">面值待核对</span>' : '') + (r.dup ? ' · <b style="color:var(--warn)">疑似重复</b>' : '') + '</label></div>' +
      '<div class="gm-sub">' + esc(r.date + (r.time ? ' ' + r.time : '')) + ' · ' + esc(r.source) + ' · ' + faceCell(r) + '</div>' + selRow(r) + '</div>' +
      '<div class="gm-amt">' + amtCell + '</div></div>';
  };
  const skipHtml = ([r, i]) => '<div class="gm-row gm-skip-row" style="opacity:.6"><div class="gm-main"><div><label class="train-row" style="display:inline-flex;margin:0"><input type="checkbox" class="gm-bill-ck gm-bill-ck-skip" data-i="' + i + '" data-defkind="' + (/收入/.test(r.dir || '') ? 'sell' : 'charge') + '"/> ' +
    esc(r.product || '（空行）') + '</label></div><div class="gm-sub">' + esc(r.date + (r.time ? ' ' + r.time : '')) + ' · 跳过：' + esc(r.skip) + ' · 勾选=人工记入（可改类型/游戏/账号）</div></div><div class="gm-amt">' + (r.amount != null ? esc(String(r.amount)) : '—') + '</div></div>';
  box.innerHTML = '<h2>充值账单预览（勾选要记的）</h2>' + mainRows.map(rowHtml).join('') +
  (skipRows.length ? '<details class="gm-skip-box"><summary>默认跳过 ' + skipRows.length + ' 笔（非游戏消费 / 退款关闭 / 认不出）——账单看不出游戏的回血（闲鱼转账这种）在这里搜关键词勾回</summary>' +
    '<input type="search" id="gmSkipFilter" placeholder="搜关键词过滤（如 闲鱼 / 670）" style="width:100%;box-sizing:border-box;padding:6px;margin:6px 0;font-size:12px"/>' +
    skipRows.map(skipHtml).join('') + '</details>' : '') +
  '<div class="chart-note" id="gmBillSum">将记入：预存 ' + depN + ' 笔 · 充值 ' + chgN + ' 笔' + (sellN ? ' · 回血 ' + sellN + ' 笔' : '') + (dupN ? ' · 疑似重复 ' + dupN + ' 笔（默认不勾）' : '') + (skipRows.length ? ' · 跳过 ' + skipRows.length + ' 笔（可勾回）' : '') + '</div>' +
  '<div class="grid g2" style="margin-top:8px"><button class="btn" id="gmBillCommit">记入这 ' + willN + ' 笔</button>' +
  '<button class="btn ghost" id="gmBillCancel">先不记</button></div>' +
  '<div class="chart-note">自动划分规则<button class="gm-info" type="button">i</button><div class="gm-info-body"><b>自动分渠道，归档你定</b>——网页自动认渠道（预存 / 充值 / 回血）和资金（Q币支付→扣 Q币 余额；App Store 实际充值→预存先扣，不够走现金 1:1；微信 / 余额→现金直充），<b>每行的「类型 / 游戏 / 账号」都可以改</b>（<b>回血</b>只算现金流，不用选游戏/账号）：同一笔充值不一定是同一个游戏同一个账号，人工核对归档。<b>原价/面值</b>——填到手标价（皮肤原价 138.8、实付 110 → 79.3 折），实付÷原价的折扣自动并进总折扣；不填按 1:1 记（待核对）。<b>跳过行</b>——账单看不出游戏的（闲鱼转账 / 微信转账收入）默认跳过，下面折叠里搜关键词勾回，勾选后按「收入→回血、支出→充值」入账，可再改。</div></div>';
  const faceEditsNow = () => gmBillFaceEdits(loadLS(LS_BILL, null) || doc);
  const estUpdate = () => {
    const est = gmBillEstimate(an, faceEditsNow());
    $all('#gmBillPreview .gm-bill-cost').forEach(sp => {
      const c = est[+sp.dataset.i];
      sp.textContent = c ? ('现金成本 ' + fmtMoney(c.total) + (c.layers && c.layers.some(L => L.overflow) ? '（含直充）' : '')) : '不记';
    });
  };
  const rerender = () => { saveLS(LS_BILL, loadLS(LS_BILL, null)); gmBillPreviewRender(); };
  $all('#gmBillPreview .gm-bill-ck').forEach(c => c.onchange = () => {
    const doc2 = loadLS(LS_BILL, null);
    const r = doc2.rows[+c.dataset.i];
    if (!r) return;
    r.__ck = c.checked;
    if (c.checked && c.classList.contains('gm-bill-ck-skip')) {
      r.pick = r.pick || {};
      if (!r.pick.kind) r.pick.kind = c.dataset.defkind || 'charge';
    }
    saveLS(LS_BILL, doc2); rerender();
  });
  $all('#gmBillPreview .gm-bill-kind').forEach(s => s.onchange = () => {
    const doc2 = loadLS(LS_BILL, null);
    const r = doc2.rows[+s.dataset.i];
    if (!r) return;
    r.pick = r.pick || {}; r.pick.kind = s.value; saveLS(LS_BILL, doc2); rerender();
  });
  $all('#gmBillPreview .gm-bill-game').forEach(s => s.onchange = () => {
    const doc2 = loadLS(LS_BILL, null);
    const r = doc2.rows[+s.dataset.i];
    if (!r) return;
    r.pick = r.pick || {}; r.pick.gameId = s.value; r.pick.acctId = ''; saveLS(LS_BILL, doc2); rerender();
  });
  $all('#gmBillPreview .gm-bill-acct').forEach(s => s.onchange = () => {
    const doc2 = loadLS(LS_BILL, null);
    const r = doc2.rows[+s.dataset.i];
    if (!r) return;
    r.pick = r.pick || {}; r.pick.acctId = s.value; saveLS(LS_BILL, doc2);
  });
  $all('#gmBillPreview .gm-bill-face').forEach(inp => inp.onchange = () => {
    const doc2 = loadLS(LS_BILL, null);
    const r = doc2.rows[+inp.dataset.i];
    const v = parseFloat(inp.value);
    if (r && v > 0) {
      r.pick = r.pick || {}; r.pick.face = Math.round(v * 100) / 100;
      saveLS(LS_BILL, doc2); rerender();
      toast('原价/面值已记 ' + fmtMoney(v) + '，折扣自动算');
    }
  });
  const skipFilter = $('#gmSkipFilter');
  if (skipFilter) skipFilter.oninput = () => {
    const q = (skipFilter.value || '').trim().toLowerCase();
    $all('#gmBillPreview .gm-skip-row').forEach(row => {
      row.style.display = !q || row.textContent.toLowerCase().indexOf(q) >= 0 ? '' : 'none';
    });
  };
  $('#gmBillCancel').onclick = () => { localStorage.removeItem(LS_BILL); gmBillPreviewRender(); toast('已丢弃，未记入'); };
  $('#gmBillCommit').onclick = gmBillCommit;
  estUpdate();
}
/** 预览里的面值修正（输入框里的 + onchange 已写回 doc 的）收成 {行号: 面值} */
function gmBillFaceEdits(doc) {
  const faceEdits = {};
  $all('#gmBillPreview .gm-bill-face').forEach(inp => {
    const v = parseFloat(inp.value);
    if (v > 0) faceEdits[+inp.dataset.i] = Math.round(v * 100) / 100;
  });
  ((doc && doc.rows) || []).forEach((r, i) => {
    if (r && r.__faceEdited) faceEdits[i] = r.face;
  });
  return faceEdits;
}
/** 账单行入账到 g.entries：预存先进账（FIFO 批次先在）→ 现金充值 → 钱包充值（IAP 金额按批次反推）。
    pick 已滤 skip/dup/未勾选。传真 g = 正式入账；传克隆 = 试算（回每行 entry，含 cost 快照）。 */
function gmBillStage(g, pick, faceEdits) {
  const keys = gmBillExistingFps(g);
  const cnts = { fp: {}, no: {}, x: {} };
  const added = [];
  const ts = (r) => new Date((r.date + 'T' + (r.time || '12:00')).replace(/-/g, '/')).getTime() || Date.now();
  pick.forEach(r => {
    // 只有面值真被改过才算人工修正（没动过的输入框值=自动值，不能把「待核对」标清掉）
    const fe = faceEdits[r.i];
    if (fe != null && Math.abs(fe - (r.face || 0)) > 0.001) { r.face = fe; r.check = false; r.fp = gmBillFp(r); }
  });
  const queue = pick.filter(r => !gmBillDupHit(keys, r, cnts)); // no/fp/x 三键任一对上已有记录=重复，挡掉
  const byTime = (a, b) => ts(a) - ts(b);
  queue.filter(r => r.kind === 'deposit').slice().sort(byTime).forEach(r => {
    const entry = {
      id: uid('dep'), kind: 'deposit', wallet: r.wallet,
      face: r.face, paid: r.paid, rate: r.face > 0 ? Math.round((r.paid / r.face) * 10000) / 10000 : 1,
      check: !!r.check, note: (r.product || '').slice(0, 20),
      date: r.date, srcTxId: 'bill:' + r.fp, billNo: r.no || '', billPaid: r.billPaid, createdAt: ts(r)
    };
    g.entries.push(entry);
    added.push({ i: r.i, entry: entry });
  });
  // 回血/卖号（真实导出「收入」行）→ 只算现金流（用户口径 2026-12-25）：不归属游戏/账号，进全局总投入的回血
  queue.filter(r => r.kind === 'sell').slice().sort(byTime).forEach(r => {
    const entry = {
      id: uid('gt'), kind: 'trade', tradeType: 'sell', amount: r.paid == null ? 0 : r.paid,
      gameId: '', accountId: '', accountName: '', cashflow: true,
      note: (r.product || '').slice(0, 24), date: r.date,
      billPaid: r.billPaid, billNo: r.no || '', srcTxId: 'bill:' + r.fp, createdAt: ts(r)
    };
    g.entries.push(entry);
    added.push({ i: r.i, entry: entry });
  });
  queue.filter(r => r.kind === 'charge').slice().sort(byTime).forEach(r => {
    let paid = r.paid;
    if (paid == null && r.wallet === 'apple') {
      const rep = gmReplayWallet(g.entries, 'apple', { __me: true, kind: 'charge', fund: 'apple', face: r.face, date: r.date, createdAt: Infinity });
      paid = rep.filter(x => x.entry.__me)[0].cost.total;
    }
    const useGm = (r.pickGameId && g.games.find(x => x.id === r.pickGameId)) || g.games.find(x => x.name === r.gameName) || gmCurGame(g);
    const useAcct = (r.pickAcctId && (useGm.accounts || []).find(a => a.id === r.pickAcctId)) || gmRecordAcct(useGm);
    const entry = {
      id: uid('ge'), kind: 'charge', gameId: useGm.id, accountId: useAcct ? useAcct.id : '', accountName: useAcct ? useAcct.name : '',
      date: r.date, arrival: r.date + 'T' + (r.time || '12:00'),
      face: r.face, fund: r.wallet || 'cash', chanId: null,
      klabel: r.klabel || '',
      chanName: r.wallet === 'qb' ? 'Q币余额' : r.wallet === 'apple' ? 'App Store 余额' : '账单直充',
      bonusIds: [], bonusNames: [], paid: paid == null ? 0 : paid, got: r.face,
      check: !!r.check,
      billPaid: r.billPaid, billFace: r.billFace, billNo: r.no || '', billProduct: (r.product || '').slice(0, 30), createdAt: ts(r)
    };
    g.entries.push(entry);
    added.push({ i: r.i, entry: entry });
  });
  gmResnapWallet(g, 'qb'); gmResnapWallet(g, 'apple');
  return added;
}
/** 试算：勾选的行入账到克隆上，回 {行号: 钱包充值成本快照}（预览显示用，不动真数据） */
function gmBillEstimate(an, faceEdits) {
  const clone = JSON.parse(JSON.stringify(loadGame()));
  const cks = {};
  $all('#gmBillPreview .gm-bill-ck').forEach(c => { cks[+c.dataset.i] = c.checked; });
  const pick = an.rows.filter(r => !r.skip && (r.dup ? cks[r.i] === true : cks[r.i] !== false));
  const est = {};
  gmBillStage(clone, pick, faceEdits || {}).forEach(x => {
    const e = x.entry;
    if (e.kind === 'charge' && (e.fund === 'qb' || e.fund === 'apple')) est[x.i] = e.cost;
  });
  return est;
}
function gmBillCommit() {
  const doc = loadLS(LS_BILL, null);
  if (!doc) return;
  const g = loadGame();
  const cks = {};
  $all('#gmBillPreview .gm-bill-ck').forEach(c => { cks[+c.dataset.i] = c.checked; });
  const faceEdits = gmBillFaceEdits(doc);
  Object.keys(faceEdits).forEach(i => {
    const r = doc.rows[+i];
    if (r && r.face !== faceEdits[i]) { r.face = faceEdits[i]; r.check = false; }
  });
  saveLS(LS_BILL, doc);
  const an = gmBillAnalyze(doc);
  if (an.error) { toast(an.error); return; }
  const pick = an.rows.filter(r => !r.skip && (r.dup ? cks[r.i] === true : cks[r.i] !== false));
  const added = gmBillStage(g, pick, faceEdits);
  const depN = added.filter(x => x.entry.kind === 'deposit').length;
  const sellN = added.filter(x => x.entry.kind === 'trade' && x.entry.tradeType === 'sell').length;
  const chgN = added.length - depN - sellN;
  // 统一导入：全部行补进日常账本（不只游戏分类）+ 疑似游戏的跳过行进「待归档」
  const dailyN = gmFillDaily(doc);
  const pendN = gmPendAdd(g, gmPendCollect(an, doc));
  gmPendSweep(g); // 这次提交入账的行从待归档里清掉
  saveGame(g);
  localStorage.removeItem(LS_BILL);
  renderGame();
  toast('账单已记入：预存 ' + depN + ' 笔 · 充值 ' + chgN + ' 笔' + (sellN ? ' · 回血 ' + sellN + ' 笔' : '') +
    (dailyN ? ' · 日常账目补 ' + dailyN + ' 笔' : '') +
    (pendN ? ' · 待归档 ' + pendN + ' 笔（在「游戏」tab 手动归档）' : ''));
}

/* ---------- 统一导入（v10）：全部统计 + 游戏自动归档 + 待归档队列 ----------
   两条导入路都通两个账本，同一份账单来回导入不双算（no 单号 / fp 指纹 / x 日期+金额 三键去重）：
   A. 「导入」tab 日常账单提交 → 日常全量进账 + 游戏路由：认得出的游戏行自动归档进游戏账本，
      疑似游戏（转账 / 闲鱼 / 代充代送 / 盲盒…账单看不出的）进「待归档」人工定类型/游戏/账号；
   B. 游戏「导入账单」提交 → 游戏行入游戏账本 + 全部行补进日常账本（不只游戏分类）+ 疑似行进「待归档」。
   待归档队列 g.pend / g.pendSkip 仅本机 + 进本地备份，不进云同步。 */

/** 疑似游戏判定：只认明确游戏词（用户确认大额转账都不是游戏，转账/个人渠道不再进队） */
function gmPendWhy(r) {
  const t = (r.product || '') + ' ' + (r.cp || '') + ' ' + (r.source || '');
  if (/q\s*币|点券|皮肤|天幕|星元|无双|战令|荣耀|王者|和平|原神|崩坏|steam|valve|代送|代充|代打|代上|上分|战区|礼包|盲盒|互换|买号|卖号|抽奖|抽盒|抽卡|draw|import|闲鱼/i.test(t)) return '疑似游戏相关';
  return '';
}
/** 待归档条目去重键：有单号用单号；没有用 日期|规范化金额|对方（两条路金额格式不同也要对得上） */
function gmPendKey(no, dt, amount, cp) {
  const a = amount == null || amount === '' || String(amount) === '—' ? ''
    : String(Math.round(Math.abs(parseFloat(String(amount).replace(/[¥￥,\s]/g, ''))) * 100) / 100 || 0);
  return no ? String(no) : 'd' + String(dt || '').slice(0, 10) + '|' + a + '|' + (cp || '');
}
/** 分析结果里的跳过行 → 待归档条目（状态类/金额空的不算疑似，不进队列） */
function gmPendCollect(an, doc) {
  const raws = (doc && doc.rows) || [];
  const out = [];
  ((an && an.rows) || []).forEach(r => {
    if (!r.skip || /状态|金额栏空/.test(r.skip)) return;
    const raw = raws[r.i] || {};
    const why = gmPendWhy({ product: r.product, cp: raw.cp, source: r.source });
    if (!why) return;
    out.push({
      id: uid('p'),
      no: raw.no ? String(raw.no) : '',
      key: gmPendKey(raw.no, r.date, raw.amount, raw.cp),
      dt: r.date + (r.time ? ' ' + r.time : ''),
      product: r.product || '', cp: raw.cp || '', amount: raw.amount, dir: r.dir || raw.dir || '',
      why: why, raw: raw
    });
  });
  return out;
}
/** 进队列（已在队列 / 已忽略 / 已入账的不再进），返回新增条数 */
function gmPendAdd(g, items) {
  const pend = g.pend = g.pend || [];
  const have = {}, skip = g.pendSkip || {}, billNos = {}, xs = {};
  pend.forEach(p => { have[p.key] = 1; });
  g.entries.forEach(e => {
    if (e.billNo) billNos[String(e.billNo)] = 1;
    const b = e.billPaid != null ? e.billPaid : e.paid;
    if (b != null) xs[(e.date || '') + '|' + Math.round(b * 100) / 100] = 1;
  });
  let n = 0;
  (items || []).forEach(p => {
    if (!p || !p.key || have[p.key] || skip[p.key] || (p.no && billNos[p.no])) return;
    // 已入账兜底：老数据没存 billNo，用 日期+金额 撞（比如已勾回的闲鱼回血重导）
    const a = p.amount == null ? NaN : Math.abs(parseFloat(String(p.amount).replace(/[¥￥,\s]/g, '')));
    const xk = (p.dt || '').slice(0, 10) + '|' + (isNaN(a) ? 'NaN' : Math.round(a * 100) / 100);
    if (!isNaN(a) && xs[xk]) return;
    have[p.key] = 1;
    pend.push(p);
    n++;
  });
  return n;
}
/** 人工归档一条待归档：按选的类型/游戏/账号走一遍分析+入账（复用勾回机制 __ck） */
function gmPendArchive(id, pick) {
  const g = loadGame();
  const it = (g.pend || []).find(p => p.id === id);
  if (!it) return 0;
  const raw = Object.assign({}, it.raw || {});
  raw.dt = raw.dt || it.dt;
  raw.product = raw.product || it.product;
  raw.cp = raw.cp || it.cp;
  if (raw.amount == null) raw.amount = it.amount;
  raw.dir = raw.dir || it.dir || '';
  raw.no = raw.no || it.no || '';
  raw.mustGame = true;
  raw.__ck = true; // 勾回：跳过行人工记入
  raw.pick = Object.assign({}, pick || {});
  const an = gmBillAnalyze({ app: 'expense-game-bill', version: 1, game: '', rows: [raw] });
  if (an.error) { toast(an.error); return 0; }
  const row = an.rows[0];
  const added = row && !row.skip ? gmBillStage(g, [row], {}) : [];
  g.pend = (g.pend || []).filter(p => p.id !== id);
  const skip = g.pendSkip = g.pendSkip || {};
  skip[it.key] = new Date().toISOString(); // 归档过就别再进队列（重导同账单不再出现）
  gmResnapWallet(g, 'qb'); gmResnapWallet(g, 'apple');
  saveGame(g);
  return added.length;
}
/** 忽略一条待归档（墓碑，重导不再进） */
function gmPendIgnore(id) {
  const g = loadGame();
  const it = (g.pend || []).find(p => p.id === id);
  if (!it) return;
  g.pend = (g.pend || []).filter(p => p.id !== id);
  const skip = g.pendSkip = g.pendSkip || {};
  skip[it.key] = new Date().toISOString();
  saveGame(g);
}
/** 清队列里已入账的条目（游戏导入预览提交、自动归档过的就不用再手动归档），返回清掉条数 */
function gmPendSweep(g) {
  if (!g.pend || !g.pend.length) return 0;
  const nos = {};
  g.entries.forEach(e => { if (e.billNo) nos[String(e.billNo)] = 1; });
  const before = g.pend.length;
  g.pend = g.pend.filter(p => !(p.no && nos[p.no]));
  return before - g.pend.length;
}

/** 游戏账单原始行 → 日常账目 tx（全量进统计，不只游戏分类）。
    收/支 口径跟日常导入一致：支出/收入进账，「其他/不计收支」（零钱通转出、提现这类钱包内部搬运）不算消费不进。 */
function gmRowsToTx(rows, srcTag) {
  const out = [];
  (rows || []).forEach(r => {
    if (!r) return;
    const status = String(r.status || '');
    const dir = String(r.dir || '');
    if (/交易关闭|交易失败|等待付款|已全额退款|关闭/.test(status) || /不计|其他/.test(dir)) return; // 口径同日常导入 SKIP_STATUS + 收/支列
    const m = String(r.dt || '').trim().replace(/\//g, '-').match(/(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?/);
    if (!m) return;
    const amt = r.amount == null || r.amount === '' || String(r.amount) === '—' ? NaN
      : Math.round(Math.abs(parseFloat(String(r.amount).replace(/[¥￥,\s]/g, ''))) * 100) / 100;
    if (isNaN(amt) || amt === 0) return;
    out.push({
      id: uid('w'),
      date: m[1] + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[3]).padStart(2, '0'),
      time: m[4] ? String(m[4]).padStart(2, '0') + ':' + m[5] : '',
      payee: String(r.cp || r.product || '未知收款方').slice(0, 40),
      item: String(r.product || ''),
      amount: amt,
      direction: /收入|退款入/.test(dir) ? 'in' : 'out',
      source: srcTag || 'other', srcTxId: String(r.no || ''),
      method: String(r.source || ''), status: status, note: ''
    });
  });
  return out;
}
/** 账单来源（微信/支付宝）：文件名 + 行内容兜底 */
function gmBillSrcTag(doc) {
  const s = ((doc && doc.fileName) || '') + ' ' + ((doc && doc.rows) || []).map(r => (r.source || '') + ' ' + (r.product || '')).join(' ');
  if (/支付宝|花呗|余额宝/.test(s)) return 'alipay';
  if (/微信|零钱/.test(s)) return 'wechat';
  return 'other';
}
/** 游戏账单全量补进日常账本（去重键挡过就跳过），返回新增笔数 */
function gmFillDaily(doc) {
  const txs = gmRowsToTx((doc && doc.rows) || [], gmBillSrcTag(doc));
  if (!txs.length) return 0;
  const rules = loadRules();
  const mem = loadMem();
  const list = loadTx();
  const have = new Set(list.map(txDedupeKey));
  const now = Date.now();
  let n = 0;
  txs.forEach(t => {
    const key = txDedupeKey(t);
    if (have.has(key)) return;
    have.add(key);
    const cls = classifyTx(t, rules.keywords, mem);
    list.push(Object.assign(t, {
      category: cls.category, catSource: cls.catSource, catConfidence: cls.catConfidence,
      importBatch: 'gmfill', createdAt: now, updatedAt: now
    }));
    n++;
  });
  if (n) saveTx(list);
  return n;
}
/** 日常账单 → 游戏路由（「导入」tab 提交后跑）。
    用户口径「每笔充值都先未归档」：什么都不自动入账，游戏行 + 疑似行全部进「待归档」，
    猜好的类型/资金/面值作为默认选项，人工点 ✓ 归档才入账。已入账的行（去重三键）不进队。 */
function gmRouteFromBatch(txs) {
  if (!txs || !txs.length) return { staged: 0, pend: 0 };
  const rows = txs.map(t => ({
    dt: t.date + (t.time ? ' ' + t.time : ''),
    product: ((t.typ ? t.typ + ' ' : '') + (t.item || t.payee || '')).trim(),
    cp: String(t.payee || ''),
    source: String(t.method || ''),
    amount: t.amount,
    dir: t.direction === 'in' ? '收入' : '支出',
    status: String(t.status || ''),
    no: String(t.srcTxId || ''),
    mustGame: true
  }));
  const g = loadGame();
  const an = gmBillAnalyze({ app: 'expense-game-bill', version: 1, game: '', rows: rows });
  if (an.error) return { staged: 0, pend: 0 };
  const items = [];
  an.rows.forEach(r => {
    if (r.dup) return; // 已入账（含老数据）不进队
    const raw = rows[r.i] || {};
    if (r.skip) {
      const why = gmPendWhy({ product: r.product, cp: raw.cp, source: r.source });
      if (!why) return;
      items.push(gmPendItem(r, raw, why, null));
    } else {
      items.push(gmPendItem(r, raw, r.kind === 'charge' && r.check ? '游戏消费·面值待核对（填原价）' : '游戏消费·待你归档', r));
    }
  });
  const pendN = gmPendAdd(g, items);
  gmPendSweep(g);
  if (pendN) saveGame(g);
  return { staged: 0, pend: pendN };
}
/** 待归档条目（sug=自动猜测的归档默认值，人工可改） */
function gmPendItem(r, raw, why, sug) {
  return {
    id: uid('p'),
    no: raw.no ? String(raw.no) : '',
    key: gmPendKey(raw.no, r.date, raw.amount, raw.cp),
    dt: r.date + (r.time ? ' ' + r.time : ''),
    product: r.product || '', cp: raw.cp || '', amount: raw.amount, dir: r.dir || raw.dir || '',
    why: why, raw: raw,
    sug: sug ? { kind: sug.kind || 'charge', wallet: sug.wallet || 'cash', face: sug.face > 0 ? sug.face : 0, check: !!sug.check } : null
  };
}

/* ---------- 消费曲线（实际 / 净 / 累计，按月） ----------
    口径（用户词汇「实际消费 / 净消费 / 累计消费」）：
    实际 = 当月真金白银出去的钱 = 预存实付 + 现金充值实付 + 买号；
    净 = 实际 − 回血现金 − 卖号（她口径里的净投入，按月）；
    累计 = 逐月累计（实际/净各一条线）。
    游戏详情页跟账号筛选走；选择游戏页是全部游戏全局口径。 */
function gmSpendSeries(entries) {
  const byM = {};
  const key = e => (e.date || todayISO()).slice(0, 7);
  const bump = (e, k, v) => { const m = byM[k] = byM[k] || { actual: 0, net: 0 }; m.actual += v; m.net += v; };
  const neg = (e, k, v) => { const m = byM[k] = byM[k] || { actual: 0, net: 0 }; m.net -= v; };
  entries.forEach(e => {
    if (e.kind === 'deposit') bump(e, key(e), e.paid || 0);
    else if (e.kind === 'charge') {
      const cost = (e.fund === 'qb' || e.fund === 'apple') ? ((e.cost && e.cost.total) || 0) : e.paid;
      bump(e, key(e), cost);
    }
    else if (e.kind === 'trade') {
      // 买号算实际支出；卖号是回血只减净（现金没「出去」）
      if (e.tradeType === 'buy') bump(e, key(e), e.amount || 0);
      else neg(e, key(e), e.amount || 0);
    }
    else if (e.kind === 'gain' && e.gainType === 'cash') neg(e, key(e), e.amount || 0);
  });
  const months = Object.keys(byM).sort();
  let cumA = 0, cumN = 0;
  return months.map(k => {
    const m = byM[k];
    cumA += m.actual; cumN += m.net;
    return { m: k, label: (+k.slice(5)) + '月', actual: Math.round(m.actual * 100) / 100, net: Math.round(m.net * 100) / 100,
      cumActual: Math.round(cumA * 100) / 100, cumNet: Math.round(cumN * 100) / 100 };
  });
}
function gmDrawCurves(canvasBars, canvasLine, series) {
  if (!series.length) {
    [canvasBars, canvasLine].forEach(cv => {
      if (!cv) return;
      cv.width = cv.clientWidth * (window.devicePixelRatio || 1); cv.height = 200 * (window.devicePixelRatio || 1);
      const ctx = cv.getContext('2d');
      ctx.setTransform(window.devicePixelRatio || 1, 0, 0, window.devicePixelRatio || 1, 0, 0);
      ctx.clearRect(0, 0, cv.clientWidth, 200);
      ctx.fillStyle = '#8b9bb0'; ctx.font = '13px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('还没有消费记录', cv.clientWidth / 2, 100);
    });
    return;
  }
  // 两组柱（实际/净）手绘
  (function drawPair() {
    const cv = canvasBars, dpr = window.devicePixelRatio || 1;
    const cssW = cv.clientWidth || 640, cssH = 200;
    cv.width = cssW * dpr; cv.height = cssH * dpr;
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    const maxV = Math.max(100, ...series.map(s => Math.max(s.actual, s.net)), ...series.map(s => Math.min(s.actual, s.net)), 0) * 1.2 || 100;
    const minV = Math.min(0, ...series.map(s => Math.min(s.actual, s.net)));
    const padL = 40, padR = 10, padT = 12, padB = 28;
    const W = cssW - padL - padR, H = cssH - padT - padB;
    const y0 = padT + H * (maxV / (maxV - minV));
    ctx.strokeStyle = '#2a3542'; ctx.fillStyle = '#8b9bb0'; ctx.font = '10px sans-serif';
    for (let i = 0; i <= 4; i++) {
      const y = padT + H * (i / 4);
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + W, y); ctx.stroke();
      const v = maxV - (maxV - minV) * (i / 4);
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(String(Math.round(v)), padL - 6, y);
    }
    const n = series.length, gap = Math.max(6, W / n * 0.25);
    const gw = (W - gap * (n - 1)) / n;
    const bw = Math.max(3, (gw - 4) / 2);
    const toY = v => padT + H * ((maxV - v) / (maxV - minV));
    series.forEach((s, i) => {
      const bx = padL + i * (gw + gap);
      [[s.actual, '#5b9dff', 0], [s.net, '#3dd68c', bw + 3]].forEach(([v, color, off]) => {
        const y = toY(Math.max(v, 0)), y2 = toY(Math.min(v, 0));
        ctx.fillStyle = color;
        ctx.fillRect(bx + off, y, bw, Math.max(2, y2 - y));
        // 柱顶数值（用户要求图表每个节点都带具体数字）
        ctx.fillStyle = '#c9d4e2'; ctx.font = '8px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
        ctx.fillText(String(Math.round(v * 10) / 10), bx + off + bw / 2, y - 3);
      });
      if (n <= 14 || i % 2 === 0) {
        ctx.fillStyle = '#8b9bb0'; ctx.font = '9px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(s.label, bx + gw / 2, cssH - 10);
      }
    });
  })();
  // 累计双线（实际/净）
  (function drawCumPair() {
    const cv = canvasLine, dpr = window.devicePixelRatio || 1;
    const cssW = cv.clientWidth || 640, cssH = 200;
    cv.width = cssW * dpr; cv.height = cssH * dpr;
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    const vals = series.flatMap(s => [s.cumActual, s.cumNet]);
    let minV = Math.min(0, ...vals), maxV = Math.max(...vals, 10);
    const pad = (maxV - minV) * 0.12 || 10;
    minV -= pad; maxV += pad;
    const padL = 42, padR = 12, padT = 14, padB = 30;
    const W = cssW - padL - padR, H = cssH - padT - padB;
    ctx.strokeStyle = '#2a3542'; ctx.fillStyle = '#8b9bb0'; ctx.font = '10px sans-serif';
    for (let i = 0; i <= 4; i++) {
      const y = padT + H * (i / 4);
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + W, y); ctx.stroke();
      const v = maxV - (maxV - minV) * (i / 4);
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(String(Math.round(v)), padL - 6, y);
    }
    const px = i => series.length === 1 ? padL + W / 2 : padL + W * i / (series.length - 1);
    const py = v => padT + H * ((maxV - v) / (maxV - minV));
    [[s => s.cumActual, '#5b9dff'], [s => s.cumNet, '#3dd68c']].forEach(([f, color]) => {
      ctx.strokeStyle = color; ctx.lineWidth = 2.5;
      ctx.beginPath();
      series.forEach((s, i) => { const x = px(i), y = py(f(s)); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
      ctx.stroke();
      series.forEach((s, i) => {
        ctx.fillStyle = color;
        ctx.beginPath(); ctx.arc(px(i), py(f(s)), 3.5, 0, Math.PI * 2); ctx.fill();
        // 节点数值（用户要求图表每个节点都带具体数字）
        ctx.font = '8px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
        ctx.fillText(String(Math.round(f(s) * 10) / 10), px(i), py(f(s)) - 6);
      });
    });
    series.forEach((s, i) => {
      if (i % Math.max(1, Math.ceil(series.length / 7)) !== 0 && i !== series.length - 1) return;
      ctx.fillStyle = '#8b9bb0'; ctx.font = '9px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(s.label, px(i), cssH - 10);
    });
    ctx.fillStyle = '#5b9dff'; ctx.fillRect(padL + 4, padT, 10, 3);
    ctx.fillStyle = '#8b9bb0'; ctx.font = '10px sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText('累计实际', padL + 18, padT + 2);
    ctx.fillStyle = '#3dd68c'; ctx.fillRect(padL + 74, padT, 10, 3);
    ctx.fillStyle = '#8b9bb0';
    ctx.fillText('累计净', padL + 88, padT + 2);
  })();
}
/** 年度小结（自动统计）：按年汇总 实际/净 + 资金构成（预存/现金充值/Q币成本/App Store 成本/买号/回血） */
function gmYearSummary(entries) {
  const by = {};
  const r2 = (n) => Math.round(n * 100) / 100;
  entries.forEach(e => {
    const y = (e.date || '').slice(0, 4);
    if (!y) return;
    const m = by[y] = by[y] || { y: y, actual: 0, net: 0, dep: 0, cash: 0, qb: 0, apple: 0, buy: 0, recover: 0 };
    if (e.kind === 'deposit') { m.dep += e.paid || 0; m.actual += e.paid || 0; m.net += e.paid || 0; }
    else if (e.kind === 'charge') {
      const cost = (e.fund === 'qb' || e.fund === 'apple') ? ((e.cost && e.cost.total) || 0) : e.paid;
      if (e.fund === 'qb') m.qb += cost; else if (e.fund === 'apple') m.apple += cost; else m.cash += cost;
      m.actual += cost; m.net += cost;
    }
    else if (e.kind === 'trade') {
      if (e.tradeType === 'buy') { m.buy += e.amount || 0; m.actual += e.amount || 0; m.net += e.amount || 0; }
      else { m.recover += e.amount || 0; m.net -= e.amount || 0; }
    }
    else if (e.kind === 'gain' && e.gainType === 'cash') { m.recover += e.amount || 0; m.net -= e.amount || 0; }
  });
  return Object.keys(by).sort().map(k => {
    const m = by[k];
    return { y: m.y, actual: r2(m.actual), net: r2(m.net), dep: r2(m.dep), cash: r2(m.cash),
      qb: r2(m.qb), apple: r2(m.apple), buy: r2(m.buy), recover: r2(m.recover) };
  });
}
function gmRenderYearSum(entries) {
  const box = document.getElementById('gmYearSum');
  if (!box) return;
  const ys = gmYearSummary(entries);
  box.innerHTML = ys.length
    ? '<b>年度小结（自动统计）</b>' + ys.map(m =>
        '<div>' + m.y + ' 年：实际 ' + fmtMoney(m.actual) + ' · 净 ' + fmtMoney(m.net) +
        ' ｜ 预存 ' + fmtMoney(m.dep) + ' · 现金充值 ' + fmtMoney(m.cash) +
        ' · Q币成本 ' + fmtMoney(m.qb) + ' · App Store 成本 ' + fmtMoney(m.apple) +
        (m.buy ? ' · 买号 ' + fmtMoney(m.buy) : '') + (m.recover ? ' · 回血/卖号 ' + fmtMoney(m.recover) : '') + '</div>').join('') +
        '<button class="gm-info" type="button">i</button><div class="gm-info-body">按年自动汇总：实际 = 预存实付 + 现金充值 + 买号；净 = 实际 − 回血/卖号。资金构成看预存 / 现金充值 / Q币成本 / App Store 成本（钱包充值按 FIFO 批次成本计）。</div>'
    : '记几笔就有年度小结了。';
}
function gmRenderCurves(prefix, entries) {
  const series = gmSpendSeries(entries);
  const b = document.getElementById(prefix + 'Bars'), l = document.getElementById(prefix + 'Line');
  if (!b || !l) return;
  gmDrawCurves(b, l, series);
  const note = document.getElementById(prefix + 'Note');
  if (note) {
    if (!series.length) note.textContent = '记几笔就有曲线了。';
    else {
      const last = series[series.length - 1];
      note.innerHTML = '截至 ' + esc(last.m) + '：累计实际 ' + fmtMoney(last.cumActual) + ' · 累计净 ' + fmtMoney(last.cumNet) + ' 元<button class="gm-info" type="button">i</button><div class="gm-info-body">口径：实际 = 预存实付 + 现金充值实付 + 买号（当月真金白银出去的）；净 = 实际 − 回血现金 − 卖号；累计 = 逐月累计。</div>';
    }
  }
}

let gmView = 'games'; // 'games' 选择游戏 | 'detail' 游戏详情

function renderGame() {
  const g = loadGame();
  const gm = gmCurGame(g);

  $('#gmViewGames').hidden = gmView !== 'games';
  $('#gmViewDetail').hidden = gmView !== 'detail';

  if (gmView === 'games') {
    // 钱包卡（预存，跨游戏共享）：余额按 钱包 → 折扣批次 两级显示
    const wst = gmWalletState(g.entries);
    const gt = gmGrandTotals(g.entries);
    const wbLine = (s) => s.bal < 0 ? ' · 预存没记全？补一笔预存' : '';
    $('#gmWbQb').textContent = 'Q币余额：' + fmtMoney(wst.qb.bal) + wbLine(wst.qb);
    $('#gmWbApple').textContent = 'App Store 余额：' + fmtMoney(wst.apple.bal) + wbLine(wst.apple);
    const layerText = (s) => s.layers.length
      ? s.layers.map(L => '面值：' + fmtMoney(L.face) + '（' + gmRateText(L.rate) + '）').join('  +  ')
      : '（暂无批次）';
    $('#gmWbLayersQb').textContent = 'Q币：' + layerText(wst.qb);
    $('#gmWbLayersApple').textContent = 'App Store：' + layerText(wst.apple);
    $('#gmWbInvest').textContent = '总投入：' + fmtMoney(gt.invest) + ' 元（含未花预存）· 预存平均折扣：' +
      (gt.depFace > 0 ? gmRateText(gt.depRate) : '—') + ' · 充值侧折扣看各游戏';

    // 预存流水（可删；账单识别的带标记）
    const deps = g.entries.filter(e => e.kind === 'deposit').slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    $('#gmDepList').innerHTML = deps.length ? deps.map(e =>
      '<div class="gm-row"><div class="gm-main"><div>' + (e.wallet === 'qb' ? '预存·Q币' : '预存·App Store') +
      ' · 面值：' + fmtMoney(e.face) + (e.check ? ' · 面值待核对' : '') + (e.note ? ' · ' + esc(e.note) : '') + '</div>' +
      '<div class="gm-sub">' + esc(e.date || '') + (e.srcTxId ? ' · 账单识别' : ' · 手填') + '</div></div>' +
      '<div class="gm-amt">实付：' + fmtMoney(e.paid) + '<div class="gm-sub" style="text-align:right">' + gmRateText(e.rate == null ? (e.face > 0 ? e.paid / e.face : 1) : e.rate) + '</div></div>' +
      '<button class="chip" data-deped="' + e.id + '" title="改面值">✎</button>' +
      '<button class="del" data-dep="' + e.id + '">×</button></div>').join('')
      : '<div class="empty">还没有预存记录</div>';
    $all('#gmDepList button.del').forEach(b => b.onclick = () => {
      const gg = loadGame();
      const gone = gg.entries.find(x => x.id === b.dataset.dep);
      gg.entries = gg.entries.filter(x => x.id !== b.dataset.dep);
      if (gone && gone.srcTxId) { // 账单识别的预存删了不再回来（误判才删得干净）
        gg.depSkip = gg.depSkip || [];
        if (gg.depSkip.indexOf(gone.srcTxId) < 0) gg.depSkip.push(gone.srcTxId);
      }
      saveGame(gg); renderGame(); toast('已删除');
    });
    $all('#gmDepList button[data-deped]').forEach(b => b.onclick = () => {
      const gg = loadGame();
      const e2 = gg.entries.find(x => x.id === b.dataset.deped);
      if (!e2) return;
      const v = parseFloat(prompt('到手面值（元标价）', e2.face));
      if (v > 0) {
        e2.face = Math.round(v * 100) / 100;
        e2.rate = Math.round((e2.paid / e2.face) * 10000) / 10000;
        e2.check = false;
        saveGame(gg); renderGame(); toast('面值已改：' + gmRateText(e2.paid / e2.face));
      }
    });

    // 回血流水（现金流口径）：不归属游戏的回血/卖号，只进全局总投入的回血，可删
    const recs = g.entries.filter(e => e.cashflow).slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const recBox = document.getElementById('gmRecoverList');
    if (recBox) {
      recBox.innerHTML = recs.length ? recs.map(e =>
        '<div class="gm-row"><div class="gm-main"><div>回血' + (e.note ? ' · ' + esc(e.note) : '') + '</div><div class="gm-sub">' + esc(e.date || '') + ' · 现金流（不归属游戏）</div></div>' +
        '<div class="gm-amt">' + fmtMoney(e.amount || 0) + '</div><button class="del" data-rec="' + e.id + '">×</button></div>').join('')
        : '<div class="empty">暂无（回血只算现金流，不用选游戏和账号）</div>';
      $all('#gmRecoverList button.del').forEach(b => b.onclick = () => {
        const gg = loadGame();
        gg.entries = gg.entries.filter(x => x.id !== b.dataset.rec);
        saveGame(gg); renderGame(); toast('已删除');
      });
    }

    // 待归档（用户口径：每笔游戏消费都先未归档，猜好的默认值已选好，点 ✓ 归档才入账）
    // 渲染加保护：这里任何出错都不许挡住游戏卡片（用户反馈过游戏列表看起来被删了）
    try {
      const pend = g.pend || [];
      const pendBox = $('#gmPendBox');
      if (pendBox) {
        if (!pend.length) pendBox.hidden = true;
        else {
          pendBox.hidden = false;
          const gms = g.games || [];
          const curGm = g.selectedGame;
          pendBox.innerHTML = '<h2>待归档 ' + pend.length + ' 笔<button class="gm-info" type="button">i</button><div class="gm-info-body">账单里的游戏消费/疑似游戏行全部先放这（<b>不自动入账</b>），类型/游戏/账号/原价都帮你猜好默认值（回血只算现金流，不用选游戏/账号），点「✓ 归档」才进游戏账本；不是游戏的点「忽略」（下次导入不再出现）。</div></h2>' +
            '<input type="search" id="gmPendFilter" placeholder="搜关键词过滤（如 闲鱼 / 代打）" style="width:100%;box-sizing:border-box;padding:6px;margin:6px 0;font-size:12px"/>' +
            '<div id="gmPendList"></div>';
          const opt = (v, t, sel) => '<option value="' + v + '"' + (sel ? ' selected' : '') + '>' + t + '</option>';
          const defKv = (p) => {
            const s = p.sug;
            if (!s) return 'charge:cash';
            if (s.kind === 'deposit') return 'deposit:' + (s.wallet === 'apple' ? 'apple' : 'qb');
            if (s.kind === 'sell') return 'sell';
            return 'charge:' + (s.wallet === 'qb' ? 'qb' : s.wallet === 'apple' ? 'apple' : 'cash');
          };
          // 类型下拉：固定 6 项 + 自定义（代送/陪玩/代打…，按现金充值入账）＋「新建选项…」
          const kindOpts = (def) => [['charge:cash', '充值·现金'], ['charge:qb', '充值·用 Q币'], ['charge:apple', 'App Store 实际充值'], ['deposit:qb', '预存·买 Q币'], ['deposit:apple', 'App Store 预存'], ['sell', '回血']]
            .map(([v, t]) => opt(v, t, v === def)).join('') +
            loadKinds().map(k => opt('custom:' + esc(k), esc(k), def === 'custom:' + k)).join('') +
            opt('__add__', '＋ 新建选项…', false);
          const drawPend = (q) => {
            const list = pend.filter(p => !q || ((p.product || '') + ' ' + (p.cp || '') + ' ' + (p.why || '')).toLowerCase().indexOf(String(q).toLowerCase()) >= 0);
            $('#gmPendList').innerHTML = list.map(p =>
              '<div class="gm-row" data-pend="' + p.id + '"><div class="gm-main"><div>' + esc(p.product || '（空行）') + (p.cp ? ' · ' + esc(p.cp) : '') + ' · <span style="opacity:.7">' + esc(p.why) + '</span></div>' +
              '<div class="gm-sub">日期：' + esc(p.dt || '—') + ' · 原价/面值：<input type="number" class="gm-pend-face" data-id="' + p.id + '" step="0.01" value="' + (p.sug && p.sug.face > 0 ? p.sug.face : '') + '" placeholder="原价/到账" title="到手标价/面值；预存=到账（实付 1.89 → 填 2），有折扣" style="width:64px;padding:3px;font-size:12px"/></div>' +
              '<div class="gm-sub">' +
              '<select class="gm-pend-kind" data-id="' + p.id + '">' +
              kindOpts(defKv(p)) + '</select>' +
              '<select class="gm-pend-game" data-id="' + p.id + '">' + gms.map(x => opt(x.id, esc(x.name), x.id === curGm)).join('') + '</select>' +
              '<select class="gm-pend-acct" data-id="' + p.id + '"></select>' +
              '<button class="chip gm-pend-ok" data-id="' + p.id + '">✓ 归档</button>' +
              '<button class="chip gm-pend-no" data-id="' + p.id + '">忽略</button></div></div>' +
              '<div class="gm-amt">金额：' + (p.amount != null ? esc(String(p.amount)) : '—') + '</div></div>').join('') || '<div class="empty">没有匹配的</div>';
            $all('#gmPendList .gm-pend-game').forEach(sel => {
              const acct = sel.closest('[data-pend]').querySelector('.gm-pend-acct');
              const fill = () => {
                const gm2 = gms.find(x => x.id === sel.value) || gms[0];
                acct.innerHTML = ((gm2 && gm2.accounts) || []).map(a => opt(a.id, esc(a.name))).join('');
              };
              fill();
              sel.onchange = fill;
            });
            // 类型下拉「＋ 新建选项…」：起名当场加进所有行的下拉并选上（按现金充值入账）
            const pendKindToggle = (sel) => {
              const row = sel.closest('[data-pend]');
              const hide = sel.value === 'sell' || sel.value.indexOf('deposit:') === 0;
              const gsel = row.querySelector('.gm-pend-game'), asel = row.querySelector('.gm-pend-acct');
              if (gsel) gsel.style.display = hide ? 'none' : '';
              if (asel) asel.style.display = hide ? 'none' : '';
            };
            $all('#gmPendList .gm-pend-kind').forEach(sel => {
              pendKindToggle(sel);
              sel.onchange = () => {
                pendKindToggle(sel);
                if (sel.value !== '__add__') return;
                const name = (window.prompt('新选项名称（如：代送 / 陪玩 / 代打）') || '').trim();
                if (!name) { sel.value = 'charge:cash'; return; }
                const ks = loadKinds();
                if (ks.indexOf(name) < 0) saveKinds(ks.concat([name]));
                $all('#gmPendList .gm-pend-kind').forEach(s => {
                  if (Array.prototype.some.call(s.options, o => o.value === 'custom:' + name)) return;
                  const o = document.createElement('option');
                  o.value = 'custom:' + name; o.textContent = name;
                  s.insertBefore(o, s.querySelector('option[value="__add__"]'));
                });
                sel.value = 'custom:' + name;
                toast('已添加选项：' + name + '（按现金充值入账）');
              };
            });
            $all('#gmPendList .gm-pend-ok').forEach(b => b.onclick = () => {
              const row = b.closest('[data-pend]');
              const kv = row.querySelector('.gm-pend-kind').value;
              const pick = { gameId: row.querySelector('.gm-pend-game').value, acctId: row.querySelector('.gm-pend-acct').value };
              const fv = parseFloat(row.querySelector('.gm-pend-face').value);
              if (fv > 0) pick.face = fv;
              if (kv === 'sell') pick.kind = 'sell';
              else if (kv.indexOf('custom:') === 0) {
                // 自定义类型（代送/陪玩/代打…）：按现金充值入账，流水显示自定义名
                pick.kind = 'charge'; pick.wallet = 'cash'; pick.klabel = kv.slice(7);
              } else {
                const parts = kv.split(':');
                pick.kind = parts[0];
                pick.wallet = (parts[1] && parts[1] !== 'cash') ? parts[1] : 'cash';
              }
              const n = gmPendArchive(b.dataset.id, pick);
              renderGame();
              toast(n ? '已归档进游戏账本' : '归档完成（这行已入过账，只清了队列）');
            });
            $all('#gmPendList .gm-pend-no').forEach(b => b.onclick = () => {
              gmPendIgnore(b.dataset.id);
              renderGame();
              toast('已忽略（下次导入不再出现）');
            });
          };
          drawPend('');
          $('#gmPendFilter').oninput = (e) => drawPend(e.target.value);
        }
      }
    } catch (e) { /* 待归档渲染失败不挡游戏列表 */ }

    // 游戏卡片（汇总跨全部账号）
    $('#gmGameCards').innerHTML = g.games.map(x => {
      const t = gmTotals(g.entries.filter(e => e.gameId === x.id));
      return '<div class="card" data-open="' + x.id + '" style="margin-bottom:10px;cursor:pointer">' +
        '<div style="display:flex;align-items:center;gap:8px">' +
        '<b style="flex:1;font-size:15px">' + esc(x.name) + '</b>' +
        '<button class="chip" data-grename="' + x.id + '" title="改名">✎</button></div>' +
        '<div class="gm-sub">剩余 ' + fmtMoney(Math.round(t.remain * 10)) + ' 点券 · ' + (t.gotTotal > 0 ? gmRateText(t.netCash / t.gotTotal) : '—') + '</div>' +
        '<div class="gm-sub">累计充值 ' + fmtMoney(t.charged) + ' 元</div></div>';
    }).join('');
    $all('#gmGameCards [data-open]').forEach(el => el.onclick = (ev) => {
      if (ev.target.closest('[data-grename]')) return;
      const gg = loadGame(); gg.selectedGame = el.dataset.open; saveGame(gg); gmView = 'detail'; renderGame();
    });
    $all('#gmGameCards [data-grename]').forEach(b => b.onclick = (ev) => {
      ev.stopPropagation();
      const gg = loadGame(); const gm2 = gg.games.find(x => x.id === b.dataset.grename);
      const name = prompt('游戏名', gm2 ? gm2.name : '');
      if (gm2 && name && name.trim()) { gm2.name = name.trim().slice(0, 12); saveGame(gg); renderGame(); toast('已改名'); }
    });

    // 消费曲线（全局口径：全部游戏 + 含预存）
    gmRenderCurves('gmCurveG', g.entries);
    gmRenderYearSum(g.entries);
    return;
  }

  // —— 游戏详情 ——
  const acct = gmCurAcct(gm);
  const scopeEntries = g.entries.filter(e => e.gameId === gm.id && (!acct || e.accountId === acct.id));
  const t = gmTotals(scopeEntries);

  // 顶部：剩余点券 / 累计充值 / 净投入 / 总折扣
  $('#gmTitle').textContent = gm.name + ' · ' + (acct ? acct.name : '全部账号');
  $('#gmRemain').textContent = fmtMoney(Math.round(t.remain * 10));
  $('#gmRemainSub').textContent = '标价 ' + fmtMoney(t.remain) + ' 元' + (t.remain < 0 ? ' · 有到手没记？补一笔充值/回血' : '');
  $('#gmSub2').textContent = '累计充值 ' + fmtMoney(t.charged) + ' 元 · 净投入 ' + fmtMoney(t.netCash) + ' 元';
  $('#gmBadge').textContent = t.gotTotal > 0 ? '总折扣 ' + gmRateText(t.netCash / t.gotTotal) : '记一笔充值，折扣自动算';

  // 角落账号下拉（记住上次选择）
  $('#gmAcctSel').innerHTML = '<option value="all"' + (!acct ? ' selected' : '') + '>全部</option>' +
    gm.accounts.map(a => '<option value="' + a.id + '"' + (acct && acct.id === a.id ? ' selected' : '') + '>' + esc(a.name) + '</option>').join('');

  // 账号管理 chips（折叠区，改名/删除）
  $('#gmAcctChips').innerHTML =
    '<button class="chip' + (!acct ? ' on' : '') + '" data-a="all">全部</button>' +
    gm.accounts.map(a => '<button class="chip' + (acct && acct.id === a.id ? ' on' : '') + '" data-a="' + a.id + '">' + esc(a.name) +
      '<span class="cat-del" data-adel="' + a.id + '">✕</span></button>').join('') +
    (acct ? '<button class="chip" data-rename="acct" title="改名">✎</button>' : '');
  $all('#gmAcctChips button[data-a]').forEach(b => b.onclick = (ev) => {
    if (ev.target && ev.target.dataset && ev.target.dataset.adel) return;
    const gg = loadGame(); const gm2 = gmCurGame(gg);
    gm2.sel = b.dataset.a; saveGame(gg); renderGame();
  });
  $all('#gmAcctChips span[data-adel]').forEach(s => s.onclick = (ev) => {
    ev.stopPropagation();
    const gg = loadGame(); const gm2 = gmCurGame(gg);
    const a = gm2.accounts.find(x => x.id === s.dataset.adel);
    if (!a) return;
    if (!confirm('删除账号「' + a.name + '」？（已有流水保留，只是不再出现在账号列表）')) return;
    gm2.accounts = gm2.accounts.filter(x => x.id !== a.id);
    if (gm2.sel === a.id) gm2.sel = 'all';
    saveGame(gg); renderGame(); toast('账号已删除');
  });
  $all('#gmAcctChips button[data-rename]').forEach(b => b.onclick = () => {
    const gg = loadGame(); const gm2 = gmCurGame(gg); const a2 = gmCurAcct(gm2);
    if (!a2) return;
    const name = prompt('账号名', a2.name);
    if (name && name.trim()) {
      a2.name = name.trim().slice(0, 12);
      gg.entries.forEach(e => { if (e.accountId === a2.id) e.accountName = a2.name; });
      saveGame(gg); renderGame(); toast('已改名');
    }
  });

  $('#gmScope').textContent = '记到：' + gm.name + ' · ' + (gmRecordAcct(gm) ? gmRecordAcct(gm).name : '（先添加账号）');

  // 代充面板（多档位跨游戏共享冷却：Q币按人头算，不分游戏）
  const ruleChans = [];
  g.games.forEach(x => x.channels.forEach(c => {
    if (c.rule && (c.rule.coolDays || c.rule.weekMax || c.rule.minFace || c.rule.maxFace)) ruleChans.push({ c: c, gname: x.name });
  }));
  const qbBox = $('#gmQbBox');
  if (!ruleChans.length) { qbBox.hidden = true; }
  else {
    qbBox.hidden = false;
    const now = Date.now();
    let html = '';
    const cdChans = ruleChans.filter(x => x.c.rule.coolDays);
    if (cdChans.length) {
      const cdDays = Math.max.apply(null, cdChans.map(x => x.c.rule.coolDays));
      const cdIds = cdChans.map(x => x.c.id);
      const cdArr = g.entries.filter(e => (e.kind === 'charge' && cdIds.indexOf(e.chanId) >= 0) || (e.kind === 'deposit' && e.wallet === 'qb'))
        .map(e => new Date(e.arrival || ((e.date || '') + 'T12:00')).getTime()).filter(t => !isNaN(t));
      const last = cdArr.length ? Math.max.apply(null, cdArr) : 0;
      if (!last) html += '<div style="color:var(--muted)">还没有代充记录，随时可进</div>';
      else {
        const next = last + cdDays * 864e5;
        html += next <= now
          ? '<div style="color:var(--ok)">✅ 冷却已过，现在就能进下一笔</div>'
          : '<div style="color:var(--warn)">⏳ 最早 ' + gmFmtDT(next) + ' 可进下一笔（上次到账 ' + gmFmtDT(last) + '，满 ' + cdDays + ' 天整）</div>';
      }
    }
    const multiGame = g.games.length > 1;
    ruleChans.forEach(x => {
      const c = x.c, r = c.rule;
      const arr = g.entries.filter(e => (e.kind === 'charge' && e.chanId === c.id) || (e.kind === 'deposit' && e.wallet === 'qb')).map(e => new Date(e.arrival || ((e.date || '') + 'T12:00')).getTime()).filter(t => !isNaN(t));
      const week = arr.filter(t => t > now - 7 * 864e5 && t <= now).length;
      html += '<div><b>' + esc((multiGame ? x.gname + '·' : '') + c.name) + '</b> · ' + (Math.round((c.rate || 1) * 1000) / 10) + ' 折' +
        ((r.minFace || r.maxFace) ? ' · 面值 ' + (r.minFace || 1) + '~' + (r.maxFace || '∞') : '') +
        (r.deposit ? ' · 押 ' + r.deposit : '') +
        (r.weekMax ? ' · 近 7 天 <b style="color:' + (week >= r.weekMax ? 'var(--bad)' : 'inherit') + '">' + week + '/' + r.weekMax + '</b>' : '') +
        '</div>';
    });
    $('#gmQbInfo').innerHTML = html;
  }

  // 渠道下拉 / 返利勾选（当前游戏）
  const sel = $('#gmChan');
  const cur = sel.value;
  sel.innerHTML = gm.channels.map(c => '<option value="' + c.id + '">' + esc(c.name) + (c.rate != null && c.rate < 1 ? '（' + Math.round(c.rate * 1000) / 10 + ' 折）' : '') + '</option>').join('');
  if (cur && gm.channels.some(c => c.id === cur)) sel.value = cur;

  const keepBon = $all('#gmBonusBox input:checked').map(i => i.value); // 重绘后保留勾选
  $('#gmBonusBox').innerHTML = gm.bonuses.length
    ? gm.bonuses.map(b => '<label class="train-row"><input type="checkbox" class="gm-bonus" value="' + b.id + '"' + (keepBon.indexOf(b.id) >= 0 ? ' checked' : '') + '/> ' + esc(b.name) +
      '（' + (b.kind === 'cash' ? '返现 ' : '返券 ') + (b.unit === 'pct' ? b.value + '%' : b.value + ' 元') + '）</label>').join('')
    : '<div class="chart-note">还没有返利选项，到下方「返利选项管理」添加</div>';

  // 流水（当前范围，新在上）
  const box = $('#gmList');
  if (!scopeEntries.length) box.innerHTML = '<div class="empty">还没有记录</div>';
  else {
    const rows = scopeEntries.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    box.innerHTML = rows.map(e => {
      const who = (!acct && e.accountName) ? ' · ' + esc(e.accountName) : '';
      if (e.kind === 'charge') {
        const wallet = e.fund === 'qb' || e.fund === 'apple';
        const title = (e.klabel ? esc(e.klabel) : wallet ? (e.fund === 'qb' ? '用 Q币' : '用 App Store') : esc(e.chanName || '')) + ' · 面值 ' + fmtMoney(e.face);
        const sub = esc(e.date || '') + who + (e.bonusNames && e.bonusNames.length ? ' · ' + esc(e.bonusNames.join('、')) : '') +
          (wallet && e.cost ? ' · ' + gmCostLayersText(e.cost) : '');
        return '<div class="gm-row"><div class="gm-main"><div>' + title + '</div>' +
          '<div class="gm-sub">' + sub + '</div></div>' +
          '<div class="gm-amt">' + (wallet ? '现金成本 ' + fmtMoney((e.cost && e.cost.total) || 0) : '实付 ' + fmtMoney(e.paid)) +
          '<div class="gm-sub" style="text-align:right">到手 ' + fmtMoney(e.got) + '</div></div>' +
          '<button class="del" data-gm="' + e.id + '">×</button></div>';
      }
      if (e.kind === 'trade') {
        return '<div class="gm-row"><div class="gm-main"><div>' + (e.tradeType === 'buy' ? '买号' : '卖号') + (e.note ? ' · ' + esc(e.note) : '') + '</div>' +
          '<div class="gm-sub">' + esc(e.date || '') + who + '</div></div>' +
          '<div class="gm-amt' + (e.tradeType === 'sell' ? ' in' : '') + '">' + (e.tradeType === 'buy' ? '成本 ' : '回血 ') + fmtMoney(e.amount) + '</div>' +
          '<button class="del" data-gm="' + e.id + '">×</button></div>';
      }
      if (e.kind === 'use') {
        return '<div class="gm-row"><div class="gm-main"><div>用掉点券' + (e.note ? ' · ' + esc(e.note) : '') + '</div>' +
          '<div class="gm-sub">' + esc(e.date || '') + who + '</div></div>' +
          '<div class="gm-amt">−' + fmtMoney(e.amount) + '</div>' +
          '<button class="del" data-gm="' + e.id + '">×</button></div>';
      }
      return '<div class="gm-row"><div class="gm-main"><div>' + (e.gainType === 'cash' ? '回血·卖成现金' : '回血·卖成绑定点券') + (e.note ? ' · ' + esc(e.note) : '') + '</div>' +
        '<div class="gm-sub">' + esc(e.date || '') + who + '</div></div>' +
        '<div class="gm-amt in">+' + fmtMoney(e.amount) + '</div>' +
        '<button class="del" data-gm="' + e.id + '">×</button></div>';
    }).join('');
    $all('#gmList button.del').forEach(b => b.onclick = () => {
      const gg = loadGame();
      const gone = gg.entries.find(x => x.id === b.dataset.gm);
      gg.entries = gg.entries.filter(x => x.id !== b.dataset.gm);
      if (gone && gone.kind === 'charge' && (gone.fund === 'qb' || gone.fund === 'apple')) gmResnapWallet(gg, gone.fund);
      saveGame(gg); renderGame(); toast('已删除');
    });
  }

  // 渠道管理（当前游戏；折扣可改，带规则的渠道不可删）
  $('#gmChanList').innerHTML = gm.channels.map(c =>
    '<div class="opt-row"><span style="flex:1">' + esc(c.name) +
    (c.rule ? '<div class="gm-sub">' + gmRuleText(c.rule) + '</div>' : '') + '</span>' +
    '<input type="number" class="gm-rate" data-id="' + c.id + '" step="0.01" min="0.01" max="1" value="' + (c.rate == null ? 1 : c.rate) + '" style="width:74px;padding:6px;font-size:12px"/>' +
    (c.rule ? '' : '<button class="del" data-ch="' + c.id + '">×</button>') + '</div>').join('');
  $all('#gmChanList input.gm-rate').forEach(i => i.onchange = () => {
    const gg = loadGame(); const gm2 = gmCurGame(gg);
    const ch = gm2.channels.find(x => x.id === i.dataset.id);
    if (ch) {
      ch.rate = Math.min(1, Math.max(0.01, parseFloat(i.value) || 1));
      saveGame(gg); renderGame(); toast('折扣已更新');
    }
  });
  $all('#gmChanList button.del').forEach(b => b.onclick = () => {
    const gg = loadGame(); const gm2 = gmCurGame(gg);
    gm2.channels = gm2.channels.filter(x => x.id !== b.dataset.ch);
    saveGame(gg); renderGame(); toast('渠道已删除');
  });

  // 返利选项管理（当前游戏；名称和数值都可直接改）
  $('#gmBonusList').innerHTML = gm.bonuses.length ? gm.bonuses.map(b =>
    '<div class="opt-row"><input type="text" class="gm-bn-name" data-id="' + b.id + '" value="' + esc(b.name) + '" style="flex:1;min-width:0;padding:6px;font-size:12px"/>' +
    '<input type="number" class="gm-bn-val" data-id="' + b.id + '" step="0.01" value="' + b.value + '" style="width:66px;padding:6px;font-size:12px"/>' +
    '<span class="gm-sub" style="white-space:nowrap">' + (b.kind === 'cash' ? '返现' : '返券') + '·' + (b.unit === 'pct' ? '%' : '元') + '</span>' +
    '<button class="del" data-bn="' + b.id + '">×</button></div>').join('') : '<div class="chart-note">还没有选项</div>';
  $all('#gmBonusList input.gm-bn-name').forEach(i => i.onchange = () => {
    const gg = loadGame(); const gm2 = gmCurGame(gg);
    const b = gm2.bonuses.find(x => x.id === i.dataset.id);
    if (b) { b.name = i.value.trim().slice(0, 30) || b.name; saveGame(gg); renderGame(); toast('已更新'); }
  });
  $all('#gmBonusList input.gm-bn-val').forEach(i => i.onchange = () => {
    const gg = loadGame(); const gm2 = gmCurGame(gg);
    const b = gm2.bonuses.find(x => x.id === i.dataset.id);
    const v = parseFloat(i.value);
    if (b && v > 0) { b.value = v; saveGame(gg); renderGame(); toast('数值已更新'); }
    else { toast('数值要大于 0'); renderGame(); }
  });
  $all('#gmBonusList button.del').forEach(b => b.onclick = () => {
    const gg = loadGame(); const gm2 = gmCurGame(gg);
    gm2.bonuses = gm2.bonuses.filter(x => x.id !== b.dataset.bn);
    saveGame(gg); renderGame(); toast('选项已删除');
  });

  // 消费曲线（跟账号筛选走；预存跨游戏只进全局曲线）
  gmRenderCurves('gmCurveD', scopeEntries);

  gmPreview();
}

/** 资金来源（充值表单）：cash | qb | apple */
function gmFundSel() {
  const b = document.querySelector('#gmFundSeg button.on');
  return (b && b.dataset.v) || 'cash';
}

/** 按日期 FIFO 重放某钱包的批次消耗（预存改删不触发——成本只跟流水面值/日期有关）。
    回每笔钱包充值的现金成本快照（毛成本 − 该笔返现 e.cashback）；me 为待记新流水（预演用，
    createdAt:Infinity 排同日最后）。新增/删除充值流水后用 gmResnapWallet 重排全部快照，
    回填旧日期也和批次明细对得上。 */
function gmReplayWallet(entries, fund, me) {
  const byTime = (a, b) => ((a.date || '') < (b.date || '') ? -1 : (a.date || '') > (b.date || '') ? 1 : (a.createdAt || 0) - (b.createdAt || 0));
  const deps = entries.filter(e => e.kind === 'deposit' && e.wallet === fund).slice().sort(byTime);
  const layers = deps.map(e => ({ rate: e.face > 0 ? e.paid / e.face : 1, face: e.face }));
  const depPaid = deps.reduce((n, e) => n + (e.paid || 0), 0);
  const depFace = deps.reduce((n, e) => n + (e.face || 0), 0);
  const avgRate = depFace > 0 ? depPaid / depFace : 1;
  const chs = entries.filter(e => e.kind === 'charge' && e.fund === fund);
  const list = (me ? chs.concat([me]) : chs).slice().sort(byTime);
  return list.map(c => {
    const r = gmFifoConsume(layers, c.face || 0);
    const used = r.used.slice();
    let gross = 0;
    used.forEach(u => { gross += u.rate * u.face; });
    if (r.overflow > 0) {
      // 溢出=预存不够：Apple 扣完余额后系统按原价 1:1 刷卡（直充原价）；Q币 按预存均价
      const ovRate = fund === 'apple' ? 1 : avgRate;
      gross += r.overflow * ovRate;
      used.push({ rate: ovRate, face: r.overflow, overflow: true });
    }
    return { entry: c, cost: { layers: used, total: Math.max(0, Math.round((gross - (c.cashback || 0)) * 100) / 100) } };
  });
}

/** 某钱包全部充值快照按日期 FIFO 重算（新增/删除充值流水后调用；预存改删不调用） */
function gmResnapWallet(g, fund) {
  gmReplayWallet(g.entries, fund).forEach(x => { x.entry.cost = x.cost; });
}

/** cost.layers 的展示文案：86 折×100 + 83.5 折×50 */
function gmCostLayersText(cost) {
  return (cost && cost.layers ? cost.layers : [])
    .map(L => gmRateText(L.rate) + '×' + fmtMoney(L.face) + (L.overflow ? (L.rate >= 1 ? '（预存不足，直充原价）' : '（预存不足，按均价）') : '')).join(' + ');
}

function gmPreview() {
  const g = loadGame();
  const gm = gmCurGame(g);
  const face = parseFloat($('#gmFace').value) || 0;
  const fund = gmFundSel();
  const ids = $all('#gmBonusBox input:checked').map(i => i.value);
  const bonuses = gm.bonuses.filter(b => ids.indexOf(b.id) >= 0);
  if (!face) { $('#gmPreview').textContent = '实付 — · 到手 —'; return; }
  if (fund === 'cash') {
    const chan = gm.channels.find(c => c.id === $('#gmChan').value);
    const r = gmCalcCharge(face, chan, bonuses);
    $('#gmPreview').textContent = '实付 ' + fmtMoney(r.paid) + ' 元 · 到手 ' + fmtMoney(r.got) + ' 元标价 · 本笔 ' + gmRateText(r.paid / r.got);
    return;
  }
  const w = gmWalletState(g.entries)[fund];
  let got = face, cashback = 0;
  bonuses.forEach(b => {
    const v = b.unit === 'pct' ? face * b.value / 100 : b.value;
    if (b.kind === 'cash') cashback += v; else got += v;
  });
  const me = { __me: true, kind: 'charge', fund: fund, face: face, cashback: cashback,
    date: (($('#gmArrival').value || '').slice(0, 10) || todayISO()), createdAt: Infinity };
  const rep = gmReplayWallet(g.entries, fund, me);
  const cost = rep.filter(x => x.entry.__me)[0].cost;
  $('#gmPreview').textContent = '现金成本 ' + fmtMoney(cost.total) + ' 元（' + gmCostLayersText(cost) + '）· 到手 ' + fmtMoney(Math.round(got * 100) / 100) + ' 元标价 · 本笔 ' + gmRateText(cost.total / (got || 1));
}

function initGame() {
  // ⓘ 规则图标：点击才展开规则（页面不摆规则长文）
  document.addEventListener('click', (ev) => {
    const t = ev.target.closest ? ev.target.closest('.gm-info') : null;
    if (!t) return;
    const body = t.parentElement && t.parentElement.querySelector('.gm-info-body');
    if (body) {
      const open = body.classList.toggle('open');
      t.classList.toggle('on', open);
      clearTimeout(body._t);
      if (open) body._t = setTimeout(() => { body.classList.remove('open'); t.classList.remove('on'); }, 5000); // 规则弹层几秒自动收起，不挡视线
    }
  });
  $('#gmArrival').value = gmNowInput();
  $('#gmFace').oninput = gmPreview;
  $('#gmChan').onchange = gmPreview;
  $('#gmBonusBox').addEventListener('change', gmPreview);

  // 资金来源：钱包类隐藏渠道（折扣在预存层已算）
  $all('#gmFundSeg button').forEach(b => b.onclick = () => {
    $all('#gmFundSeg button').forEach(x => x.classList.remove('on'));
    b.classList.add('on');
    $('#gmChanField').hidden = gmFundSel() !== 'cash';
    gmPreview();
  });

  // 新游戏：复制当前游戏的渠道+返利做模板
  $('#gmGameAdd').onclick = () => {
    const g = loadGame();
    const name = ($('#gmNewGameName').value || '').trim();
    if (!name) { toast('填游戏名'); return; }
    const cfg = gmCopyCfg(gmCurGame(g));
    const game = { id: uid('gg'), name: name.slice(0, 12), sel: 'all', accounts: [{ id: uid('ga'), name: '主账号' }], channels: cfg.channels, bonuses: cfg.bonuses };
    g.games.push(game);
    g.selectedGame = game.id;
    saveGame(g);
    $('#gmNewGameName').value = '';
    gmView = 'detail'; // 加完直接进新游戏详情
    renderGame();
    toast('已添加「' + game.name + '」，模板已复制，改改数值就能用');
  };

  // 两层视图：返回 / 角落账号切换 / 表单开合
  $('#gmBack').onclick = () => { gmView = 'games'; renderGame(); };
  $('#gmAcctSel').onchange = () => {
    const g = loadGame(); const gm = gmCurGame(g);
    gm.sel = $('#gmAcctSel').value; saveGame(g); renderGame();
  };
  $('#gmAcctNew').onclick = () => {
    const g = loadGame(); const gm = gmCurGame(g);
    const name = prompt('新账号名', '');
    if (name && name.trim()) {
      const a = { id: uid('ga'), name: name.trim().slice(0, 12) };
      gm.accounts.push(a); gm.sel = a.id;
      saveGame(g); renderGame(); toast('已添加账号「' + a.name + '」');
    }
  };
  $('#gmChargeToggle').onclick = () => {
    const f = $('#gmChargeForm');
    f.hidden = !f.hidden;
    $('#gmUseForm').hidden = true;
    $('#gmChargeToggle').classList.toggle('ghost', !f.hidden ? false : true);
    $('#gmUseToggle').classList.add('ghost');
    if (!f.hidden) { $('#gmArrival').value = gmNowInput(); gmPreview(); }
  };
  $('#gmUseToggle').onclick = () => {
    const f = $('#gmUseForm');
    f.hidden = !f.hidden;
    $('#gmChargeForm').hidden = true;
    $('#gmUseToggle').classList.toggle('ghost', !f.hidden ? false : true);
    $('#gmChargeToggle').classList.add('ghost');
  };

  // 新账号
  $('#gmAcctAdd').onclick = () => {
    const g = loadGame(); const gm = gmCurGame(g);
    const name = ($('#gmNewAcctName').value || '').trim();
    if (!name) { toast('填账号名'); return; }
    const a = { id: uid('ga'), name: name.slice(0, 12) };
    gm.accounts.push(a); gm.sel = a.id;
    saveGame(g);
    $('#gmNewAcctName').value = '';
    renderGame();
    toast('已添加账号「' + a.name + '」');
  };

  // 记一笔充值（资金来源分流：现金类走渠道折扣；钱包类扣批次存成本快照）
  $('#gmAdd').onclick = () => {
    const g = loadGame(); const gm = gmCurGame(g);
    const acct = gmRecordAcct(gm);
    if (!acct) { toast('先添加账号'); return; }
    const face = parseFloat($('#gmFace').value) || 0;
    if (face <= 0) { toast('先填面值'); return; }
    const fund = gmFundSel();
    const ids = $all('#gmBonusBox input:checked').map(i => i.value);
    const bonuses = gm.bonuses.filter(b => ids.indexOf(b.id) >= 0);
    const arrival = $('#gmArrival').value || '';
    const base = {
      id: uid('ge'), kind: 'charge', gameId: gm.id, accountId: acct.id, accountName: acct.name,
      date: (arrival.slice(0, 10) || todayISO()), arrival: arrival,
      face: Math.round(face * 100) / 100, fund: fund, bonusIds: ids, bonusNames: bonuses.map(b => b.name), createdAt: Date.now()
    };
    if (fund === 'cash') {
      const chan = gm.channels.find(c => c.id === $('#gmChan').value);
      if (!chan) { toast('先选渠道'); return; }
      if (chan.rule && chan.rule.minFace && face < chan.rule.minFace) { toast(chan.name + ' 面值 ' + chan.rule.minFace + ' 元起'); return; }
      if (chan.rule && chan.rule.maxFace && face > chan.rule.maxFace) { toast(chan.name + ' 单笔最多 ' + chan.rule.maxFace + ' 元标价，换高档位'); return; }
      const r = gmCalcCharge(face, chan, bonuses);
      base.chanId = chan.id; base.chanName = chan.name;
      base.paid = r.paid; base.got = r.got;
      g.entries.push(base);
      saveGame(g);
      $('#gmFace').value = '';
      $all('#gmBonusBox input:checked').forEach(i => i.checked = false);
      renderGame();
      toast('已记：实付 ' + fmtMoney(r.paid) + '，到手 ' + fmtMoney(r.got));
      return;
    }
    // 钱包类：现金 0，按日期 FIFO 扣批次存成本快照（返现折进成本 e.cashback，返券加到手）
    const w = gmWalletState(g.entries)[fund];
    let got = face, cashback = 0;
    bonuses.forEach(b => {
      const v = b.unit === 'pct' ? face * b.value / 100 : b.value;
      if (b.kind === 'cash') cashback += v; else got += v;
    });
    got = Math.round(got * 100) / 100;
    base.chanId = null; base.chanName = fund === 'qb' ? 'Q币余额' : 'App Store 余额';
    base.paid = 0; base.got = got; base.cashback = Math.round(cashback * 100) / 100;
    g.entries.push(base);
    gmResnapWallet(g, fund); // 新增充值 → 该钱包快照按日期 FIFO 重排（回填旧日期也和批次明细一致）
    saveGame(g);
    $('#gmFace').value = '';
    $all('#gmBonusBox input:checked').forEach(i => i.checked = false);
    renderGame();
    toast('已记：现金成本 ' + fmtMoney(base.cost.total) + '，到手 ' + fmtMoney(got) + (w.bal < face ? ' · 预存没记全，补一笔预存' : ''));
  };

  // 回血
  $('#gmGainAdd').onclick = () => {
    const g = loadGame(); const gm = gmCurGame(g);
    const acct = gmRecordAcct(gm);
    if (!acct) { toast('先添加账号'); return; }
    const amt = parseFloat($('#gmGainAmt').value) || 0;
    if (amt <= 0) { toast('先填金额'); return; }
    g.entries.push({
      id: uid('ge'), kind: 'gain', gameId: gm.id, accountId: acct.id, accountName: acct.name,
      gainType: $('#gmGainType').value,
      amount: Math.round(amt * 100) / 100, note: ($('#gmGainNote').value || '').trim(),
      date: todayISO(), createdAt: Date.now()
    });
    saveGame(g);
    $('#gmGainAmt').value = ''; $('#gmGainNote').value = '';
    renderGame();
    toast('回血已记');
  };

  // 账号买卖（净投入 = 充值 + 买号 − 卖号）
  $('#gmTradeAdd').onclick = () => {
    const g = loadGame(); const gm = gmCurGame(g);
    const acct = gmRecordAcct(gm);
    if (!acct) { toast('先添加账号'); return; }
    const amt = parseFloat($('#gmTradeAmt').value) || 0;
    if (amt <= 0) { toast('先填金额'); return; }
    g.entries.push({
      id: uid('ge'), kind: 'trade', gameId: gm.id, accountId: acct.id, accountName: acct.name,
      tradeType: $('#gmTradeType').value,
      amount: Math.round(amt * 100) / 100, note: ($('#gmTradeNote').value || '').trim(),
      date: todayISO(), createdAt: Date.now()
    });
    saveGame(g);
    $('#gmTradeAmt').value = ''; $('#gmTradeNote').value = '';
    renderGame();
    toast('账号交易已记');
  };

  // 用掉点券（只减剩余，不进净投入/折扣）
  $('#gmUseAdd').onclick = () => {
    const g = loadGame(); const gm = gmCurGame(g);
    const acct = gmRecordAcct(gm);
    if (!acct) { toast('先添加账号'); return; }
    const amt = parseFloat($('#gmUseAmt').value) || 0;
    if (amt <= 0) { toast('填面值'); return; }
    g.entries.push({
      id: uid('ge'), kind: 'use', gameId: gm.id, accountId: acct.id, accountName: acct.name,
      amount: Math.round(amt * 100) / 100, note: ($('#gmUseNote').value || '').trim(),
      date: todayISO(), createdAt: Date.now()
    });
    saveGame(g);
    $('#gmUseAmt').value = ''; $('#gmUseNote').value = '';
    renderGame();
    toast('已记用掉点券');
  };

  // 预存（买 Q币 / App Store 充值）：钱包层记录，折扣在这层算
  $('#gmDepToggle').onclick = () => {
    const f = $('#gmDepForm');
    f.hidden = !f.hidden;
    $('#gmDepToggle').classList.toggle('ghost', f.hidden);
    if (!f.hidden) $('#gmDepDate').value = todayISO();
  };
  $('#gmPasteToggle').onclick = () => {
    const f = $('#gmPasteBox');
    f.hidden = !f.hidden;
    $('#gmPasteToggle').classList.toggle('ghost', f.hidden);
    if (!f.hidden) $('#gmBillPaste').focus();
  };
  $('#gmDepAdd').onclick = () => {
    const g = loadGame();
    const wallet = $('#gmDepWallet').value === 'apple' ? 'apple' : 'qb';
    const face = parseFloat($('#gmDepFace').value) || 0;
    const paid = parseFloat($('#gmDepPaid').value) || 0;
    if (face <= 0 || paid <= 0) { toast('填到手面值和实付'); return; }
    g.entries.push({
      id: uid('dep'), kind: 'deposit', wallet: wallet,
      face: Math.round(face * 100) / 100, paid: Math.round(paid * 100) / 100,
      rate: Math.round((paid / face) * 10000) / 10000,
      note: ($('#gmDepNote').value || '').trim(),
      date: $('#gmDepDate').value || todayISO(), createdAt: Date.now()
    });
    saveGame(g);
    $('#gmDepFace').value = ''; $('#gmDepPaid').value = ''; $('#gmDepNote').value = '';
    renderGame();
    toast('预存已记：' + gmRateText(paid / face));
  };
  $('#gmDepScan').onclick = () => {
    const r = gmScanDeposits();
    renderGame();
    toast(r.added + r.updated === 0 ? '没有识别到新的预存行（或已识别过）'
      : '账单识别预存：新增 ' + r.added + ' · 更新 ' + r.updated + '（面值待核对的记得看一眼）');
  };

  // 充值账单导入（JSON / 纯文本 / 微信 xlsx / 支付宝 csv 真实导出，网页自动区分）
  $('#gmBillBtn').onclick = () => $('#gmBillInput').click();
  // 账单进来的所有路都走同一套自动划分：JSON（Claude 抄的行）/ 文本 / 真实导出（二维行）
  const gmBillLoad = (text) => {
    const g = loadGame();
    const gname = gmCurGame(g).name;
    let doc = null;
    const t = String(text || '').trim();
    if (!t) { toast('没内容'); return; }
    if (t[0] === '{' || t[0] === '[') {
      try {
        const j = JSON.parse(t);
        if (Array.isArray(j)) doc = { app: 'expense-game-bill', version: 1, game: gname, rows: j };
        else if (j && j.app === 'expense-game-bill' && Array.isArray(j.rows)) doc = j;
      } catch (err) { /* 落到文本解析 */ }
    }
    if (!doc) {
      // 有语义表头（交易时间/商品…）→ 真实导出；否则自由文本认行
      // 带引号的 CSV 用 RFC4180 解析（字段里有逗号不切坏）；纯文本/TSV 按分隔符认列
      doc = /交易时间|交易对方|商品说明|收\/支|交易单号/.test(t.slice(0, 4000))
        // 无引号文本：有 ASCII 逗号/制表符的按 CSV/TSV 切（中文逗号是商品名内容，不能切——「自动充值，官方直充」会错位）；纯中文逗号文本才按 ，切
        ? gmBillRowsFromExport(/"/.test(t) ? parseCSV(t) : t.split(/\r?\n/).map(ln => /[\t,]/.test(ln) ? ln.split(/\t|,/) : ln.split(/，/)), gname)
        : gmParseBillText(t, gname);
    }
    if (doc.error) { toast(doc.error); return; }
    saveLS(LS_BILL, doc);
    gmBillPreviewRender();
    $('#gmBillPreview').scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  $('#gmBillInput').onchange = async (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    const g = loadGame();
    const gname = gmCurGame(g).name;
    try {
      if (/\.xlsx$/i.test(f.name) || /\.zip$/i.test(f.name)) {
        // 真实 xlsx：parse.js 的解包 + sheet 解析（全本机）
        const buf = await f.arrayBuffer();
        let rows2d = null;
        if (isZip(buf)) rows2d = parseXLSXRows(await unzipEntries(buf));
        if (!rows2d) { toast('xlsx 解析失败（或不是真 xlsx）'); e.target.value = ''; return; }
        const doc = gmBillRowsFromExport(rows2d, gname);
        if (doc.error) { toast(doc.error); e.target.value = ''; return; }
        saveLS(LS_BILL, doc);
        gmBillPreviewRender();
        $('#gmBillPreview').scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else {
        // 文本账单：编码兜底（支付宝 csv 是 GB18030，直接 readAsText 会乱码）
        const buf = await f.arrayBuffer();
        gmBillLoad(decodeBytes(buf).text);
        e.target.value = '';
        return;
      }
    } catch (err) { toast('文件解析失败：' + String(err.message || err)); }
    e.target.value = '';
  };
  $('#gmBillPasteBtn').onclick = () => {
    const v = $('#gmBillPaste').value;
    if (!v.trim()) { toast('先粘贴账单文字'); return; }
    gmBillLoad(v);
    $('#gmBillPaste').value = '';
  };
  gmBillPreviewRender(); // 刷新后待提交的预览不丢

  // 添加渠道（作用于当前游戏）
  $('#gmChanAdd').onclick = () => {
    const g = loadGame(); const gm = gmCurGame(g);
    const name = ($('#gmNewChanName').value || '').trim();
    const rate = parseFloat($('#gmNewChanRate').value);
    if (!name) { toast('填渠道名'); return; }
    if (!(rate > 0 && rate <= 1)) { toast('折扣填 0~1（86 折填 0.86）'); return; }
    gm.channels.push({ id: uid('gc'), name: name, rate: rate });
    saveGame(g);
    $('#gmNewChanName').value = ''; $('#gmNewChanRate').value = '';
    renderGame();
    toast('渠道已添加');
  };

  // 添加返利选项（作用于当前游戏；新折扣形式也走这里）
  $('#gmBonusAdd').onclick = () => {
    const g = loadGame(); const gm = gmCurGame(g);
    const name = ($('#gmNewBonusName').value || '').trim();
    const val = parseFloat($('#gmNewBonusVal').value);
    if (!name) { toast('填选项名'); return; }
    if (!(val > 0)) { toast('填数值'); return; }
    gm.bonuses.push({ id: uid('gb'), name: name, kind: $('#gmNewBonusKind').value, unit: $('#gmNewBonusUnit').value, value: val });
    saveGame(g);
    $('#gmNewBonusName').value = ''; $('#gmNewBonusVal').value = '';
    renderGame();
    toast('选项已添加');
  };

  // 配置导入/导出（作用于当前游戏；同 id 覆盖更新，价格表换了就重导一次）
  $('#gmCfgExport').onclick = () => {
    const g = loadGame(); const gm = gmCurGame(g);
    downloadJSON({ app: 'expense-game-cfg', version: 1, exportedAt: new Date().toISOString(), name: gm.name + ' 配置', channels: gm.channels, bonuses: gm.bonuses }, gm.name + '-折扣配置-' + todayISO().replace(/-/g, '') + '.json');
    toast('配置已导出');
  };
  $('#gmCfgImport').onclick = () => $('#gmCfgInput').click();
  $('#gmCfgInput').onchange = (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    const rd = new FileReader();
    rd.onload = () => {
      try {
        const doc = JSON.parse(rd.result);
        const chs = (doc && doc.channels) || [];
        const bns = (doc && doc.bonuses) || [];
        if (!Array.isArray(chs) || !Array.isArray(bns) || (!chs.length && !bns.length)) { toast('配置文件格式不对'); return; }
        const g = loadGame(); const gm = gmCurGame(g);
        let n = 0;
        chs.forEach(x => {
          if (!x || !x.id || !x.name) return;
          const i = gm.channels.findIndex(y => y.id === x.id);
          if (i >= 0) gm.channels[i] = x; else gm.channels.push(x);
          n++;
        });
        bns.forEach(x => {
          if (!x || !x.id || !x.name) return;
          const i = gm.bonuses.findIndex(y => y.id === x.id);
          if (i >= 0) gm.bonuses[i] = x; else gm.bonuses.push(x);
          n++;
        });
        saveGame(g); renderGame();
        toast('配置已导入「' + gm.name + '」：新增/更新 ' + n + ' 项');
      } catch (err) { toast('配置文件不是有效 JSON'); }
      e.target.value = '';
    };
    rd.readAsText(f);
  };

  renderGame();
}

/* ---------- 启动 ---------- */
/** 一次性修复：账单自带打码的收款方（如 ****4）用商品说明补名（fixMaskedPayee 同款规则） */
function repairMaskedPayees() {
  const meta = loadMeta();
  if (meta.maskPayeeFix) return;
  const list = loadTx();
  let n = 0;
  list.forEach(t => {
    const p = fixMaskedPayee(t.payee, t.item || '');
    if (p !== t.payee) { t.payee = p; n++; }
  });
  if (n) saveTx(list);
  meta.maskPayeeFix = 1; saveMeta(meta);
}

/** 分类引擎升级后一次性重跑未确认行（记忆/手动的不动），meta.clsEngine 记版本 */
function upgradeClassify() {
  const meta = loadMeta();
  if ((meta.clsEngine || 0) >= 3) return;
  const rules = loadRules(), mem = loadMem();
  const list = loadTx();
  let n = 0;
  list.forEach(t => {
    if (t.catSource === 'manual' || t.catSource === 'memory') return; // 手动/记忆的不动
    const cls = classifyTx(t, rules.keywords, mem);
    if (cls.category !== t.category || cls.catSource !== t.catSource) {
      t.category = cls.category; t.catSource = cls.catSource;
      t.catConfidence = cls.catConfidence; t.reason = cls.reason;
      t.updatedAt = Date.now();
      n++;
    }
  });
  if (n) saveTx(list);
  meta.clsEngine = 3; saveMeta(meta);
}

(function boot() {
  gcDeletes();
  repairMaskedPayees();
  upgradeClassify();
  mergeSeedRules();
  initTabs();
  initList();
  initForm();
  initImport();
  initStats();
  initSettings();
  initReminders();
  initGame();
  applyTheme(loadLS('exp_theme_v1', 'auto'));
  $all('[data-go]').forEach(el => el.addEventListener('click', () => switchTab(el.dataset.go)));
  renderList();
  startSyncLoop(); // 仅在开启同步时才连网（默认关闭 = 零外网请求）
})();
