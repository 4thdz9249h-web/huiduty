/* 容错解析 DeepSeek 导出结构（mapping 树 / messages 数组 / 纯文本） */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.DeepParse = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const USER_KEYS = /^(user|human|request|提问|用户|我|me|prompt|customer)$/i;
  const AI_KEYS = /^(assistant|ai|bot|response|reply|gpt|deepseek|助手|模型|系统回复)$/i;
  const SYS_KEYS = /^(system|系统|developer)$/i;

  function str(v) { return typeof v === 'string' ? v : ''; }

  /** 从各种 content 结构里抽出纯文本 */
  function extractText(msg) {
    if (!msg) return '';
    if (typeof msg === 'string') return msg;

    const c = msg.content;
    if (typeof c === 'string') return c;
    if (c && typeof c === 'object') {
      if (typeof c.text === 'string') return c.text;
      if (Array.isArray(c.parts)) return c.parts.map(p => (typeof p === 'string' ? p : str(p && p.text))).join('');
      if (Array.isArray(c)) return c.map(p => (typeof p === 'string' ? p : str(p && (p.text || p.content)))).join('');
      if (typeof c.content === 'string') return c.content;
    }
    for (const k of ['text', 'message', 'value', 'raw', 'body']) {
      if (typeof msg[k] === 'string') return msg[k];
    }
    if (Array.isArray(msg.fragments)) {
      return msg.fragments.map(f => str(f && (f.content || f.text))).join('');
    }
    if (Array.isArray(msg.parts)) {
      return msg.parts.map(p => (typeof p === 'string' ? p : str(p && p.text))).join('');
    }
    if (msg.data && typeof msg.data === 'object') return extractText(msg.data);
    return '';
  }

  function roleOf(msg) {
    if (!msg) return '';
    const candidates = [
      msg.role, msg.author && msg.author.role, msg.sender, msg.type,
      msg.from, msg.speaker, msg.actor, msg.role_name,
    ];
    for (const c of candidates) {
      if (typeof c === 'string' && c.trim()) return c.trim();
    }
    return '';
  }

  function normalizeRole(raw, prevRole) {
    if (raw && SYS_KEYS.test(raw)) return 'system';
    if (raw && AI_KEYS.test(raw)) return 'assistant';
    if (raw && USER_KEYS.test(raw)) return 'user';
    if (!raw) return prevRole === 'user' ? 'assistant' : 'user';
    return 'assistant';
  }

  function num(v) {
    if (typeof v === 'number' && isFinite(v)) return v;
    if (typeof v === 'string' && v.trim()) {
      const n = Number(v);
      if (isFinite(n)) return n;
      const t = Date.parse(v);
      if (isFinite(t)) return t / 1000;
    }
    return 0;
  }

  function timeOf(obj) {
    if (!obj) return 0;
    for (const k of ['create_time', 'created_at', 'insert_time', 'timestamp', 'time', 'createdAt', 'update_time']) {
      const n = num(obj[k]);
      if (n) return n > 1e12 ? n / 1000 : n;
    }
    return 0;
  }

  let seq = 0;
  function uid(prefix) { seq += 1; return prefix + '-' + Date.now().toString(36) + '-' + seq; }

  function titleOf(raw) {
    for (const k of ['title', 'name', 'topic', 'subject', 'chat_title', 'conversation_title']) {
      const v = raw[k];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return '未命名对话';
  }

  /** mapping 树 → 节点数组 */
  function fromMapping(mapping, currentNode) {
    const nodes = [];
    const keys = Object.keys(mapping || {});
    if (!keys.length) return { nodes, active: null };

    // 收集所有 message
    for (const key of keys) {
      const node = mapping[key];
      if (!node || typeof node !== 'object') continue;
      const msg = node.message || node.messages || node;
      const text = extractText(msg);
      const rawRole = roleOf(msg) || roleOf(node);
      nodes.push({
        id: String(node.id || msg.id || key),
        parent: node.parent === undefined ? (msg.parent_id ?? null) : node.parent,
        children: Array.isArray(node.children) ? node.children.map(String) : [],
        rawRole,
        text,
        time: timeOf(msg) || timeOf(node),
        order: 0,
      });
    }
    if (!nodes.length) return { nodes, active: null };

    const byId = new Map(nodes.map(n => [n.id, n]));

    // parent 可能是 null/''/不存在的 id
    for (const n of nodes) {
      if (n.parent === undefined || n.parent === '' || n.parent === 'null') n.parent = null;
      else if (n.parent !== null && !byId.has(String(n.parent))) n.parent = null;
      else if (n.parent !== null) n.parent = String(n.parent);
    }

    // 用 children 补/校正 parent
    for (const n of nodes) {
      for (const cid of n.children) {
        const child = byId.get(String(cid));
        if (child && !child.parent) child.parent = n.id;
      }
    }

    // 按创建时间排序；时间缺失时保持原顺序
    nodes.sort((a, b) => (a.time || 0) - (b.time || 0));

    // 规整
    const kids = new Map();
    for (const n of nodes) {
      const k = n.parent || '__root__';
      if (!kids.has(k)) kids.set(k, []);
      kids.get(k).push(n);
    }

    let order = 0;
    const walk = (key, depth) => {
      if (depth > 500) return;
      for (const n of kids.get(key) || []) {
        n.order = order++;
        walk(n.id, depth + 1);
      }
    };
    const roots = kids.get('__root__') || [];
    walk('__root__', 0);
    // 没连上的孤儿节点补到末尾
    for (const n of nodes) if (n.order === 0 && !roots.includes(n)) n.order = order++;

    nodes.sort((a, b) => a.order - b.order);
    for (const n of nodes) n.children = (kids.get(n.id) || []).map(c => c.id);

    // 活动叶子：current_node 的最深后代，否则最后一个有内容的节点
    let active = null;
    if (currentNode && byId.has(String(currentNode))) {
      active = String(currentNode);
      let guard = 0;
      while ((kids.get(active) || []).length && guard++ < 500) {
        const cs = kids.get(active);
        active = cs[cs.length - 1].id;
      }
    }
    if (!active) {
      const leaves = nodes.filter(n => !(kids.get(n.id) || []).length);
      active = (leaves.length ? leaves[leaves.length - 1] : nodes[nodes.length - 1]).id;
    }
    return { nodes, active };
  }

  /** messages / chat_messages 数组 → 线性节点 */
  function fromMessageArray(arr) {
    const nodes = [];
    let prevRole = null;
    arr.forEach((item, i) => {
      if (!item || typeof item !== 'object') return;
      const msg = item.message || item;
      const text = extractText(msg);
      if (!text.trim()) return;
      const role = normalizeRole(roleOf(item) || roleOf(msg), prevRole);
      prevRole = role;
      const prev = nodes[nodes.length - 1];
      nodes.push({
        id: String(item.id || msg.id || uid('m' + i)),
        parent: prev ? prev.id : null,
        children: [],
        role,
        text,
        time: timeOf(item) || timeOf(msg) || 0,
        order: nodes.length,
      });
    });
    for (let i = 0; i < nodes.length - 1; i++) nodes[i].children = [nodes[i + 1].id];
    return { nodes, active: nodes.length ? nodes[nodes.length - 1].id : null };
  }

  function findMessageArray(raw) {
    for (const k of ['messages', 'chat_messages', 'turns', 'dialogue', 'chatMessages', 'history', 'items']) {
      if (Array.isArray(raw[k]) && raw[k].length) return raw[k];
    }
    return null;
  }

  function normalizeConversation(raw, idx) {
    if (!raw || typeof raw !== 'object') return null;
    const warnings = [];

    let nodes = [];
    let active = null;

    if (raw.mapping && typeof raw.mapping === 'object') {
      const r = fromMapping(raw.mapping, raw.current_node || raw.currentNode);
      nodes = r.nodes;
      active = r.active;
    } else {
      const arr = findMessageArray(raw);
      if (arr) {
        const r = fromMessageArray(arr);
        nodes = r.nodes;
        active = r.active;
      }
    }

    // 角色补全（mapping 分支里 rawRole 尚未规范化）
    let prevRole = null;
    for (const n of nodes) {
      if (!n.role) n.role = normalizeRole(n.rawRole, prevRole);
      if (n.role === 'unknown') n.role = 'assistant';
      prevRole = n.role;
      delete n.rawRole;
    }
    // 文本为空的节点被摘掉后，子节点要认最近的存活祖先，否则分支会断链
    const aliveIds = new Set(nodes.filter(n => n.text && n.text.trim()).map(n => n.id));
    if (!aliveIds.size) return null;
    const removedIds = new Set(nodes.filter(n => !aliveIds.has(n.id)).map(n => n.id));
    const nodeMap = new Map(nodes.map(n => [n.id, n]));

    function livingAncestor(id) {
      let n = nodeMap.get(id);
      let guard = 0;
      while (n && removedIds.has(n.id) && guard++ < 1000) n = n.parent ? nodeMap.get(n.parent) : null;
      return n && aliveIds.has(n.id) ? n.id : null;
    }

    nodes = nodes.filter(n => aliveIds.has(n.id));
    for (const n of nodes) {
      if (n.parent && removedIds.has(n.parent)) n.parent = livingAncestor(n.parent);
      n.children = [];
    }
    for (const n of nodes) {
      if (n.parent && nodeMap.has(n.parent)) nodeMap.get(n.parent).children.push(n.id);
    }
    nodes.sort((a, b) => (a.time || 0) - (b.time || 0) || (a.order || 0) - (b.order || 0));
    nodes.forEach((n, i) => { n.order = i; });

    const id = String(raw.id || raw.conversation_id || raw.conversationId || raw.uuid ||
      raw.chat_id || raw.id_ || uid('conv' + idx));
    const createTime = timeOf(raw) || nodes[0].time || 0;
    const updateTime = timeOf({ create_time: raw.update_time }) || nodes[nodes.length - 1].time || createTime;

    if (!active || !nodes.some(n => n.id === active)) active = nodes[nodes.length - 1].id;

    return {
      id,
      title: titleOf(raw),
      createTime,
      updateTime,
      nodes,
      activeNode: active,
      importedAt: Math.floor(Date.now() / 1000),
      source: 'import',
    };
  }

  function pickConversationArray(payload) {
    if (Array.isArray(payload)) return payload;
    if (!payload || typeof payload !== 'object') return null;
    for (const k of ['conversations', 'chats', 'data', 'items', 'list', 'records']) {
      if (Array.isArray(payload[k])) return payload[k];
    }
    if (payload.conversation && typeof payload.conversation === 'object') return [payload.conversation];
    return null;
  }

  /**
   * @returns {{conversations: Array, warnings: string[], shape: string}}
   */
  function parseExport(payload) {
    const warnings = [];
    let array = pickConversationArray(payload);
    let shape = 'unknown';

    if (array) {
      shape = Array.isArray(payload) ? 'array' : 'object.' + Object.keys(payload).find(k => Array.isArray(payload[k]));
    } else if (payload && typeof payload === 'object' && (payload.mapping || findMessageArray(payload))) {
      array = [payload];
      shape = 'single-conversation';
    }

    if (!array) {
      return { conversations: [], warnings: ['没认出这是对话数据：顶层既不是数组，也没有 conversations/mapping/messages 字段'], shape };
    }

    const conversations = [];
    array.forEach((raw, i) => {
      const conv = normalizeConversation(raw, i);
      if (conv) conversations.push(conv);
      else if (raw && (raw.mapping || findMessageArray(raw))) warnings.push('第 ' + (i + 1) + ' 条对话里没有可读消息，已跳过');
    });

    if (!conversations.length) warnings.push('文件里没有解析出任何对话');
    return { conversations, warnings, shape };
  }

  /** 纯文本 → 单条对话的节点 */
  function parsePlainText(text, title) {
    const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
    const blocks = [];
    let cur = null;
    const head = /^\s*(用户|你|我|提问|User|Human|Me|Q)[:：]\s*(.*)$/i;
    const ai = /^\s*(AI|助手|回答|DeepSeek|Assistant|Bot|A)[:：]\s*(.*)$/i;

    for (const line of lines) {
      const hm = line.match(head);
      const am = line.match(ai);
      if (hm) { cur = { role: 'user', text: hm[2] }; blocks.push(cur); }
      else if (am) { cur = { role: 'assistant', text: am[2] }; blocks.push(cur); }
      else if (cur) { cur.text += (cur.text ? '\n' : '') + line; }
      else { blocks.push({ role: 'user', text: line }); cur = blocks[0]; }
    }

    const nodes = blocks
      .filter(b => b.text.trim())
      .map((b, i, all) => ({
        id: 'p' + i,
        parent: i ? 'p' + (i - 1) : null,
        children: i < all.length - 1 ? ['p' + (i + 1)] : [],
        role: b.role,
        text: b.text.trim(),
        time: 0,
        order: i,
      }));

    return {
      id: uid('paste'),
      title: (title || '').trim() || '粘贴导入 ' + new Date().toLocaleDateString('zh-CN'),
      createTime: Math.floor(Date.now() / 1000),
      updateTime: Math.floor(Date.now() / 1000),
      nodes,
      activeNode: nodes.length ? nodes[nodes.length - 1].id : null,
      importedAt: Math.floor(Date.now() / 1000),
      source: 'paste',
    };
  }

  return { parseExport, parsePlainText, extractText, normalizeRole, timeOf, uid };
});
