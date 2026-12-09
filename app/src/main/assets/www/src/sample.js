/* 内置示例：用来验证解析与分支切换，不联网 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.DeepSample = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const BASE = 1767000000; // 2025-12-29 左右的秒级时间戳

  function build(id, title, turns, currentNode, offset) {
    const mapping = {};
    const t0 = BASE + (offset || 0);
    const ids = turns.map((t, i) => 'n' + (i + 1));
    turns.forEach((t, i) => {
      const nid = ids[i];
      // 没有写 parent 的默认接在上一条后面；显式写 null 才是根
      let parent;
      if (Object.prototype.hasOwnProperty.call(t, 'parent')) parent = t.parent;
      else parent = i ? ids[i - 1] : null;
      mapping[nid] = {
        id: nid,
        parent: parent,
        children: [],
        message: {
          id: nid,
          parent_id: parent,
          type: t.type,
          content: t.content,
          create_time: t0 + i * 37,
        },
      };
    });
    Object.keys(mapping).forEach(k => {
      const p = mapping[k].parent;
      if (p && mapping[p]) mapping[p].children.push(k);
    });
    return {
      id,
      title,
      create_time: t0,
      update_time: t0 + turns.length * 60,
      mapping,
      current_node: currentNode,
    };
  }

  function exportPayload() {
    const novel = build('conv-demo-novel', '长篇小说《雾港》第三章续写', [
      { type: 'REQUEST', content: '帮我续写《雾港》第三章。林昭和船老大在雨夜船舱里对话，他刚发现货单上多了三箱没有登记的货。语气压着来，别煽情。' },
      { type: 'RESPONSE', content: '雨点砸在舱顶，密得像有人在上面撒豆子。\n\n林昭把货单摊在膝盖上，用袖口按了按纸角，那三行字还是没有被水汽吃模糊：\n\n> 木箱三只，未登记，收货人空白。\n\n船老大在对面坐着，没点灯。黑暗里只有他烟袋上那一点红，一明一灭，像在跟谁打暗号。\n\n“你看什么呢。”他问。\n\n“看船。”林昭说，“我这条船，什么时候开始装别人的东西了。”' },
      { type: 'REQUEST', content: '再狠一点，让船老大先动手，但是林昭不还手，只把话说完。' },
      { type: 'RESPONSE', content: '船老大突然站起来，烟袋锅子磕在桌沿，火星子溅到货单上，烫出一个小洞。\n\n“你算什么东西。”\n\n一巴掌下来，林昭的脸偏向一边，耳朵里嗡了一声，像有人隔着水在敲钟。他没动，也没抬手，只是把脸慢慢转回来。\n\n“我算这船上记账的人。”他说，“账上少三箱，靠岸的时候，海关不会先问船老大，先问记账的。”' },
      { type: 'RESPONSE', parent: 'n3', content: '船老大笑了，笑得肩膀一抖一抖，笑到一半忽然停住。\n\n他伸手把林昭的领子揪起来，把人按在舱壁上，木头发出很闷的一声。\n\n“你信不信，我让你连岸都上不去。”\n\n林昭看着他，眼睛没躲。\n\n“你先松手。你一动手，就说明这三箱货你也不知道是谁的。”他说，“那咱们俩现在是一条绳上的。”' },
      { type: 'REQUEST', parent: 'n4', content: '从这里往下接。让船老大松手，最后留一个钩子：舱外有人敲了三下船帮。' },
      { type: 'REQUEST', parent: 'n5', content: '这一版走冷处理：船老大什么都不说，把灯点上，然后让林昭自己看货单背面。' },
    ], 'n6', 0);

    const crawler = {
      id: 'conv-demo-crawler',
      title: 'Python 爬虫 403 排查',
      created_at: BASE + 86400,
      chat_messages: [
        { sender: 'human', text: '我的 requests 爬虫昨天还能跑，今天全部 403。headers 里加了 User-Agent 也没用。' },
        { sender: 'assistant', text: '403 通常不是 UA 的问题，先按顺序排除这几个：\n\n1. **Cookie 过期**：昨天能跑今天 403，最常见就是登录态失效。\n2. **Referer / Origin 校验**：有些站点要求同站来源。\n3. **TLS 指纹**：requests 的 TLS 特征很固定，会被 WAF 识别。\n4. **IP 被限**：换网络或加代理试一下。\n\n最小验证：\n\n```python\nimport requests\n\ns = requests.Session()\ns.headers.update({\n    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ...",\n    "Referer": "https://example.com/list",\n    "Accept-Language": "zh-CN,zh;q=0.9",\n})\n\nr = s.get("https://example.com/api/list", timeout=15)\nprint(r.status_code, r.headers.get("server"))\nprint(r.text[:300])\n```\n\n如果换 `curl_cffi`（`impersonate="chrome"`）就通了，那基本就是 TLS 指纹问题。' },
        { sender: 'human', text: '换成 curl_cffi 真的通了。那 requests 是不是就没法用了？' },
        { sender: 'assistant', text: '能用的场景还是大多数，只是遇到带 WAF 的站点会吃亏。给你一个判断标准：\n\n| 现象 | 结论 |\n| --- | --- |\n| 只改 UA 就好 | 服务器只做粗校验 |\n| 换 UA 无效、换 IP 有效 | 按 IP 限流，上代理池 |\n| 换 UA/IP 都无效、换 TLS 库有效 | 指纹识别，用 curl_cffi 或 Playwright |\n\n顺带提醒：并发别超过目标站 robots 和实际承受能力，403 有时候就是它在保护自己。' },
      ],
    };

    const thesis = build('conv-demo-thesis', '文献综述润色（第三章）', [
      { type: 'REQUEST', content: '帮我润色这段文献综述，学术一点，别用「很多研究表明」这种。' },
      { type: 'RESPONSE', content: '原句：\n\n> 很多研究表明，短视频使用与青少年注意力水平下降有关。\n\n润色后：\n\n> 既有实证研究在短视频使用与青少年持续注意力之间的关系上已形成较为一致的负向关联证据（如 Zhang et al., 2023；李等，2024），但在因果方向与剂量效应上仍存在分歧。\n\n三点改写说明：把「很多研究」替换为带出处的「既有实证研究」；把「有关」替换为可检验的「负向关联」；补一句分歧，避免单向断言。' },
      { type: 'REQUEST', content: '那如果我只找到两篇支持这个说法的文献，会不会太薄？' },
      { type: 'RESPONSE', content: '两篇确实偏薄，但不需要硬凑数量，换成「分层陈述」会更稳：\n\n1. **主流证据**：2 篇直接支持，明确写出来。\n2. **相邻证据**：找探讨「屏幕时间—执行功能」的文献，作为间接支持。\n3. **反例**：主动列 1 篇结论不一致的，说明测量口径差异（自评 vs. 行为任务）。\n\n审稿人通常不要求「多」，而是要求「你知不知道自己证据的边界」。' },
    ], 'n4', 172800);

    return [novel, crawler, thesis];
  }

  return { exportPayload };
});
