/* DeepSeek 官方 API 调用（流式）*/
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.DeepApi = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  class ApiError extends Error {
    constructor(message, status, detail) {
      super(message);
      this.name = 'ApiError';
      this.status = status || 0;
      this.detail = detail || '';
    }
  }

  function joinUrl(base, path) {
    return String(base || 'https://api.deepseek.com').replace(/\/+$/, '') + path;
  }

  /**
   * 流式对话。
   * @param {{baseUrl:string, apiKey:string, model:string, messages:Array<{role:string,content:string}>,
   *          signal?:AbortSignal, timeoutMs?:number, onDelta?:(t:string)=>void}} opts
   * @returns {Promise<string>} 完整回复文本
   */
  async function chat(opts) {
    const { baseUrl, apiKey, model, messages, signal, timeoutMs = 120000, onDelta } = opts;
    if (!apiKey) throw new ApiError('缺少 API Key', 0);

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new Error('timeout')), timeoutMs);
    if (signal) {
      if (signal.aborted) ctrl.abort();
      else signal.addEventListener('abort', () => ctrl.abort(), { once: true });
    }

    let res;
    try {
      res = await fetch(joinUrl(baseUrl, '/chat/completions'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + apiKey,
        },
        body: JSON.stringify({ model, messages, stream: true, temperature: 1.0 }),
        signal: ctrl.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      if (err && err.name === 'AbortError') throw new ApiError('请求已取消或超时', 0);
      throw new ApiError(
        '网络请求失败：' + (err && err.message ? err.message : String(err)),
        0,
        location.protocol === 'file:'
          ? '浏览器在 file:// 下会拦截跨域请求。请用 start.cmd 启动本地服务，改从 http://127.0.0.1:8765 打开'
          : 'DeepSeek 官方接口不返回跨域头，浏览器直连一定会被拦。把「设置 → API 地址」恢复成 /api，走本地代理'
      );
    }

    if (!res.ok) {
      clearTimeout(timer);
      let raw = '';
      try { raw = await res.text(); } catch (e) {}
      let parsed = null;
      try { parsed = JSON.parse(raw); } catch (e) {}
      const upstreamMsg = parsed && parsed.error && parsed.error.message ? String(parsed.error.message) : '';
      const upstreamHint = parsed && parsed.error && parsed.error.hint ? String(parsed.error.hint) : '';

      let msg;
      if (res.status === 401) msg = 'API Key 无效或已过期（401）';
      else if (res.status === 402) msg = '账户余额不足（402）';
      else if (res.status === 429) msg = '请求太频繁，被限流了（429）';
      else if (res.status === 501) msg = '本地服务版本过旧（501），重启 start.cmd 再试';
      else if (res.status === 504) msg = upstreamMsg || '本地代理连不上 DeepSeek（504）';
      else if (res.status >= 500) msg = upstreamMsg || ('DeepSeek 服务端错误（' + res.status + '）');
      else msg = upstreamMsg || ('API 返回 ' + res.status);

      const statusHints = {
        401: '检查：首尾空格换行、是否连 "Bearer " 一起粘了、Key 是否已删除、是不是别家的 Key',
        402: '账户余额不足，去 platform.deepseek.com 充值',
        429: '请求频率超限，降低频率或稍后再试',
        504: '本地代理三次尝试都失败，看黑窗里 proxy: 开头的日志',
      };
      let detail = upstreamHint || statusHints[res.status] || '';
      if (!detail && !parsed && raw) detail = raw.slice(0, 300);
      throw new ApiError(msg, res.status, detail.slice(0, 600));
    }

    const ctype = res.headers.get('content-type') || '';
    if (!/text\/event-stream/.test(ctype) || !res.body) {
      const data = await res.json().catch(() => null);
      clearTimeout(timer);
      const text = data && data.choices && data.choices[0] && data.choices[0].message
        ? String(data.choices[0].message.content || '') : '';
      if (text && onDelta) onDelta(text);
      return text;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let full = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payload = trimmed.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          let json;
          try { json = JSON.parse(payload); } catch (e) { continue; }
          const choice = json.choices && json.choices[0];
          const piece = choice && choice.delta && choice.delta.content;
          if (piece) { full += piece; if (onDelta) onDelta(piece); }
        }
      }
    } finally {
      clearTimeout(timer);
      try { reader.releaseLock(); } catch (e) {}
    }

    return full;
  }

  return { chat, ApiError };
});
