/* 续聊 · 本地工作台 —— 主逻辑（零依赖、纯前端） */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const P = window.DeepParse;
  const ZIP = window.DeepZip;
  const STORE = window.DeepStore;

  const SETTINGS_KEY = 'xuliao.settings';
  const DEFAULT_SETTINGS = {
    apiKey: '',
    baseUrl: '/api',
    ctxChars: 60000,
    timeout: 120,
    model: 'deepseek-chat',
    avatarMe: '',
    avatarAi: '',
    avatarSize: 40,
  };

  const state = {
    convs: [],
    byId: new Map(),
    activeId: null,
    query: '',
    settings: { ...DEFAULT_SETTINGS },
    sending: false,
    abort: null,
    diag: [],
    backend: 'memory',
    balance: null,
    attachments: [],
    selectMode: false,
    selected: new Set(),
  };

  const VISION_MODEL = 'deepseek-flash';
  const IMAGE_MAX = 6;                  // 一条消息最多几张
  const IMAGE_BUDGET = 45000;           // 单张 base64 上限
  const IMAGE_TOTAL_BUDGET = 120000;    // 一条消息里所有图片的 base64 总预算

  /* ================= 小工具 ================= */

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** 极简 markdown：先整体转义，再套安全标签 */
  function md(src) {
    const fences = [];
    let text = String(src == null ? '' : src).replace(/```[ \t]*([\w+-]*)\n?([\s\S]*?)```/g, function (m, lang, code) {
      fences.push(code);
      return '\u0000F' + (fences.length - 1) + '\u0000';
    });

    text = escapeHtml(text);
    text = text.replace(/`([^`\n]+)`/g, '<code>$1</code>');
    text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    text = text.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    text = text.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g,
      function (m, pre, url) { return pre + '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + url + '</a>'; });
    text = text.replace(/^###\s+(.+)$/gm, '<h3>$1</h3>');
    text = text.replace(/^&gt;\s?(.+)$/gm, '<blockquote>$1</blockquote>');
    text = text.replace(/(?:^|\n)((?:[-*]\s+.+\n?)+)/g, function (m, block) {
      const items = block.trim().split('\n').map(l => '<li>' + l.replace(/^[-*]\s+/, '') + '</li>').join('');
      return '\n<ul>' + items + '</ul>';
    });
    text = text.replace(/(?:^|\n)((?:\d+\.\s+.+\n?)+)/g, function (m, block) {
      const items = block.trim().split('\n').map(l => '<li>' + l.replace(/^\d+\.\s+/, '') + '</li>').join('');
      return '\n<ol>' + items + '</ol>';
    });

    const blocks = text.split(/\n{2,}/).map(function (chunk) {
      const t = chunk.trim();
      if (!t) return '';
      if (/^<(h3|ul|ol|blockquote|pre)/.test(t)) return t;
      return '<p>' + t.replace(/\n/g, '<br>') + '</p>';
    }).join('');

    return blocks.replace(/\u0000F(\d+)\u0000/g, function (m, i) {
      return '<pre><code>' + escapeHtml(fences[+i].replace(/\n$/, '')) + '</code></pre>';
    });
  }

  function fmtTime(sec) {
    if (!sec) return '';
    const d = new Date(sec * 1000);
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const hm = pad(d.getHours()) + ':' + pad(d.getMinutes());
    if (d.toDateString() === now.toDateString()) return '今天 ' + hm;
    if (d.getFullYear() === now.getFullYear()) return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + hm;
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function uid() {
    const rnd = (window.crypto && crypto.randomUUID) ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10);
    return 'n-' + Date.now().toString(36) + '-' + rnd;
  }

  function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

  let toastTimer = null;
  function toast(msg, isErr) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.toggle('err', !!isErr);
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), isErr ? 5200 : 2600);
  }

  /** 把粘贴进来的 Key 清理干净：引号、Bearer 前缀、空格换行都是 401 的常见来源 */
  function sanitizeKey(raw) {
    let key = String(raw == null ? '' : raw).trim();
    key = key.replace(/^["'`]+|["'`]+$/g, '');
    key = key.replace(/^Bearer\s+/i, '');
    key = key.replace(/\s+/g, '');
    return key;
  }

  function copyText(text, okMsg) {
    const done = () => toast(okMsg || '已复制');
    const fail = () => toast('复制失败，请手动选中文本复制', true);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fail);
      return;
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      done();
    } catch (e) { fail(); }
  }

  function download(filename, text, mime) {
    // 安卓 App 里没有真正的下载行为，走 JS 桥存进系统「下载」目录
    const bridge = window.AndroidBridge;
    if (bridge && typeof bridge.saveFile === 'function') {
      try {
        const b64 = btoa(unescape(encodeURIComponent(text)));
        const ok = bridge.saveFile(filename, mime || 'text/plain', b64);
        toast(ok ? '已保存到「下载」：' + filename : '保存失败', !ok);
        return;
      } catch (e) {
        // 落回浏览器方式
      }
    }

    const blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  function tsName() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
  }

  function safeFileName(s) {
    return String(s || '对话').replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 60);
  }

  /* ================= 设置 ================= */

  function loadSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        state.settings = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
        // 旧版本默认直连官方地址，在浏览器里一定被跨域拦截，迁移到同源代理
        if (state.settings.baseUrl === 'https://api.deepseek.com') state.settings.baseUrl = '/api';
        // 之前粘进来的 Key 可能带着引号/空格/Bearer 前缀，直接导致 401
        const clean = sanitizeKey(state.settings.apiKey);
        if (clean !== state.settings.apiKey) {
          state.settings.apiKey = clean;
          persistSettings();
        }
      }
    } catch (e) { /* 忽略 */ }
  }

  function persistSettings() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings)); } catch (e) {}
  }

  function syncSettingsUi() {
    const hasKey = !!state.settings.apiKey;
    const badge = $('modeBadge');
    badge.textContent = hasKey ? '已接 API' : '离线模拟';
    badge.classList.toggle('live', hasKey);

    const hint = $('sendHint');
    if (!hasKey) {
      hint.textContent = '未配置 API Key，将以模拟方式回复';
    } else if (location.protocol === 'file:') {
      hint.textContent = 'file:// 下浏览器会拦截跨域请求，请用 start.cmd 启动';
    } else if (/^https?:\/\//i.test(state.settings.baseUrl)) {
      hint.textContent = '直连 ' + state.settings.baseUrl + '，浏览器可能跨域拦截';
    } else {
      hint.textContent = '通过本地代理调用 DeepSeek API';
    }
    $('modelSel').value = state.settings.model || 'deepseek-chat';
    applyAvatarSize();
    updateCtxHint();
  }

  /* ================= 账户余额 ================= */

  function setBalance(info) {
    state.balance = info;
    const btn = $('balanceBtn');
    const topup = $('btnTopUp');
    if (!info) {
      btn.hidden = true;
      topup.hidden = true;
      return;
    }
    btn.hidden = false;
    topup.hidden = false;

    if (info.error) {
      btn.textContent = info.error;
      btn.classList.add('warn');
      btn.title = info.hint || ('余额查询失败：' + info.error);
      return;
    }

    const symbol = info.currency === 'USD' ? '$' : '¥';
    const total = Number(info.total_balance || 0);
    btn.textContent = symbol + total.toFixed(2);
    btn.classList.toggle('warn', !info.available || total < 1);
    btn.title = [
      '可用余额 ' + symbol + total.toFixed(2),
      '赠金 ' + symbol + Number(info.granted_balance || 0).toFixed(2),
      '充值余额 ' + symbol + Number(info.topped_up_balance || 0).toFixed(2),
      '点击刷新',
    ].join(' · ');
  }

  async function refreshBalance(silent) {
    if (!state.settings.apiKey || location.protocol === 'file:') {
      setBalance(null);
      return;
    }
    const btn = $('balanceBtn');
    if (!silent) {
      btn.hidden = false;
      btn.classList.remove('warn');
      btn.textContent = '查询中…';
    }
    try {
      const res = await fetch('/api/user/balance', {
        headers: { Authorization: 'Bearer ' + state.settings.apiKey },
      });
      if (res.status === 404) {
        setBalance({ error: '服务需重启', hint: '余额接口返回 404：本地服务还是旧版本。关掉黑窗，重新双击 start.cmd，再刷新页面。' });
        return;
      }
      if (res.status === 401) { setBalance({ error: 'Key 无效' }); return; }
      if (!res.ok) { setBalance({ error: 'HTTP ' + res.status }); return; }
      const data = await res.json();
      const infos = Array.isArray(data.balance_infos) ? data.balance_infos : [];
      const info = infos.find(function (x) { return x && x.currency === 'CNY'; }) || infos[0];
      if (!info) { setBalance({ error: '无余额信息' }); return; }
      setBalance({
        available: !!data.is_available,
        currency: info.currency,
        total_balance: info.total_balance,
        granted_balance: info.granted_balance,
        topped_up_balance: info.topped_up_balance,
      });
    } catch (err) {
      setBalance({ error: '查询失败' });
    }
  }

  /** 旧版本地服务会把 /api/ 当静态文件，直接 404 —— 提醒重启（只在本地访问时检查） */
  async function checkServerVersion() {
    if (location.protocol === 'file:') return;
    const host = location.hostname;
    if (host !== '127.0.0.1' && host !== 'localhost') return; // 部署在公网时没有本地服务可查
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (res.status === 404) {
        toast('本地服务是旧版本：关掉黑窗，重新双击 start.cmd 再刷新页面', true);
        return;
      }
      const data = await res.json();
      if (!data || typeof data.ok === 'undefined') {
        toast('本地服务返回异常，建议重启 start.cmd', true);
      }
    } catch (err) {
      // 静态服务也能打开页面，只是 API 用不了，这里不打扰
    }
  }

  function updateCtxHint() {    const conv = activeConv();
    if (!conv) { $('ctxHint').textContent = ''; return; }
    const msgs = buildMessages(conv);
    const chars = msgs.reduce(function (sum, m) { return sum + contentChars(m); }, 0);
    $('ctxHint').textContent = '将带上 ' + msgs.length + ' 条上下文 · 约 ' + chars.toLocaleString() + ' 字';
  }

  /* ================= 对话模型操作 ================= */

  function activeConv() {
    return state.activeId ? state.byId.get(state.activeId) || null : null;
  }

  function byIdOf(conv) {
    if (!conv.__map || conv.__map.size !== conv.nodes.length) {
      conv.__map = new Map(conv.nodes.map(n => [n.id, n]));
    }
    return conv.__map;
  }

  function reindex(conv) {
    conv.nodes.sort((a, b) => (a.time || 0) - (b.time || 0) || (a.order || 0) - (b.order || 0));
    const ids = new Set(conv.nodes.map(n => n.id));
    for (const n of conv.nodes) {
      if (n.parent && !ids.has(n.parent)) n.parent = null;
      n.children = [];
    }
    const map = new Map(conv.nodes.map(n => [n.id, n]));
    conv.nodes.forEach((n, i) => {
      n.order = i;
      if (n.parent && map.has(n.parent)) map.get(n.parent).children.push(n.id);
    });
    conv.__map = map;
    if (!conv.activeNode || !ids.has(conv.activeNode)) {
      conv.activeNode = conv.nodes.length ? conv.nodes[conv.nodes.length - 1].id : null;
    }
    return conv;
  }

  /** 当前可见路径：从 activeNode 一路回到根 */
  function pathOf(conv) {
    const map = byIdOf(conv);
    let node = map.get(conv.activeNode);
    if (!node) {
      const leaves = conv.nodes.filter(n => !n.children || !n.children.length);
      node = leaves[leaves.length - 1] || conv.nodes[conv.nodes.length - 1];
    }
    const out = [];
    let guard = 0;
    while (node && guard++ < 3000) {
      out.push(node);
      node = node.parent ? map.get(node.parent) : null;
    }
    return out.reverse();
  }

  function siblingsOf(conv, node) {
    const parentKey = node.parent || '__root__';
    const list = conv.nodes.filter(n => (n.parent || '__root__') === parentKey);
    return list.sort((a, b) => (a.time || 0) - (b.time || 0) || (a.order || 0) - (b.order || 0));
  }

  function deepestDescendant(conv, id) {
    const map = byIdOf(conv);
    let node = map.get(id);
    let guard = 0;
    while (node && node.children && node.children.length && guard++ < 3000) {
      const next = map.get(node.children[node.children.length - 1]);
      if (!next) break;
      node = next;
    }
    return node ? node.id : id;
  }

  function appendNode(conv, partial) {
    const parent = conv.activeNode && conv.nodes.some(n => n.id === conv.activeNode) ? conv.activeNode : null;
    const node = {
      id: uid(),
      parent: parent,
      children: [],
      role: 'user',
      text: '',
      time: Math.floor(Date.now() / 1000),
      order: conv.nodes.length,
      ...partial,
    };
    conv.nodes.push(node);
    const p = parent ? byIdOf(conv).get(parent) : null;
    if (p) p.children.push(node.id);
    conv.activeNode = node.id;
    conv.updateTime = node.time;
    conv.__map = null;
    return node;
  }

  async function save(conv) {
    reindex(conv);
    conv.__map = null;
    await STORE.put(conv);
    updateStats();
  }

  /** content 既可能是字符串，也可能是 [{type:'text'},{type:'image_url'}] 块数组 */
  function contentChars(m) {
    if (typeof m.content === 'string') return m.content.length;
    if (Array.isArray(m.content)) {
      return m.content.reduce(function (sum, block) {
        return sum + ((block && block.text && block.text.length) || 0);
      }, 0);
    }
    return 0;
  }

  function hasContent(m) {
    if (typeof m.content === 'string') return m.content.trim().length > 0;
    return Array.isArray(m.content) && m.content.length > 0;
  }

  /** 真正要发出去的 messages（去掉空消息） */
  function prepareMessages(conv) {
    return buildMessages(conv).filter(hasContent);
  }

  /** 只接受内联图片 data URL：导入的备份文件是外部输入，不能让它注入 HTML/JS */
  function safeImageUrl(url) {
    if (typeof url !== 'string') return '';
    if (url.length > 4 * 1024 * 1024) return '';
    return /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(url) ? url : '';
  }

  /** 节点上的图片：新数据是 images 数组，老数据是单个 image */
  function imagesOf(node) {
    if (!node) return [];
    const list = Array.isArray(node.images) && node.images.length
      ? node.images
      : (node.image ? [node.image] : []);
    return list.map(safeImageUrl).filter(Boolean);
  }

  /** 组装发给 API 的 messages（按字符预算截断，图片按最近几张带） */
  function buildMessages(conv) {
    const budget = Math.max(1000, Number(state.settings.ctxChars) || 60000);
    const path = pathOf(conv).filter(n => !n.pending && ((n.text && n.text.trim()) || imagesOf(n).length));
    const picked = [];
    let total = 0;
    for (let i = path.length - 1; i >= 0; i--) {
      const len = (path[i].text || '').length;
      if (picked.length && total + len > budget) break;
      picked.unshift(path[i]);
      total += len;
    }

    let imagesLeft = 8; // 图片按 token 计费，整个上下文只带最近的若干张
    const out = [];
    for (let i = picked.length - 1; i >= 0; i--) {
      const n = picked[i];
      const role = n.role === 'system' ? 'system' : (n.role === 'assistant' ? 'assistant' : 'user');
      const imgs = imagesOf(n);

      if (!imgs.length) {
        out.unshift({ role: role, content: n.text || '' });
        continue;
      }

      const textPart = (n.text && n.text.trim()) ? n.text : '（图片）';
      const keep = Math.min(imgs.length, Math.max(0, imagesLeft));
      if (keep > 0) {
        imagesLeft -= keep;
        const blocks = [{ type: 'text', text: textPart }];
        for (let k = 0; k < keep; k++) {
          blocks.push({ type: 'image_url', image_url: { url: imgs[k] } });
        }
        if (keep < imgs.length) {
          blocks.push({ type: 'text', text: '（另有 ' + (imgs.length - keep) + ' 张图片未发送）' });
        }
        out.unshift({ role: role, content: blocks });
      } else {
        out.unshift({ role: role, content: textPart + '\n（这 ' + imgs.length + ' 张图片已省略）' });
      }
    }
    return out;
  }

  function toMarkdown(conv) {
    const lines = ['# ' + conv.title, ''];
    if (conv.createTime) lines.push('> 原始对话创建于 ' + new Date(conv.createTime * 1000).toLocaleString('zh-CN'), '');
    for (const n of pathOf(conv)) {
      lines.push('## ' + (n.role === 'assistant' ? 'DeepSeek' : (n.role === 'system' ? '系统' : '我')) + (n.sim ? '（模拟）' : ''));
      lines.push('', n.text, '');
    }
    return lines.join('\n');
  }

  /* ================= 渲染：列表 ================= */

  function matches(conv, q) {
    if (!q) return true;
    if (conv.title.toLowerCase().includes(q)) return true;
    return conv.nodes.some(n => n.text && n.text.toLowerCase().includes(q));
  }

  function renderList() {
    const list = visibleConversations();
    const box = $('convList');
    if (!list.length) {
      box.innerHTML = '<p style="color:var(--muted);font-size:13px;padding:18px 12px;text-align:center">' +
        (state.convs.length ? '没有匹配的对话' : '还没有对话，点右上角「导入导出包」') + '</p>';
      return;
    }

    box.innerHTML = list.map(function (conv) {
      const path = pathOf(conv);
      const last = path[path.length - 1];
      const snippet = last ? (last.text ? last.text.replace(/\s+/g, ' ').slice(0, 60) : (imagesOf(last).length ? '[图片]' : '')) : '还没有消息';
      const branches = conv.nodes.length - path.length;
      const isSel = state.selected.has(conv.id);
      const cls = 'conv-item' + (state.selectMode ? ' selectable' : '') + (isSel ? ' selected' : '');
      const tail = state.selectMode
        ? '<span class="conv-check"></span>'
        : '<button class="conv-del" type="button" data-del="' + escapeHtml(conv.id) + '" title="删除这个对话" aria-label="删除">×</button>';
      return '<div class="' + cls + '" role="option" tabindex="0" data-id="' + escapeHtml(conv.id) + '" aria-selected="' +
        (conv.id === state.activeId || isSel) + '">' +
        '<span class="t">' + escapeHtml(conv.title) + '</span>' +
        '<span class="m"><span>' + path.length + ' 条' + (branches > 0 ? ' · 含分支' : '') + '</span><span>' +
        escapeHtml(fmtTime(conv.updateTime || conv.createTime)) + '</span></span>' +
        '<span class="snippet">' + escapeHtml(snippet) + '</span>' +
        tail +
        '</div>';
    }).join('');
  }

  function visibleConversations() {
    const q = state.query.trim().toLowerCase();
    return state.convs
      .filter(c => matches(c, q))
      .sort((a, b) => (b.updateTime || b.createTime || 0) - (a.updateTime || a.createTime || 0));
  }

  function updateBatchUi() {
    const bar = $('batchBar');
    if (!bar) return;
    if (!state.selectMode) state.selected.clear();
    bar.hidden = !state.selectMode;
    $('btnBatch').classList.toggle('on', state.selectMode);

    const count = state.selected.size;
    $('batchCount').textContent = '已选 ' + count;
    $('btnBatchDelete').disabled = count === 0;

    const visible = visibleConversations();
    const all = visible.length > 0 && visible.every(c => state.selected.has(c.id));
    const some = visible.some(c => state.selected.has(c.id));
    const cb = $('batchAll');
    cb.checked = all;
    if ('indeterminate' in cb) cb.indeterminate = !all && some;
  }

  function setSelectMode(on) {
    state.selectMode = !!on;
    if (!state.selectMode) state.selected.clear();
    renderList();
    updateBatchUi();
  }

  function toggleSelected(id) {
    if (!state.byId.has(id)) return;
    if (state.selected.has(id)) state.selected.delete(id);
    else state.selected.add(id);
    renderList();
    updateBatchUi();
  }

  async function deleteSelected() {
    const ids = Array.from(state.selected).filter(id => state.byId.has(id));
    if (!ids.length) { toast('还没有选中任何对话'); return; }
    if (!confirm('删除选中的 ' + ids.length + ' 个对话？删除后无法恢复。')) return;

    for (const id of ids) {
      state.convs = state.convs.filter(c => c.id !== id);
      state.byId.delete(id);
      try { await STORE.remove(id); } catch (e) { /* 内存里已删 */ }
    }

    state.selected.clear();
    state.selectMode = false;
    if (state.activeId && !state.byId.has(state.activeId)) {
      const sorted = state.convs.slice().sort((a, b) => (b.updateTime || 0) - (a.updateTime || 0));
      state.activeId = sorted.length ? sorted[0].id : null;
    }
    renderAll();
    updateBatchUi();
    toast('已删除 ' + ids.length + ' 个对话');
  }

  /* ================= 渲染：聊天区 ================= */

  function renderChat() {
    const conv = activeConv();
    const isEmpty = !conv;

    $('emptyState').hidden = !isEmpty;
    $('chatHead').hidden = isEmpty;
    $('messages').hidden = isEmpty;
    $('composer').hidden = isEmpty;
    if (isEmpty) {
      document.title = '续聊 · 本地工作台';
      $('ctxHint').textContent = '';
      return;
    }

    const path = pathOf(conv);
    const branchCount = conv.nodes.length - path.length;

    $('chatTitle').textContent = conv.title;
    $('chatMeta').textContent = [
      path.length + ' 条消息',
      branchCount > 0 ? '另有 ' + branchCount + ' 条其他分支' : null,
      conv.createTime ? '创建于 ' + fmtTime(conv.createTime) : null,
    ].filter(Boolean).join(' · ');
    document.title = conv.title + ' · 续聊';

    const box = $('messages');
    // 先把同级分组算好，避免每条消息都扫一遍全部节点
    const groups = new Map();
    for (const n of conv.nodes) {
      const k = n.parent || '__root__';
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(n);
    }
    for (const arr of groups.values()) arr.sort((a, b) => (a.time || 0) - (b.time || 0) || (a.order || 0) - (b.order || 0));

    box.innerHTML = path.length === 0
      ? '<div class="chat-empty">这个对话还没有内容。<br>在下面的输入框写第一句，或者把图片拖进来。</div>'
      : path.map(function (node) {
      const sibs = groups.get(node.parent || '__root__') || [node];
      const idx = sibs.findIndex(s => s.id === node.id);
      const branchBar = sibs.length > 1
        ? '<span class="branchbar" data-node="' + escapeHtml(node.id) + '">' +
          '<button data-act="branch" data-dir="-1" ' + (idx <= 0 ? 'disabled' : '') + ' aria-label="上一分支">‹</button>' +
          '<span>' + (idx + 1) + '/' + sibs.length + '</span>' +
          '<button data-act="branch" data-dir="1" ' + (idx >= sibs.length - 1 ? 'disabled' : '') + ' aria-label="下一分支">›</button>' +
          '</span>'
        : '';

      const isUser = node.role === 'user';
      const who = node.role === 'system' ? '系统' : (isUser ? '你' : 'DeepSeek');
      const avatar = avatarHtml(node.role);
      const avatarCls = 'avatar' + (node.pending ? ' thinking' : '');
      let bubble;
      if (node.pending && !node.text) {
        bubble = '<span class="typing"><i></i><i></i><i></i></span>';
      } else {
        const imgs = imagesOf(node);
        const img = imgs.length
          ? '<div class="msg-imgs">' + imgs.map(function (url) {
              return '<img src="' + url + '" data-img="' + url + '" alt="图片">';
            }).join('') + '</div>'
          : '';
        bubble = img + (node.text ? md(node.text) : '');
        if (node.pending) bubble += '<span class="typing" style="margin-left:6px"><i></i><i></i><i></i></span>';
      }

      const cls = ['msg', isUser ? 'user' : (node.role === 'system' ? 'system' : 'assistant'), node.sim ? 'sim' : '', node.error ? 'err' : ''].filter(Boolean).join(' ');

      return '<article class="' + cls + '" data-msg="' + escapeHtml(node.id) + '">' +
        '<div class="' + avatarCls + '">' + avatar + '</div>' +
        '<div class="body">' +
        '<div class="head"><span class="who">' + who + '</span>' +
        (node.sim ? '<span>模拟</span>' : '') +
        (node.time ? '<span>' + escapeHtml(fmtTime(node.time)) + '</span>' : '') +
        branchBar + '</div>' +
        '<div class="bubble md">' + bubble + '</div>' +
        '<div class="tools">' +
        '<button class="mini" data-act="copy" data-id="' + escapeHtml(node.id) + '">复制</button>' +
        (sibs.length > 1 ? '<button class="mini" data-act="only" data-id="' + escapeHtml(node.id) + '">只留这条分支</button>' : '') +
        '</div></div></article>';
    }).join('');

    requestAnimationFrame(function () {
      box.scrollTop = box.scrollHeight;
    });
    updateCtxHint();
  }

  function renderAll() {
    renderList();
    renderChat();
    updateStats();
  }

  function updateStats() {
    const messages = state.convs.reduce((n, c) => n + c.nodes.length, 0);
    const bytes = STORE.estimate(state.convs);
    const size = bytes > 1024 * 1024 ? (bytes / 1024 / 1024).toFixed(1) + ' MB' : Math.round(bytes / 1024) + ' KB';
    $('stats').textContent = state.convs.length
      ? state.convs.length + ' 个对话 · ' + messages + ' 条 · ' + size
      : '还没有对话';
    const note = $('storageNote');
    if (note) note.textContent = '存储方式：' + state.backend + ' · 当前占用约 ' + size;
  }

  function updateSendUi() {
    const btn = $('btnSend');
    btn.disabled = false;
    btn.textContent = state.sending ? '停止' : '发送';
    btn.classList.toggle('stop', state.sending);
    $('input').disabled = false;
  }

  /* ================= 发送 ================= */

  async function send() {
    const conv = activeConv();
    if (!conv) { toast('先选一个对话'); return; }
    if (state.sending) return;
    const input = $('input');
    const text = input.value.trim();
    const atts = state.attachments;
    if (!text && !atts.length) return;

    if (!conv.title || conv.title === '新对话') {
      conv.title = (text || '图片对话').replace(/\s+/g, ' ').slice(0, 24);
    }

    if (atts.length) {
      const sel = $('modelSel');
      if (sel.value !== VISION_MODEL) {
        sel.value = VISION_MODEL;
        state.settings.model = VISION_MODEL;
        persistSettings();
        toast('带了图片，已切到 ' + VISION_MODEL);
      }
      appendNode(conv, {
        role: 'user',
        text: text,
        images: atts.map(a => a.dataUrl),
        imageNames: atts.map(a => a.name),
      });
      clearAttachments();
    } else {
      appendNode(conv, { role: 'user', text: text });
    }

    input.value = '';
    autosizeInput();
    renderList();
    renderChat();
    await save(conv);
    respond(conv);
  }

  async function respond(conv) {
    state.sending = true;
    state.abort = new AbortController();
    updateSendUi();

    const placeholder = appendNode(conv, { role: 'assistant', text: '', pending: true });
    renderChat();

    const useApi = !!state.settings.apiKey && location.protocol !== 'file:';

    try {
      if (!useApi) {
        await simulateReply(conv, placeholder);
      } else {
        const messages = prepareMessages(conv);
        const bubbleEl = document.querySelector('[data-msg="' + placeholder.id + '"] .bubble');
        let acc = '';
        await window.DeepApi.chat({
          baseUrl: state.settings.baseUrl,
          apiKey: state.settings.apiKey,
          model: $('modelSel').value || state.settings.model,
          messages: messages,
          signal: state.abort.signal,
          timeoutMs: Math.max(10, Number(state.settings.timeout) || 120) * 1000,
          onDelta: function (piece) {
            acc += piece;
            if (bubbleEl) {
              bubbleEl.innerHTML = md(acc);
              const box = $('messages');
              if (box.scrollHeight - box.scrollTop - box.clientHeight < 200) box.scrollTop = box.scrollHeight;
            }
          },
        });
        placeholder.text = acc || '（模型没有返回内容）';
        refreshBalance(true);
      }
    } catch (err) {
      placeholder.error = true;
      placeholder.text = '⚠️ ' + (err && err.message ? err.message : String(err)) +
        (err && err.detail ? '\n\n> ' + err.detail : '');
      toast((err && err.message) || '请求失败', true);
    } finally {
      delete placeholder.pending;
      state.sending = false;
      state.abort = null;
      updateSendUi();
      await save(conv);
      renderChat();
      renderList();
    }
  }

  async function simulateReply(conv, placeholder) {
    await sleep(420);
    const path = pathOf(conv).filter(n => !n.pending);
    const lastUser = [...path].reverse().find(n => n.role === 'user');
    const allChars = path.reduce((n, m) => n + m.text.length, 0);
    const willSend = prepareMessages(conv);
    const sendChars = willSend.reduce((n, m) => n + contentChars(m), 0);
    const msg = lastUser ? lastUser.text.replace(/\s+/g, ' ').slice(0, 40) : '';

    const budgetLine = willSend.length === path.length
      ? '这段分支共 **' + path.length + '** 条消息、约 **' + allChars.toLocaleString() + '** 字，预算足够，整段都会带上。'
      : '这段分支共 **' + path.length + '** 条消息、约 **' + allChars.toLocaleString() + '** 字；受预算限制，真正请求时只会带上最近 **' +
        willSend.length + '** 条（约 **' + sendChars.toLocaleString() + '** 字），其余 **' +
        Math.max(1, Math.round((1 - sendChars / Math.max(1, allChars)) * 100)) + '%** 不会进入请求。';

    placeholder.sim = true;
    const steps = ['1. 点右上角「设置」，填入 DeepSeek API Key；'];
    if (location.protocol === 'file:') {
      steps.push('2. 用 `start.cmd` 启动本地服务，改从 `http://127.0.0.1:8765` 打开（`file://` 下浏览器会拦截跨域请求）；');
    }
    steps.push(steps.length + 1 + '. 再发一次，就会真的请求 DeepSeek。');

    const parts = [
      '【模拟回复】本地生成，没有调用任何 API。',
      '',
      '我收到的最后一句是：「' + msg + (lastUser && lastUser.text.length > 40 ? '…' : '') + '」',
      '',
      budgetLine,
      '',
      '要做真实回复：',
      '',
      ...steps,
      '',
      '```text',
      '模型：' + ($('modelSel').value || 'deepseek-chat'),
      '上下文预算：' + (Number(state.settings.ctxChars) || 60000).toLocaleString() + ' 字',
      '```',
    ];
    placeholder.text = parts.join('\n');
  }

  /* ================= 分支操作 ================= */

  function switchBranch(nodeId, dir) {
    const conv = activeConv();
    if (!conv) return;
    const node = byIdOf(conv).get(nodeId);
    if (!node) return;
    const sibs = siblingsOf(conv, node);
    const idx = sibs.findIndex(s => s.id === nodeId);
    const target = sibs[idx + dir];
    if (!target) return;
    conv.activeNode = deepestDescendant(conv, target.id);
    save(conv).then(() => { renderChat(); renderList(); });
  }

  function keepOnlyBranch(nodeId) {
    const conv = activeConv();
    if (!conv) return;
    const node = byIdOf(conv).get(nodeId);
    if (!node) return;
    const sibs = siblingsOf(conv, node);
    if (sibs.length < 2) return;
    const drop = new Set(sibs.filter(s => s.id !== nodeId).map(s => s.id));
    // 连同它们的后代一起删
    let changed = true;
    while (changed) {
      changed = false;
      for (const n of conv.nodes) {
        if (!drop.has(n.id) && n.parent && drop.has(n.parent) && n.id !== nodeId) { drop.add(n.id); changed = true; }
      }
    }
    const removed = conv.nodes.filter(n => drop.has(n.id)).length;
    if (!removed) return;
    if (!confirm('删除另外 ' + (sibs.length - 1) + ' 条分支（共 ' + removed + ' 条消息）？只保留当前这一条。此操作不可撤销。')) return;
    conv.nodes = conv.nodes.filter(n => !drop.has(n.id));
    conv.activeNode = deepestDescendant(conv, nodeId);
    conv.__map = null;
    save(conv).then(() => { renderChat(); renderList(); });
  }

  /* ================= 新建 / 删除 / 重命名 ================= */

  async function newConversation() {
    const now = Math.floor(Date.now() / 1000);
    const conv = {
      id: 'local-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
      title: '新对话',
      createTime: now,
      updateTime: now,
      nodes: [],
      activeNode: null,
      source: 'local',
    };
    state.convs.push(conv);
    state.byId.set(conv.id, conv);
    await STORE.put(conv);
    renderAll();
    selectConv(conv.id);
    $('input').focus();
    return conv;
  }

  async function deleteConversation(id) {
    const conv = state.byId.get(id);
    if (!conv) return;
    if (!confirm('删除对话「' + (conv.title || '未命名') + '」？删除后无法恢复。')) return;
    state.convs = state.convs.filter(c => c.id !== id);
    state.byId.delete(id);
    try { await STORE.remove(id); } catch (e) { /* 内存里已删掉 */ }
    if (state.activeId === id) {
      const sorted = state.convs.slice().sort((a, b) => (b.updateTime || 0) - (a.updateTime || 0));
      state.activeId = sorted.length ? sorted[0].id : null;
    }
    renderAll();
    toast('已删除对话');
  }

  function renameConversation(id) {
    const conv = state.byId.get(id);
    if (!conv) return;
    const next = prompt('重命名对话', conv.title || '');
    if (next === null) return;
    const title = String(next).trim();
    if (!title) return;
    conv.title = title.slice(0, 80);
    save(conv).then(() => { renderList(); renderChat(); });
  }

  /* ================= 输入框 ================= */

  /* ================= 图片查看器 ================= */

  function openLightbox(src) {
    if (!src) return;
    $('lightboxImg').src = src;
    $('lightbox').hidden = false;
  }

  function closeLightbox() {
    const box = $('lightbox');
    if (!box) return;
    box.hidden = true;
    $('lightboxImg').src = '';
  }

  /* ================= 头像 ================= */

  async function makeAvatar(file) {
    const raw = await readFileAsDataUrl(file);
    const img = await loadImage(raw);
    const size = 96;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const side = Math.min(img.width, img.height);
    ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
    return canvas.toDataURL('image/jpeg', 0.86);
  }

  function renderAvatarPreview() {
    const me = $('previewMe');
    const ai = $('previewAi');
    if (me) me.innerHTML = state.settings.avatarMe ? '<img src="' + state.settings.avatarMe + '" alt="">' : '你';
    if (ai) ai.innerHTML = state.settings.avatarAi ? '<img src="' + state.settings.avatarAi + '" alt="">' : 'DS';
  }

  function avatarHtml(role) {
    if (role === 'system') return 'S';
    const url = role === 'assistant' ? state.settings.avatarAi : state.settings.avatarMe;
    if (url) return '<img src="' + url + '" alt="">';
    return role === 'assistant' ? 'DS' : '你';
  }

  function applyAvatarSize() {
    const size = Math.max(28, Math.min(72, Number(state.settings.avatarSize) || 40));
    const root = document.documentElement;
    if (root && root.style && typeof root.style.setProperty === 'function') {
      root.style.setProperty('--avatar-size', size + 'px');
    }
  }

  async function pickAvatar(key, file) {
    if (!file) return;
    try {
      const url = await makeAvatar(file);
      state.settings[key] = url;
      persistSettings();
      renderAvatarPreview();
      renderChat();
      toast('头像已更新');
    } catch (err) {
      toast('头像处理失败：' + (err && err.message ? err.message : err), true);
    }
  }

  /* ================= 图片附件 ================= */

  function bytesOfDataUrl(url) {
    const i = String(url).indexOf(',');
    if (i < 0) return 0;
    const b64 = url.slice(i + 1);
    return Math.round((b64.length * 3) / 4 - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0));
  }

  function readFileAsDataUrl(file) {
    return new Promise(function (resolve, reject) {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result));
      fr.onerror = () => reject(fr.error || new Error('读取图片失败'));
      fr.readAsDataURL(file);
    });
  }

  function loadImage(src) {
    return new Promise(function (resolve, reject) {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('这张图浏览器打不开'));
      img.src = src;
    });
  }

  /** 每张图按当前张数分摊预算，缩到「够看清、又不会把请求体撑爆」 */
  function perImageBudget(count) {
    const n = Math.max(1, count);
    return Math.max(12000, Math.min(IMAGE_BUDGET, Math.floor(IMAGE_TOTAL_BUDGET / n)));
  }

  async function compressImage(file, budget) {
    const limit = budget || IMAGE_BUDGET;
    const raw = await readFileAsDataUrl(file);
    const img = await loadImage(raw);
    let scale = Math.min(1, 1280 / Math.max(img.width, img.height));
    let quality = 0.85;

    for (let attempt = 0; attempt < 7; attempt++) {
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);

      const out = canvas.toDataURL('image/jpeg', quality);
      const bytes = bytesOfDataUrl(out);
      if (bytes <= limit || attempt === 6) {
        return { dataUrl: out, bytes: bytes, width: w, height: h, name: file.name || 'image.jpg' };
      }
      scale *= 0.78;
      quality = Math.max(0.45, quality - 0.08);
    }
  }

  function renderAttachments() {
    const list = state.attachments;
    const bar = $('attachBar');
    const btn = $('btnImage');

    if (!list.length) {
      bar.hidden = true;
      btn.classList.remove('on');
      $('attachList').innerHTML = '';
      return;
    }

    bar.hidden = false;
    btn.classList.add('on');

    const total = list.reduce((sum, a) => sum + a.bytes, 0);
    $('attachMeta').textContent = list.length + ' 张 · 共 ' + Math.round(total / 1024) + ' KB · 交给 ' + VISION_MODEL;

    $('attachList').innerHTML = list.map(function (att, i) {
      return '<span class="thumb" title="' + escapeHtml(att.name) + '">' +
        '<img src="' + att.dataUrl + '" alt="">' +
        '<button type="button" class="thumb-x" data-remove="' + i + '" aria-label="移除">×</button>' +
        '</span>';
    }).join('');
  }

  /** 张数变了就重新分配每张的预算，超预算的从原图重压（不叠损失） */
  async function rebuildAttachments() {
    const budget = perImageBudget(state.attachments.length);
    for (const att of state.attachments) {
      if (att.bytes <= budget || !att.file) continue;
      try {
        const re = await compressImage(att.file, budget);
        att.dataUrl = re.dataUrl;
        att.bytes = re.bytes;
        att.width = re.width;
        att.height = re.height;
      } catch (err) { /* 保留旧的那张 */ }
    }
    renderAttachments();
  }

  async function attachImageFiles(files) {
    const list = Array.from(files || []).filter(f => /^image\//.test(f.type || ''));
    if (!list.length) { toast('只支持图片文件', true); return; }

    const room = IMAGE_MAX - state.attachments.length;
    if (room <= 0) { toast('一条消息最多 ' + IMAGE_MAX + ' 张，先移除几张', true); return; }

    if (list.length > room) toast('最多 ' + IMAGE_MAX + ' 张，多余的已忽略', true);

    for (const file of list.slice(0, room)) {
      try {
        const att = await compressImage(file, perImageBudget(state.attachments.length + 1));
        att.file = file;
        state.attachments.push(att);
      } catch (err) {
        toast('处理图片失败：' + (err && err.message ? err.message : err), true);
      }
    }

    await rebuildAttachments();
    if (state.attachments.length) {
      const total = state.attachments.reduce((n, a) => n + a.bytes, 0);
      if (state.attachments.length > 3 && total > IMAGE_TOTAL_BUDGET * 0.9) {
        toast('图片较多，压缩后共 ' + Math.round(total / 1024) + ' KB，可能会发送失败', true);
      } else {
        toast('已添加 ' + state.attachments.length + ' 张，发送时一次识别');
      }
    }
    $('input').focus();
  }

  function removeAttachment(index) {
    state.attachments.splice(index, 1);
    rebuildAttachments();
  }

  function clearAttachments() {
    state.attachments = [];
    renderAttachments();
  }

  function autosizeInput() {
    const el = $('input');
    el.style.height = 'auto';
    el.style.height = Math.min(220, el.scrollHeight) + 'px';
  }

  /* ================= 选择对话 ================= */

  function setSidebar(open) {
    $('sidebar').classList.toggle('open', open);
    $('sidebarBackdrop').hidden = !open;
  }

  function selectConv(id) {
    state.activeId = id;
    renderList();
    renderChat();
    updateSendUi();
    if (window.innerWidth <= 900) setSidebar(false);
    $('input').focus();
  }

  /* ================= 导入 ================= */

  async function decodeJsonBytes(bytes) {
    let text = new TextDecoder('utf-8').decode(bytes);
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return JSON.parse(text);
  }

  async function importFiles(files) {
    const list = Array.from(files || []);
    if (!list.length) return;
    let added = 0, merged = 0, skipped = 0;
    const warnings = [];

    for (const file of list) {
      try {
        const isZip = /\.zip$/i.test(file.name) || /zip/.test(file.type || '');
        let payloads = [];

        if (isZip) {
          const buf = await file.arrayBuffer();
          const zip = await ZIP.read(buf);
          const entries = ZIP.pickConversationEntries(zip);
          if (!entries.length) {
            warnings.push(file.name + '：压缩包里没找到 conversations.json');
            continue;
          }
          for (const entry of entries) {
            try { payloads.push({ name: entry.name, data: await decodeJsonBytes(entry.bytes) }); }
            catch (e) { warnings.push(file.name + ' → ' + entry.name + '：JSON 解析失败（' + e.message + '）'); }
          }
        } else {
          const text = await file.text();
          payloads.push({ name: file.name, data: JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) });
        }

        for (const p of payloads) {
          let result;
          if (p.data && p.data.app === 'xuliao' && Array.isArray(p.data.conversations)) {
            result = { conversations: p.data.conversations, warnings: [], shape: 'xuliao-backup' };
          } else {
            result = P.parseExport(p.data);
          }
          result.conversations.forEach(reindex);
          const r = mergeConversations(result.conversations);
          added += r.added; merged += r.merged; skipped += r.skipped;
          warnings.push(...result.warnings);

          state.diag.unshift({
            when: new Date().toLocaleString('zh-CN'),
            file: file.name + (p.name && p.name !== file.name ? ' → ' + p.name : ''),
            size: Math.round(file.size / 1024) + ' KB',
            shape: result.shape,
            count: result.conversations.length,
            warnings: result.warnings,
          });
        }
      } catch (err) {
        warnings.push(file.name + '：' + (err && err.message ? err.message : String(err)));
      }
    }

    await Promise.all(state.convs.map(c => STORE.put(c)));
    renderAll();

    const summary = [];
    if (added) summary.push('新增 ' + added + ' 个对话');
    if (merged) summary.push('合并 ' + merged + ' 个');
    if (skipped) summary.push('跳过重复 ' + skipped + ' 个');
    if (warnings.length) summary.push('有 ' + warnings.length + ' 条提示');

    if (summary.length) toast(summary.join(' · '), warnings.length > 0 && !added && !merged);
    else toast('没有识别到新对话', true);

    if (added || merged) {
      const newest = state.convs.slice().sort((a, b) => (b.updateTime || 0) - (a.updateTime || 0))[0];
      if (newest) selectConv(newest.id);
    }
    if (warnings.length) console.warn('[导入提示]', warnings);
  }

  function mergeConversations(list) {
    let added = 0, merged = 0, skipped = 0;
    for (const conv of list) {
      if (!conv || !conv.id || !Array.isArray(conv.nodes) || !conv.nodes.length) { skipped++; continue; }
      const cur = state.byId.get(conv.id);
      if (!cur) {
        state.convs.push(conv);
        state.byId.set(conv.id, conv);
        added++;
        continue;
      }
      const have = new Set(cur.nodes.map(n => n.id));
      let got = 0;
      for (const n of conv.nodes) {
        if (!have.has(n.id)) { cur.nodes.push(n); got++; }
      }
      if (got) { merged++; cur.updateTime = Math.max(cur.updateTime || 0, conv.updateTime || 0); }
      else skipped++;
      if (/^未命名对话/.test(cur.title) && conv.title && !/^未命名对话/.test(conv.title)) cur.title = conv.title;
      reindex(cur);
    }
    return { added, merged, skipped };
  }

  async function loadSample() {
    const payload = window.DeepSample.exportPayload();
    const result = P.parseExport(payload);
    result.conversations.forEach(reindex);
    const r = mergeConversations(result.conversations);
    await Promise.all(state.convs.map(c => STORE.put(c)));
    renderAll();
    toast('已载入示例：' + r.added + ' 个对话，其中 1 个含分支');
    const first = state.convs.find(c => c.title.includes('雾港')) || state.convs[0];
    if (first) selectConv(first.id);
  }

  /* ================= 备份 / 恢复 / 清空 ================= */

  function backup() {
    if (!state.convs.length) { toast('没有可备份的对话'); return; }
    const payload = { app: 'xuliao', version: 1, exportedAt: new Date().toISOString(), conversations: state.convs };
    download('xuliao-backup-' + tsName() + '.json', JSON.stringify(payload), 'application/json');
    toast('已导出 ' + state.convs.length + ' 个对话');
  }

  async function restoreFile(file) {
    try {
      const text = await file.text();
      const data = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
      const convs = (data && data.app === 'xuliao' && Array.isArray(data.conversations))
        ? data.conversations
        : P.parseExport(data).conversations;
      convs.forEach(reindex);
      const r = mergeConversations(convs);
      await Promise.all(state.convs.map(c => STORE.put(c)));
      renderAll();
      toast('恢复完成：新增 ' + r.added + ' · 合并 ' + r.merged + ' · 跳过 ' + r.skipped);
    } catch (err) {
      toast('恢复失败：' + (err && err.message ? err.message : String(err)), true);
    }
  }

  async function clearAll() {
    if (!state.convs.length) { toast('本来就是空的'); return; }
    if (!confirm('清空本机保存的全部 ' + state.convs.length + ' 个对话？建议先「备份全部对话」。')) return;
    await STORE.clear();
    state.convs = [];
    state.byId = new Map();
    state.activeId = null;
    renderAll();
    toast('已清空');
  }

  /* ================= 对话框 ================= */

  function openDialog(id) {
    const dlg = $(id);
    if (dlg && typeof dlg.showModal === 'function') dlg.showModal();
    else if (dlg) dlg.setAttribute('open', '');
  }

  function fillSettings() {
    $('setKey').value = state.settings.apiKey || '';
    $('setBase').value = state.settings.baseUrl || DEFAULT_SETTINGS.baseUrl;
    $('setCtx').value = state.settings.ctxChars || DEFAULT_SETTINGS.ctxChars;
    $('setTimeout').value = state.settings.timeout || DEFAULT_SETTINGS.timeout;
    $('setAvatarSize').value = String(state.settings.avatarSize || DEFAULT_SETTINGS.avatarSize);
    renderAvatarPreview();
  }

  function readSettings() {
    state.settings.apiKey = sanitizeKey($('setKey').value);
    $('setKey').value = state.settings.apiKey;
    state.settings.baseUrl = $('setBase').value.trim() || DEFAULT_SETTINGS.baseUrl;
    state.settings.ctxChars = Math.max(1000, Number($('setCtx').value) || DEFAULT_SETTINGS.ctxChars);
    state.settings.timeout = Math.max(10, Number($('setTimeout').value) || DEFAULT_SETTINGS.timeout);
    state.settings.model = $('modelSel').value || 'deepseek-chat';
    state.settings.avatarSize = Number($('setAvatarSize').value) || DEFAULT_SETTINGS.avatarSize;
    persistSettings();
    applyAvatarSize();
    syncSettingsUi();
  }

  function showDiag() {
    const out = $('diagOut');
    if (!state.diag.length) {
      out.textContent = '（这次会话还没有导入记录）\n\n导入后这里会列出：来源文件、识别到的结构、解析出的对话数、以及被跳过的原因。';
      return;
    }
    out.textContent = state.diag.map(function (d) {
      return [
        '时间   ' + d.when,
        '来源   ' + d.file + '（' + d.size + '）',
        '结构   ' + d.shape,
        '对话数 ' + d.count,
        d.warnings && d.warnings.length ? '提示   ' + d.warnings.join('\n       ') : '提示   —',
      ].join('\n');
    }).join('\n\n' + '─'.repeat(46) + '\n\n');
  }

  async function doPasteImport() {
    const text = $('pasteText').value.trim();
    if (!text) { toast('先粘贴内容'); return; }
    const conv = P.parsePlainText(text, $('pasteTitle').value.trim());
    if (!conv.nodes.length) { toast('没解析出内容', true); return; }
    reindex(conv);
    const r = mergeConversations([conv]);
    await STORE.put(conv);
    state.diag.unshift({
      when: new Date().toLocaleString('zh-CN'),
      file: '（粘贴文本）', size: Math.round(text.length / 1024 * 10) / 10 + ' KB',
      shape: 'plain-text', count: 1, warnings: [],
    });
    $('pasteText').value = '';
    $('pasteTitle').value = '';
    renderAll();
    selectConv(conv.id);
    toast('已导入 ' + r.added + ' 个对话');
  }

  /* ================= 事件绑定 ================= */

  function bindEvents() {
    $('btnImport').addEventListener('click', () => $('fileInput').click());
    $('fileInput').addEventListener('change', function (e) {
      importFiles(e.target.files);
      e.target.value = '';
    });

    $('btnSample').addEventListener('click', loadSample);

    $('btnImage').addEventListener('click', () => $('imageInput').click());
    $('imageInput').addEventListener('change', function (e) {
      const files = e.target.files ? Array.from(e.target.files) : [];
      if (files.length) attachImageFiles(files);
      e.target.value = '';
    });
    $('attachList').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-remove]');
      if (btn) removeAttachment(Number(btn.dataset.remove));
    });
    $('btnAttachClear').addEventListener('click', clearAttachments);

    $('btnSettings').addEventListener('click', () => { fillSettings(); openDialog('dlgSettings'); });

    $('balanceBtn').addEventListener('click', function () { refreshBalance(false); });

    $('btnPickMe').addEventListener('click', () => $('avatarInputMe').click());
    $('btnPickAi').addEventListener('click', () => $('avatarInputAi').click());
    $('avatarInputMe').addEventListener('change', function (e) {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (f) pickAvatar('avatarMe', f);
    });
    $('avatarInputAi').addEventListener('change', function (e) {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (f) pickAvatar('avatarAi', f);
    });
    $('btnResetAvatars').addEventListener('click', function () {
      state.settings.avatarMe = '';
      state.settings.avatarAi = '';
      persistSettings();
      renderAvatarPreview();
      renderChat();
      toast('头像已恢复默认');
    });

    $('btnTestApi').addEventListener('click', async function () {
      const out = $('apiTestOut');
      const ctx = Math.max(0, Math.min(400000, Number($('setCtx').value) || 60000));
      const key = sanitizeKey($('setKey').value);
      out.style.color = 'var(--muted)';
      out.textContent = '测试中…';

      const isLocal = location.hostname === '127.0.0.1' || location.hostname === 'localhost';

      // 公网部署（Vercel / Pages）没有本地服务，只校验代理和 Key
      if (!isLocal && location.protocol !== 'file:') {
        try {
          const probe = await fetch('/api/user/balance', {
            headers: key ? { Authorization: 'Bearer ' + key } : {},
          });
          if (!key) {
            out.style.color = 'var(--muted)';
            out.textContent = '代理可达（HTTP ' + probe.status + '）。填好 Key 再点一次，会顺便校验 Key 是否有效。';
          } else if (probe.status === 401) {
            out.style.color = 'var(--danger)';
            out.textContent = 'Key：无效 ❌（DeepSeek 拒绝认证）';
          } else if (probe.status === 402) {
            out.style.color = 'var(--danger)';
            out.textContent = 'Key：有效，但账户余额不足 ❌';
          } else if (probe.ok) {
            const data = await probe.json().catch(() => null);
            const info = data && data.balance_infos && data.balance_infos[0];
            out.style.color = 'var(--ok)';
            out.textContent = '全部正常 ✅ 代理可达 · Key 有效' +
              (info ? ' · 余额 ' + (info.currency === 'USD' ? '$' : '¥') + info.total_balance : '');
          } else {
            out.style.color = 'var(--danger)';
            out.textContent = '代理返回 HTTP ' + probe.status;
          }
        } catch (err) {
          out.style.color = 'var(--danger)';
          out.textContent = '代理不可达：' + (err && err.message ? err.message : err);
        }
        return;
      }

      const probe = async function (size) {
        const res = await fetch('/api/health?size=' + size);
        return res.json();
      };
      const describe = function (j) {
        const kb = Math.round((j.body_bytes || 0) / 1024);
        if (j.ok) return '通（上游 HTTP ' + j.upstream_status + '，' + kb + ' KB，' + j.ms + ' ms）';
        return '不通（' + kb + ' KB，' + (j.error || '失败') + '）';
      };

      try {
        const small = await probe(0);
        const big = ctx > 4000 ? await probe(ctx) : null;

        let keyNote = '';
        let keyBad = false;
        if (key) {
          try {
            const kr = await fetch('/api/chat/completions', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
              body: JSON.stringify({
                model: 'deepseek-chat',
                messages: [{ role: 'user', content: 'ping' }],
                max_tokens: 1,
                stream: false,
              }),
            });
            if (kr.status === 200) keyNote = '　Key：有效 ✅';
            else if (kr.status === 401) { keyNote = '　Key：无效 ❌（DeepSeek 拒绝认证）'; keyBad = true; }
            else if (kr.status === 402) { keyNote = '　Key：余额不足 ❌'; keyBad = true; }
            else if (kr.status === 429) { keyNote = '　Key：被限流（429），稍后再试'; }
            else { keyNote = '　Key：返回 HTTP ' + kr.status; }
          } catch (e) {
            keyNote = '　Key：校验请求发不出去';
          }
        } else {
          keyNote = '　Key：还没填';
        }

        out.style.color = (small.ok && (!big || big.ok) && !keyBad) ? 'var(--ok)' : 'var(--danger)';
        let text = '小请求：' + describe(small) +
          (big ? '　大请求（' + Math.round(ctx / 1000) + ' 千字）：' + describe(big) : '') +
          keyNote;
        if (big && !big.ok && small.ok) {
          text += ' —— 大请求被链路掐断时会自动改用 gzip 重试；仍失败就把预算调小。';
        }
        out.textContent = text;
      } catch (err) {
        out.style.color = 'var(--danger)';
        out.textContent = '❌ 测不了本地代理：' + (err && err.message ? err.message : err) +
          (location.protocol === 'file:' ? '（file:// 下访问不到，请用 start.cmd 打开）' : '');
      }
    });
    $('btnSaveSettings').addEventListener('click', () => {
      readSettings();
      $('dlgSettings').close();
      toast('设置已保存');
      refreshBalance(false);
    });

    $('btnMore').addEventListener('click', () => { updateStats(); openDialog('dlgMore'); });
    $('btnBackup').addEventListener('click', backup);
    $('btnRestore').addEventListener('click', () => $('restoreInput').click());
    $('restoreInput').addEventListener('change', function (e) {
      const f = e.target.files && e.target.files[0];
      if (f) restoreFile(f);
      e.target.value = '';
    });
    $('btnDiag').addEventListener('click', () => { showDiag(); openDialog('dlgDiag'); });
    $('btnPasteImport').addEventListener('click', () => openDialog('dlgPaste'));
    $('btnDoPaste').addEventListener('click', doPasteImport);
    $('btnClear').addEventListener('click', clearAll);

    document.querySelectorAll('[data-close]').forEach(btn => {
      btn.addEventListener('click', () => {
        const dlg = btn.closest('dialog');
        if (dlg) dlg.close();
      });
    });

    $('search').addEventListener('input', function (e) {
      state.query = e.target.value;
      renderList();
    });

    $('convList').addEventListener('click', function (e) {
      const del = e.target.closest('[data-del]');
      if (del) {
        e.preventDefault();
        e.stopPropagation();
        deleteConversation(del.dataset.del);
        return;
      }
      const item = e.target.closest('.conv-item');
      if (!item) return;
      if (state.selectMode) {
        toggleSelected(item.dataset.id);
        return;
      }
      selectConv(item.dataset.id);
    });

    $('convList').addEventListener('dblclick', function (e) {
      if (state.selectMode) return;
      const item = e.target.closest('.conv-item');
      if (item) renameConversation(item.dataset.id);
    });

    $('btnNewChat').addEventListener('click', function () { newConversation(); });

    $('btnBatch').addEventListener('click', function () { setSelectMode(!state.selectMode); });
    $('btnBatchExit').addEventListener('click', function () { setSelectMode(false); });
    $('batchAll').addEventListener('change', function (e) {
      const visible = visibleConversations();
      if (e.target.checked) visible.forEach(c => state.selected.add(c.id));
      else visible.forEach(c => state.selected.delete(c.id));
      renderList();
      updateBatchUi();
    });
    $('btnBatchDelete').addEventListener('click', deleteSelected);

    window.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (state.selectMode) { setSelectMode(false); return; }
      closeLightbox();
    });

    $('lightbox').addEventListener('click', function (e) {
      if (e.target.id === 'lightbox' || e.target.id === 'lightboxClose') closeLightbox();
    });

    $('messages').addEventListener('click', function (e) {
      const thumb = e.target.closest ? e.target.closest('img[data-img]') : null;
      if (thumb) {
        openLightbox(thumb.getAttribute('data-img'));
        return;
      }

      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;
      if (act === 'branch') {
        const nodeId = btn.closest('.branchbar').dataset.node;
        switchBranch(nodeId, Number(btn.dataset.dir) || 1);
      } else if (act === 'copy') {
        const node = byIdOf(activeConv()).get(btn.dataset.id);
        if (!node) return;
        copyText(node.text, '已复制这条消息');
      } else if (act === 'only') {
        keepOnlyBranch(btn.dataset.id);
      }
    });

    $('btnSend').addEventListener('click', function () {
      if (state.sending && state.abort) { state.abort.abort(); toast('已停止'); return; }
      send();
    });

    $('input').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        send();
      }
    });
    $('input').addEventListener('input', autosizeInput);

    // 截图直接 Ctrl+V 贴进来（可以连贴多张）
    $('input').addEventListener('paste', function (e) {
      const items = (e.clipboardData && e.clipboardData.items) || [];
      const files = [];
      for (const item of items) {
        if (item.type && item.type.indexOf('image/') === 0) {
          const file = item.getAsFile();
          if (file) files.push(file);
        }
      }
      if (files.length) {
        e.preventDefault();
        attachImageFiles(files);
      }
    });

    $('modelSel').addEventListener('change', function () {
      state.settings.model = $('modelSel').value;
      persistSettings();
      if (activeConv()) renderChat();
    });

    $('btnCopyMd').addEventListener('click', function () {
      const conv = activeConv();
      if (!conv) return;
      copyText(toMarkdown(conv), '已复制 Markdown 全文');
    });

    $('btnDownloadMd').addEventListener('click', function () {
      const conv = activeConv();
      if (!conv) return;
      download(safeFileName(conv.title) + '.md', toMarkdown(conv), 'text/markdown;charset=utf-8');
      toast('已导出 Markdown');
    });

    // 拖拽导入
    let dragDepth = 0;
    window.addEventListener('dragenter', function (e) {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
      dragDepth++;
      $('dropmask').classList.add('on');
    });
    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('dragleave', function () {
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) $('dropmask').classList.remove('on');
    });
    window.addEventListener('drop', function (e) {
      e.preventDefault();
      dragDepth = 0;
      $('dropmask').classList.remove('on');
      const files = e.dataTransfer && e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
      if (!files.length) return;
      const images = files.filter(f => /^image\//.test(f.type || ''));
      if (images.length === files.length) {
        attachImageFiles(images);
        return;
      }
      importFiles(files);
    });

    // 移动端侧栏：☰ 按钮 / 点标题 / 点遮罩
    $('btnMenu').addEventListener('click', function () {
      setSidebar(!$('sidebar').classList.contains('open'));
    });
    $('sidebarBackdrop').addEventListener('click', function () { setSidebar(false); });
    document.querySelector('.brand').addEventListener('click', function () {
      if (window.innerWidth <= 900) setSidebar(!$('sidebar').classList.contains('open'));
    });
  }

  /* ================= 启动 ================= */

  /** iOS：键盘弹起时 visualViewport 变小，跟着压缩整体高度，输入框才不会被顶到屏幕外 */
  function fitViewport() {
    const vv = window.visualViewport;
    const h = vv ? vv.height : window.innerHeight;
    if (!h) return;
    document.documentElement.style.setProperty('--app-height', Math.round(h) + 'px');
  }

  function watchViewport() {
    window.addEventListener('resize', fitViewport);
    window.addEventListener('orientationchange', function () { setTimeout(fitViewport, 250); });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', fitViewport);
      window.visualViewport.addEventListener('scroll', fitViewport);
    }
    fitViewport();
  }

  async function boot() {
    loadSettings();
    state.backend = await STORE.init();
    try {
      const loaded = await STORE.getAll();
      loaded.forEach(function (c) {
        if (c && c.id && Array.isArray(c.nodes)) {
          reindex(c);
          state.convs.push(c);
          state.byId.set(c.id, c);
        }
      });
    } catch (e) {
      console.warn('读取本地数据失败', e);
    }

    bindEvents();
    syncSettingsUi();
    renderAll();
    updateSendUi();
    autosizeInput();
    watchViewport();
    refreshBalance(true);
    checkServerVersion();

    // ?demo=1 直接载入示例（方便演示/截图）
    if (/[?&]demo=1/.test(location.search) && !state.convs.length) {
      await loadSample();
      return;
    }

    if (state.convs.length) {
      const newest = state.convs.slice().sort((a, b) => (b.updateTime || 0) - (a.updateTime || 0))[0];
      selectConv(newest.id);
    }

    window.addEventListener('beforeunload', function (e) {
      if (state.sending) { e.preventDefault(); e.returnValue = ''; }
    });
  }

  // 自测用的最小钩子（不影响正常使用）
  window.__xuliao = {
    buildMessages: buildMessages,
    prepareMessages: prepareMessages,
    contentChars: contentChars,
    renderChat: renderChat,
    applyAvatarSize: applyAvatarSize,
    newConversation: newConversation,
    deleteConversation: deleteConversation,
    deleteSelected: deleteSelected,
    setSelectMode: setSelectMode,
    toggleSelected: toggleSelected,
    state: state,
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
