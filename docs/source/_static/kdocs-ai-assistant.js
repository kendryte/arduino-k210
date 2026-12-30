/*
 * AI 助手（小K）：Sphinx 文档站（本项目 k230_rtos_sdk_docs）的自建对话
 * 界面，直接调用独立部署的 kbot 服务 /api/chat 等接口（和 bbs-frontend /
 * incubator-answer 两个站点共用同一套后端，详见 bbs-frontend 仓库
 * docs/站点对接文档.md）。
 *
 * 背景：最初用 kbot 官方 widget.js（<script src=".../static/widget.js">
 * 一行接入）验证过可行性，但 widget.js 自带的悬浮按钮是纯 SVG 绘制的
 * 简单机器人图标，和 bbs-frontend / incubator-answer 两站已经统一使用
 * 的 AI.gif/AI-still.png 真实机器人素材、以及整体消息气泡排版风格不
 * 一致，widget.js 运行在 Shadow DOM 里且是独立部署服务（10.10.1.22:8810）
 * 自带的脚本、不在本仓库维护范围内，无法直接改它的图标和样式。因此改为
 * 方式B（自建界面，直接调 /api/chat + /api/sessions），本文件参照
 * incubator-answer 的 ui/src/components/AIAssistant/ 下各 hooks 的
 * 业务逻辑用原生 JS 重新实现（本项目是纯静态 Sphinx 站，没有
 * npm/构建流程，不能直接搬 React/Vue 组件代码）。
 *
 * 上下文(chip/sdk)不在本文件里写死，而是从 window.KDOCS_AI_FIXED_CONTEXT
 * 读取（由 _templates/layout.html 根据各项目 conf.py 里 html_context
 * 配置的 kdocs_ai_chip/kdocs_ai_sdk 注入，见该文件注释）。本文件会被
 * 同步到共享模板仓库 web-docs-builder，分发给 k230_canmv_docs/
 * k230_rtos_sdk_docs/k230_linux_sdk_docs/k230_docs 四个文档项目共用，
 * 各项目通过自己的 conf.py 配置固定的 chip/sdk，没有配置的项目（比如
 * 内容跨多个 SDK 的综合站点）则留空，退回按 page（当前页面URL）由
 * 服务端自动判断（和 bbs-frontend 的 buildRequestContext() 做法一致）。
 *
 * 依赖的第三方库直接复用 kbot 服务自带的 vendor 静态资源
 * （10.10.1.22:8810/static/vendor/），不在本项目重复引入/打包一份：
 * marked（markdown）、DOMPurify（HTML清洗）、highlight.js（代码高亮）、
 * KaTeX（公式）。版本始终和 kbot 服务端保持一致，不需要本项目单独升级。
 */
(function () {
  "use strict";

  // 早期占位接口：脚本是 defer 加载的，而真正的 init() 要等三方依赖
  // （marked/DOMPurify等）异步加载完才会执行，中间有一段空档期。如果
  // 用户在这段时间就点了导航栏"问小K"按钮（_templates/nav.html 调用
  // window.kdocsAI.open()/ask()），这里先占位接收调用、记下来，等下面
  // init() 真正跑完后在文件末尾回放，调用方不需要关心这个时序问题。
  var pendingCalls = [];
  window.kdocsAI = {
    open: function () { pendingCalls.push(["open"]); },
    close: function () { pendingCalls.push(["close"]); },
    ask: function (question) { pendingCalls.push(["ask", question]); },
  };

  var API = "http://10.10.1.22:8810";
  var VENDOR = API + "/static/vendor/";

  var STORAGE_SESSION_ID = "kdocsAI.sessionId";
  var STORAGE_ANON_ID = "kdocsAI.anonId";
  var STORAGE_HINT_SEEN = "kdocsAI.hintSeen";

  // 图标路径不能写死成 "/_static/img/ai/..." 这种站点根目录绝对路径：
  // 本文件通过共享模板仓库 web-docs-builder 分发给 k230_canmv_docs/
  // k230_rtos_sdk_docs/k230_linux_sdk_docs/k230_docs 四个文档项目共用，
  // 而这四个项目实际上线时各自挂在不同的子路径下（如
  // /k230_rtos/zh/<version>/、/k230_canmv/zh/<version>/ 等，还可能有
  // sphinx-multiversion 带来的多级版本路径），任何写死的前缀都只对其中
  // 一个项目生效。这里改成从当前 <script> 标签本身的 src 动态算出
  // "_static/" 所在的基准目录，和页面里 `pathto('_static/...')` 生成的
  // 相对路径原理一致，各项目/各版本/各子目录深度下都能正确定位到同一份
  // _static 目录。
  var SCRIPT_BASE = (function () {
    var cur = document.currentScript;
    if (!cur) {
      // 极少数浏览器/场景下 document.currentScript 不可用时的兜底：
      // 按约定文件名找到自己的 <script> 标签。
      var scripts = document.getElementsByTagName("script");
      for (var i = scripts.length - 1; i >= 0; i--) {
        if (/kdocs-ai-assistant\.js(\?.*)?$/.test(scripts[i].src)) {
          cur = scripts[i];
          break;
        }
      }
    }
    // cur.src 是浏览器解析好的绝对 URL（形如 http://host/k230_rtos/zh/
    // dev/94/_static/kdocs-ai-assistant.js），去掉文件名部分就是 _static/
    // 所在目录的绝对路径，图标直接拼接在它下面。
    return cur ? cur.src.replace(/[^/]*$/, "") : "";
  })();

  var ICON_GIF = SCRIPT_BASE + "img/ai/AI.gif";
  var ICON_STILL = SCRIPT_BASE + "img/ai/AI-still.png";

  // ------------------------------------------------------------------ utils

  function el(tag, cls, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }

  function genAnonId() {
    if (window.crypto && window.crypto.randomUUID) {
      return window.crypto.randomUUID().replace(/-/g, "");
    }
    return "anon" + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
  }

  function getAnonId() {
    try {
      var id = localStorage.getItem(STORAGE_ANON_ID);
      if (!id) {
        id = genAnonId();
        localStorage.setItem(STORAGE_ANON_ID, id);
      }
      return id;
    } catch (e) {
      return genAnonId();
    }
  }

  function buildHeaders() {
    var headers = {};
    var anonId = getAnonId();
    if (anonId) headers["X-Kbot-User"] = anonId;
    return headers;
  }

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = src;
      s.onload = resolve;
      s.onerror = reject;
      document.head.appendChild(s);
    });
  }

  function addStylesheet(href) {
    var l = document.createElement("link");
    l.rel = "stylesheet";
    l.href = href;
    document.head.appendChild(l);
  }

  function loadDeps() {
    addStylesheet(VENDOR + "katex/katex.min.css");
    addStylesheet(VENDOR + "highlight-github-dark.min.css");
    var jobs = [];
    if (!window.marked) jobs.push(loadScript(VENDOR + "marked.umd.js"));
    if (!window.DOMPurify) jobs.push(loadScript(VENDOR + "purify.min.js"));
    if (!window.hljs) jobs.push(loadScript(VENDOR + "highlight.min.js")["catch"](function () {}));
    if (!window.katex) jobs.push(loadScript(VENDOR + "katex/katex.min.js")["catch"](function () {}));
    return Promise.all(jobs);
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy") ? resolve() : reject(new Error("copy failed"));
      } catch (e) {
        reject(e);
      } finally {
        document.body.removeChild(ta);
      }
    });
  }

  // ------------------------------------------------------------------ SSE 解析

  function parseSSEEvent(block) {
    var lines = block.split("\n");
    var ev = "", data = "";
    lines.forEach(function (line) {
      if (line.indexOf("event:") === 0) {
        ev = line.slice(6).trim();
      } else if (line.indexOf("data:") === 0) {
        data += (data ? "\n" : "") + line.slice(5).trim();
      }
    });
    if (!ev || !data) return null;
    return { event: ev, data: data };
  }

  function splitSSEBuffer(buffer) {
    var parts = buffer.split("\n\n");
    var rest = parts.pop() || "";
    return { events: parts, rest: rest };
  }

  // ------------------------------------------------------------------ markdown 渲染

  var CODE_MARK = "\uE000";
  var FENCE_RE = /(^|\n)(```|~~~)[^\n]*\n[\s\S]*?(?:\n\2[^\n]*|$)/g;
  var INLINE_CODE_RE = /`[^`\n]+`/g;

  function renderMath(tex, display) {
    if (!window.katex) return escapeHtml(display ? "$$" + tex + "$$" : "$" + tex + "$");
    try {
      return window.katex.renderToString(tex, {
        displayMode: display,
        throwOnError: false,
        output: "htmlAndMathml",
        trust: false,
      });
    } catch (e) {
      return escapeHtml(tex);
    }
  }

  function renderMarkdown(md) {
    if (!md) return "";
    var codes = [], maths = [];
    function keepCode(m) {
      codes.push(m);
      return CODE_MARK + (codes.length - 1) + CODE_MARK;
    }
    function keepMath(tex, display) {
      maths.push({ tex: tex.trim(), display: display });
      var id = maths.length - 1;
      return display ? "\n\nKDOCSMATHD" + id + "X\n\n" : "KDOCSMATHI" + id + "X";
    }
    var src = md.replace(FENCE_RE, keepCode).replace(INLINE_CODE_RE, keepCode);
    src = src
      .replace(/\$\$([\s\S]+?)\$\$/g, function (m, t) { return keepMath(t, true); })
      .replace(/\\\[([\s\S]+?)\\\]/g, function (m, t) { return keepMath(t, true); })
      .replace(/\\\(([\s\S]+?)\\\)/g, function (m, t) { return keepMath(t, false); })
      .replace(/(^|[^\\$\w])\$([^\s$](?:[^$\n]*?[^\s$])?)\$(?![\w$])/g, function (m, pre, t) {
        return pre + keepMath(t, false);
      });
    src = src.replace(new RegExp(CODE_MARK + "(\\d+)" + CODE_MARK, "g"), function (m, i) {
      return codes[+i];
    });
    if (!window.marked || !window.DOMPurify) {
      // 依赖还没加载完时的降级：原样转义展示，避免整段消息空白
      return "<p>" + escapeHtml(md) + "</p>";
    }
    var html = window.DOMPurify.sanitize(window.marked.parse(src, { breaks: true, gfm: true }), {
      ADD_ATTR: ["target"],
    });
    return html
      .replace(/<p>\s*KDOCSMATHD(\d+)X\s*<\/p>/g, function (m, i) { return renderMath(maths[+i].tex, true); })
      .replace(/KDOCSMATH([DI])(\d+)X/g, function (m, kind, i) { return renderMath(maths[+i].tex, kind === "D"); });
  }

  // 代码块：加语言标签 + 复制按钮 + 高亮
  function decorateCode(container) {
    var pres = container.querySelectorAll("pre > code");
    Array.prototype.forEach.call(pres, function (code) {
      var pre = code.parentNode;
      if (pre.parentNode.classList && pre.parentNode.classList.contains("kdocs-ai-code")) return;
      var lang = ((code.className.match(/language-([\w+#.-]+)/) || [])[1] || "").toLowerCase();
      var wrap = el("div", "kdocs-ai-code");
      var head = el("div", "kdocs-ai-code-head");
      var btn = el("button", "kdocs-ai-copy", "复制");
      head.appendChild(el("span", null, escapeHtml(lang || "code")));
      head.appendChild(btn);
      pre.parentNode.insertBefore(wrap, pre);
      wrap.appendChild(head);
      wrap.appendChild(pre);
      var raw = code.textContent;
      btn.onclick = function () {
        copyText(raw).then(function () {
          btn.textContent = "已复制 ✓";
          btn.classList.add("is-ok");
          setTimeout(function () {
            btn.textContent = "复制";
            btn.classList.remove("is-ok");
          }, 1600);
        }, function () {
          btn.textContent = "复制失败";
        });
      };
      if (window.hljs && (!lang || window.hljs.getLanguage(lang))) {
        try { window.hljs.highlightElement(code); } catch (e) { /* 纯文本展示也可接受 */ }
      }
    });
    Array.prototype.forEach.call(container.querySelectorAll("a"), function (a) {
      a.target = "_blank";
      a.rel = "noopener";
    });
  }

  // 正文里的 [1]/[1][2]/【1】 角标 -> 可点击链接到来源列表
  function linkCitations(root, sources) {
    var byN = {};
    sources.forEach(function (s) { byN[s.n] = s; });
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    var nodes = [], n;
    while ((n = walker.nextNode())) {
      var p = n.parentNode;
      if (/[\[【]\d+[\]】]/.test(n.nodeValue) && !(p.closest && p.closest("code,pre,a,.katex"))) {
        nodes.push(n);
      }
    }
    nodes.forEach(function (node) {
      var frag = document.createDocumentFragment();
      var last = 0, text = node.nodeValue, m;
      var re = /[\[【](\d+)[\]】]/g;
      while ((m = re.exec(text))) {
        var src = byN[+m[1]];
        if (!src) continue;
        frag.appendChild(document.createTextNode(text.slice(last, m.index)));
        var a = el("a", "kdocs-ai-citation", m[1]);
        if (/^https?:/.test(src.url)) {
          a.href = src.url;
          a.target = "_blank";
          a.rel = "noopener";
        }
        a.title = src.title;
        frag.appendChild(a);
        last = re.lastIndex;
      }
      frag.appendChild(document.createTextNode(text.slice(last)));
      node.parentNode.replaceChild(frag, node);
    });
  }

  // ------------------------------------------------------------------ 机器人头像 SVG（用户消息的通用人形图标）

  var USER_AVATAR_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></svg>';

  // ------------------------------------------------------------------ 主体

  function init(cfg) {
    var host = el("div", "kdocs-ai-root");
    document.body.appendChild(host);

    var visible = false, expanded = false, historyOpen = false;
    var sessionId = "";
    try { sessionId = sessionStorage.getItem(STORAGE_SESSION_ID) || ""; } catch (e) {}
    var busy = false, controller = null, seq = 0;
    var lastDetectedProfile = null;

    // ---- 悬浮按钮 ----
    var triggerWrapper = el("div", "kdocs-ai-trigger-wrapper");
    var showHint = false;
    try { showHint = !localStorage.getItem(STORAGE_HINT_SEEN); } catch (e) { showHint = true; }
    var hint = null;
    if (showHint) {
      hint = el("div", "kdocs-ai-trigger-hint", "有问题？问问 小K");
      triggerWrapper.appendChild(hint);
      setTimeout(dismissHint, 8000);
    }
    function dismissHint() {
      if (hint && hint.parentNode) {
        hint.parentNode.removeChild(hint);
        hint = null;
      }
      try { localStorage.setItem(STORAGE_HINT_SEEN, "1"); } catch (e) {}
    }

    var triggerBtn = el("button", "kdocs-ai-trigger");
    triggerBtn.type = "button";
    triggerBtn.title = "问小K";
    var triggerInner = el("span", "kdocs-ai-trigger-inner");
    var gifImg = el("img", "kdocs-ai-bot-icon kdocs-ai-bot-gif");
    gifImg.src = ICON_GIF; gifImg.alt = ""; gifImg.setAttribute("aria-hidden", "true");
    var stillImg = el("img", "kdocs-ai-bot-icon kdocs-ai-bot-still");
    stillImg.src = ICON_STILL; stillImg.alt = ""; stillImg.setAttribute("aria-hidden", "true");
    stillImg.style.display = "none";
    triggerInner.appendChild(gifImg);
    triggerInner.appendChild(stillImg);
    triggerBtn.appendChild(triggerInner);
    triggerBtn.addEventListener("mouseenter", function () {
      gifImg.style.display = "none"; stillImg.style.display = "block";
    });
    triggerBtn.addEventListener("mouseleave", function () {
      gifImg.style.display = "block"; stillImg.style.display = "none";
    });
    triggerWrapper.appendChild(triggerBtn);
    host.appendChild(triggerWrapper);

    // 窄屏遮罩
    var overlay = el("div", "kdocs-ai-overlay");
    host.appendChild(overlay);

    // ---- 面板：贴右边缘、占满屏幕高度的侧边栏（对齐 bbs-frontend
    // .ai-assistant-panel 结构），头部无头像图标，历史会话是从头部
    // 右侧按钮下拉展开的浮层（不是侧边栏），这些都是和 bbs-frontend
    // 保持一致的关键结构差异点（之前版本错误参照了 kbot widget.js 的
    // 布局）。 ----
    var panel = el("div", "kdocs-ai-panel");
    panel.setAttribute("role", "dialog");
    panel.innerHTML =
      '<div class="kdocs-ai-header">' +
      '<div class="kdocs-ai-header-main">' +
      '<span class="kdocs-ai-title">小K</span>' +
      '<span class="kdocs-ai-subtitle">Kendryte产品使用和开发问题，直接问我</span>' +
      "</div>" +
      '<div class="kdocs-ai-header-actions">' +
      '<div class="kdocs-ai-history-wrapper">' +
      '<button type="button" class="kdocs-ai-hbtn kdocs-ai-hist-btn" title="历史对话">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v5h5"/><path d="M3.05 13A9 9 0 1 0 6 5.3L3 8"/><path d="M12 7v5l4 2"/></svg>' +
      "</button>" +
      '<div class="kdocs-ai-history-panel">' +
      '<div class="kdocs-ai-history-panel-title">历史对话</div>' +
      '<div class="kdocs-ai-history-list"></div>' +
      "</div>" +
      "</div>" +
      '<button type="button" class="kdocs-ai-hbtn kdocs-ai-new-btn" title="新对话">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14"/></svg>' +
      "</button>" +
      '<button type="button" class="kdocs-ai-hbtn kdocs-ai-expand-btn" title="放大">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/></svg>' +
      "</button>" +
      '<button type="button" class="kdocs-ai-hbtn kdocs-ai-close-btn" title="关闭">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6L6 18M6 6l12 12"/></svg>' +
      "</button>" +
      "</div>" +
      "</div>" +
      '<div class="kdocs-ai-msgs"></div>' +
      '<div class="kdocs-ai-footer-wrapper">' +
      '<div class="kdocs-ai-input-wrap">' +
      '<textarea rows="1" placeholder="输入你的问题，Enter 发送，Shift+Enter 换行" maxlength="4000"></textarea>' +
      '<button type="button" class="kdocs-ai-send">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>' +
      "</button>" +
      "</div>" +
      '<div class="kdocs-ai-footer">内容由 AI 基于官方文档与开发者社区资料生成，仅供参考</div>' +
      "</div>";
    host.appendChild(panel);

    var msgsBox = panel.querySelector(".kdocs-ai-msgs");
    var input = panel.querySelector("textarea");
    var sendBtn = panel.querySelector(".kdocs-ai-send");
    var historyPanelEl = panel.querySelector(".kdocs-ai-history-panel");
    var historyList = panel.querySelector(".kdocs-ai-history-list");

    function scrollToBottom() {
      msgsBox.scrollTop = msgsBox.scrollHeight;
    }

    function toast(text) {
      var t = el("div", "kdocs-ai-toast", escapeHtml(text));
      panel.appendChild(t);
      setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 1500);
    }

    // ---- 打开 / 关闭：默认以放大态打开，和 bbs-frontend/incubator-answer
    // 两站行为一致，用户可随时点右上角按钮收起为侧边栏宽度。 ----
    function setOpen(v) {
      visible = v;
      panel.classList.toggle("is-open", v);
      overlay.classList.toggle("is-visible", v);
      if (v) {
        dismissHint();
        if (!expanded) setExpanded(true);
        setTimeout(function () { input.focus(); }, 150);
      } else {
        closeHistory();
      }
    }
    function setExpanded(v) {
      expanded = v;
      panel.classList.toggle("is-expanded", v);
      var btn = panel.querySelector(".kdocs-ai-expand-btn");
      btn.title = v ? "缩小" : "放大";
      btn.innerHTML = v
        ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3v6H3"/><path d="M21 9h-6V3"/><path d="M3 21l7-7"/><path d="M21 3l-7 7"/><path d="M15 21v-6h6"/><path d="M3 15v6h6"/></svg>'
        : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/></svg>';
    }

    triggerBtn.onclick = function () { setOpen(!visible); };
    overlay.onclick = function () { setOpen(false); };
    panel.querySelector(".kdocs-ai-close-btn").onclick = function () { setOpen(false); };
    panel.querySelector(".kdocs-ai-expand-btn").onclick = function () { setExpanded(!expanded); };
    panel.querySelector(".kdocs-ai-new-btn").onclick = function () { startNewConversation(); };
    panel.querySelector(".kdocs-ai-hist-btn").onclick = function (e) { e.stopPropagation(); toggleHistory(); };
    document.addEventListener("click", function (e) {
      if (historyOpen && !historyPanelEl.contains(e.target) && e.target !== panel.querySelector(".kdocs-ai-hist-btn")) {
        closeHistory();
      }
    });

    // ---- 欢迎语 + 示例问题：纯文字提示 + 竖排示例卡片列表（对齐
    // bbs-frontend 的 .ai-assistant-empty 结构，不是对话气泡形式的
    // greeting，这点和 kbot widget.js 的设计不同）。 ----
    function renderWelcome() {
      msgsBox.innerHTML = "";
      var empty = el("div", "kdocs-ai-empty");
      var hint = el("p", null, escapeHtml(cfg.hint));
      empty.appendChild(hint);
      if (cfg.questions && cfg.questions.length) {
        var examples = el("div", "kdocs-ai-examples");
        cfg.questions.forEach(function (q) {
          var c = el("button", "kdocs-ai-example");
          c.type = "button";
          c.textContent = q;
          c.onclick = function () { ask(q); };
          examples.appendChild(c);
        });
        empty.appendChild(examples);
      }
      msgsBox.appendChild(empty);
    }

    // 机器人头像 SVG：和 bbs-frontend 消息列表、悬浮按钮用的同一份内嵌
    // SVG 图标保持一致的视觉语言（蓝色渐变机器人），而不是直接贴
    // AI-still.png 图片（那张图是悬浮按钮专用的大尺寸品牌素材，用在
    // 28px 的小头像上观感不对）。
    var BOT_AVATAR_SVG =
      '<svg viewBox="0 0 64 64" aria-hidden="true">' +
      '<defs><linearGradient id="kdocs-ai-avatar-bg" x1="0" y1="0" x2="1" y2="1">' +
      '<stop offset="0" stop-color="#037dd6"/><stop offset="1" stop-color="#249ee8"/></linearGradient></defs>' +
      '<line x1="32" y1="5" x2="32" y2="13" stroke="#4DBA87" stroke-width="3" stroke-linecap="round"/>' +
      '<circle cx="32" cy="5" r="3.5" fill="#4DBA87"/>' +
      '<rect x="9" y="13" width="46" height="38" rx="12" fill="url(#kdocs-ai-avatar-bg)"/>' +
      '<rect x="4" y="26" width="5" height="12" rx="2.5" fill="#037dd6"/><rect x="55" y="26" width="5" height="12" rx="2.5" fill="#037dd6"/>' +
      '<rect x="16" y="22" width="32" height="20" rx="8" fill="#002d5c"/>' +
      '<circle cx="25" cy="32" r="4" fill="#4DBA87"/><circle cx="39" cy="32" r="4" fill="#4DBA87"/>' +
      '<rect x="24" y="55" width="16" height="4" rx="2" fill="#249ee8"/></svg>';

    function addRow(who, html) {
      var row = el("div", "kdocs-ai-row is-" + who);
      var avatar = el("div", "kdocs-ai-avatar is-" + who);
      if (who === "bot") {
        avatar.innerHTML = BOT_AVATAR_SVG;
      } else {
        avatar.innerHTML = USER_AVATAR_SVG;
      }
      var col = el("div", "kdocs-ai-col");
      var bubble = el("div", "kdocs-ai-bubble", html);
      col.appendChild(bubble);
      row.appendChild(avatar);
      row.appendChild(col);
      msgsBox.appendChild(row);
      scrollToBottom();
      return bubble;
    }

    function setBusy(b) {
      busy = b;
      sendBtn.classList.toggle("is-stop", b);
      sendBtn.innerHTML = b
        ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>'
        : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>';
    }

    // ---- 引用来源 ----
    function showSources(bubble, sources) {
      if (!sources || !sources.length) return;
      var uncited = sources.some(function (s) { return s.uncited; });
      var box = el("div", "kdocs-ai-sources" + (uncited ? "" : ""));
      var title = el("div", "kdocs-ai-sources-title" + (uncited ? " is-uncited" : ""),
        uncited ? "可能相关的资料（回答未直接引用，请以官方文档为准）" : "参考资料");
      box.appendChild(title);
      var seen = {};
      sources.forEach(function (s) {
        if (seen[s.url]) { seen[s.url].nums.push(s.n); return; }
        var a = el("a", "kdocs-ai-source");
        if (/^https?:/.test(s.url)) { a.href = s.url; a.target = "_blank"; a.rel = "noopener"; }
        var nEl = el("span", "kdocs-ai-source-n");
        var t = el("span");
        var titleEl = el("span"); titleEl.textContent = s.title;
        var meta = el("span", "kdocs-ai-source-meta");
        meta.textContent = (s.section ? " · " + s.section : "") + (s.version && s.version !== "main" ? " · " + s.version : "");
        t.appendChild(titleEl); t.appendChild(meta);
        if (s.legacy) t.appendChild(el("span", "kdocs-ai-tag", "旧版本"));
        if (s.forum) t.appendChild(el("span", "kdocs-ai-tag", "社区帖子"));
        a.appendChild(nEl); a.appendChild(t);
        box.appendChild(a);
        seen[s.url] = { nums: [s.n], el: nEl };
      });
      Object.keys(seen).forEach(function (u) {
        seen[u].el.textContent = "[" + seen[u].nums.join("][") + "]";
      });
      bubble.appendChild(box);
    }

    // ---- 操作栏（复制/反馈/去社区） ----
    var REASONS = [["wrong", "答案有误"], ["unsolved", "没解决我的问题"], ["irrelevant", "答非所问"], ["too_long", "太长或不清楚"], ["other", "其他"]];

    function addActions(bubble, md, question, messageId) {
      var bar = el("div", "kdocs-ai-actions");
      var copyBtn = el("button", "kdocs-ai-act", "复制回答");
      copyBtn.type = "button";
      copyBtn.onclick = function () {
        copyText(md).then(function () { toast("已复制回答"); }, function () { toast("复制失败"); });
      };
      bar.appendChild(copyBtn);

      if (messageId && cfg.feedback) {
        var upBtn = el("button", "kdocs-ai-act", "👍 有帮助");
        var downBtn = el("button", "kdocs-ai-act", "👎 没帮助");
        upBtn.type = "button"; downBtn.type = "button";
        var vote = null, form = null;
        function send(rating, reason, comment) {
          return fetch(API + "/api/feedback", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ message_id: messageId, rating: rating, reason: reason || null, comment: comment || null }),
          }).then(function (r) { if (!r.ok) throw new Error(); return r.json(); });
        }
        function mark() {
          upBtn.classList.toggle("is-active", vote === "up");
          downBtn.classList.toggle("is-active", vote === "down");
        }
        upBtn.onclick = function () {
          var next = vote === "up" ? null : "up";
          send(next).then(function () {
            vote = next; mark();
            if (form) { form.remove(); form = null; }
            if (next) toast("感谢反馈！");
          }, function () { toast("反馈失败，请稍后再试"); });
        };
        downBtn.onclick = function () {
          if (vote === "down") {
            send(null).then(function () { vote = null; mark(); if (form) { form.remove(); form = null; } });
            return;
          }
          send("down").then(function () { vote = "down"; mark(); }, function () { toast("反馈失败，请稍后再试"); });
          if (form) return;
          form = buildFeedbackForm(function (reason, comment) {
            return send("down", reason, comment).then(function () { vote = "down"; mark(); });
          }, question);
          bar.parentNode.appendChild(form);
          scrollToBottom();
        };
        bar.appendChild(upBtn);
        bar.appendChild(downBtn);
      }

      if (cfg.ask_url) {
        var forumBtn = el("button", "kdocs-ai-act", "没解决？到社区提问");
        forumBtn.type = "button";
        forumBtn.onclick = function () { askForum(question); };
        bar.appendChild(forumBtn);
      }
      bubble.parentNode.appendChild(bar);
    }

    function buildFeedbackForm(submit, question) {
      var box = el("div", "kdocs-ai-fb-form", "<div>哪里不满意？（可选）</div>");
      var reason = null;
      var chips = el("div", "kdocs-ai-fb-reasons");
      REASONS.forEach(function (r) {
        var c = el("button", "kdocs-ai-fb-reason");
        c.type = "button"; c.textContent = r[1];
        c.onclick = function () {
          reason = reason === r[0] ? null : r[0];
          Array.prototype.forEach.call(chips.children, function (x) { x.classList.remove("is-active"); });
          if (reason) c.classList.add("is-active");
        };
        chips.appendChild(c);
      });
      var ta = el("textarea");
      ta.placeholder = "补充说明（可选，最多500字）";
      ta.maxLength = 500;
      var row = el("div", "kdocs-ai-fb-row");
      var ok = el("button", "kdocs-ai-btn", "提交");
      var forum = el("button", "kdocs-ai-btn is-ghost", "到社区提问");
      ok.type = "button"; forum.type = "button";
      ok.onclick = function () {
        ok.disabled = true;
        submit(reason, ta.value.trim()).then(function () {
          box.innerHTML = "";
          box.appendChild(el("div", "kdocs-ai-fb-thanks", "感谢反馈，我们会据此改进。"));
          var r2 = el("div", "kdocs-ai-fb-row");
          var f2 = el("button", "kdocs-ai-btn", "到社区提问");
          f2.type = "button";
          f2.onclick = function () { askForum(question); };
          r2.appendChild(f2);
          box.appendChild(r2);
        }, function () { ok.disabled = false; toast("提交失败，请稍后再试"); });
      };
      forum.onclick = function () { askForum(question); };
      row.appendChild(ok); row.appendChild(forum);
      box.appendChild(chips); box.appendChild(ta); box.appendChild(row);
      return box;
    }

    function askForum(question) {
      var text = question + (lastDetectedProfile && lastDetectedProfile.label ? "\n\n（芯片 / SDK：" + lastDetectedProfile.label + "）" : "");
      var go = function () { window.open(cfg.ask_url, "_blank", "noopener"); };
      copyText(text).then(function () { toast("问题已复制，请在社区提问页粘贴"); go(); }, go);
    }

    // ---- 反问选项 / 推荐追问：有 title 参数的是推荐追问(浅灰卡片，对齐
    // bbs-frontend .ai-assistant-suggest)，没有的是反问(白底蓝边框，对齐
    // .ai-assistant-clarify)，两者样式不同，不能共用同一个外层 class。 ----
    function showOptions(options, title) {
      var chips = el("div", title ? "kdocs-ai-suggest" : "kdocs-ai-clarify");
      if (title) chips.appendChild(el("div", "kdocs-ai-suggest-title", escapeHtml(title)));
      options.forEach(function (o) {
        var c = el("button", "kdocs-ai-chip");
        c.type = "button"; c.textContent = o.label;
        c.onclick = function () { if (!busy) { chips.remove(); ask(o.value); } };
        chips.appendChild(c);
      });
      msgsBox.appendChild(chips);
      scrollToBottom();
    }
    function clearOptions() {
      Array.prototype.forEach.call(msgsBox.querySelectorAll(".kdocs-ai-clarify"), function (n) { n.remove(); });
    }

    // ---- 发起提问（SSE 流式） ----
    // chip/sdk 优先读取 window.KDOCS_AI_FIXED_CONTEXT（由各项目 conf.py
    // 配置、layout.html 注入），没有配置时只传 page，交给服务端根据
    // URL 自行判断（四个文档项目共用同一份脚本，各自的芯片/SDK不同，
    // 不能在这里写死）。
    function requestContext() {
      var ctx = { page: window.location.href };
      var fixed = window.KDOCS_AI_FIXED_CONTEXT;
      if (fixed && fixed.chip) {
        ctx.chip = fixed.chip;
        if (fixed.sdk) ctx.sdk = fixed.sdk;
      }
      return ctx;
    }

    function ask(question) {
      question = (question || "").trim();
      if (busy || !question) return;
      if (controller) controller.abort();
      var mine = ++seq;
      clearOptions();
      var welcomeBox = msgsBox.querySelector(".kdocs-ai-empty");
      if (welcomeBox) welcomeBox.remove();

      addRow("user", escapeHtml(question));
      var bubble = addRow("bot", '<div class="kdocs-ai-typing"><i></i><i></i><i></i></div>');

      var md = "", sources = [], options = [], frame = 0, finished = false, mdBox = null, done = null, finalized = false, messageId = "";

      function paint() {
        frame = 0;
        if (finished) return;
        if (!mdBox) { bubble.innerHTML = ""; mdBox = el("div", "kdocs-ai-md"); bubble.appendChild(mdBox); }
        mdBox.innerHTML = renderMarkdown(md);
        scrollToBottom();
      }
      function finalPaint() {
        if (frame) cancelAnimationFrame(frame);
        paint();
        finished = true;
      }
      function finalize() {
        if (finalized) return;
        finalized = true;
        finalPaint();
        if (mdBox) {
          decorateCode(mdBox);
          linkCitations(mdBox, sources);
          showSources(bubble, sources);
          if (md && !options.length && !(done && done.scope === "small_talk")) {
            addActions(bubble, md, question, messageId);
          }
        }
        if (options.length) showOptions(options);
        if (done && done.profile) lastDetectedProfile = done.profile;
        setBusy(false);
        scrollToBottom();
        input.focus();
        if (historyOpen) loadHistoryList();
      }
      function failed(message) {
        if (frame) cancelAnimationFrame(frame);
        finished = true; finalized = true; mdBox = null;
        bubble.classList.add("is-error");
        bubble.textContent = message || "网络异常，请稍后再试";
        var bar = el("div", "kdocs-ai-actions");
        var retryBtn = el("button", "kdocs-ai-retry", "↻ 重试");
        retryBtn.type = "button";
        retryBtn.onclick = function () {
          if (busy) return;
          var row = bubble.closest(".kdocs-ai-row");
          var userRow = row.previousElementSibling;
          row.remove();
          if (userRow && userRow.classList.contains("is-user")) userRow.remove();
          ask(question);
        };
        bar.appendChild(retryBtn);
        bubble.parentNode.appendChild(bar);
        setBusy(false);
        scrollToBottom();
      }

      setBusy(true);
      var ctl = controller = new AbortController();

      fetch(API + "/api/chat", {
        method: "POST",
        headers: Object.assign({ "Content-Type": "application/json" }, buildHeaders()),
        signal: ctl.signal,
        body: JSON.stringify({
          message: question,
          session_id: sessionId || undefined,
          context: requestContext(),
        }),
      }).then(function (res) {
        if (!res.ok) {
          return res.json()["catch"](function () { return {}; }).then(function (err) {
            var e = new Error(err.error || err.detail || "服务暂时不可用（" + res.status + "）");
            throw e;
          });
        }
        var reader = res.body.getReader();
        var decoder = new TextDecoder();
        var buffer = "";

        function pump() {
          return reader.read().then(function (r) {
            if (r.done) return;
            buffer += decoder.decode(r.value, { stream: true });
            var split = splitSSEBuffer(buffer);
            buffer = split.rest;
            split.events.forEach(function (block) {
              var parsed = parseSSEEvent(block);
              if (!parsed) return;
              var data;
              if (parsed.event === "meta") {
                data = JSON.parse(parsed.data);
                if (data.session_id) { sessionId = data.session_id; try { sessionStorage.setItem(STORAGE_SESSION_ID, sessionId); } catch (e) {} }
                if (data.message_id) messageId = data.message_id;
              } else if (parsed.event === "delta") {
                data = JSON.parse(parsed.data);
                md += data.text || "";
                if (!frame) frame = requestAnimationFrame(paint);
              } else if (parsed.event === "replace") {
                data = JSON.parse(parsed.data);
                md = data.text;
                if (!frame) frame = requestAnimationFrame(paint);
              } else if (parsed.event === "sources") {
                sources = JSON.parse(parsed.data);
              } else if (parsed.event === "clarify") {
                data = JSON.parse(parsed.data);
                options = data.options || [];
              } else if (parsed.event === "done") {
                data = JSON.parse(parsed.data);
                if (data.session_id) { sessionId = data.session_id; try { sessionStorage.setItem(STORAGE_SESSION_ID, sessionId); } catch (e) {} }
                if (data.message_id) messageId = data.message_id;
                done = data;
                if (data.scope === "out_of_scope") bubble.classList.add("is-muted");
                finalize();
              } else if (parsed.event === "suggest") {
                data = JSON.parse(parsed.data);
                if (mine === seq && data.questions && data.questions.length) {
                  showOptions(data.questions.map(function (q) { return { label: q, value: q }; }), "你可能还想问：");
                }
              } else if (parsed.event === "error") {
                data = JSON.parse(parsed.data);
                throw new Error(data.message || "请求出错了，请稍后重试");
              }
            });
            return pump();
          });
        }
        return pump();
      }).then(function () {
        if (!finalized) finalize();
      })["catch"](function (e) {
        if (e && e.name === "AbortError") {
          md += md ? "\n\n*（已停止）*" : "*（已停止）*";
          finalize();
          return;
        }
        console.error("AI assistant request failed:", e);
        failed(e && e.message);
      })["finally"](function () {
        if (controller === ctl) controller = null;
      });
    }

    sendBtn.onclick = function () {
      if (busy) { if (controller) controller.abort(); return; }
      var q = input.value;
      if (!q.trim()) return;
      input.value = ""; input.style.height = "";
      ask(q);
    };
    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        sendBtn.click();
      }
    });
    input.addEventListener("input", function () {
      input.style.height = "auto";
      input.style.height = Math.min(input.scrollHeight, 120) + "px";
    });

    function startNewConversation() {
      if (controller) controller.abort();
      sessionId = "";
      try { sessionStorage.removeItem(STORAGE_SESSION_ID); } catch (e) {}
      renderWelcome();
      if (historyOpen) loadHistoryList();
    }

    // ---- 历史会话（匿名访客维度） ----
    function toggleHistory() {
      historyOpen = !historyOpen;
      historyPanelEl.classList.toggle("is-open", historyOpen);
      if (historyOpen) loadHistoryList();
    }
    function closeHistory() {
      historyOpen = false;
      historyPanelEl.classList.remove("is-open");
    }

    function loadHistoryList() {
      historyList.innerHTML = '<div class="kdocs-ai-history-empty">加载中...</div>';
      fetch(API + "/api/sessions?limit=30", { headers: buildHeaders() })
        .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
        .then(function (data) {
          var list = Array.isArray(data.sessions) ? data.sessions : [];
          renderHistoryList(list);
        })["catch"](function (e) {
          console.error("fetch kbot history list failed", e);
          historyList.innerHTML = '<div class="kdocs-ai-history-empty">加载失败，该对话可能已被删除</div>';
        });
    }

    function renderHistoryList(list) {
      historyList.innerHTML = "";
      if (!list.length) {
        historyList.appendChild(el("div", "kdocs-ai-history-empty", "暂无历史对话"));
        return;
      }
      list.forEach(function (item) {
        var row = el("div", "kdocs-ai-history-item" + (item.id === sessionId ? " is-current" : ""));
        var main = el("div", "kdocs-ai-history-item-main");
        var titleEl = el("div", "kdocs-ai-history-item-title", escapeHtml(item.title || "未命名对话"));
        main.appendChild(titleEl);
        var delBtn = el("button", "kdocs-ai-history-item-del", "✕");
        delBtn.type = "button";
        delBtn.onclick = function (e) {
          e.stopPropagation();
          fetch(API + "/api/sessions/" + item.id, { method: "DELETE", headers: buildHeaders() })
            .then(function (r) { if (!r.ok) throw new Error(); 
              if (item.id === sessionId) startNewConversation();
              loadHistoryList();
            })["catch"](function () { toast("操作失败，请稍后重试"); });
        };
        row.appendChild(main);
        row.appendChild(delBtn);
        row.onclick = function () {
          fetch(API + "/api/sessions/" + item.id, { headers: buildHeaders() })
            .then(function (r) { if (!r.ok) throw new Error(); return r.json(); })
            .then(function (data) {
              if (controller) controller.abort();
              msgsBox.innerHTML = "";
              (data.messages || []).forEach(function (m) {
                if (m.role === "user") {
                  addRow("user", escapeHtml(m.content));
                } else {
                  var b = addRow("bot", "");
                  var box = el("div", "kdocs-ai-md", renderMarkdown(m.content));
                  b.appendChild(box);
                  decorateCode(box);
                  linkCitations(box, m.sources || []);
                  showSources(b, m.sources || []);
                }
              });
              sessionId = data.id;
              try { sessionStorage.setItem(STORAGE_SESSION_ID, sessionId); } catch (e) {}
              closeHistory();
              scrollToBottom();
            })["catch"](function () { toast("加载失败，该对话可能已被删除"); });
        };
        historyList.appendChild(row);
      });
    }

    // ---- 初始渲染 ----
    renderWelcome();

    // ---- 对外暴露的全局接口：供页面顶部导航栏"问小K"入口按钮调用
    // （_templates/nav.html 里的 askKdocsAI()），和 bbs-frontend 导航栏
    // "问AI"按钮复用 bus.$emit('openAIAssistant', ...) 的做法类似，这里
    // 没有事件总线，直接挂一个全局方法。open() 只是把面板打开（不带预填
    // 问题），ask(question) 打开并直接发起提问（比如搜索框已有输入内容
    // 时可以直接带着去问）。覆盖文件开头的占位实现，并把占位期间攒下的
    // 调用重放一遍，调用方不需要关心 init() 还没跑完这段时序问题。 ----
    window.kdocsAI = {
      open: function () { setOpen(true); },
      close: function () { setOpen(false); },
      ask: function (question) {
        setOpen(true);
        if (question) {
          setTimeout(function () { ask(question); }, 0);
        }
      },
    };
    pendingCalls.forEach(function (call) {
      window.kdocsAI[call[0]](call[1]);
    });
    pendingCalls.length = 0;
  }

  function start() {
    // 提示语(hint)和示例问题是前端写死的固定文案，和 bbs-frontend/
    // incubator-answer 一致（不从 /api/config 的 greeting 字段获取——
    // 那个字段是给 kbot 官方 widget.js 的"对话气泡式欢迎语"设计用的，
    // bbs-frontend 的欢迎界面是纯文字提示+示例列表，没有这种气泡）。
    var cfg = {
      hint: "描述一下你遇到的技术问题，比如固件烧录、SDK使用、API调用等，我会结合官方文档和社区问答给你解决方案",
      questions: [
        "K230 和 K230D 有什么区别？",
        "K230 有哪几种 SDK，我该怎么选？",
        "想用 Python 快速开发 K230，应该用哪个 SDK？",
        "K230 Linux SDK 和 Linux + RT-Smart SDK 有什么不同？",
        "K230 RT-Smart SDK 适合什么样的项目？",
        "K230D 可以用哪些 SDK 开发？",
      ],
      feedback: true,
      ask_url: "https://www.kendryte.com/answer/questions/ask",
    };
    fetch(API + "/api/config")
      .then(function (r) { return r.json(); })
      .then(function (data) {
        cfg.feedback = data.feedback !== false;
      })["catch"](function () { /* 用默认值兜底，不阻塞界面展示 */ })
      .then(function () {
        loadDeps()["catch"](function () {}).then(function () { init(cfg); });
      });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
