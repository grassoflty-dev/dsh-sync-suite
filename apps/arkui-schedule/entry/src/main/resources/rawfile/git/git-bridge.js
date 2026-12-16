/*!
 * DSH ArkUI-X Git 同步桥（git-bridge.js）
 * ============================================================================
 * 运行位置：ArkUI-X `Web` 组件加载的 rawfile 页面（与 isomorphic-git.js 同目录）。
 * 职责：把 isomorphic-git 的 `fs` / `http` 插件接到 ArkTS 侧（GitSyncService.ets）的
 *       同步文件代理与异步 HTTP 代理上，并把每个操作的结果回传给 ArkTS。
 *
 * 加载顺序（index.html 内固定）：
 *   1) <script src="isomorphic-git.js">   -> 暴露全局 `git`（isomorphic-git 1.25.3 UMD）
 *   2) <script src="git-bridge.js">       -> 暴露 window.DshGitBridge
 *
 * 协议（ArkTS 与 JS 两侧严格一致）：
 *   请求：window.DshGitBridge.call(requestJson)
 *         requestJson = JSON.stringify({ id, op, args })
 *         op ∈ init | clone | fetch | pull | push | status | log | currentBranch | resolveRef
 *         call 只负责发起，**不返回值**；结果只通过宿主代理回传。
 *   结果：window.dshGitHost.onEvent(JSON.stringify({ id, ok: true,  data }))
 *         window.dshGitHost.onEvent(JSON.stringify({ id, ok: false, error: { code, message } }))
 *         code ∈ E_GIT | E_HTTP | E_AUTH | E_FS
 *
 *   就绪握手（mod-app-git-bridge-ready，**先握手上限、再发请求**）：
 *         页面 → dshGitHost.onBridgeReady(JSON.stringify({ token, pageId, pageAtMs }))
 *         宿主 → 返回 JSON.stringify({ accept, token })
 *         `token` 由宿主每次武装握手时新发；页面首次回传空串，宿主把当前令牌递回，页面采纳后重发。
 *         只有「代理真的被调通一次」才算就绪——`onPageEnd` / 定时器都不算（真机冷启动里
 *         onPageEnd 之后代理仍未注册，第一句调用会撞 FindObject Unknown object）。
 *         刷新会换掉页面与令牌，所以旧页面的信号永远落不到当前这一代（不存在 stale ready）。
 *
 * 文件系统代理（**同步**方法，桥内包成 Promise 以满足 isomorphic-git 的 fs.promises 语义）：
 *   dshGitHost.readFileBase64(path) -> string     不存在返回 ''（桥内先 fileExists 判定再抛 ENOENT）
 *   dshGitHost.writeFileBase64(path, base64) -> boolean
 *   dshGitHost.fileExists(path) -> boolean
 *   dshGitHost.mkdirp(path) -> boolean
 *   dshGitHost.readdir(path) -> string(JSON string[])
 *   dshGitHost.stat(path) -> string(JSON {mode,size,mtimeMs,type})   type ∈ file|dir|symlink
 *   dshGitHost.unlink(path) -> boolean
 *   dshGitHost.rename(oldPath, newPath) -> boolean
 *   dshGitHost.getRepoRoot() -> string  绝对路径（filesDir + '/git-repo'）
 *
 * HTTP 代理（**异步**）：
 *   桥内 http.request(opts) 调用 dshGitHost.httpRequest(id, optionsJson) 发起请求；
 *   ArkTS 完成请求后执行
 *     controller.runJavaScript("window.DshGitBridge.onHttpResult(" + json + ")")
 *   回传 { id, statusCode, statusMessage, headers, bodyBase64, url }（失败时可为 { id, error }）。
 *   桥内返回 { url, method, headers, statusCode, statusMessage, body: asyncIterator<Uint8Array> }。
 *
 * 同步范围约束：
 *   push 只 git.add + git.commit 路径限定 `devices/<deviceId>/`；
 *   fetch / pull 只读取其它设备目录，**从不 merge**（`pull` 固定 fastForwardOnly）。
 *
 * 分支（A2）：
 *   - 分支名来自 args.branch（默认 main），**从不 force 推送**（`pushPlan().force === false`）；
 *   - 首次推送时本地/远端分支可能还不存在：先 `ensureOnBranch()` 把 HEAD 换到目标分支
 *     （必要时 `writeRef refs/heads/<branch>`），提交后再补写一次分支引用，
 *     然后由 `git.push({ref})` 在远端**自动创建**同名分支，返回 `branchCreated` 说明是否新建；
 *   - `status` 额外返回 ahead/behind（`refs/heads/<branch>` 与 `refs/remotes/origin/<branch>`
 *     的提交集合差）与冲突数，供设置页展示「领先 / 落后 / 冲突」。
 *
 * 安全：token 只出现在 HTTP Authorization 头里，不写日志、不进 call 的返回值、不进错误信息
 *       （错误信息经 sanitizeMessage 二次脱敏）。
 * ============================================================================
 */
(function (global) {
  'use strict';

  // ---------------------------------------------------------------- 常量

  var BRIDGE_VERSION = '1.0.0';
  var PROTOCOL_VERSION = 1;
  var HTTP_TIMEOUT_MS = 90000;
  var MAX_MESSAGE_LENGTH = 600;
  /** 桥内部未捕获 JS 异常的统一码：ArkTS 侧据此折成固定中文，原始 V8 文案只进诊断区。 */
  var E_BRIDGE = 'E_BRIDGE';
  /** 桥诊断栈的最大字符数（只做排查，绝不上用户可见状态行）。 */
  var MAX_STACK_LENGTH = 1200;
  /** V8 / JS 运行时异常的原文特征（isomorphic-git 内部也会抛这类 TypeError）。 */
  var JS_RUNTIME_ERROR_RE =
    /^(TypeError|RangeError|ReferenceError|SyntaxError)\b|Cannot read propert|is not a function|is not iterable|is not defined|Invalid attempt to (spread|destructure)|undefined is not an object/i;

  /** call/args 里允许携带的配置字段（token 永不回显）。 */
  // `username` 是 HTTPS 认证用户名（Gitee = 登录名，GitHub = x-access-token），由 ArkTS 侧解析后传入
  var CONFIG_KEYS = ['repoUrl', 'branch', 'deviceId', 'token', 'authorName', 'authorEmail', 'username'];

  var SUPPORTED_OPS = [
    'init',
    'clone',
    'fetch',
    'pull',
    'push',
    'commitPaths',
    'status',
    'log',
    'currentBranch',
    'resolveRef',
    'v2Git',
    'zipUpsert',
    'zipList',
    'zipRead',
    'zipWrite'
  ];

  var DEVICE_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

  /**
   * `commitPaths` 允许提交的共享文件白名单（设备登记表）。
   *
   * 与 `push` 的「只能写 `devices/<deviceId>/`」互补：登记表在 `devices/` 下，
   * 它必须能被所有设备追加写入，所以单列一份白名单（仍然拒绝任意路径）。
   */
  var COMMIT_PATH_WHITELIST = ['devices/registry.jsonl'];
  var B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  var B64_LOOKUP = (function () {
    var table = Object.create(null);
    for (var i = 0; i < B64_CHARS.length; i++) {
      table[B64_CHARS.charAt(i)] = i;
    }
    // 容忍 URL-safe base64
    table['-'] = 62;
    table['_'] = 63;
    return table;
  })();

  // ---------------------------------------------------------------- 基础编码

  function bytesToBase64(bytes) {
    if (!bytes || bytes.length === 0) {
      return '';
    }
    var out = '';
    var len = bytes.length;
    var i = 0;
    for (; i + 2 < len; i += 3) {
      var triple = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
      out +=
        B64_CHARS.charAt((triple >> 18) & 63) +
        B64_CHARS.charAt((triple >> 12) & 63) +
        B64_CHARS.charAt((triple >> 6) & 63) +
        B64_CHARS.charAt(triple & 63);
    }
    var rest = len - i;
    if (rest === 1) {
      var one = bytes[i] << 16;
      out += B64_CHARS.charAt((one >> 18) & 63) + B64_CHARS.charAt((one >> 12) & 63) + '==';
    } else if (rest === 2) {
      var two = (bytes[i] << 16) | (bytes[i + 1] << 8);
      out +=
        B64_CHARS.charAt((two >> 18) & 63) +
        B64_CHARS.charAt((two >> 12) & 63) +
        B64_CHARS.charAt((two >> 6) & 63) +
        '=';
    }
    return out;
  }

  function base64ToBytes(text) {
    if (text === undefined || text === null || text === '') {
      return new Uint8Array(0);
    }
    var source = String(text).replace(/[\s]/g, '');
    while (source.length > 0 && source.charAt(source.length - 1) === '=') {
      source = source.slice(0, -1);
    }
    var out = new Uint8Array(Math.floor((source.length * 6) / 8));
    var buffer = 0;
    var bits = 0;
    var pos = 0;
    for (var i = 0; i < source.length; i++) {
      var value = B64_LOOKUP[source.charAt(i)];
      if (value === undefined) {
        throw bridgeError('E_FS', 'base64 解码失败：包含非法字符');
      }
      buffer = (buffer << 6) | value;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out[pos] = (buffer >> bits) & 255;
        pos++;
      }
    }
    return pos === out.length ? out : out.subarray(0, pos);
  }

  function utf8Encode(text) {
    var source = String(text === undefined || text === null ? '' : text);
    var out = new Uint8Array(source.length * 3);
    var pos = 0;
    for (var i = 0; i < source.length; i++) {
      var code = source.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < source.length) {
        var low = source.charCodeAt(i + 1);
        if (low >= 0xdc00 && low <= 0xdfff) {
          code = ((code - 0xd800) << 10) + (low - 0xdc00) + 0x10000;
          i++;
        }
      }
      if (code < 0x80) {
        out[pos++] = code;
      } else if (code < 0x800) {
        out[pos++] = 0xc0 | (code >> 6);
        out[pos++] = 0x80 | (code & 0x3f);
      } else if (code < 0x10000) {
        out[pos++] = 0xe0 | (code >> 12);
        out[pos++] = 0x80 | ((code >> 6) & 0x3f);
        out[pos++] = 0x80 | (code & 0x3f);
      } else {
        out[pos++] = 0xf0 | (code >> 18);
        out[pos++] = 0x80 | ((code >> 12) & 0x3f);
        out[pos++] = 0x80 | ((code >> 6) & 0x3f);
        out[pos++] = 0x80 | (code & 0x3f);
      }
    }
    return out.subarray(0, pos);
  }

  function utf8Decode(bytes) {
    if (!bytes || bytes.length === 0) {
      return '';
    }
    var out = '';
    var i = 0;
    while (i < bytes.length) {
      var first = bytes[i++];
      var code;
      if (first < 0x80) {
        code = first;
      } else if (first >= 0xc0 && first < 0xe0) {
        code = ((first & 0x1f) << 6) | (bytes[i++] & 0x3f);
      } else if (first >= 0xe0 && first < 0xf0) {
        code = ((first & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
      } else {
        code =
          ((first & 0x07) << 18) |
          ((bytes[i++] & 0x3f) << 12) |
          ((bytes[i++] & 0x3f) << 6) |
          (bytes[i++] & 0x3f);
      }
      if (code > 0xffff) {
        code -= 0x10000;
        out += String.fromCharCode(0xd800 + (code >> 10), 0xdc00 + (code & 0x3ff));
      } else {
        out += String.fromCharCode(code);
      }
    }
    return out;
  }

  function toBytes(data) {
    if (data === undefined || data === null) {
      return new Uint8Array(0);
    }
    if (data instanceof Uint8Array) {
      return data;
    }
    if (typeof ArrayBuffer !== 'undefined' && data instanceof ArrayBuffer) {
      return new Uint8Array(data);
    }
    if (typeof data === 'string') {
      return utf8Encode(data);
    }
    if (typeof data === 'object' && typeof data.length === 'number') {
      var out = new Uint8Array(data.length);
      for (var i = 0; i < data.length; i++) {
        out[i] = Number(data[i]) & 255;
      }
      return out;
    }
    throw bridgeError('E_FS', '不支持的文件写入数据类型：' + typeof data);
  }

  function concatBytes(chunks, total) {
    var out = new Uint8Array(total);
    var offset = 0;
    for (var i = 0; i < chunks.length; i++) {
      out.set(chunks[i], offset);
      offset += chunks[i].length;
    }
    return out;
  }

  // ---------------------------------------------------------------- 路径（统一 '/'，isomorphic-git 用 posix 语义）

  function normalizePath(path) {
    var text = String(path === undefined || path === null ? '' : path).replace(/\\/g, '/');
    text = text.replace(/\/{2,}/g, '/');
    if (text.length > 1 && text.charAt(text.length - 1) === '/') {
      text = text.slice(0, -1);
    }
    return text;
  }

  function pathJoin(base, child) {
    var left = normalizePath(base);
    var right = normalizePath(child);
    if (right === '') {
      return left;
    }
    if (right.charAt(0) === '/') {
      return right;
    }
    return normalizePath(left + '/' + right);
  }

  function pathDirname(path) {
    var text = normalizePath(path);
    var index = text.lastIndexOf('/');
    if (index < 0) {
      return '.';
    }
    if (index === 0) {
      return '/';
    }
    return text.slice(0, index);
  }

  // ---------------------------------------------------------------- 错误

  function bridgeError(code, message) {
    var error = new Error(String(message === undefined ? '' : message));
    error.code = code;
    error.isBridgeError = true;
    return error;
  }

  var SECRET_PATTERNS = [
    /(Basic\s+)[A-Za-z0-9+/=._~-]{8,}/g,
    /(Bearer\s+)[A-Za-z0-9+/=._~-]{8,}/g,
    /(x-access-token:)[^\s"',;]+/g,
    /((?:token|secret|password|access_token)=)[^\s"'&,;]+/gi
  ];

  /** 错误信息二次脱敏（token 永不进日志/错误信息）。 */
  function sanitizeMessage(raw) {
    var text = String(raw === undefined || raw === null ? '' : raw);
    for (var i = 0; i < SECRET_PATTERNS.length; i++) {
      text = text.replace(SECRET_PATTERNS[i], '$1***');
    }
    if (text.length > MAX_MESSAGE_LENGTH) {
      text = text.slice(0, MAX_MESSAGE_LENGTH) + '…';
    }
    return text;
  }

  /** 数组护栏：桥边界外的 plumbing/status 结果一律先过这里，undefined/null/错型退回空数组。 */
  function asArray(value) {
    return Array.isArray(value) ? value : [];
  }

  /** 栈只供诊断：先脱敏再截断，绝不进用户可见文案。 */
  function sanitizeStack(stack) {
    var text = sanitizeMessage(typeof stack === 'string' ? stack : '');
    return text.length > MAX_STACK_LENGTH ? text.slice(0, MAX_STACK_LENGTH) + '…' : text;
  }

  /**
   * 把 isomorphic-git / 宿主异常统一成
   * { code ∈ E_GIT|E_HTTP|E_AUTH|E_FS|E_BRIDGE, message }。
   * 未识别的 V8 运行时异常（TypeError: Cannot read properties of … 等）
   * 一律归 E_BRIDGE：原始文案随错误对象回传（只进诊断区），不再冒充 Git 错误给用户。
   */
  function normalizeError(error) {
    if (!error) {
      return bridgeError('E_GIT', '未知错误');
    }
    if (error.isBridgeError === true) {
      return error;
    }
    var name = String((error && (error.code || error.name)) || '');
    var message = sanitizeMessage(error && error.message !== undefined ? error.message : error);
    if (JS_RUNTIME_ERROR_RE.test(name) || JS_RUNTIME_ERROR_RE.test(message)) {
      var internal = bridgeError(E_BRIDGE, message);
      internal.jsStack = sanitizeStack(error && error.stack !== undefined ? error.stack : '');
      return internal;
    }
    var statusCode =
      error && error.data && typeof error.data.statusCode === 'number' ? error.data.statusCode : null;

    if (name === 'HttpError' || statusCode !== null) {
      var code = statusCode === null ? 0 : statusCode;
      if (code === 401 || code === 403 || code === 203) {
        return bridgeError(
          'E_AUTH',
          '认证失败（HTTP ' + code + '）：请检查访问令牌是否有效、是否有该仓库的读写权限'
        );
      }
      if (code === 404) {
        return bridgeError('E_HTTP', '远端返回 404：仓库地址或分支不存在，或令牌无权访问私有仓库');
      }
      if (code >= 500 && code < 600) {
        return bridgeError('E_HTTP', '远端服务异常（HTTP ' + code + '），请稍后重试');
      }
      if (code === 0) {
        return bridgeError('E_HTTP', '网络请求失败：' + message);
      }
      return bridgeError('E_HTTP', '远端返回 HTTP ' + code + '：' + message);
    }
    if (/AuthCancelled|AuthFailed|AuthError|AuthenticationError|UnauthorizedError|InvalidAuth|UserCanceled/.test(name)) {
      return bridgeError('E_AUTH', '认证失败：请在设置页填写有效的 HTTPS 访问令牌（GitHub/Gitee Personal Access Token）');
    }
    if (/PushRejected/.test(name)) {
      return bridgeError('E_GIT', '推送被拒绝：远端已有新提交。请先执行「拉取」，本应用不会强制覆盖远端');
    }
    if (/MergeConflict|MergeNotSupported|CheckoutConflict|UnmergedPaths/.test(name)) {
      return bridgeError('E_GIT', '存在冲突：本应用不执行自动合并，请在其它设备完成提交后再拉取');
    }
    if (/FastForward/.test(name)) {
      return bridgeError(
        'E_GIT',
        '无法快进合并：本机与远端已分叉。本应用不执行自动合并，请检查设备目录是否被其它设备写入'
      );
    }
    if (/NothingToCommit/.test(name)) {
      return bridgeError('E_GIT', '没有需要提交的改动');
    }
    if (/NotFound|ResolveRef|NoRefspec|RemoteCapability/.test(name)) {
      return bridgeError('E_GIT', '远端仓库为空，或分支/引用不存在：' + message);
    }
    if (/MissingParameter|InvalidParameter|InvalidFilepath|UnsafeFilepath|InternalError|UnknownTransport|InvalidRefName/.test(name)) {
      return bridgeError('E_GIT', 'Git 调用参数错误：' + message);
    }
    if (name === 'ENOENT' || name === 'ENOTDIR') {
      return bridgeError('E_FS', '文件不存在：' + message);
    }
    if (/^E[A-Z]+$/.test(name) || /EACCES|EPERM|EIO|EBUSY/.test(name)) {
      return bridgeError('E_FS', '本地文件读写失败：' + message);
    }
    // 证书 / DNS 是「确定性的环境问题」，给一句能照着排查的中文，别让用户只看到英文异常
    if (/CERT_|ERR_CERT|SSL|TLS|certificate|证书|self.?signed|UNABLE_TO_VERIFY/i.test(message)) {
      return bridgeError('E_HTTP', '证书错误（HTTPS 校验未通过）：' + message);
    }
    if (/ENOTFOUND|EAI_AGAIN|getaddrinfo|nodename nor servname|域名解析|无法解析域名|DNS 解析/i.test(message)) {
      return bridgeError('E_HTTP', '域名解析失败（DNS）：' + message);
    }
    return bridgeError('E_GIT', 'Git 操作失败：' + message);
  }

  // ---------------------------------------------------------------- 宿主代理

  function getHost() {
    var host = global.dshGitHost;
    if (!host || typeof host !== 'object') {
      noteHostLost();
      throw bridgeError(
        'E_FS',
        '宿主代理 dshGitHost 未注册：请在 Web 页面 onPageEnd 后调用 GitSyncService.registerProxy()'
      );
    }
    return host;
  }

  function hostCall(name, args) {
    var host = getHost();
    var method = host[name];
    if (typeof method !== 'function') {
      throw bridgeError('E_FS', '宿主代理缺少方法：' + name);
    }
    try {
      return method.apply(host, args || []);
    } catch (error) {
      if (error && error.isBridgeError === true) {
        throw error;
      }
      // 代理调用本身抛错（含 FindObject「未知对象」）：宿主那一侧已经换了/没了，标记未就绪并重握手
      noteHostLost();
      throw bridgeError(
        'E_FS',
        '本地文件操作失败（' + name + '）：' + sanitizeMessage(error && error.message !== undefined ? error.message : error)
      );
    }
  }

  // ---------------------------------------------------------------- 就绪握手（宿主就绪信号）

  /**
   * 「桥已就绪」的唯一判据：宿主的 onBridgeReady **真的被调通了一次**。
   *
   * 为什么不是 `window.__dshGitBridgeReady`：那个标志只说明本页脚本加载完了，不说明 ArkTS 侧
   * 的 registerJavaScriptProxy 已经生效。真机冷启动里 onPageEnd 之后代理仍未注册，UI 的第一句
   * 调用就撞在空对象上（`FindObject Unknown object: objectId = 10737418`），页面于是永久停在
   * 「读取中…」。唯一能证明「代理解得通」的动作就是真的调一次：调得通 = 就绪，抛异常 = 再等。
   *
   * 令牌往返（防止 stale ready）：页面首次回传空令牌 → 宿主把当前令牌递回 → 页面采纳后重发 →
   * 宿主接受。刷新会换掉页面与令牌，旧页面的信号因此永远落不到当前这一代上。
   */
  var pageLoadedAt = Date.now();
  var pageId = 'p' + pageLoadedAt.toString(36) + '-' + Math.floor(Math.random() * 1000000).toString(36);
  var hostReady = false;
  var announceToken = '';
  var announceTimer = null;
  var announceAttempts = 0;
  var ANNOUNCE_RETRY_MS = 50;
  var ANNOUNCE_MAX_ATTEMPTS = 240;   // 约 12 秒；之后由宿主的 announceReady() 唤醒再继续
  /**
   * 是否允许**自启**握手重试：只有真实页面（有 document）才有计时器。
   * Node 单测（require / vm.runInThisContext）没有 document，这条路径整体关闭，
   * 否则「宿主未注册」的用例会在后台留下最多 12 秒的计时器，污染测试进程。
   */
  var canScheduleAnnounce = typeof global.document === 'object' && global.document !== null;

  function scheduleAnnounce() {
    if (!canScheduleAnnounce) {
      return;
    }
    if (hostReady || announceAttempts >= ANNOUNCE_MAX_ATTEMPTS) {
      return;
    }
    announceAttempts++;
    announceTimer = setTimeout(announceAttempt, ANNOUNCE_RETRY_MS);
  }

  function announceAttempt() {
    announceTimer = null;
    if (hostReady) {
      return;
    }
    var host = global.dshGitHost;
    if (!host || typeof host !== 'object' || typeof host.onBridgeReady !== 'function') {
      scheduleAnnounce();
      return;
    }
    var reply = null;
    try {
      reply = host.onBridgeReady(JSON.stringify({
        token: announceToken,
        pageId: pageId,
        pageAtMs: pageLoadedAt
      }));
    } catch (error) {
      // FindObject / 代理未注册 / 页面正在切换：都只是「还没就绪」，按节奏重试（有界）
      scheduleAnnounce();
      return;
    }
    var parsed = null;
    try {
      parsed = typeof reply === 'string' ? JSON.parse(reply) : reply;
    } catch (error) {
      parsed = null;
    }
    if (parsed && typeof parsed.token === 'string' && parsed.token.length > 0 &&
        parsed.token !== announceToken) {
      announceToken = parsed.token;   // 采纳宿主当前令牌，下一轮用它重新对账
      scheduleAnnounce();
      return;
    }
    if (parsed && parsed.accept === true) {
      hostReady = true;               // 宿主收下了：从现在起每次调用都打在已注册的代理上
      announceToken = typeof parsed.token === 'string' ? parsed.token : announceToken;
      return;
    }
    scheduleAnnounce();
  }

  /** 重新开始握手（宿主注入 announceReady() 调用 / 页面自启；幂等，重试中直接返回）。 */
  function announceReady() {
    if (hostReady) {
      return;
    }
    if (announceTimer !== null) {
      return;
    }
    announceAttempts = 0;
    announceAttempt();
  }

  /** 宿主不可用（调用/回传抛错）：就绪标记打回未就绪并重新握手（自愈，不装死）。 */
  function noteHostLost() {
    hostReady = false;
    announceReady();
  }

  function emitResult(id, error, data) {
    var payload;
    if (error) {
      var failure = { code: error.code || 'E_GIT', message: sanitizeMessage(error.message) };
      // E_BRIDGE 才带栈：仅供宿主写诊断，ArkTS 绝不把它拼进任何用户可见文案。
      if (failure.code === E_BRIDGE) {
        failure.stack = sanitizeStack(error.jsStack || '');
      }
      payload = { id: id, ok: false, error: failure };
    } else {
      payload = { id: id, ok: true, data: data === undefined ? null : data };
    }
    try {
      hostCall('onEvent', [JSON.stringify(payload)]);
    } catch (ignored) {
      // 宿主已不可用（页面销毁等）：没有回传通道，只能丢弃本次结果（noteHostLost 已在 hostCall 里做过）
    }
  }

  // ---------------------------------------------------------------- 会话状态

  var session = {
    config: Object.create(null),
    repoRoot: null,
    fs: null,
    http: null,
    queue: Promise.resolve(),
    httpSeq: 0,
    pendingHttp: Object.create(null)
  };

  function applyConfig(args) {
    for (var i = 0; i < CONFIG_KEYS.length; i++) {
      var key = CONFIG_KEYS[i];
      if (args && args[key] !== undefined && args[key] !== null) {
        session.config[key] = args[key];
      }
    }
    return session.config;
  }

  function gitApi() {
    var git = global.git;
    if (!git || typeof git.clone !== 'function') {
      throw bridgeError(
        'E_GIT',
        'isomorphic-git 未加载：index.html 必须先加载 isomorphic-git.js 再加载 git-bridge.js'
      );
    }
    return git;
  }

  function ensureRepo() {
    if (session.repoRoot !== null) {
      return session.repoRoot;
    }
    var root = hostCall('getRepoRoot', []);
    if (typeof root !== 'string' || root.length === 0) {
      throw bridgeError('E_FS', '宿主返回的仓库根目录为空');
    }
    session.repoRoot = normalizePath(root);
    session.fs = createFs();
    session.http = createHttp();
    return session.repoRoot;
  }

  function repoInitialized() {
    try {
      // 只认确切的 `.git`。`.git.clone-failed-*` 是 clone 失败时的隔离目录，
      // 不是仓库；老设备上残留的隔离目录因此永远不会被误判为「已初始化」，
      // 也不会挡住空远端的 init 路径——下一次同步无需卸载或清数据。
      return hostCall('fileExists', [pathJoin(session.repoRoot, '.git')]) === true;
    } catch (error) {
      return false;
    }
  }

  function authorOf(config) {
    return {
      name: (config && config.authorName) || 'DSH-Dots',
      email: (config && config.authorEmail) || 'schedule@localhost'
    };
  }

  async function currentBranchOf(git) {
    try {
      var branch = await git.currentBranch({ fs: session.fs, dir: session.repoRoot, fullname: false });
      return branch === undefined || branch === null ? null : String(branch);
    } catch (error) {
      return null;
    }
  }

  async function resolveHead(git) {
    try {
      var oid = await git.resolveRef({ fs: session.fs, dir: session.repoRoot, ref: 'HEAD' });
      return oid === undefined || oid === null ? null : String(oid);
    } catch (error) {
      return null;
    }
  }

  function isoFromSeconds(seconds) {
    var value = typeof seconds === 'number' ? seconds : 0;
    var date = new Date(value * 1000);
    return isNaN(date.getTime()) ? '' : date.toISOString();
  }

  function mapCommit(item) {
    var commit = (item && item.commit) || {};
    var author = commit.author || commit.committer || {};
    return {
      sha: item && item.oid ? String(item.oid) : '',
      message: String(commit.message === undefined ? '' : commit.message).replace(/\n+$/, ''),
      author: String(author.name === undefined ? '' : author.name),
      email: String(author.email === undefined ? '' : author.email),
      time: isoFromSeconds(author.timestamp)
    };
  }

  function normalizeDepth(value) {
    var depth = typeof value === 'number' && isFinite(value) ? Math.floor(value) : 10;
    if (depth < 1) {
      depth = 1;
    }
    if (depth > 200) {
      depth = 200;
    }
    return depth;
  }

  // ---------------------------------------------------------------- 边界值护栏（纯函数，单测直调）
  //
  // 这些都是「宿主 / isomorphic-git 返回值 → 数组」的唯一入口。V8 的
  // `Cannot read properties of undefined (reading 'length')` 全部来自对 undefined 直接读
  // .length/.map/[0]；任何跨桥值在循环/映射前必须先过 asArray。

  /** git.log 结果 → sha 数组（项可能是 null / 缺 oid / 非对象，全部跳过）。 */
  function shasFromLog(commits) {
    var out = [];
    var list = asArray(commits);
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      var oid = item && item.oid ? String(item.oid) : '';
      if (oid.length > 0) {
        out.push(oid);
      }
    }
    return out;
  }

  /** git.statusMatrix 结果 → {changed, conflicts}；坏行跳过，不把 undefined 当数组。 */
  function changedFromStatusMatrix(matrix) {
    var list = asArray(matrix);
    var changed = [];
    for (var i = 0; i < list.length; i++) {
      var row = list[i];
      if (!Array.isArray(row) || row.length < 4) {
        continue;
      }
      if (row[1] === 1 && row[2] === 1 && row[3] === 1) {
        continue;
      }
      changed.push({ path: String(row[0]), head: row[1], workdir: row[2], stage: row[3] });
    }
    return { changed: changed, conflicts: countConflicts(list) };
  }

  /** git.listFiles 结果 → 合法日目录字符串数组。 */
  function daysFromListFiles(files) {
    var list = asArray(files);
    var days = [];
    for (var i = 0; i < list.length; i++) {
      var m = /^timeline\/(\d{4}-\d{2}-\d{2})\/records\.json$/.exec(String(list[i]));
      if (m) {
        days.push(m[1]);
      }
    }
    days.sort();
    return days;
  }

  /** args.paths（JSON 字符串）→ 字符串数组；解析失败 / null / 对象都退回空数组。 */
  function pathsFromJson(raw) {
    if (typeof raw !== 'string' || raw.length === 0) {
      return [];
    }
    try {
      return asArray(JSON.parse(raw));
    } catch (error) {
      return [];
    }
  }

  /**
   * args.protect（JSON 字符串）→ 受保护路径数组（b39 / D-1，P2-1 收紧）。
   *
   * 语义：调用方声明「这些路径本机有未提交改动（脏 / 待上传），快进后的工作副本同步**不得**
   * 覆盖它们」——它们的归属是这一轮的 union / 提交，不是远端那份。
   *
   * 只认本轮真的**重新推导或提交**的路径，这是白名单而不是「所有脏路径」（评审 P2-1）：
   * - `timeline/**`：union 会重算这些字节，提交集合也来自它们；
   * - `chat-declarations/tab-<16 位小写十六进制>.json`：平板自己的声明文件
   *   （mod-chat-declaration），本层唯一另一个写口，提交集合也总是带上它；
   * - `chat-prompts/tab-<16 位小写十六进制>/tp-<16 位小写十六进制>.json`：平板自己写的
   *   「一条待投递消息」（mod-app-chat-prompt-model），同一个理由 —— 这个文件由**本机**写入、
   *   而且是**同一轮**提交集合里的路径，所以快进后的工作副本对齐不得用远端那份（远端还没有它）
   *   覆盖它，否则用户刚打的那句话会被静默删掉。
   * 其余（`chats/index.jsonl`、`devices/**`、仓库根文件……）**不保护**：它们没有 union，
   * 「保护」等于让下一轮提交把电脑导出的旧字节再推上去。`chats/index.jsonl` 尤其如此。
   *
   * 解析口径与 `pathsFromJson` 相同，之后再挡越界：含 `..`、反斜杠、以 `/` 开头、盘符开头的
   * 一律丢弃（这类字符串绝不交给 checkout）。
   */
  // ---------------------------------------------------------------- b68 对端会话发布（chat-sessions/<own>/<sid>）
  //
  // 平板内嵌宿主把投影暂存到 `<filesDir>/dsh-home/peer-export/<sid>/{session.jsonl,staged.json}`；
  // 本桥所属 App 的同步周期通过 v2Git op `peerPublish` 把它排水到共享仓库的**本机命名空间**：
  //   `<repo>/chat-sessions/<config.deviceId>/<sessionId>/{meta.json,session.jsonl}`
  // 并只在这条记录已进 HEAD（调用点=本轮 push 成功之后）时，由 `peerPublishCleanup` 删除暂存文件。
  //
  // 与 ArkTS `model/peerPublish.ts` 同口径（两处谓词/规范 meta/原因码由 `peerPublish.test.mjs` 对拍）：
  //  - `config.deviceId` 必须合法（^[a-z0-9][a-z0-9-]{0,31}$），否则零写入；
  //  - `sessionId` 必须匹配导出器安全 id（^[A-Za-z0-9._-]{1,200}$，非 `.`/`..`）且不含 `.tmp-`/`.bak-`；
  //  - 只接受 `meta.json` / `session.jsonl` 两个文件名；绝不写别的命名空间、`chats/**`、时间线等；
  //  - `staged.json` 精确键集合（无 ownerDeviceId/ownerHost/deviceId/lease），`agentPreset` 只认 chat/dots；
  //  - 同一 sessionId 已在 `chats/<id>` 或别的设备命名空间存在 → 冲突、不写、暂存保留；
  //  - 目标字节相同 → 幂等不重写；目标缺 meta / 内容更新 → 先写 session 再写 meta（tmp+rename）。

  var PEER_SESSIONS_DIR = 'chat-sessions';
  var PEER_OWNER_HOST = 'tablet-embedded';
  var PEER_STAGED_FILE = 'staged.json';
  var PEER_META_FILE = 'meta.json';
  var PEER_SESSION_FILE = 'session.jsonl';
  var PEER_EXPORT_DIR = 'peer-export';
  var PEER_MAX_SESSION_BYTES = 4 * 1024 * 1024;
  var PEER_SESSION_FILE_RE = /^(meta\.json|session\.jsonl)$/;
  var PEER_STAGED_REQUIRED_KEYS = [
    'schemaVersion', 'sessionId', 'agentPreset', 'title', 'createdAt',
    'updatedAt', 'messageCount', 'sha256', 'workspaceName', 'redactions'
  ];
  var PEER_TMP_SEQ = 0;

  /** 设备标识白名单（与 ArkTS `isSafePeerDeviceId` 同口径）。 */
  function isSafePeerDeviceId(value) {
    return typeof value === 'string' && DEVICE_ID_RE.test(value);
  }

  /** 会话 id（与插件 `isSafePeerSessionId` / ArkTS 同口径）：安全 id 且不是 `.`/`..`。 */
  function isSafePeerSessionId(value) {
    if (typeof value !== 'string' || value.length === 0 || value.length > 200) {
      return false;
    }
    if (value === '.' || value === '..') {
      return false;
    }
    return /^[A-Za-z0-9._-]+$/.test(value);
  }

  /** 临时/备份残留标记（`.tmp-` / `.bak-` 或 `.tmp` / `.bak` 结尾）。 */
  function hasPeerTempMarker(value) {
    if (typeof value !== 'string') {
      return false;
    }
    return value.indexOf('.tmp-') >= 0 || value.indexOf('.bak-') >= 0 ||
      value.slice(-4) === '.tmp' || value.slice(-4) === '.bak';
  }

  /** 可发布会话 id：安全 id 且不含残留标记。 */
  function isPublishablePeerSessionId(value) {
    return isSafePeerSessionId(value) && !hasPeerTempMarker(value);
  }

  /**
   * 是否为本机可上传/提交/保护的对端会话文件路径（原始字面量，与 ArkTS `isOwnPeerSessionPath` 同口径）：
   * 恰好 `chat-sessions/<ownerDeviceId>/<sessionId>/(meta.json|session.jsonl)`。
   */
  function isOwnPeerSessionPath(path, ownerDeviceId) {
    if (!isSafePeerDeviceId(ownerDeviceId)) {
      return false;
    }
    if (typeof path !== 'string' || path.length === 0) {
      return false;
    }
    if (path.indexOf('..') >= 0 || path.indexOf('\\') >= 0 || path.charAt(0) === '/' ||
      /^[A-Za-z]:/.test(path)) {
      return false;
    }
    var parts = path.split('/');
    if (parts.length !== 4 || parts[0] !== PEER_SESSIONS_DIR) {
      return false;
    }
    if (parts[1] !== ownerDeviceId) {
      return false;
    }
    if (!isPublishablePeerSessionId(parts[2])) {
      return false;
    }
    if (!PEER_SESSION_FILE_RE.test(parts[3]) || hasPeerTempMarker(parts[3])) {
      return false;
    }
    return true;
  }

  // SHA-256（与 model/sha256.ts 同一算法；桥里没有 node:crypto）——只用于校验暂存投影的
  // `sha256` 与清理时的字节一致性。纯函数，单测与 Node crypto 对拍。
  var PEER_SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  var PEER_SHA256_INIT = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ];

  function peerRotr(value, bits) {
    return (value >>> bits) | (value << (32 - bits));
  }

  /** 字节流 SHA-256 → 64 位小写十六进制。 */
  function peerSha256Hex(bytes) {
    var length = bytes.length;
    var padded = (((length + 9 + 63) >> 6) << 6) >>> 0;
    var buffer = new Uint8Array(padded);
    buffer.set(bytes, 0);
    buffer[length] = 0x80;
    var bitLength = length * 8;
    var hi = Math.floor(bitLength / 0x100000000) >>> 0;
    var lo = bitLength >>> 0;
    buffer[padded - 8] = (hi >>> 24) & 0xff;
    buffer[padded - 7] = (hi >>> 16) & 0xff;
    buffer[padded - 6] = (hi >>> 8) & 0xff;
    buffer[padded - 5] = hi & 0xff;
    buffer[padded - 4] = (lo >>> 24) & 0xff;
    buffer[padded - 3] = (lo >>> 16) & 0xff;
    buffer[padded - 2] = (lo >>> 8) & 0xff;
    buffer[padded - 1] = lo & 0xff;
    var h = PEER_SHA256_INIT.slice();
    var w = new Uint32Array(64);
    var i;
    for (var offset = 0; offset < padded; offset += 64) {
      for (i = 0; i < 16; i++) {
        var p = offset + i * 4;
        w[i] = ((buffer[p] << 24) | (buffer[p + 1] << 16) | (buffer[p + 2] << 8) | buffer[p + 3]) >>> 0;
      }
      for (i = 16; i < 64; i++) {
        var w15 = w[i - 15];
        var w2 = w[i - 2];
        var s0 = (peerRotr(w15, 7) ^ peerRotr(w15, 18) ^ (w15 >>> 3)) >>> 0;
        var s1 = (peerRotr(w2, 17) ^ peerRotr(w2, 19) ^ (w2 >>> 10)) >>> 0;
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      var a = h[0];
      var b = h[1];
      var c = h[2];
      var d = h[3];
      var e = h[4];
      var f = h[5];
      var g = h[6];
      var hh = h[7];
      for (i = 0; i < 64; i++) {
        var t1 = (hh + ((peerRotr(e, 6) ^ peerRotr(e, 11) ^ peerRotr(e, 25)) >>> 0) +
          (((e & f) ^ (~e & g)) >>> 0) + PEER_SHA256_K[i] + w[i]) >>> 0;
        var t2 = (((peerRotr(a, 2) ^ peerRotr(a, 13) ^ peerRotr(a, 22)) >>> 0) +
          (((a & b) ^ (a & c) ^ (b & c)) >>> 0)) >>> 0;
        hh = g;
        g = f;
        f = e;
        e = (d + t1) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (t1 + t2) >>> 0;
      }
      h[0] = (h[0] + a) >>> 0;
      h[1] = (h[1] + b) >>> 0;
      h[2] = (h[2] + c) >>> 0;
      h[3] = (h[3] + d) >>> 0;
      h[4] = (h[4] + e) >>> 0;
      h[5] = (h[5] + f) >>> 0;
      h[6] = (h[6] + g) >>> 0;
      h[7] = (h[7] + hh) >>> 0;
    }
    var hex = '0123456789abcdef';
    var out = '';
    for (i = 0; i < 8; i++) {
      for (var shift = 28; shift >= 0; shift -= 4) {
        out += hex.charAt((h[i] >>> shift) & 0x0f);
      }
    }
    return out;
  }

  function peerIsNonNegativeInteger(value) {
    return typeof value === 'number' && Math.floor(value) === value && value >= 0;
  }

  /**
   * 严格解析暂存 `staged.json` 文本（与 ArkTS `parsePeerStagedText` 同口径同原因码）。
   * 返回 `{ ok:true, staged }` 或 `{ ok:false, reason }`（静态码，绝不带出内容/路径）。
   */
  function parsePeerStagedForBridge(text, expectedSessionId) {
    if (!isSafePeerSessionId(expectedSessionId)) {
      return { ok: false, reason: 'bad-session-id' };
    }
    if (typeof text !== 'string') {
      return { ok: false, reason: 'bad-json' };
    }
    var record;
    try {
      record = JSON.parse(text);
    } catch (error) {
      return { ok: false, reason: 'bad-json' };
    }
    if (record === null || typeof record !== 'object' || Array.isArray(record)) {
      return { ok: false, reason: 'not-object' };
    }
    var keys = Object.keys(record);
    var i;
    for (i = 0; i < keys.length; i++) {
      if (PEER_STAGED_REQUIRED_KEYS.indexOf(keys[i]) < 0 && keys[i] !== 'model') {
        return { ok: false, reason: 'extra-key' };
      }
    }
    for (i = 0; i < PEER_STAGED_REQUIRED_KEYS.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(record, PEER_STAGED_REQUIRED_KEYS[i])) {
        return { ok: false, reason: 'missing-key' };
      }
    }
    if (record.schemaVersion !== 1) {
      return { ok: false, reason: 'bad-schema-version' };
    }
    if (typeof record.sessionId !== 'string' || !isSafePeerSessionId(record.sessionId)) {
      return { ok: false, reason: 'bad-session-id' };
    }
    if (record.sessionId !== expectedSessionId) {
      return { ok: false, reason: 'bad-session-id-mismatch' };
    }
    if (record.agentPreset !== 'chat' && record.agentPreset !== 'dots') {
      return { ok: false, reason: 'bad-preset' };
    }
    if (typeof record.title !== 'string') {
      return { ok: false, reason: 'bad-title' };
    }
    if (typeof record.createdAt !== 'string') {
      return { ok: false, reason: 'bad-created-at' };
    }
    if (typeof record.updatedAt !== 'string') {
      return { ok: false, reason: 'bad-updated-at' };
    }
    if (!peerIsNonNegativeInteger(record.messageCount)) {
      return { ok: false, reason: 'bad-message-count' };
    }
    if (typeof record.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(record.sha256)) {
      return { ok: false, reason: 'bad-sha256' };
    }
    if (typeof record.workspaceName !== 'string') {
      return { ok: false, reason: 'bad-workspace-name' };
    }
    if (!peerIsNonNegativeInteger(record.redactions)) {
      return { ok: false, reason: 'bad-redactions' };
    }
    if (Object.prototype.hasOwnProperty.call(record, 'model') && typeof record.model !== 'string') {
      return { ok: false, reason: 'bad-model' };
    }
    var staged = {
      schemaVersion: 1,
      sessionId: record.sessionId,
      agentPreset: record.agentPreset,
      title: record.title,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      messageCount: record.messageCount,
      sha256: record.sha256,
      workspaceName: record.workspaceName,
      redactions: record.redactions
    };
    if (typeof record.model === 'string') {
      staged.model = record.model;
    }
    return { ok: true, staged: staged };
  }

  /** 规范最终 `meta.json` 文本：键序固定、紧凑 JSON + 单 LF、owner 由 App 盖章。 */
  function peerMetaTextOf(staged, ownerDeviceId) {
    var meta = {
      schemaVersion: 1,
      sessionId: staged.sessionId,
      ownerDeviceId: ownerDeviceId,
      ownerHost: PEER_OWNER_HOST,
      agentPreset: staged.agentPreset,
      title: staged.title,
      createdAt: staged.createdAt,
      updatedAt: staged.updatedAt,
      messageCount: staged.messageCount,
      sha256: staged.sha256,
      workspaceName: staged.workspaceName,
      redactions: staged.redactions
    };
    if (typeof staged.model === 'string') {
      meta.model = staged.model;
    }
    return JSON.stringify(meta) + '\n';
  }

  /** 校验暂存 `session.jsonl` 原始字节：非空、LF 结尾、sha256、首行 header id。返回静态原因或 ''。 */
  function peerSessionFailureOf(bytes, staged) {
    if (bytes.length === 0) {
      return 'empty-transcript';
    }
    if (bytes[bytes.length - 1] !== 0x0a) {
      return 'missing-final-lf';
    }
    if (peerSha256Hex(bytes) !== staged.sha256) {
      return 'hash-mismatch';
    }
    var text = '';
    try {
      text = utf8Decode(bytes);
    } catch (error) {
      return 'bad-header';
    }
    var newline = text.indexOf('\n');
    var firstLine = newline >= 0 ? text.slice(0, newline) : text;
    var header;
    try {
      header = JSON.parse(firstLine);
    } catch (error) {
      return 'bad-header';
    }
    if (header === null || typeof header !== 'object' || Array.isArray(header) ||
      header.type !== 'session' || header.id !== staged.sessionId) {
      return 'bad-header';
    }
    return '';
  }

  function peerHostExists(path) {
    try {
      return hostCall('fileExists', [path]) === true;
    } catch (error) {
      return false;
    }
  }

  /** 读宿主文件为 base64 文本；不存在/读失败返回 null（空文件返回 ''）。 */
  function peerHostReadBase64(path) {
    if (!peerHostExists(path)) {
      return null;
    }
    try {
      var raw = hostCall('readFileBase64', [path]);
      return typeof raw === 'string' ? raw : null;
    } catch (error) {
      return null;
    }
  }

  function peerHostListNames(dir) {
    try {
      return parseNames(hostCall('readdir', [dir]));
    } catch (error) {
      return null;
    }
  }

  function peerHostStat(path) {
    if (!peerHostExists(path)) {
      return null;
    }
    try {
      return parseHostFsPayload(hostCall('stat', [path]));
    } catch (error) {
      return null;
    }
  }

  /** 暂存根：`<filesDir>/dsh-home/peer-export`（工作副本恒为 `<filesDir>/git-repo`）。 */
  function peerStagingRootOf(repoRoot) {
    return pathJoin(pathJoin(pathDirname(repoRoot), 'dsh-home'), PEER_EXPORT_DIR);
  }

  function peerEmptySummary() {
    return { published: [], unchanged: [], conflicts: [], invalid: [], incomplete: [] };
  }

  /** 同 id 冲突：`chats/<id>` 或 `chat-sessions/<其它设备>/<id>` 已存在（目录）→ 静态原因。 */
  function peerConflictFor(root, sessionId, ownerDeviceId) {
    var chatStat = peerHostStat(pathJoin(pathJoin(root, 'chats'), sessionId));
    if (chatStat !== null && chatStat.type === 'dir') {
      return 'chats-session-exists';
    }
    var sessionsRoot = pathJoin(root, PEER_SESSIONS_DIR);
    var names = peerHostListNames(sessionsRoot);
    if (names === null) {
      return null;
    }
    for (var i = 0; i < names.length; i++) {
      if (names[i] === ownerDeviceId) {
        continue;
      }
      var other = peerHostStat(pathJoin(pathJoin(sessionsRoot, names[i]), sessionId));
      if (other !== null && other.type === 'dir') {
        return 'other-device-session-exists';
      }
    }
    return null;
  }

  /** 原子写一个目标文件（同目录 tmp + rename；失败清 tmp，绝不留临时文件在目标目录）。 */
  function peerWriteAtomic(targetPath, encodedBase64) {
    var parent = pathDirname(targetPath);
    hostCall('mkdirp', [parent]);
    var tmp = targetPath + '.tmp-peer-' + Date.now().toString(36) + '-' + (++PEER_TMP_SEQ);
    try {
      var written = hostCall('writeFileBase64', [tmp, encodedBase64]);
      if (written !== true) {
        throw bridgeError('E_FS', '对端会话写盘失败');
      }
      if (hostCall('rename', [tmp, targetPath]) !== true) {
        throw bridgeError('E_FS', '对端会话重命名失败');
      }
    } catch (error) {
      try {
        if (peerHostExists(tmp)) {
          hostCall('unlink', [tmp]);
        }
      } catch (ignored) {
        // 清理 tmp 失败不掩盖原始失败
      }
      throw error;
    }
  }

  /**
   * 排水一轮暂存：只写 `<repo>/chat-sessions/<deviceId>/<sessionId>/{session.jsonl,meta.json}`。
   * 逐记录失败只进 summary（静态原因），本函数不抛；绝不删除暂存（清理由 peerPublishCleanup 做）。
   */
  function peerPublishOf(root, deviceId) {
    var summary = peerEmptySummary();
    var stagingRoot = peerStagingRootOf(root);
    var names = peerHostListNames(stagingRoot);
    if (names === null) {
      return summary;
    }
    names.sort();
    for (var i = 0; i < names.length; i++) {
      var name = names[i];
      var entry = pathJoin(stagingRoot, name);
      var entryStat = peerHostStat(entry);
      if (entryStat === null || entryStat.type !== 'dir') {
        continue;
      }
      // 目录名会进路径：先过安全 id（且拒绝临时残留标记），不安全的一律不碰、不回报名字。
      if (!isPublishablePeerSessionId(name)) {
        summary.invalid.push({
          sessionId: isSafePeerSessionId(name) ? name : '',
          reason: 'unsafe-session-id'
        });
        continue;
      }
      var stagedPath = pathJoin(entry, PEER_STAGED_FILE);
      var sessionPath = pathJoin(entry, PEER_SESSION_FILE);
      var stagedEncoded = peerHostReadBase64(stagedPath);
      var sessionEncoded = peerHostReadBase64(sessionPath);
      if (stagedEncoded === null || sessionEncoded === null) {
        summary.incomplete.push(name);
        continue;
      }
      var stagedText = '';
      var sessionBytes;
      try {
        stagedText = utf8Decode(base64ToBytes(stagedEncoded));
        sessionBytes = base64ToBytes(sessionEncoded);
      } catch (error) {
        summary.invalid.push({ sessionId: name, reason: 'bad-staged-json' });
        continue;
      }
      var parsed = parsePeerStagedForBridge(stagedText, name);
      if (!parsed.ok) {
        summary.invalid.push({ sessionId: name, reason: parsed.reason });
        continue;
      }
      var staged = parsed.staged;
      if (sessionBytes.length > PEER_MAX_SESSION_BYTES) {
        summary.invalid.push({ sessionId: name, reason: 'session-too-large' });
        continue;
      }
      var sessionFailure = peerSessionFailureOf(sessionBytes, staged);
      if (sessionFailure !== '') {
        summary.invalid.push({ sessionId: name, reason: sessionFailure });
        continue;
      }
      // 冲突检查先于任何写入：绝不写同 id 已在 PC chats/ 或别的设备命名空间里的会话。
      var conflict = peerConflictFor(root, name, deviceId);
      if (conflict !== null) {
        summary.conflicts.push({ sessionId: name, reason: conflict });
        continue;
      }
      var targetDir = pathJoin(pathJoin(pathJoin(root, PEER_SESSIONS_DIR), deviceId), name);
      var targetStat = peerHostStat(targetDir);
      if (targetStat !== null && targetStat.type !== 'dir') {
        summary.invalid.push({ sessionId: name, reason: 'target-not-directory' });
        continue;
      }
      var targetMetaPath = pathJoin(targetDir, PEER_META_FILE);
      var targetSessionPath = pathJoin(targetDir, PEER_SESSION_FILE);
      var existingSession = peerHostReadBase64(targetSessionPath);
      var existingMeta = peerHostReadBase64(targetMetaPath);
      var metaText = peerMetaTextOf(staged, deviceId);
      var metaEncoded = bytesToBase64(utf8Encode(metaText));
      var needsSession = existingSession !== sessionEncoded;
      var needsMeta = existingMeta !== metaEncoded;
      if (!needsSession && !needsMeta) {
        summary.unchanged.push(name);
        continue;
      }
      try {
        // 先写 session，再写 meta：崩溃在两者之间只会留下「无 meta 的残缺目标」，
        // 下一轮（或下次发布）按需要补齐/重写，不会把半份记录当成已发布（meta 是提交/读取锚点）。
        if (needsSession) {
          peerWriteAtomic(targetSessionPath, sessionEncoded);
        }
        if (needsMeta) {
          peerWriteAtomic(targetMetaPath, metaEncoded);
        }
      } catch (error) {
        summary.invalid.push({ sessionId: name, reason: 'write-failed' });
        continue;
      }
      summary.published.push(name);
    }
    return summary;
  }

  /** 读 HEAD 中某路径的 blob 字节（base64）；缺文件/读失败返回 null。 */
  async function peerHeadBlobBase64(git, root, headOid, filepath) {
    try {
      var blob = await git.readBlob({
        fs: session.fs, dir: root, oid: headOid, filepath: filepath
      });
      return bytesToBase64(blob.blob);
    } catch (error) {
      return null;
    }
  }

  /**
   * 清理暂存（只在调用点=本轮 push 成功之后由 `.ets` 调用）：
   * 仅当目标两文件在工作树的字节与暂存推出的规范字节完全一致、且都已进当前 HEAD 提交树时，
   * 才删除该暂存目录的两个文件（宿主无 rmdir，空目录保留无害，缺文件目录按不完整忽略）。
   * 其余（未发布 / 字节不一致 / 未提交 / 非法 / 已推送失败）一律保留，等下一周期重试。
   */
  async function peerPublishCleanupOf(git, root, deviceId) {
    var summary = { removed: [], kept: [] };
    var stagingRoot = peerStagingRootOf(root);
    var names = peerHostListNames(stagingRoot);
    if (names === null) {
      return summary;
    }
    names.sort();
    var headOid = '';
    try {
      headOid = await v2OidOf(git, 'HEAD');
    } catch (error) {
      headOid = '';
    }
    for (var i = 0; i < names.length; i++) {
      var name = names[i];
      if (!isPublishablePeerSessionId(name)) {
        continue;
      }
      var entry = pathJoin(stagingRoot, name);
      var entryStat = peerHostStat(entry);
      if (entryStat === null || entryStat.type !== 'dir') {
        continue;
      }
      var stagedPath = pathJoin(entry, PEER_STAGED_FILE);
      var sessionPath = pathJoin(entry, PEER_SESSION_FILE);
      var stagedEncoded = peerHostReadBase64(stagedPath);
      var sessionEncoded = peerHostReadBase64(sessionPath);
      if (stagedEncoded === null || sessionEncoded === null) {
        continue; // 不完整暂存：由下一次发布/清理按不完整处理
      }
      var staged = null;
      var sessionBytes = null;
      try {
        var parsed = parsePeerStagedForBridge(utf8Decode(base64ToBytes(stagedEncoded)), name);
        if (!parsed.ok) {
          summary.kept.push({ sessionId: name, reason: 'invalid' });
          continue;
        }
        staged = parsed.staged;
        sessionBytes = base64ToBytes(sessionEncoded);
      } catch (error) {
        summary.kept.push({ sessionId: name, reason: 'invalid' });
        continue;
      }
      if (sessionBytes.length > PEER_MAX_SESSION_BYTES || peerSessionFailureOf(sessionBytes, staged) !== '') {
        summary.kept.push({ sessionId: name, reason: 'invalid' });
        continue;
      }
      var targetDir = pathJoin(pathJoin(pathJoin(root, PEER_SESSIONS_DIR), deviceId), name);
      var targetMetaPath = pathJoin(targetDir, PEER_META_FILE);
      var targetSessionPath = pathJoin(targetDir, PEER_SESSION_FILE);
      var targetSession = peerHostReadBase64(targetSessionPath);
      var targetMeta = peerHostReadBase64(targetMetaPath);
      if (targetSession === null || targetMeta === null) {
        summary.kept.push({ sessionId: name, reason: 'not-published' });
        continue;
      }
      var metaEncoded = bytesToBase64(utf8Encode(peerMetaTextOf(staged, deviceId)));
      if (targetSession !== sessionEncoded || targetMeta !== metaEncoded) {
        summary.kept.push({ sessionId: name, reason: 'bytes-differ' });
        continue;
      }
      if (headOid.length === 0) {
        summary.kept.push({ sessionId: name, reason: 'not-committed' });
        continue;
      }
      var sessionRel = PEER_SESSIONS_DIR + '/' + deviceId + '/' + name + '/' + PEER_SESSION_FILE;
      var metaRel = PEER_SESSIONS_DIR + '/' + deviceId + '/' + name + '/' + PEER_META_FILE;
      var headSession = await peerHeadBlobBase64(git, root, headOid, sessionRel);
      var headMeta = await peerHeadBlobBase64(git, root, headOid, metaRel);
      if (headSession !== sessionEncoded || headMeta !== metaEncoded) {
        summary.kept.push({ sessionId: name, reason: 'not-committed' });
        continue;
      }
      try {
        // 删除暂存两文件（先 session 再 staged）；任一失败都保留报告并等下一轮重试。
        var removedSession = hostCall('unlink', [sessionPath]);
        var removedStaged = hostCall('unlink', [stagedPath]);
        if (removedSession === false || removedStaged === false) {
          summary.kept.push({ sessionId: name, reason: 'cleanup-failed' });
          continue;
        }
      } catch (error) {
        summary.kept.push({ sessionId: name, reason: 'cleanup-failed' });
        continue;
      }
      summary.removed.push(name);
    }
    return summary;
  }

  /**
   * args.protect（JSON 字符串）→ 受保护路径数组（b39 / D-1，P2-1 收紧）。
   *
   * 语义：调用方声明「这些路径本机有未提交改动（脏 / 待上传），快进后的工作副本同步**不得**
   * 覆盖它们」——它们的归属是这一轮的 union / 提交，不是远端那份。
   *
   * 只认本轮真的**重新推导或提交**的路径，这是白名单而不是「所有脏路径」（评审 P2-1）：
   * - `timeline/**`：union 会重算这些字节，提交集合也来自它们；
   * - `chat-declarations/tab-<16 位小写十六进制>.json`：平板自己的声明文件
   *   （mod-chat-declaration），本层唯一另一个写口，提交集合也总是带上它；
   * - `chat-prompts/tab-<16 位小写十六进制>/tp-<16 位小写十六进制>.json`：平板自己写的
   *   「一条待投递消息」（mod-app-chat-prompt-model），同一个理由 —— 这个文件由**本机**写入、
   *   而且是**同一轮**提交集合里的路径，所以快进后的工作副本对齐不得用远端那份（远端还没有它）
   *   覆盖它，否则用户刚打的那句话会被静默删掉。
   * - b68：`chat-sessions/<本机 deviceId>/<sessionId>/{meta.json,session.jsonl}`：本机从内嵌宿主
   *   暂存排水出来的对端会话投影，同样由本机写入、同一轮提交集合带上它；快进/对齐不得用远端
   *   旧版（或缺失）覆盖它。**只认 config.deviceId 对应命名空间的这两个文件**，别的设备命名空间
   *   一律不保护（旧命名空间只读）。
   * 其余（`chats/index.jsonl`、`devices/**`、仓库根文件……）**不保护**：它们没有 union，
   * 「保护」等于让下一轮提交把电脑导出的旧字节再推上去。`chats/index.jsonl` 尤其如此。
   *
   * 解析口径与 `pathsFromJson` 相同，之后再挡越界：含 `..`、反斜杠、以 `/` 开头、盘符开头的
   * 一律丢弃（这类字符串绝不交给 checkout）。
   */
  function protectPathsFromJson(raw, deviceId) {
    var list = pathsFromJson(raw);
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var p = typeof list[i] === 'string' ? list[i] : '';
      if (p.length === 0 || p.indexOf('..') >= 0 || p.indexOf('\\') >= 0 || p.charAt(0) === '/') {
        continue;
      }
      if (/^[A-Za-z]:/.test(p)) {
        continue;
      }
      var isTimeline = p.indexOf('timeline/') === 0;
      var isChatDeclaration = /^chat-declarations\/tab-[0-9a-f]{16}\.json$/.test(p);
      var isChatPrompt = /^chat-prompts\/tab-[0-9a-f]{16}\/tp-[0-9a-f]{16}\.json$/.test(p);
      var isPeerSession = isOwnPeerSessionPath(p, deviceId);
      if (!isTimeline && !isChatDeclaration && !isChatPrompt && !isPeerSession) {
        continue;
      }
      out.push(p);
    }
    return out;
  }

  /**
   * protect 输入的行数上限（b39 / P3-2，修复轮改为「只降级、绝不卡死」）。
   *
   * 桥的 `status` op 默认只回前 100 行脏路径；生产调用方（`GitSyncService.v2DirtyPaths`）现在传
   * `full:'true'` 拿**完整**列表，所以下面这个上限只是兜底。历史教训：上一版在这里抛错拒绝，
   * 而 `dirtyPathsOf()` 当时被截断在 100 行 —— 一旦设备脏路径 ≥100，每一轮都抛、周期永远不
   * union / 不提交 / 不推送，用户侧又没有「提交或撤销」的控件，等于永久卡死。
   * 现在的语义：调用方声明 `protectFull:'true'`（列表完整）⇒ 条数再多也照做；
   * 没声明且看着像被截断 ⇒ **跳过这次工作副本同步**（不 merge、不 checkout、不动 ref），
   * 返回 `skipped` 让周期继续跑 —— 少一次快进，绝不让整轮同步停摆。
   */
  var PROTECT_MAX_ROWS = 100;

  /** protect 原始条数是否可能被 status 的 100 行上限截断。 */
  function protectMayBeTruncated(raw) {
    return pathsFromJson(raw).length >= PROTECT_MAX_ROWS;
  }

  /** 调用方是否声明 protect 列表完整（`'true'` = 真的拿到了；`'false'` = 显式不知道）。 */
  function protectIsComplete(args) {
    return String(args.protectFull || '') === 'true';
  }

  /** 调用方是否**显式**说「我不知道这份列表完不完整」（终审 §15.1 A：空数组 ≠ 没有脏路径）。 */
  function protectIsDeclaredUnknown(args) {
    return String(args.protectFull || '') === 'false';
  }

  /**
   * 这次工作副本同步是否应当跳过。
   *
   * - 声明完整（`protectFull:'true'`）⇒ 不跳过（生产路径：`protect` 来自 `v2DirtyPaths()` 全量行）；
   * - 显式声明不知道（`'false'`）⇒ **跳过**：`protect` 可能只是「拿不到就退回的空数组」，
   *   这时候做 force checkout 会覆盖已 stage 的改动；
   * - 两个都没给（老调用方 / 直接调桥的测试）⇒ 退回旧口径：只有看着像被 100 行截断才跳过。
   */
  function protectIsUnsafe(args) {
    if (protectIsComplete(args)) {
      return false;
    }
    if (protectIsDeclaredUnknown(args)) {
      return true;
    }
    return protectMayBeTruncated(args.protect);
  }

  /** git.log 结果 → 可展示的提交列表。 */
  function commitsToReports(commits) {
    var out = [];
    var list = asArray(commits);
    for (var i = 0; i < list.length; i++) {
      out.push(mapCommit(list[i]));
    }
    return out;
  }

  // ---------------------------------------------------------------- 分支与 ahead/behind（A2）

  /** 计算 ahead/behind 时读取的提交条数上限（超出部分按「下界」处理，不联网、不读 packfile）。 */
  var BRANCH_LOG_DEPTH = 500;

  /**
   * 由「本地分支提交 sha 列表」与「远端分支提交 sha 列表」算 ahead/behind。
   *
   * 纯函数（与 ArkTS 侧 `model/syncError.ts` 的 `computeAheadBehind` 同一口径）：
   * 只看集合差，重复 sha 只算一次；两侧列表通常来自 `git.log`（新到旧），结果与顺序无关。
   */
  function computeAheadBehind(localShas, remoteShas) {
    var local = Array.isArray(localShas) ? localShas : [];
    var remote = Array.isArray(remoteShas) ? remoteShas : [];
    var remoteSet = Object.create(null);
    var localSet = Object.create(null);
    var i;
    for (i = 0; i < remote.length; i++) {
      var remoteSha = String(remote[i] === undefined || remote[i] === null ? '' : remote[i]).trim();
      if (remoteSha.length > 0) {
        remoteSet[remoteSha] = true;
      }
    }
    for (i = 0; i < local.length; i++) {
      var localSha = String(local[i] === undefined || local[i] === null ? '' : local[i]).trim();
      if (localSha.length > 0) {
        localSet[localSha] = true;
      }
    }
    var ahead = 0;
    var behind = 0;
    var key;
    for (key in localSet) {
      if (remoteSet[key] !== true) {
        ahead++;
      }
    }
    for (key in remoteSet) {
      if (localSet[key] !== true) {
        behind++;
      }
    }
    return {
      ahead: ahead,
      behind: behind,
      diverged: ahead > 0 && behind > 0,
      comparable: Object.keys(localSet).length > 0 || Object.keys(remoteSet).length > 0
    };
  }

  /**
   * 从 `git.statusMatrix()` 估冲突条目数。
   *
   * isomorphic-git 的 statusMatrix 没有「未合并」标记，这里用最接近的启发式：
   * HEAD / 工作区 / 暂存区**三者互不相同**（文件在三个地方都不一样）才算冲突。
   * 本应用从不 merge（pull 固定 fastForwardOnly），所以正常情况恒为 0；
   * 只有外部工具在仓库目录里做过合并才会出现。
   */
  function countConflicts(matrix) {
    if (!Array.isArray(matrix)) {
      return 0;
    }
    var conflicts = 0;
    for (var i = 0; i < matrix.length; i++) {
      var row = matrix[i];
      if (!Array.isArray(row) || row.length < 4) {
        continue;
      }
      var head = row[1];
      var workdir = row[2];
      var stage = row[3];
      if (head !== workdir && head !== stage && workdir !== stage) {
        conflicts++;
      }
    }
    return conflicts;
  }

  /**
   * 推送参数（纯函数）：远端 origin、ref 是分支名、**force 恒为 false**。
   *
   * 单测直接断言这个对象，防止以后有人为了「推上去就行」加上 `force: true`
   * （本应用的契约是永不覆盖远端历史）。
   */
  function pushPlan(branch) {
    var name = typeof branch === 'string' && branch.length > 0 ? branch : 'main';
    return { remote: 'origin', ref: name, refspec: 'refs/heads/' + name, force: false };
  }

  /** 读某 ref 的 oid；不存在/读失败返回 null（分支可能还没建，不抛）。 */
  async function refOid(git, ref) {
    try {
      var oid = await git.resolveRef({ fs: session.fs, dir: session.repoRoot, ref: ref });
      return oid === undefined || oid === null ? null : String(oid);
    } catch (error) {
      return null;
    }
  }

  /** 读某 ref 的提交 sha 列表（读不到返回空数组）。 */
  async function logShas(git, ref) {
    try {
      var commits = await git.log({ fs: session.fs, dir: session.repoRoot, ref: ref, depth: BRANCH_LOG_DEPTH });
      return shasFromLog(commits);
    } catch (error) {
      return [];
    }
  }

  /**
   * 本地分支 + 远端跟踪分支的状态：是否存在、oid、ahead/behind。
   *
   * ahead = 本地独有提交数（该推的量），behind = 远端独有提交数（该拉的量）。
   */
  async function branchState(git, branch) {
    var name = typeof branch === 'string' && branch.length > 0 ? branch : 'main';
    var localRef = 'refs/heads/' + name;
    var remoteRef = 'refs/remotes/origin/' + name;
    var localOid = await refOid(git, localRef);
    var remoteOid = await refOid(git, remoteRef);
    var localShas = localOid === null ? [] : asArray(await logShas(git, localRef));
    var remoteShas = remoteOid === null ? [] : asArray(await logShas(git, remoteRef));
    var range = computeAheadBehind(localShas, remoteShas);
    return {
      branch: name,
      localRef: localRef,
      remoteRef: remoteRef,
      localBranchExists: localOid !== null,
      remoteBranchExists: remoteOid !== null,
      localBranchOid: localOid,
      remoteBranchOid: remoteOid,
      ahead: range.ahead,
      behind: range.behind,
      diverged: range.diverged,
      comparable: range.comparable,
      localCommitCount: localShas.length,
      remoteCommitCount: remoteShas.length
    };
  }

  /**
   * 把 HEAD 换到目标分支（拉取/推送前调用），必要时先建出本地分支。
   *
   * 顺序：已在目标分支 → 什么都不做；本地有该分支 → checkout；本地没有但远端有 →
   * `writeRef refs/heads/<branch>` 指向远端 oid 再 checkout；都没有（空仓库）→
   * 返回 `from: 'empty'`，等提交后再由 `opPush` 补写引用。
   */
  async function ensureOnBranch(git, branch) {
    var name = branch;
    var current = await currentBranchOf(git);
    if (current === name) {
      return { switched: false, createdLocalBranch: false, current: current, from: 'current' };
    }
    var localOid = await refOid(git, 'refs/heads/' + name);
    if (localOid !== null) {
      await git.checkout({ fs: session.fs, dir: session.repoRoot, ref: name });
      return { switched: true, createdLocalBranch: false, current: name, from: 'local' };
    }
    var base = await refOid(git, 'refs/remotes/origin/' + name);
    var from = 'remote';
    if (base === null) {
      base = await refOid(git, 'HEAD');
      from = 'head';
    }
    if (base === null) {
      return { switched: false, createdLocalBranch: false, current: current, from: 'empty' };
    }
    await git.writeRef({ fs: session.fs, dir: session.repoRoot, ref: 'refs/heads/' + name, value: base, force: true });
    await git.checkout({ fs: session.fs, dir: session.repoRoot, ref: name });
    return { switched: true, createdLocalBranch: true, current: name, from: from };
  }

  // ---------------------------------------------------------------- fs 适配器

  function enoentError(target) {
    var error = new Error("ENOENT: no such file or directory, open '" + target + "'");
    error.code = 'ENOENT';
    return error;
  }

  /** fs.readFile 的 options 是否要求文本结果（isomorphic-git 用 {encoding:'utf8'} 读 config/refs）。 */
  function wantsText(options) {
    if (typeof options === 'string') {
      return options.length > 0;
    }
    return !!(options && typeof options === 'object' && typeof options.encoding === 'string' && options.encoding.length > 0);
  }

  /**
   * 宿主 fs 失败信封（mod-crash-settings-sync）：宿主侧 readdir/stat **不再同步抛异常**
   * （那会跨 JS 代理升级成 fatal Js Error 杀进程），而是返回 `{__fsFailure:true,code,path}`。
   * 这里把它在 Promise 链内部还原成带 POSIX code 的普通 Error：git 需要的是 rejected promise，
   * 绝不能拿到 `[]` 那种「目录存在但为空」的假成功（会把 unborn .git 误判成空仓库）。
   */
  function parseHostFsPayload(raw) {
    var value = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (value && value.__fsFailure === true) {
      var code = typeof value.code === 'string' && value.code.length > 0 ? value.code : 'E_FS_UNKNOWN';
      var error = new Error('宿主文件系统读取失败（' + code + '）：' + (value.path || ''));
      error.code = code;
      throw error;
    }
    return value;
  }

  function parseNames(raw) {
    var value = parseHostFsPayload(raw);
    if (!value || typeof value.length !== 'number') {
      throw bridgeError('E_FS', '宿主 readdir 返回的不是数组');
    }
    var names = [];
    for (var i = 0; i < value.length; i++) {
      if (typeof value[i] === 'string') {
        names.push(value[i]);
      }
    }
    return names;
  }

  function makeStatObject(info, target) {
    var type = info && typeof info.type === 'string' ? info.type : 'file';
    var mode = info && typeof info.mode === 'number' && info.mode > 0 ? info.mode : 0;
    if (mode === 0) {
      mode = type === 'dir' ? 0o40000 : type === 'symlink' ? 0o120000 : 0o100644;
    }
    var size = info && typeof info.size === 'number' ? info.size : 0;
    var mtimeMs = info && typeof info.mtimeMs === 'number' ? info.mtimeMs : 0;
    return {
      path: target,
      type: type,
      mode: mode,
      size: size,
      mtimeMs: mtimeMs,
      mtime: new Date(mtimeMs),
      ctimeMs: mtimeMs,
      ctime: new Date(mtimeMs),
      birthtimeMs: mtimeMs,
      ino: 0,
      dev: 0,
      uid: 0,
      gid: 0,
      isFile: function () {
        return type === 'file';
      },
      isDirectory: function () {
        return type === 'dir';
      },
      isSymbolicLink: function () {
        return type === 'symlink';
      },
      isBlockDevice: function () {
        return false;
      },
      isCharacterDevice: function () {
        return false;
      },
      isFIFO: function () {
        return false;
      },
      isSocket: function () {
        return false;
      }
    };
  }

  function readHostStat(target) {
    if (hostCall('fileExists', [target]) !== true) {
      return null;
    }
    var raw = hostCall('stat', [target]);
    var info = parseHostFsPayload(raw);
    return makeStatObject(info, target);
  }

  function readHostFileBase64(target) {
    if (hostCall('fileExists', [target]) !== true) {
      return null;
    }
    var encoded = hostCall('readFileBase64', [target]);
    return typeof encoded === 'string' ? encoded : null;
  }

  function listFilesRecursive(absoluteDir, relativePrefix) {
    var names;
    try {
      names = parseNames(hostCall('readdir', [absoluteDir]));
    } catch (error) {
      return [];
    }
    names.sort();
    var collected = [];
    for (var i = 0; i < names.length; i++) {
      var childAbsolute = pathJoin(absoluteDir, names[i]);
      var childRelative = relativePrefix === '' ? names[i] : relativePrefix + '/' + names[i];
      var stat = readHostStat(childAbsolute);
      if (stat === null) {
        continue;
      }
      if (stat.isDirectory()) {
        var nested = listFilesRecursive(childAbsolute, childRelative);
        for (var j = 0; j < nested.length; j++) {
          collected.push(nested[j]);
        }
      } else {
        collected.push(childRelative);
      }
    }
    return collected;
  }

  function listDeviceFiles(deviceId) {
    var relativeDir = 'devices/' + deviceId;
    return listFilesRecursive(pathJoin(session.repoRoot, relativeDir), relativeDir);
  }

  function createFs() {
    function readFile(path, options) {
      return Promise.resolve().then(function () {
        var target = normalizePath(path);
        if (hostCall('fileExists', [target]) !== true) {
          throw enoentError(target);
        }
        var encoded = hostCall('readFileBase64', [target]);
        if (typeof encoded !== 'string') {
          throw enoentError(target);
        }
        if (encoded.length === 0) {
          // 空字符串既可能是空文件，也可能是宿主读失败：再判一次存在性
          if (hostCall('fileExists', [target]) !== true) {
            throw enoentError(target);
          }
          return wantsText(options) ? '' : new Uint8Array(0);
        }
        var bytes = base64ToBytes(encoded);
        // isomorphic-git 读 .git/config、packed-refs、refs/*、shallow 时带 {encoding:'utf8'}，
        // 期望拿到字符串（Buffer 会走进 GitConfig 的 split 分支而崩溃）
        return wantsText(options) ? utf8Decode(bytes) : bytes;
      });
    }

    function writeFile(path, data) {
      return Promise.resolve().then(function () {
        var target = normalizePath(path);
        var parent = pathDirname(target);
        if (parent !== '.' && parent !== '/') {
          hostCall('mkdirp', [parent]);
        }
        var encoded = bytesToBase64(toBytes(data));
        var ok = hostCall('writeFileBase64', [target, encoded]);
        if (ok === false) {
          throw bridgeError('E_FS', '写入文件失败：' + target);
        }
        return true;
      });
    }

    function unlink(path) {
      return Promise.resolve().then(function () {
        var target = normalizePath(path);
        var ok = hostCall('unlink', [target]);
        if (ok === false) {
          if (hostCall('fileExists', [target]) !== true) {
            throw enoentError(target);
          }
          throw bridgeError('E_FS', '删除文件失败：' + target);
        }
        return true;
      });
    }

    function readdir(path) {
      return Promise.resolve().then(function () {
        var target = normalizePath(path);
        return parseNames(hostCall('readdir', [target]));
      });
    }

    function mkdir(path) {
      return Promise.resolve().then(function () {
        hostCall('mkdirp', [normalizePath(path)]);
        return true;
      });
    }

    function purge(target) {
      var names;
      try {
        names = parseNames(hostCall('readdir', [target]));
      } catch (error) {
        return;
      }
      for (var i = 0; i < names.length; i++) {
        var child = pathJoin(target, names[i]);
        var stat = readHostStat(child);
        if (stat === null) {
          continue;
        }
        if (stat.isDirectory()) {
          purge(child);
        } else {
          try {
            hostCall('unlink', [child]);
          } catch (ignored) {
            // 尽力删除；宿主没有 rmdir，目录条目本身删不掉，但 git 流程不依赖它
          }
        }
      }
    }

    function rmdir(path) {
      return Promise.resolve().then(function () {
        purge(normalizePath(path));
        return true;
      });
    }

    function stat(path) {
      return Promise.resolve().then(function () {
        var target = normalizePath(path);
        var built = readHostStat(target);
        if (built === null) {
          throw enoentError(target);
        }
        return built;
      });
    }

    function readlink(path) {
      return Promise.reject(
        bridgeError('E_FS', '本机文件桥不支持符号链接读取：' + normalizePath(path))
      );
    }

    function symlink(linkTarget, path) {
      return Promise.reject(
        bridgeError('E_FS', '本机文件桥不支持符号链接写入：' + normalizePath(path))
      );
    }

    function rename(oldPath, newPath) {
      return Promise.resolve().then(function () {
        var from = normalizePath(oldPath);
        var to = normalizePath(newPath);
        var parent = pathDirname(to);
        if (parent !== '.' && parent !== '/') {
          hostCall('mkdirp', [parent]);
        }
        if (hostCall('rename', [from, to]) === false) {
          throw bridgeError('E_FS', '重命名失败：' + from + ' → ' + to);
        }
        return true;
      });
    }

    return {
      readFile: readFile,
      writeFile: writeFile,
      unlink: unlink,
      readdir: readdir,
      mkdir: mkdir,
      rmdir: rmdir,
      stat: stat,
      lstat: stat,
      readlink: readlink,
      symlink: symlink,
      rename: rename
    };
  }

  // ---------------------------------------------------------------- http 适配器

  function lowerHeaders(headers) {
    var out = Object.create(null);
    if (!headers || typeof headers !== 'object') {
      return out;
    }
    for (var key in headers) {
      if (!Object.prototype.hasOwnProperty.call(headers, key)) {
        continue;
      }
      var value = headers[key];
      if (value === undefined || value === null) {
        continue;
      }
      out[String(key).toLowerCase()] = String(value);
    }
    return out;
  }

  function byteStream(bytes) {
    var consumed = false;
    var stream = {
      next: function () {
        if (consumed) {
          return Promise.resolve({ done: true, value: undefined });
        }
        consumed = true;
        return Promise.resolve({ done: false, value: bytes });
      },
      return: function () {
        consumed = true;
        return Promise.resolve({ done: true, value: undefined });
      },
      throw: function (error) {
        consumed = true;
        return Promise.reject(error);
      }
    };
    if (typeof Symbol !== 'undefined' && Symbol.asyncIterator) {
      stream[Symbol.asyncIterator] = function () {
        return stream;
      };
    }
    return stream;
  }

  function collectBody(body) {
    return new Promise(function (resolve, reject) {
      try {
        if (body === undefined || body === null) {
          resolve(new Uint8Array(0));
          return;
        }
        if (body instanceof Uint8Array) {
          resolve(body);
          return;
        }
        if (typeof ArrayBuffer !== 'undefined' && body instanceof ArrayBuffer) {
          resolve(new Uint8Array(body));
          return;
        }
        if (typeof body === 'string') {
          resolve(utf8Encode(body));
          return;
        }
        var hasAsync = typeof Symbol !== 'undefined' && Symbol.asyncIterator && typeof body[Symbol.asyncIterator] === 'function';
        var hasSync = typeof Symbol !== 'undefined' && Symbol.iterator && typeof body[Symbol.iterator] === 'function';
        if (typeof body.next === 'function' || hasAsync || hasSync) {
          var iterator = hasAsync ? body[Symbol.asyncIterator]() : hasSync ? body[Symbol.iterator]() : body;
          var chunks = [];
          var total = 0;
          var finish = function (step) {
            if (!step || step.done) {
              resolve(concatBytes(chunks, total));
              return;
            }
            var chunk = toBytes(step.value);
            chunks.push(chunk);
            total += chunk.length;
            pump();
          };
          var pump = function () {
            var step;
            try {
              step = iterator.next();
            } catch (error) {
              reject(error);
              return;
            }
            if (step && typeof step.then === 'function') {
              step.then(finish, reject);
              return;
            }
            finish(step);
          };
          pump();
          return;
        }
        resolve(toBytes(body));
      } catch (error) {
        reject(error);
      }
    });
  }

  function createHttp() {
    return {
      request: function (options) {
        return new Promise(function (resolve, reject) {
          var opts = options || {};
          var url = opts.url;
          if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
            reject(bridgeError('E_HTTP', '仅支持 http(s) 远端地址：' + sanitizeMessage(url)));
            return;
          }
          var method = String(opts.method || 'GET').toUpperCase();
          collectBody(opts.body).then(
            function (bodyBytes) {
              var id = 'http-' + String(++session.httpSeq);
              var timer = setTimeout(function () {
                if (session.pendingHttp[id]) {
                  delete session.pendingHttp[id];
                  reject(
                    bridgeError(
                      'E_HTTP',
                      '网络请求超时（' + Math.round(HTTP_TIMEOUT_MS / 1000) + ' 秒）：' + url
                    )
                  );
                }
              }, HTTP_TIMEOUT_MS);
              session.pendingHttp[id] = {
                resolve: resolve,
                reject: reject,
                url: url,
                method: method,
                timer: timer
              };
              var payload = {
                url: url,
                method: method,
                headers: lowerHeaders(opts.headers),
                bodyBase64: bodyBytes.length === 0 ? '' : bytesToBase64(bodyBytes)
              };
              try {
                hostCall('httpRequest', [id, JSON.stringify(payload)]);
              } catch (error) {
                clearTimeout(timer);
                delete session.pendingHttp[id];
                reject(error);
              }
            },
            function (error) {
              reject(normalizeError(error));
            }
          );
        });
      }
    };
  }

  function onHttpResult(json) {
    var message;
    try {
      message = typeof json === 'string' ? JSON.parse(json) : json;
    } catch (error) {
      return false;
    }
    if (!message || typeof message !== 'object') {
      return false;
    }
    var pending = session.pendingHttp[message.id];
    if (!pending) {
      return false;
    }
    delete session.pendingHttp[message.id];
    if (pending.timer) {
      clearTimeout(pending.timer);
    }
    if (message.error && typeof message.error === 'object') {
      pending.reject(
        bridgeError(
          'E_HTTP',
          '网络请求失败：' + sanitizeMessage(message.error.message || message.error.code || '未知错误')
        )
      );
      return true;
    }
    var statusCode = typeof message.statusCode === 'number' ? message.statusCode : 0;
    if (statusCode === 0) {
      pending.reject(
        bridgeError('E_HTTP', '网络请求未取得响应（DNS/证书/网络不可达）：' + pending.url)
      );
      return true;
    }
    var bytes;
    try {
      bytes = base64ToBytes(message.bodyBase64 === undefined ? '' : message.bodyBase64);
    } catch (error) {
      pending.reject(normalizeError(error));
      return true;
    }
    pending.resolve({
      url: typeof message.url === 'string' && message.url.length > 0 ? message.url : pending.url,
      method: pending.method,
      headers: lowerHeaders(message.headers),
      statusCode: statusCode,
      statusMessage: typeof message.statusMessage === 'string' ? message.statusMessage : '',
      body: byteStream(bytes)
    });
    return true;
  }

  // ---------------------------------------------------------------- 认证

  /**
   * HTTPS 认证：token 作为密码，用户名由 **ArkTS 侧传下来的 config.username** 决定。
   *
   * Gitee 的用户名必须=登录名（写死 x-access-token 必然 401），GitHub 才是 x-access-token。
   * 兜底规则在 model/gitAuth.ts 的 esolveGitUsername()，这里只消费，不再硬编码。
   * SSH 不支持。
   */
  function makeOnAuth(config) {
    return function onAuth() {
      var token = config && config.token;
      if (typeof token !== 'string' || token.length === 0) {
        // 无 token 时取消而不是拿空密码重试；上层会得到 E_AUTH 中文提示
        return { cancel: true };
      }
      var username = config && config.username;
      if (typeof username !== 'string' || username.length === 0) {
        // 防御：ArkTS 侧漏传用户名时不猜默认值（猜错平台就是 401），直接取消并给中文原因
        throw bridgeError('E_AUTH', '缺少认证用户名：Gitee 需填写登录名，GitHub 留空即可');
      }
      return { username: username, password: token };
    };
  }

  // ---------------------------------------------------------------- 远端

  function requireRepoUrl(config) {
    var url = config && config.repoUrl;
    if (typeof url !== 'string' || url.length === 0) {
      throw bridgeError('E_GIT', '未配置仓库地址（repoUrl），请先在设置页填写');
    }
    if (!/^https?:\/\//i.test(url)) {
      throw bridgeError('E_GIT', '仅支持 HTTPS 仓库地址（本应用不支持 SSH）：' + sanitizeMessage(url));
    }
    return url;
  }

  async function ensureRemote(git, config) {
    var url = requireRepoUrl(config);
    var existing;
    try {
      existing = await git.getConfig({ fs: session.fs, dir: session.repoRoot, path: 'remote.origin.url' });
    } catch (error) {
      existing = undefined;
    }
    if (existing === url) {
      return url;
    }
    await git.addRemote({
      fs: session.fs,
      dir: session.repoRoot,
      remote: 'origin',
      url: url,
      force: true
    });
    return url;
  }

  // ---------------------------------------------------------------- 设备目录保护（自动 clone 前）

  function snapshotDeviceFiles(deviceId) {
    var backup = [];
    var files = asArray(listDeviceFiles(deviceId));
    for (var i = 0; i < files.length; i++) {
      var absolute = pathJoin(session.repoRoot, files[i]);
      var encoded = readHostFileBase64(absolute);
      if (encoded !== null) {
        backup.push({ path: absolute, relative: files[i], base64: encoded });
      }
    }
    return backup;
  }

  /**
   * 按行求并集（JSONL 只追加语义）：远端克隆结果在前，本地独有行追加在后。
   * 完全相同的行去重；同一 id 的不同版本都保留，交给 foldById 按 ts 折叠。
   */
  function unionJsonl(firstText, secondText) {
    var seen = Object.create(null);
    var lines = [];
    var feed = function (text) {
      var parts = String(text === undefined || text === null ? '' : text).split('\n');
      for (var i = 0; i < parts.length; i++) {
        var line = parts[i];
        if (line === '' || /^\s*$/.test(line)) {
          continue;
        }
        if (seen[line] === true) {
          continue;
        }
        seen[line] = true;
        lines.push(line);
      }
    };
    feed(firstText);
    feed(secondText);
    return lines.length === 0 ? '' : lines.join('\n') + '\n';
  }

  /**
   * 自动 clone 之前若本机已有 `devices/<deviceId>/` 文件（例如首次同步前先写了草稿），
   * clone 的 checkout 会覆盖同名文件。这里在 clone 之后把本地内容补回来：
   *   - 克隆缺失的文件：整体写回；
   *   - `.jsonl`：远端行 + 本地独有行求并集（只追加语义，不丢数据）；
   *   - 其它（附件按 sha256 命名）：保留远端版本（内容本来相同）。
   */
  function restoreDeviceFiles(backup) {
    var report = { restored: [], unioned: [], kept: [] };
    for (var i = 0; i < backup.length; i++) {
      var item = backup[i];
      if (hostCall('fileExists', [item.path]) !== true) {
        hostCall('writeFileBase64', [item.path, item.base64]);
        report.restored.push(item.relative);
        continue;
      }
      var current = readHostFileBase64(item.path);
      if (current === item.base64) {
        report.kept.push(item.relative);
        continue;
      }
      if (/\.jsonl$/i.test(item.path)) {
        var mergedText = unionJsonl(
          utf8Decode(base64ToBytes(current === null ? '' : current)),
          utf8Decode(base64ToBytes(item.base64))
        );
        var mergedBase64 = bytesToBase64(utf8Encode(mergedText));
        if (mergedBase64 !== current) {
          hostCall('writeFileBase64', [item.path, mergedBase64]);
          report.unioned.push(item.relative);
        } else {
          report.kept.push(item.relative);
        }
        continue;
      }
      report.kept.push(item.relative);
    }
    return report;
  }

  // ---------------------------------------------------------------- 操作实现

  async function opInit(args) {
    var config = applyConfig(args);
    var root = ensureRepo();
    var git = gitApi();
    var branch = config.branch || 'main';
    var alreadyInitialized = repoInitialized();
    if (!alreadyInitialized) {
      await git.init({ fs: session.fs, dir: root, defaultBranch: branch });
    }
    if (config.authorName || config.authorEmail) {
      var author = authorOf(config);
      await git.setConfig({ fs: session.fs, dir: root, path: 'user.name', value: author.name });
      await git.setConfig({ fs: session.fs, dir: root, path: 'user.email', value: author.email });
    }
    if (typeof config.repoUrl === 'string' && config.repoUrl.length > 0) {
      await ensureRemote(git, config);
    }
    var current = await currentBranchOf(git);
    return {
      initialized: true,
      alreadyInitialized: alreadyInitialized,
      branch: current || branch,
      head: await resolveHead(git),
      repoRoot: root
    };
  }

  /**
   * clone 失败时把半成品 `.git` 改名隔离（宿主没有删除目录的接口），
   * 这样下一次「拉取」还能重新 clone，而不是卡在「有目录但没提交」的死状态。
   * 返回隔离后的目录名（失败返回空串）。
   */
  function quarantineBrokenRepo() {
    var gitDir = pathJoin(session.repoRoot, '.git');
    try {
      if (hostCall('fileExists', [gitDir]) !== true) {
        return '';
      }
      var target = pathJoin(session.repoRoot, CLONE_QUARANTINE_PREFIX + String(Date.now()));
      if (hostCall('rename', [gitDir, target]) === false) {
        return '';
      }
      return target;
    } catch (error) {
      return '';
    }
  }

  /**
   * clone 操作本体（`OP_HANDLERS.clone` 的直接目标，也是门面 `GitSyncService.ensureRepoInitialised()`
   * 走的唯一 clone 入口）。mod-p0a-no-main-probe 起，**App 路径（args.autoInit === 'true'）在
   * 任何 git.clone 之前必须过 probeRemoteRefs**：空远端直接本地 init 返回首跑态，
   * 非空无 main 给 typed 文案，探测失败给 typed 未定；只有确认有 main 才 clone。
   * `skipProbe` 只由已在本函数上游做过同一决策的 `ensureRepoInitialised` / `opPull` 传入，
   * 避免二次探测。直接调桥且不带 autoInit 的单测保持旧 clone 语义（它们是传输/隔离测试，不测首跑）。
   */
  async function opClone(args, skipProbe) {
    var config = applyConfig(args);
    var root = ensureRepo();
    var git = gitApi();
    var branch = config.branch || 'main';
    if (repoInitialized()) {
      return {
        cloned: false,
        alreadyInitialized: true,
        branch: await currentBranchOf(git),
        head: await resolveHead(git),
        repoRoot: root
      };
    }
    var url = requireRepoUrl(config);
    var backup = config.deviceId ? snapshotDeviceFiles(config.deviceId) : [];
    if (skipProbe !== true && args && args.autoInit === 'true') {
      var probe = await probeRemoteRefs(git, config, url);
      if (probe.empty) {
        await git.init({ fs: session.fs, dir: root, defaultBranch: branch });
        await ensureRemote(git, config);
        var preservedEmpty = backup.length > 0 ? restoreDeviceFiles(backup) : { restored: [], unioned: [], kept: [] };
        return {
          cloned: false, initialized: true, emptyRemote: true, repoRoot: root,
          message: '远端仓库为空（首次同步的正常起点），正在初始化 main 时间线',
          branch: await currentBranchOf(git), head: await resolveHead(git), localPreserved: preservedEmpty
        };
      }
      if (probe.heads.indexOf(branch) < 0) {
        var label = probe.heads.length > 0
          ? '远端已有分支：' + probe.heads.join('、')
          : '远端已有引用：' + probe.names.join('、');
        throw bridgeError(
          'E_GIT',
          label + '；缺少 ' + branch +
            '。远端并非空仓库，本应用不会克隆，也不会覆盖任何已有历史；' +
            '下一步：把远端默认分支改名为 ' + branch + '（或改用空仓库）后重试'
        );
      }
    }
    try {
      await git.clone({
        fs: session.fs,
        http: session.http,
        dir: root,
        url: url,
        ref: branch,
        singleBranch: true,
        onAuth: makeOnAuth(config),
        author: authorOf(config)
      });
    } catch (error) {
      var quarantined = quarantineBrokenRepo();
      var normalized = normalizeError(error);
      if (quarantined.length > 0) {
        normalized.message =
          normalized.message + '（已隔离未完成的本地仓库 ' + quarantined + '，可直接再次拉取）';
      }
      throw normalized;
    }
    var preserved = backup.length > 0 ? restoreDeviceFiles(backup) : { restored: [], unioned: [], kept: [] };
    await ensureRemote(git, config);
    return {
      cloned: true,
      branch: await currentBranchOf(git),
      head: await resolveHead(git),
      url: url,
      repoRoot: root,
      localPreserved: preserved
    };
  }

  /** clone 失败隔离目录的固定前缀（只作识别，不参与仓库是否初始化的判定）。 */
  var CLONE_QUARANTINE_PREFIX = '.git.clone-failed-';

  /** 纯判定：名字是否是 clone 失败隔离目录。老设备上的陈旧隔离目录一律按「无关目录」处理。 */
  function isCloneQuarantineDir(name) {
    return typeof name === 'string' && name.indexOf(CLONE_QUARANTINE_PREFIX) === 0;
  }

  /**
   * mod-sync-silent-autoinit 的历史谓词，保留给诊断 / 单测与旧守卫。
   * 空仓库判定**不再**用它：getRemoteInfo 返回的嵌套 refs 对象形状随服务端而变
   * （Gitee 空仓库在某些形状下会被误判成「非空无 main」），改用 listServerRefs 的原始引用数组。
   */
  function remoteHasNoRefs(info) {
    var refs = (info && info.refs) || {};
    var keys = Object.keys(refs);
    for (var i = 0; i < keys.length; i++) {
      var group = refs[keys[i]];
      if (typeof group === 'string' && group.length > 0) {
        return false;
      }
      if (group && typeof group === 'object' && Object.keys(group).length > 0) {
        return false;
      }
    }
    return true;
  }

  /** 从 listServerRefs 的 {ref,oid} 数组取 heads 名（去掉 refs/heads/ 前缀），排序去重。 */
  function serverRefHeadNames(serverRefs) {
    var out = [];
    if (!Array.isArray(serverRefs)) {
      return out;
    }
    for (var i = 0; i < serverRefs.length; i++) {
      var raw = serverRefs[i] && typeof serverRefs[i].ref === 'string'
        ? serverRefs[i].ref
        : (typeof serverRefs[i] === 'string' ? serverRefs[i] : '');
      if (raw.indexOf('refs/heads/') === 0) {
        var name = raw.slice('refs/heads/'.length);
        if (name.length > 0 && out.indexOf(name) < 0) {
          out.push(name);
        }
      }
    }
    out.sort();
    return out;
  }

  /** 从同一数组取展示名：heads 原名，其它类别带类别前缀（tags/v1），排序去重。 */
  function serverRefDisplayNames(serverRefs) {
    var out = [];
    if (!Array.isArray(serverRefs)) {
      return out;
    }
    for (var i = 0; i < serverRefs.length; i++) {
      var raw = serverRefs[i] && typeof serverRefs[i].ref === 'string'
        ? serverRefs[i].ref
        : (typeof serverRefs[i] === 'string' ? serverRefs[i] : '');
      if (raw.length === 0) {
        continue;
      }
      var label = raw.indexOf('refs/heads/') === 0
        ? raw.slice('refs/heads/'.length)
        : (raw.indexOf('refs/') === 0 ? raw.slice('refs/'.length) : raw);
      if (label.length > 0 && out.indexOf(label) < 0) {
        out.push(label);
      }
    }
    out.sort();
    return out;
  }

  /**
   * 远端状态探测（mod-p0a-no-main-probe，先决策后落地）：
   * 用 isomorphic-git 1.25.3 的 `listServerRefs({http,url,onAuth})` 取**原始引用数组**判定空仓：
   * 空数组 = 服务端一个引用都没有 = 真正的首跑态；这个数组不受嵌套 `refs.heads/tags/pull`
   * 的对象形状差异影响。**探测抛错一律 typed 失败，绝不再 fallthrough 到 git.clone**——
   * 旧实现「探测不到就克隆」正是把空仓库误报成「Could not find main」并留下隔离目录的根因。
   * 只有数组非空且确认存在 main 分支时才允许后续 clone（普通首次克隆路径）。
   */
  async function probeRemoteRefs(git, config, url) {
    var serverRefs;
    try {
      serverRefs = await git.listServerRefs({
        http: session.http, url: url, onAuth: makeOnAuth(config)
      });
    } catch (error) {
      var text = sanitizeMessage(error && error.message !== undefined ? error.message : error);
      throw bridgeError(
        'E_GIT',
        '无法确认远端状态（探测失败）：' + text +
          '；下一步：检查网络与仓库地址后重试（本应用不会克隆，也不会覆盖任何远端历史）'
      );
    }
    if (!Array.isArray(serverRefs)) {
      throw bridgeError(
        'E_GIT',
        '无法确认远端状态（探测返回异常）；下一步：重试（本应用不会克隆，也不会覆盖任何远端历史）'
      );
    }
    if (serverRefs.length === 0) {
      return { empty: true, heads: [], names: [] };
    }
    // mod-empty-remote-unborn-head：空仓库的 advertisement 可能带一个未出生的 HEAD 符号项
    // （oid 全零 / name=HEAD / EOF 收尾），它不是真实引用，不能被当成「远端已有引用」而挡住引导。
    // 只认真正的 refs/** 且 oid 非全零的条目；这是判空前的纯过滤，不改变三类决策语义。
    var realRefs = [];
    for (var r = 0; r < serverRefs.length; r++) {
      var entry = serverRefs[r];
      var raw = entry && typeof entry.ref === 'string'
        ? entry.ref : (typeof entry === 'string' ? entry : '');
      if (raw.indexOf('refs/') !== 0 || raw === 'HEAD' || /^EOF\b/i.test(raw)) {
        continue;
      }
      var oid = entry && typeof entry.oid === 'string' ? entry.oid : '';
      if (/^0{40}$/.test(oid)) {
        continue; // 全零 = 未出生引用
      }
      realRefs.push(entry);
    }
    if (realRefs.length === 0) {
      return { empty: true, heads: [], names: [] };
    }
    var heads = serverRefHeadNames(realRefs);
    var names = serverRefDisplayNames(realRefs);
    // getRemoteInfo 只在已确认非空时用于**补充分支名**；即使它抛错或形状异常也不影响决策。
    try {
      var info = await git.getRemoteInfo({ http: session.http, url: url, onAuth: makeOnAuth(config) });
      var infoHeads = Object.keys((info && info.refs && info.refs.heads) || {});
      for (var i = 0; i < infoHeads.length; i++) {
        if (heads.indexOf(infoHeads[i]) < 0) {
          heads.push(infoHeads[i]);
        }
      }
      heads.sort();
    } catch (ignored) {
      // 形状差异 / 二次探测失败：以 listServerRefs 的数组为准。
    }
    return { empty: false, heads: heads, names: names };
  }

  /**
   * 静默初始化前置步骤（mod-sync-silent-autoinit + mod-p0a-no-main-probe）：
   * 所有需要工作副本的 op 在触碰 .git 之前先过这里。
   * - 已有仓库 → 空操作；`remoteLayout` 是只读远端探测，不需要工作副本，直接跳过；
   * - 空远端（listServerRefs 空数组）→ 本地 init + 配 origin，交给 E_REMOTE_EMPTY 首跑引导；
   *   这一支**没有 git.clone 调用**，也就不会产生 .git.clone-failed-* 隔离目录；
   * - 远端非空且有 main → 普通首次 clone（opClone）；
   * - 远端非空但没有 main → typed 错误并点名实际分支，**不克隆、不建引用、不覆盖任何历史**；
   * - 探测抛错 / 形状异常 → typed「无法确认远端状态」，**不克隆**（fail-closed，下次重试重探）；
   * - 直接调桥（单测 / 内部不变量）不带 autoInit 时本函数空跑，旧 E_GIT 不变量仍守住。
   * 老设备上的 `.git.clone-failed-*` 是孤立目录，repoInitialized() 只看确切的 `.git`，
   * 永远不会被它误判，下一次同步无需卸载 / 清数据即可正常初始化。
   */
  async function ensureRepoInitialised(args) {
    var config = applyConfig(args);
    var root = ensureRepo();
    var git = gitApi();
    if (repoInitialized()) {
      return {
        cloned: false, alreadyInitialized: true, repoRoot: root,
        branch: await currentBranchOf(git), head: await resolveHead(git)
      };
    }
    if (!args || args.autoInit !== 'true' || args.op === 'remoteLayout') {
      return { cloned: false, skipped: true, repoRoot: root };
    }
    var url = requireRepoUrl(config);
    var branch = config.branch || 'main';
    var backup = config.deviceId ? snapshotDeviceFiles(config.deviceId) : [];
    var probe = await probeRemoteRefs(git, config, url);
    if (probe.empty) {
      await git.init({ fs: session.fs, dir: root, defaultBranch: branch });
      await ensureRemote(git, config);
      var preservedEmpty = backup.length > 0 ? restoreDeviceFiles(backup) : { restored: [], unioned: [], kept: [] };
      return {
        cloned: false, initialized: true, emptyRemote: true, repoRoot: root,
        branch: await currentBranchOf(git), head: await resolveHead(git), localPreserved: preservedEmpty
      };
    }
    if (probe.heads.indexOf(branch) < 0) {
      var label = probe.heads.length > 0
        ? '远端已有分支：' + probe.heads.join('、')
        : '远端已有引用：' + probe.names.join('、');
      throw bridgeError(
        'E_GIT',
        label + '；缺少 ' + branch +
          '。远端并非空仓库，本应用不会克隆，也不会覆盖任何已有历史；' +
          '下一步：把远端默认分支改名为 ' + branch + '（或改用空仓库）后重试'
      );
    }
    // 本函数刚做完同一决策，opClone 不再探测；单仓内唯一 clone 决策点不重复执行。
    return await opClone(args, true);
  }

  async function opFetch(args) {
    var config = applyConfig(args);
    await ensureRepoInitialised(args);
    var root = ensureRepo();
    var git = gitApi();
    if (!repoInitialized()) {
      // 内部不变量（**非用户提示**）：正常流程 ensureRepoInitialised 已静默 clone/init，此处绝不可达；
      // 下面这句只服务直接调桥的单测，任何 UI 路径都不会把它显示给用户。
      throw bridgeError('E_GIT', '本机仓库尚未初始化：请先执行「拉取」（首次会自动克隆）');
    }
    await ensureRemote(git, config);
    var branch = config.branch || 'main';
    var result = await git.fetch({
      fs: session.fs,
      http: session.http,
      dir: root,
      remote: 'origin',
      ref: branch,
      singleBranch: true,
      onAuth: makeOnAuth(config)
    });
    return {
      branch: branch,
      fetchHead: result && result.fetchHead ? String(result.fetchHead) : null,
      fetchHeadDescription: result && result.fetchHeadDescription ? String(result.fetchHeadDescription) : null
    };
  }

  async function opPull(args) {
    var config = applyConfig(args);
    // 静默前置：App 侧带 autoInit 时这里已完成 clone/init；下面的 opClone 分支只服务
    // 「直接调桥」的内部不变量路径（单测仍钉住旧 E_GIT 文案），正常用户流程走不到。
    await ensureRepoInitialised(args);
    var root = ensureRepo();
    var git = gitApi();
    if (!repoInitialized()) {
      var cloned = await opClone(args, true);
      return {
        cloned: true,
        branch: cloned.branch,
        head: cloned.head,
        previousHead: null,
        fastForward: false,
        alreadyUpToDate: false,
        url: cloned.url,
        localPreserved: cloned.localPreserved
      };
    }
    await ensureRemote(git, config);
    var branch = config.branch || 'main';
    // 分支可配：HEAD 不在目标分支时先切过去（本地没有就按远端/HEAD 建），否则 pull 会更新错分支
    await ensureOnBranch(git, branch);
    var before = await resolveHead(git);
    // fastForwardOnly：本应用永不 merge；分叉时 isomorphic-git 抛 FastForwardError，由 normalizeError 转中文
    var result = await git.pull({
      fs: session.fs,
      http: session.http,
      dir: root,
      ref: branch,
      singleBranch: true,
      fastForwardOnly: true,
      author: authorOf(config),
      onAuth: makeOnAuth(config)
    });
    var after = await resolveHead(git);
    return {
      cloned: false,
      branch: branch,
      head: after,
      previousHead: before,
      fastForward: !!(result && result.fastForward),
      alreadyUpToDate: before !== null && before === after,
      oid: result && result.oid ? String(result.oid) : after
    };
  }

  function isNothingToCommit(error) {
    var name = String((error && (error.code || error.name)) || '');
    if (/NothingToCommit/.test(name)) {
      return true;
    }
    return /nothing to commit/i.test(String(error && error.message ? error.message : ''));
  }

  async function opPush(args) {
    var config = applyConfig(args);
    await ensureRepoInitialised(args);
    var root = ensureRepo();
    var git = gitApi();
    if (!repoInitialized()) {
      // 内部不变量（**非用户提示**）：ensureRepoInitialised 已静默初始化，正常流程不可达。
      throw bridgeError('E_GIT', '本机仓库尚未初始化：请先执行「拉取」完成克隆');
    }
    var branch = config.branch || 'main';
    var deviceId = config.deviceId;
    if (typeof deviceId !== 'string' || DEVICE_ID_RE.test(deviceId) !== true) {
      throw bridgeError('E_GIT', '设备标识（deviceId）不合法：需匹配 ^[a-z0-9][a-z0-9-]{0,31}$');
    }
    await ensureRemote(git, config);

    // 分支可配（A2）：HEAD 不在目标分支时先切过去（本地没有就按远端/HEAD 建），
    // 否则 commit 会落到别的分支上，push ref 也就推错了。
    var branchSwitch = { switched: false, createdLocalBranch: false, current: null, from: 'current' };
    try {
      branchSwitch = await ensureOnBranch(git, branch);
    } catch (error) {
      throw normalizeError(error);
    }

    // 提交前尽力快进拉取，降低推送被拒的概率（失败只记录，不影响后面的提交）
    var prePull = { performed: false, fastForward: false, alreadyUpToDate: false, message: '' };
    try {
      var beforePull = await resolveHead(git);
      await git.pull({
        fs: session.fs,
        http: session.http,
        dir: root,
        ref: branch,
        singleBranch: true,
        fastForwardOnly: true,
        author: authorOf(config),
        onAuth: makeOnAuth(config)
      });
      var afterPull = await resolveHead(git);
      prePull.performed = true;
      prePull.fastForward = beforePull !== afterPull;
      prePull.alreadyUpToDate = beforePull === afterPull;
    } catch (error) {
      prePull.message = sanitizeMessage(error && error.message !== undefined ? error.message : error);
    }

    var deviceDir = pathJoin(root, 'devices/' + deviceId);
    if (hostCall('fileExists', [deviceDir]) !== true) {
      throw bridgeError('E_FS', '本设备目录不存在：devices/' + deviceId + '（请先保存一条日程）');
    }
    var files = asArray(listDeviceFiles(deviceId));
    for (var i = 0; i < files.length; i++) {
      await git.add({ fs: session.fs, dir: root, filepath: files[i] });
    }

    var commit = null;
    var commitMessage =
      typeof args.message === 'string' && args.message.trim().length > 0
        ? sanitizeMessage(args.message.trim())
        : '日程同步 ' + new Date().toISOString();
    try {
      commit = await git.commit({
        fs: session.fs,
        dir: root,
        message: commitMessage,
        author: authorOf(config)
      });
    } catch (error) {
      if (!isNothingToCommit(error)) {
        throw error;
      }
      commit = null;
    }

    // 首次推送：本地分支引用可能还不存在（空仓库 / 刚换的新分支名）→ 提交后补写一次，
    // 让 `git.push({ref: branch})` 有东西可推，远端据此自动创建同名分支。
    var commitOid =
      commit === undefined || commit === null ? await resolveHead(git) : String(commit);
    var branchCreatedLocal = branchSwitch.createdLocalBranch === true;
    if (commitOid !== null && commitOid !== undefined && commitOid.length > 0) {
      var branchOidBefore = await refOid(git, 'refs/heads/' + branch);
      if (branchOidBefore === null) {
        await git.writeRef({
          fs: session.fs,
          dir: root,
          ref: 'refs/heads/' + branch,
          value: commitOid,
          force: true
        });
        branchCreatedLocal = true;
      }
    }

    // 远端此前有没有这个分支：决定「自动创建分支」的提示（以本地缓存的远端跟踪引用为准）
    var remoteBranchExisted = (await refOid(git, 'refs/remotes/origin/' + branch)) !== null;

    // force 恒为 false（`pushPlan` 是纯函数，单测直接断言）：本应用永不覆盖远端历史
    var plan = pushPlan(branch);
    var pushResult = await git.push({
      fs: session.fs,
      http: session.http,
      dir: root,
      remote: plan.remote,
      ref: plan.ref,
      force: plan.force,
      onAuth: makeOnAuth(config)
    });
    return {
      branch: branch,
      deviceId: deviceId,
      files: files.length,
      commit: commit === undefined || commit === null ? null : String(commit),
      pushed: !(pushResult && pushResult.ok === false),
      refspec: plan.refspec,
      force: plan.force,
      branchCreated: !remoteBranchExisted,
      branchCreatedLocal: branchCreatedLocal,
      branchSwitch: branchSwitch,
      prePull: prePull,
      message: commit === null ? '没有新的改动可提交' : '已提交并推送'
    };
  }

  /**
   * 回滚「`commitPaths` 刚创建的那个提交」（push 被拒时用）。
   *
   * 只把分支引用退回提交前的 HEAD，并把调用方给的原文写回文件（`args.previous`），
   * 让工作区/索引与远端保持一致 —— 否则抢占重试的下一步 `pull`（fast-forward only）
   * 会因为本地多一个远端没有的提交而直接失败，重试永远不可能成功。
   *
   * 尽力而为：任何一步失败都不抛出（原始错误更重要），残留由调用方的重试与用户可见错误兜住。
   */
  async function rollbackRegistryCommit(git, root, branch, beforeHead, paths, args) {
    if (beforeHead === null || beforeHead === undefined || String(beforeHead).length === 0) {
      return;
    }
    try {
      await git.writeRef({
        fs: session.fs,
        dir: root,
        ref: 'refs/heads/' + branch,
        value: String(beforeHead),
        force: true
      });
    } catch (error) {
      return;
    }
    if (typeof args.previous === 'string') {
      try {
        var target = pathJoin(root, paths[0]);
        await session.fs.writeFile(target, utf8Encode(args.previous));
        await git.add({ fs: session.fs, dir: root, filepath: paths[0] });
      } catch (error) {
        // 原文写回失败：下次 pull 可能因工作区不同步而报冲突，但错误信息仍指向真实原因
      }
    }
  }

  /**
   * 共享文件提交（**只允许 `devices/registry.jsonl`**）：设备编号登记用。
   *
   * 为什么不复用 `push`：`push` 的范围被钉在 `devices/<deviceId>/`（不能写别人的目录），
   * 而登记表在 `devices/` 下、与本机目录同级；首次接入时本机目录还可能不存在
   * （用户还没存过日程）。这里用一份**显式白名单**保证它同样不能写任意路径：
   * 除了 `devices/registry.jsonl`，任何 path 都会被拒。
   *
   * 语义与 `push` 一致：永不 force；提交前尽力快进拉取（降低被拒概率，失败不影响提交）；
   * push 被拒时把桥的错误抛出去（E_GIT「推送被拒绝」），由 ArkTS 侧重拉 + 重算 + 重试。
   */
  async function opCommitPaths(args) {
    var config = applyConfig(args);
    await ensureRepoInitialised(args);
    var root = ensureRepo();
    var git = gitApi();
    if (!repoInitialized()) {
      // 内部不变量（**非用户提示**）：ensureRepoInitialised 已静默初始化，正常流程不可达。
      throw bridgeError('E_GIT', '本机仓库尚未初始化：请先执行「拉取」完成克隆');
    }
    var branch = config.branch || 'main';
    var rawPaths = typeof args.paths === 'string' ? args.paths : '';
    var requested = rawPaths.split(/[,\n]/);
    var paths = [];
    for (var p = 0; p < requested.length; p++) {
      var candidate = normalizePath(requested[p].trim().replace(/^\.?\//, ''));
      if (candidate.length === 0) {
        continue;
      }
      if (COMMIT_PATH_WHITELIST.indexOf(candidate) < 0) {
        throw bridgeError('E_GIT', '只允许提交 ' + COMMIT_PATH_WHITELIST.join('/') + '（拒绝：' + candidate + '）');
      }
      if (paths.indexOf(candidate) < 0) {
        paths.push(candidate);
      }
    }
    if (paths.length === 0) {
      throw bridgeError('E_GIT', 'commitPaths 需要 paths 参数（允许的路径：' + COMMIT_PATH_WHITELIST.join('/') + '）');
    }
    for (var q = 0; q < paths.length; q++) {
      if (hostCall('fileExists', [pathJoin(root, paths[q])]) !== true) {
        throw bridgeError('E_FS', '待提交的文件不存在：' + paths[q]);
      }
    }
    await ensureRemote(git, config);

    var branchSwitch = { switched: false, createdLocalBranch: false, current: null, from: 'current' };
    try {
      branchSwitch = await ensureOnBranch(git, branch);
    } catch (error) {
      throw normalizeError(error);
    }

    // 提交前尽力快进拉取（与 push 同样的降级策略：失败只记录，不影响后面的提交）
    var prePull = { performed: false, fastForward: false, alreadyUpToDate: false, message: '' };
    if (args.prePull !== 'false') {
      try {
        var beforePull = await resolveHead(git);
        await git.pull({
          fs: session.fs,
          http: session.http,
          dir: root,
          ref: branch,
          singleBranch: true,
          fastForwardOnly: true,
          author: authorOf(config),
          onAuth: makeOnAuth(config)
        });
        var afterPull = await resolveHead(git);
        prePull.performed = true;
        prePull.fastForward = beforePull !== afterPull;
        prePull.alreadyUpToDate = beforePull === afterPull;
      } catch (error) {
        prePull.message = sanitizeMessage(error && error.message !== undefined ? error.message : error);
      }
    }

    for (var a = 0; a < paths.length; a++) {
      await git.add({ fs: session.fs, dir: root, filepath: paths[a] });
    }

    var commitMessage =
      typeof args.message === 'string' && args.message.trim().length > 0
        ? sanitizeMessage(args.message.trim())
        : '登记设备编号 ' + new Date().toISOString();
    // 记录提交前的 HEAD：push 被拒时要把这个「只为登记表创建的提交」回滚掉，
    // 否则本地多出一个远端没有的提交，下一次 pull 就无法快进（分叉）。
    var beforeHead = await resolveHead(git);
    var commit = null;
    try {
      commit = await git.commit({
        fs: session.fs,
        dir: root,
        message: commitMessage,
        author: authorOf(config)
      });
    } catch (error) {
      if (!isNothingToCommit(error)) {
        throw error;
      }
      commit = null;
    }

    var commitOid =
      commit === undefined || commit === null ? await resolveHead(git) : String(commit);
    var branchCreatedLocal = branchSwitch.createdLocalBranch === true;
    if (commitOid !== null && commitOid !== undefined && commitOid.length > 0) {
      var branchOidBefore = await refOid(git, 'refs/heads/' + branch);
      if (branchOidBefore === null) {
        await git.writeRef({
          fs: session.fs,
          dir: root,
          ref: 'refs/heads/' + branch,
          value: commitOid,
          force: true
        });
        branchCreatedLocal = true;
      }
    }
    var remoteBranchExisted = (await refOid(git, 'refs/remotes/origin/' + branch)) !== null;
    var plan = pushPlan(branch);
    var pushResult = null;
    try {
      pushResult = await git.push({
        fs: session.fs,
        http: session.http,
        dir: root,
        remote: plan.remote,
        ref: plan.ref,
        force: plan.force,
        onAuth: makeOnAuth(config)
      });
    } catch (error) {
      await rollbackRegistryCommit(git, root, branch, beforeHead, paths, args);
      throw normalizeError(error);
    }
    if (pushResult && pushResult.ok === false) {
      await rollbackRegistryCommit(git, root, branch, beforeHead, paths, args);
      throw bridgeError('E_GIT', '推送被拒绝：远端已有新提交。请先执行「拉取」，本应用不会强制覆盖远端');
    }
    return {
      branch: branch,
      paths: paths,
      commit: commit === undefined || commit === null ? null : String(commit),
      pushed: !(pushResult && pushResult.ok === false),
      refspec: plan.refspec,
      force: plan.force,
      branchCreated: !remoteBranchExisted,
      branchCreatedLocal: branchCreatedLocal,
      branchSwitch: branchSwitch,
      prePull: prePull
    };
  }

  async function opStatus(args) {
    var config = applyConfig(args);
    // 查看状态 / 测试连接也先静默初始化：不需要用户先手动拉取一次。
    await ensureRepoInitialised(args);
    var root = ensureRepo();
    var git = gitApi();
    var report = {
      repoRoot: root,
      initialized: repoInitialized(),
      branch: null,
      head: null,
      remoteUrl: null,
      changedCount: 0,
      changed: [],
      conflicts: 0,
      lastCommit: null,
      // A2：分支与同步状态（本地 vs origin/<branch>）
      targetBranch: null,
      localBranchExists: false,
      remoteBranchExists: false,
      localBranchOid: null,
      remoteBranchOid: null,
      ahead: 0,
      behind: 0,
      diverged: false,
      comparable: false,
      config: {
        repoUrl: typeof config.repoUrl === 'string' ? config.repoUrl : null,
        branch: typeof config.branch === 'string' && config.branch.length > 0 ? config.branch : 'main',
        deviceId: typeof config.deviceId === 'string' ? config.deviceId : null,
        hasToken: typeof config.token === 'string' && config.token.length > 0,
        authorName: typeof config.authorName === 'string' ? config.authorName : null
      }
    };
    // A2：目标分支先填好（未初始化也要回显，页面据此提示「首次拉取会自动克隆 / 首次推送会建分支」）
    report.targetBranch = typeof config.branch === 'string' && config.branch.length > 0 ? config.branch : 'main';
    if (!report.initialized) {
      return report;
    }
    // 真实远端状态：查看状态 / 测试连接要求 ahead/behind/equal 是真值而非过期本地引用。
    // 只更新远端跟踪引用，不改工作区、不 merge、不 push；失败只在诊断里留原因，不谎称已同步。
    if (args.fetchRemote === 'true') {
      try {
        await git.fetch({
          fs: session.fs, http: session.http, dir: root,
          remote: 'origin', ref: report.targetBranch, singleBranch: true, onAuth: makeOnAuth(config)
        });
      } catch (error) {
        report.remoteError = sanitizeMessage(error && error.message !== undefined ? error.message : error);
      }
    }
    report.branch = await currentBranchOf(git);
    report.head = await resolveHead(git);
    try {
      var remote = await git.getConfig({ fs: session.fs, dir: root, path: 'remote.origin.url' });
      report.remoteUrl = remote === undefined || remote === null ? null : String(remote);
    } catch (error) {
      report.remoteUrl = null;
    }
    // A2：ahead/behind（refs/heads/<branch> vs refs/remotes/origin/<branch>）
    try {
      var state = await branchState(git, report.targetBranch);
      report.localBranchExists = state.localBranchExists;
      report.remoteBranchExists = state.remoteBranchExists;
      report.localBranchOid = state.localBranchOid;
      report.remoteBranchOid = state.remoteBranchOid;
      report.ahead = state.ahead;
      report.behind = state.behind;
      report.diverged = state.diverged;
      report.comparable = state.comparable;
    } catch (error) {
      report.branchError = sanitizeMessage(error && error.message !== undefined ? error.message : error);
    }
    if (report.head !== null) {
      try {
        var latest = asArray(await git.log({ fs: session.fs, dir: root, depth: 1 }));
        if (latest.length > 0) {
          report.lastCommit = mapCommit(latest[0]);
        }
      } catch (error) {
        report.lastCommit = null;
      }
    }
    try {
      var matrix = await git.statusMatrix({ fs: session.fs, dir: root });
      var status = changedFromStatusMatrix(matrix);
      report.changedCount = status.changed.length;
      // b39 修复轮（P2）：默认仍然只回前 100 行（状态行 / 诊断的既有字节与上限不变）；
      // `full:'true'` 是**周期自己**的opt-in —— 它要拿完整的脏路径集合来算 protect，
      // 被截断的 protect 会让剩下的脏路径被 force checkout 静默覆盖。显示路径永不传这个参数。
      report.changed = String(args.full || '') === 'true' ? status.changed : status.changed.slice(0, 100);
      report.conflicts = status.conflicts;
    } catch (error) {
      report.statusError = sanitizeMessage(error && error.message !== undefined ? error.message : error);
    }
    return report;
  }

  async function opLog(args) {
    var config = applyConfig(args);
    await ensureRepoInitialised(args);
    var root = ensureRepo();
    var git = gitApi();
    var depth = normalizeDepth(args.depth);
    var report = { branch: null, head: null, depth: depth, commits: [] };
    if (!repoInitialized()) {
      return report;
    }
    report.branch = await currentBranchOf(git);
    report.head = await resolveHead(git);
    try {
      var commits = await git.log({ fs: session.fs, dir: root, depth: depth });
      report.commits = commitsToReports(commits);
    } catch (error) {
      var name = String((error && (error.code || error.name)) || '');
      if (!/NotFound|ResolveRef/.test(name)) {
        throw error;
      }
    }
    return report;
  }

  async function opCurrentBranch(args) {
    await ensureRepoInitialised(args);
    ensureRepo();
    var git = gitApi();
    if (!repoInitialized()) {
      return { branch: null, head: null, initialized: false };
    }
    return {
      branch: await currentBranchOf(git),
      head: await resolveHead(git),
      initialized: true
    };
  }

  async function opResolveRef(args) {
    await ensureRepoInitialised(args);
    ensureRepo();
    var git = gitApi();
    var ref = args.ref;
    if (typeof ref !== 'string' || ref.length === 0) {
      throw bridgeError('E_GIT', 'resolveRef 需要 ref 参数');
    }
    var oid = await git.resolveRef({ fs: session.fs, dir: session.repoRoot, ref: ref });
    return { ref: ref, oid: oid === undefined || oid === null ? null : String(oid) };
  }

  // ---------------------------------------------------------------- v2 同步周期（mod-v2-sync-wiring）
  //
  // 单一薄桥：把 ArkTS 侧 GitPort 的八个能力收进一个 op，避免为每一步各开一个桥方法。
  // 硬约束（与契约 §9 一致）：分支恒为 main；force 恒为 false；只有一个 resetHard，
  // 且它只把本地分支指回 origin/main（远端文件一个都不删、历史不改写）。
  // args.op ∈ fetch | resolveRef | currentBranch | readBlob | mergeBase |
  //           fastForward | alignWorktree | peerPublish | peerPublishCleanup | addCommit |
  //           push | resetHard | listDays | remoteLayout | listLocalTimeline |
  //           readLocalTimelineSchema
  //           （首跑引导：远端引用探测 / 本地初始树枚举 / §11 schema 标记读取）
  //           （b39：alignWorktree = 只补「index 落后于 HEAD」的路径，不动 ref、不 merge）
  //           （b68：peerPublish = 排水平板暂存到本机 chat-sessions 命名空间；
  //            peerPublishCleanup = 已提交（push 成功后）才删暂存文件）

  /** 把一个 oid/ref 解析成 sha；已经是 40 位十六进制时直接返回。 */
  async function v2OidOf(git, ref) {
    if (/^[0-9a-f]{40}$/.test(ref)) {
      return ref;
    }
    var oid = await git.resolveRef({ fs: session.fs, dir: session.repoRoot, ref: ref });
    return oid === undefined || oid === null ? '' : String(oid);
  }

  /**
   * 两棵树之间**内容不同**的 blob 路径（b39 / D-1）：新增、修改、删除都算。
   *
   * 为什么需要它：`merge --ff-only` 只写分支引用，index / 工作树仍是旧树；要「只把这次快进
   * 真的改过的路径」对齐到新 HEAD，就得先知道是哪些路径。目录节点不进入结果（目录 oid 变化
   * 只是子项变化的结果，walk 会自己递归到具体文件），所以这里只收集 blob 的差集。
   * 纯读：不写 ref、不写 index、不写工作树。
   */
  async function changedPathsBetween(git, root, fromOid, toOid) {
    var out = [];
    await git.walk({
      fs: session.fs,
      dir: root,
      trees: [git.TREE({ ref: fromOid }), git.TREE({ ref: toOid })],
      map: async function (filepath, entries) {
        if (filepath === '.') {
          return;
        }
        var a = entries && entries[0] ? entries[0] : null;
        var b = entries && entries[1] ? entries[1] : null;
        var aIsBlob = a !== null && (await a.type()) === 'blob';
        var bIsBlob = b !== null && (await b.type()) === 'blob';
        if (!aIsBlob && !bIsBlob) {
          return;
        }
        var aOid = aIsBlob ? await a.oid() : '';
        var bOid = bIsBlob ? await b.oid() : '';
        if (aOid !== bOid) {
          out.push(String(filepath));
        }
      }
    });
    return out;
  }

  /**
   * 「index 落后于 HEAD」的路径（b39 / P1-1）：HEAD 有它，而 index 与工作树彼此一致、却与 HEAD 不同。
   *
   * statusMatrix 行 = `[path, head, workdir, stage]`：
   * - ack 被旧版 ref-only 快进漏掉 → `[1,0,0]`（HEAD 有、index/工作树没有）；
   * - 陈旧内容 → `[1,2,2]`（index 与工作树一致，但都不是 HEAD 那版）；
   * - 真正本机改动 → `[1,2,1]`（stage 与 HEAD 相同）→ **不是** backlog，交给 union / 提交；
   * - 未跟踪 → `[0,2,0]`；暂存的新文件 → `[0,2,2]`（head=0，不是「HEAD 有而 index 没有」）。
   * 所以判据是 `head === 1 && stage !== 1 && workdir === stage`。
   *
   * 纯读：不写 ref、不写 index、不写工作树。
   */
  async function staleIndexPaths(git, root) {
    var rows = await git.statusMatrix({ fs: session.fs, dir: root });
    var list = asArray(rows);
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var row = list[i];
      if (!Array.isArray(row) || row.length < 4) {
        continue;
      }
      if (row[1] !== 1 || row[3] === 1 || row[2] !== row[3]) {
        continue;
      }
      out.push(String(row[0]));
    }
    return out;
  }

  async function opV2Git(args) {
    var config = applyConfig(args);
    // v2 周期的每个薄桥 op 都需要工作副本；统一先过静默前置，空仓库交给 E_REMOTE_EMPTY 引导。
    await ensureRepoInitialised(args);
    var root = ensureRepo();
    var git = gitApi();
    var op = String(args.op || '');
    var out = { ok: true, value: '', oid: '' };

    if (op === 'fetch') {
      if (!repoInitialized()) {
        // 内部不变量（**非用户提示**）：ensureRepoInitialised 已静默初始化，正常流程不可达。
        throw bridgeError('E_GIT', '本机仓库尚未初始化：请先拉取克隆仓库');
      }
      await ensureRemote(git, config);
      await git.fetch({
        fs: session.fs, http: session.http, dir: root,
        remote: 'origin', ref: 'main', singleBranch: true, onAuth: makeOnAuth(config)
      });
      return out;
    }
    if (op === 'resolveRef') {
      out.oid = await v2OidOf(git, String(args.ref || 'HEAD'));
      return out;
    }
    if (op === 'currentBranch') {
      out.value = await currentBranchOf(git);
      return out;
    }
    if (op === 'listDays') {
      // 远端有 records.json 的合法日目录（与 syncProtocolStore.remoteDates 同口径）。
      // 空远端首跑时本地只有骨架、还没有 origin/main 引用：返回空列表交给 E_REMOTE_EMPTY 引导，
      // 绝不把「引用不存在」误报成传输故障。
      var files = [];
      try {
        files = await git.listFiles({ fs: session.fs, dir: root, ref: 'origin/main' });
      } catch (error) {
        out.value = '[]';
        return out;
      }
      out.value = JSON.stringify(daysFromListFiles(files));
      return out;
    }
    if (op === 'remoteLayout') {
      // 首跑探测：用 listServerRefs 的原始引用数组判空，不经过 fetch、也不依赖 getRemoteInfo 的
      // 嵌套 refs 形状 —— Gitee 空仓库曾在这里返回「非空无 main」，把首跑误报成失败。
      // 旧口径「任何 heads/tags/pull 引用都没有才算空仓库」语义不变，但改由原始数组表述，
      // 不再被嵌套对象的形状差异欺骗。空数组 = 真正空仓库（可引导）；有引用但没有 main
      // = 别人的历史，保留 typed 错误、绝不覆盖。
      var url = requireRepoUrl(config);
      var probe = await probeRemoteRefs(git, config, url);
      out.value = JSON.stringify({
        hasMain: probe.heads.indexOf('main') >= 0,
        isEmpty: probe.empty,
        refs: probe.names
      });
      return out;
    }
    if (op === 'listLocalTimeline') {
      // 首跑引导：本地工作副本 timeline/** 的相对路径（schema.json + 各日文件 + 账本）。
      var timelineDir = pathJoin(session.repoRoot, 'timeline');
      out.value = JSON.stringify(listFilesRecursive(timelineDir, 'timeline'));
      return out;
    }
    if (op === 'readLocalTimelineSchema') {
      // §11 门禁前置：读工作副本 timeline/schema.json 原文；复用 listFilesRecursive 同一套宿主 fs
      // 访问器（hostCall fileExists / readFileBase64）。缺文件或读不到一律空串，绝不抛；
      // 空串交给 ArkTS 侧 parseSchemaMarker 判为未知版本，fail-closed 为 E_SCHEMA_UNKNOWN。
      try {
        var schemaPath = pathJoin(pathJoin(session.repoRoot, 'timeline'), 'schema.json');
        var encoded = readHostFileBase64(schemaPath);
        out.value = encoded === null ? '' : utf8Decode(base64ToBytes(encoded));
      } catch (error) {
        out.value = '';
      }
      return out;
    }
    if (op === 'readBlob') {
      var oid = await v2OidOf(git, String(args.ref || 'origin/main'));
      if (oid.length === 0) {
        return out;
      }
      try {
        var blob = await git.readBlob({
          fs: session.fs, dir: root, oid: oid, filepath: String(args.path || '')
        });
        out.value = new TextDecoder('utf-8').decode(blob.blob);
      } catch (error) {
        // 远端缺该文件 = 空文本（与 syncProtocolStore.remoteText 的口径一致）
        out.value = '';
      }
      return out;
    }
    if (op === 'mergeBase') {
      var a = await v2OidOf(git, String(args.a || ''));
      var b = await v2OidOf(git, String(args.b || ''));
      if (a.length === 0 || b.length === 0) {
        return out;
      }
      if (a === b) {
        out.oid = a;
        return out;
      }
      if (typeof git.findMergeBase === 'function') {
        try {
          var bases = await git.findMergeBase({
            fs: session.fs, dir: root, oids: [a, b]
          });
          if (bases && bases.length > 0) {
            out.oid = String(bases[0]);
          }
        } catch (error) {
          // 无共同祖先 → 空 oid，ArkTS 侧判为分叉（fail-closed）
        }
      }
      return out;
    }
    if (op === 'fastForward') {
      var target = await v2OidOf(git, 'refs/remotes/origin/main');
      if (target.length === 0) {
        throw bridgeError('E_GIT', '缺少 origin/main，无法快进');
      }
      // 快进前的本地分支 sha：既是回滚锚点，也是「这次快进改了哪些路径」的差集左端。
      var before = '';
      try {
        before = await v2OidOf(git, 'HEAD');
      } catch (error) {
        before = '';
      }
      // P3-2（修复轮）：protect 可能被截断且调用方没声明完整 ⇒ **跳过**这次快进（不 merge、不动 ref），
      // 返回 skipped 让周期继续。绝不抛错 —— 抛错会让整轮同步停摆，而脏路径数不会自己下降。
      if (protectIsUnsafe(args)) {
        out.value = JSON.stringify({ skipped: 'protect-may-be-truncated' });
        return out;
      }
      // isomorphic-git 的 merge 入参是 `theirs`（要合进来的提交），不是 `oid`。
      // 旧版传 `oid` 会让 merge 内部拿到 ref=undefined，在 GitRefManager.expand 里
      // 读 `ref.length` 抛 V8 TypeError（真机「Cannot read properties of undefined」的根因）。
      await git.merge({
        fs: session.fs, dir: root, theirs: target,
        fastForwardOnly: true, author: authorOf(config)
      });
      // 没有可比较的父提交（空仓首拉）或本来就已经是最新：维持旧行为，不碰工作树。
      if (before.length === 0 || before === target) {
        return out;
      }
      // merge 没有移动分支（非 ff，理论上已被 fastForwardOnly 拦下）：没有可同步的路径。
      var moved = await v2OidOf(git, 'HEAD');
      if (moved !== target) {
        return out;
      }
      // b39 / D-1（**主修**）：isomorphic-git 1.25.3 的 `merge --ff-only` 只写分支引用，
      // index 与工作树仍是旧树。下一次 `git.commit` 是用 **index** 造树的，父提交却是新 HEAD
      // —— 于是快进带进来的文件会在平板下一轮提交里被**静默删掉**（真机：电脑写的
      // `<id>.ack.json` 被删；`chats/index.jsonl` 退回旧 blob，桌面导出的会话行消失）。
      // 所以这里必须把 index + 工作树对齐到新 HEAD：
      // 1. 这次快进真的改过的路径（`before..target` 的差集）；
      // 2. 加上**更早遗留的**「index 落后于 HEAD」行（P1-1：设备上已经存在的 backlog，
      //    它们不在本次差集里，但下一次提交照样会把它们删掉）。
      // 两者都排除调用方给的 protect 名单（本机脏 / 待上传路径，归属本轮的 union 与提交）。
      try {
        var changed = await changedPathsBetween(git, root, before, target);
        var stale = await staleIndexPaths(git, root);
        var protect = protectPathsFromJson(args.protect, config.deviceId);
        var wanted = changed.concat(stale);
        var paths = [];
        for (var idx = 0; idx < wanted.length; idx++) {
          if (protect.indexOf(wanted[idx]) < 0 && paths.indexOf(wanted[idx]) < 0) {
            paths.push(wanted[idx]);
          }
        }
        if (paths.length > 0) {
          // force:true 是唯一可行的旗标：force:false 在本机有改动时抛 CheckoutConflictError，
          // 设备上没有 shell 就是永久卡死。之所以安全：checkout 不碰未跟踪文件，而「用户意图」
          // 的唯一真值在仓库外的 outbox 里，随时可重放；protect 名单已经挡掉了本机脏路径。
          await git.checkout({ fs: session.fs, dir: root, ref: 'main', force: true, filepaths: paths });
        }
      } catch (error) {
        // 回滚：ref 退回快进前。留下「ref 已前进、index 陈旧」是禁态 —— 下一轮 headRelation 会看到
        // equal 而永远跳过快进，那个陈旧 index 就会一直把远端文件删掉。回滚失败也照样抛 typed 错。
        try {
          await git.writeRef({ fs: session.fs, dir: root, ref: 'refs/heads/main', value: before, force: true });
        } catch (rollbackError) {
          // 回滚也失败：仍然抛 typed 错（调用方 fail-closed、零写入），绝不假装成功
        }
        throw bridgeError('E_GIT', '快进后同步工作副本失败，已回滚本地分支：请重试同步');
      }
      return out;
    }
    if (op === 'alignWorktree') {
      // b39 / P1-1：**不依赖 behind** 的 backlog 修复。
      //
      // 真机现状（§15.25.5）：旧版 ref-only 快进已经把 `refs/heads/main` 推到 origin，index 与
      // 工作树却仍是更早的树。这种设备 `headRelation() === 'equal'`，周期根本不会走快进分支，
      // 于是它的下一轮提交仍会用陈旧 index 造树，把电脑写的 ack 从远端删掉；而且**再后来的**
      // 一次 behind 快进也救不了它（那次只同步「新提交改过的路径」）。所以修复必须与 behind 无关：
      // 本 op 只做一件事 —— 把「index 落后于 HEAD」的路径对齐到 HEAD，不动 ref、不 merge。
      if (protectIsUnsafe(args)) {
        out.value = JSON.stringify({ skipped: 'protect-may-be-truncated' });
        return out;
      }
      var protectList = protectPathsFromJson(args.protect, config.deviceId);
      var backlog = await staleIndexPaths(git, root);
      var repair = [];
      for (var r = 0; r < backlog.length; r++) {
        if (protectList.indexOf(backlog[r]) < 0) {
          repair.push(backlog[r]);
        }
      }
      if (repair.length > 0) {
        try {
          await git.checkout({ fs: session.fs, dir: root, ref: 'main', force: true, filepaths: repair });
        } catch (error) {
          // ref 没动过，不需要回滚；typed 失败让调用方 fail-closed（零写入）并显示可重试原因。
          throw bridgeError('E_GIT', '工作副本对齐失败（index 落后于 HEAD）：请重试同步');
        }
      }
      out.value = JSON.stringify(repair);
      return out;
    }
    if (op === 'peerPublish') {
      // b68 Stage-2：把 `<filesDir>/dsh-home/peer-export/<sid>/` 的暂存投影排水到
      // `<repo>/chat-sessions/<config.deviceId>/<sid>/{session.jsonl,meta.json}`。
      // 设备标识非法 → typed 拒绝且零写入（暂存、仓库都不动）。
      if (!isSafePeerDeviceId(config.deviceId)) {
        throw bridgeError('E_GIT', '对端会话发布被拒：设备标识不合法（需匹配 ^[a-z0-9][a-z0-9-]{0,31}$）');
      }
      out.value = JSON.stringify(peerPublishOf(root, config.deviceId));
      return out;
    }
    if (op === 'peerPublishCleanup') {
      // 只在调用点=本轮 push 成功之后调用；内部仍要求目标字节一致且进入当前 HEAD 才删暂存。
      if (!isSafePeerDeviceId(config.deviceId)) {
        throw bridgeError('E_GIT', '对端会话清理被拒：设备标识不合法（需匹配 ^[a-z0-9][a-z0-9-]{0,31}$）');
      }
      out.value = JSON.stringify(await peerPublishCleanupOf(git, root, config.deviceId));
      return out;
    }
    if (op === 'addCommit') {
      var paths = pathsFromJson(args.paths);
      // 只接受 timeline/** 或**三个窄例外**：字面量恰好 chats/index.jsonl（mod-app-chat-hide，
      // docs/CHAT-DELETE-DESIGN.md §5），chat-declarations/tab-<16 位小写十六进制>.json
      // （mod-chat-declaration：平板新建云端会话写下的声明文件，一条声明 = 一个文件 = 一个写者，
      // 见 docs/CHAT-DECLARATION.md §3），以及
      // chat-prompts/tab-<16 位小写十六进制>/tp-<16 位小写十六进制>.json
      // （mod-app-chat-prompt-model：平板写下的一条待投递消息，一条消息 = 一个文件 = 一个写者，
      // 见 docs/CHAT-SEND-PATH.md §2；平板是唯一写者，所以它必须能进这一轮的提交）。
      // 旧的请求/回执协议已随模块删除，这里**不再**接受它，
      // 也不接受任何目录前缀（平板只写这三种路径，其余一律是越界）。
      // chats/<id>/**、chat-declarations/ 与 chat-prompts/ 下的残留（.tmp-/.bak-）、devices/**、
      // 仓库外路径、归一化同形路径与 .. 穿越一律被拒（契约：devices/ 零写入、载荷不可写、
      // 声明与消息都是一写者一文件）。
      for (var i = 0; i < paths.length; i++) {
        var isHideIndex = paths[i] === 'chats/index.jsonl';
        var isTimeline = typeof paths[i] === 'string' && paths[i].indexOf('timeline/') === 0 &&
          paths[i].indexOf('..') < 0;
        var isChatDeclaration = typeof paths[i] === 'string' &&
          /^chat-declarations\/tab-[0-9a-f]{16}\.json$/.test(paths[i]);
        var isChatPrompt = typeof paths[i] === 'string' &&
          /^chat-prompts\/tab-[0-9a-f]{16}\/tp-[0-9a-f]{16}\.json$/.test(paths[i]);
        // b68：恰好本机 deviceId 命名空间下的 chat-sessions/<own>/<sid>/(meta.json|session.jsonl)
        // （原始字面量谓词：跨设备、额外文件、tmp/bak、..、反斜杠、绝对路径与其它命名空间一律拒绝）。
        var isPeerSession = typeof paths[i] === 'string' &&
          isOwnPeerSessionPath(paths[i], config.deviceId);
        if (!isHideIndex && !isTimeline && !isChatDeclaration && !isChatPrompt && !isPeerSession) {
          throw bridgeError('E_GIT', 'v2 提交路径越界：' + String(paths[i]));
        }
      }
      // 这一轮要 stage 的集合 **就是** 上面校验通过的入参路径本身：内容与顺序都不扩张。
      // 这里不提供「顺手把其它脏路径也 stage 进来」的兜底 —— 哪些路径属于这一轮由调用方
      // （上传范围）决定，桥只按名单执行；多 stage 一个路径就等于把不属于本轮改动绑进提交。
      //
      // stage **之前**先读一次 statusMatrix（一份快照；staging 之后还会再读一次，用来判断这一轮
      // 是否真的 stage 出了相对 HEAD 的改动，见下），理由有两个：
      //  1) 真机上存在**只活在 index 里的幽灵路径**：HEAD 已经删过它、工作区也没有它，但
      //     index 仍跟踪它（行形状 `[path, 0, 0, 3]`，例
      //     chat-declarations/tab-2ebaed4487652e01.json）。上传范围把它当上传例外留在 stage
      //     集合里，旧代码对它直接 `git.add` → isomorphic-git 抛 NotFoundError → 分类器把它
      //     误说成「远端仓库为空，或分支/引用不存在」，周期在 commit 之前就死掉，这一轮的
      //     记录永远推不上去。快照让每个路径先分清「该 add」还是「该以删除入 index」，
      //     不必逐路径重复扫描全树。
      var stageMatrix = await git.statusMatrix({ fs: session.fs, dir: root });
      var stageRows = asArray(stageMatrix);
      var rowByPath = Object.create(null);
      for (var mi = 0; mi < stageRows.length; mi++) {
        var matrixRow = stageRows[mi];
        if (!Array.isArray(matrixRow) || matrixRow.length < 4) {
          continue; // 坏行跳过（与 changedFromStatusMatrix 同口径），不把 undefined 当数组
        }
        rowByPath[String(matrixRow[0])] = matrixRow;
      }
      for (var si = 0; si < paths.length; si++) {
        var stagePath = paths[si];
        var row = rowByPath[stagePath];
        var workdir = row ? row[2] : 0;
        var tracked = row ? (row[1] === 1 || row[3] !== 0) : false;
        var stageAsRemoval;
        if (workdir !== 0) {
          stageAsRemoval = false; // 文件在磁盘上：普通 staging，与旧行为逐字一致
        } else if (tracked) {
          stageAsRemoval = true; // 磁盘没有、但 index 仍跟踪它：幽灵，删除也必须写进 index
        } else {
          // 磁盘没有、index 也没有：本轮没有任何东西可 stage（调用方 bug）。宁可 fail-closed
          // 也不能静默跳过 —— 跳过会让这一轮「以为提交了」而实际什么都没提交。
          throw bridgeError(
            'E_GIT',
            '待提交的文件不存在：' + stagePath + '（本地索引与工作区都没有它，本轮提交已中止）'
          );
        }
        try {
          if (stageAsRemoval) {
            // 为什么是「把删除写进 index」而不是「把这个路径从名单里丢掉」：`git.commit` 用
            // **index** 造树，陈旧 entry 留在 index 里就会把 HEAD（也许还有远端）已经删掉的
            // 声明**复活**进这一轮的树；把删除写进 index 之后，index 才与 HEAD、工作区三者
            // 一致，树里既没有幽灵也没有复活。
            //
            // 数据安全不变式（三条同时成立才会走到这里，缺一条都不行）：
            //  1) 该路径已通过上面的白名单校验（只有四种形状）—— `git.remove` 的作用域因此
            //     被钉死在 timeline/**、chats/index.jsonl、chat-declarations/tab-*.json、
            //     chat-prompts/tab-*/tp-*.json 之内，绝不可能是别的路径；
            //  2) `workdir === 0`，即工作区里**本来就没有**这个文件 —— 没有文件可删，remove
            //     只重写 index，所以它**永远不会删掉用户数据**；
            //  3) 只传精确字面 `filepath`，不带 recursive / force / glob，不可能波及同目录
            //     的其它路径。
            await git.remove({ fs: session.fs, dir: root, filepath: stagePath });
          } else {
            await git.add({ fs: session.fs, dir: root, filepath: stagePath });
          }
        } catch (error) {
          // 诚实分类：stage 阶段的 NotFoundError 意思是「这个路径本地找不到」，**不是**
          // 「远端仓库为空 / 分支或引用不存在」—— 后者只可能来自 fetch / read 时的 ref 解析，
          // 仍由 :414 的分类器负责。这里必须在本地翻译掉它，别让周期死在错误的诊断上。
          var errorName = String(error && (error.name || error.code));
          if (errorName === 'NotFoundError' || /NotFound/.test(errorName) ||
            /NotFound/.test(String(error && error.message))) {
            throw bridgeError(
              'E_GIT',
              '待提交的文件不存在：' + stagePath + '（本地索引与工作区不一致，本轮提交已中止）：' +
                String(error && error.message)
            );
          }
          throw error;
        }
      }
      // 再读一次 statusMatrix（这次在 staging **之后**），只判一件事：这一轮到底有没有 stage
      // 出**相对 HEAD 的改动**。树层面没变就必须跳过 commit —— vendored isomorphic-git 1.25.3
      // 在树与父提交相同时**不会**抛 NothingToCommit，而是照造一个空提交并推进分支（bundle 里
      // 根本没有 NothingToCommit / EmptyCommit 这两个名字，桥里的 isNothingToCommit 对这种
      // 情况是死代码）。典型场景：stage 集合里只有那条 index-only 幽灵，`git.remove` 只清掉
      // index 里的记录，树与 HEAD 完全相同 —— 若照常 commit，周期会平白推一条空提交上去。
      //
      // 行语义（isomorphic-git）：`[1,1,1]` 未改；`[1,0,0]` 已暂存删除；`[0,2,2]` 已暂存新增；
      // `[1,2,1]` 未暂存修改；`[1,0,1]` 未暂存删除；`[0,2,0]` 未跟踪。
      // 判据：head 列与 stage 列「一致」（同为 1 或同为 0）即视为没有已暂存改动。
      var afterMatrix = await git.statusMatrix({ fs: session.fs, dir: root });
      var afterRows = asArray(afterMatrix);
      var hasStaged = false;
      for (var ai = 0; ai < afterRows.length; ai++) {
        var afterRow = afterRows[ai];
        if (!Array.isArray(afterRow) || afterRow.length < 4) {
          continue; // 坏行跳过（沿用同一口径）
        }
        if (!((afterRow[1] === 1 && afterRow[3] === 1) || (afterRow[1] === 0 && afterRow[3] === 0))) {
          hasStaged = true;
        }
      }
      if (!hasStaged) {
        // 没有相对 HEAD 的已暂存改动 ⇒ 一个提交都不产出，返回当前 HEAD oid 让调用方仍知道树在哪。
        try {
          var headOid = await v2OidOf(git, 'HEAD');
          if (headOid.length > 0) {
            out.oid = headOid;
          }
        } catch (error) {
          // HEAD 还不存在（空仓首提交）：保持 out.oid 原样，不把「没有 HEAD」当成本轮失败
        }
        return out;
      }
      try {
        out.oid = String(await git.commit({
          fs: session.fs, dir: root,
          message: String(args.message || '[v2] sync'), author: authorOf(config)
        }));
      } catch (error) {
        // 没有改动可提交是合法 no-op（commit 路径为空时 ArkTS 侧本就不调用本 op）
        if (!isNothingToCommit(error)) {
          throw error;
        }
      }
      return out;
    }
    if (op === 'push') {
      await ensureRemote(git, config);
      var pushResult = await git.push({
        fs: session.fs, http: session.http, dir: root,
        remote: 'origin', ref: 'main', force: false, onAuth: makeOnAuth(config)
      });
      out.ok = !(pushResult && pushResult.ok === false);
      return out;
    }
    if (op === 'resetHard') {
      // 本地分支指回 origin/main 并刷新工作副本；不删任何远端文件、不改写远端历史。
      var originSha = await v2OidOf(git, 'refs/remotes/origin/main');
      if (originSha.length === 0) {
        throw bridgeError('E_GIT', '缺少 origin/main，无法 reset');
      }
      var branch = await currentBranchOf(git);
      await git.writeRef({
        fs: session.fs, dir: root,
        ref: 'refs/heads/' + (branch || 'main'), value: originSha, force: true
      });
      await git.checkout({ fs: session.fs, dir: root, ref: 'HEAD', force: true });
      out.oid = originSha;
      return out;
    }
    throw bridgeError('E_GIT', 'v2Git 不支持的操作：' + op);
  }

  // ---------------------------------------------------------------- zip（按天附件包）
  //
  // 附件打包走 WebView 里的 JSZip：`@ohos.zlib` 是 OHOS 专有 API，**Android 侧没有**，
  // 而安卓不产生手迹但必须能读鸿蒙同步上来的手迹（详情页展示）→ 解压必须两端都能跑。
  // JSZip 在 WebView 里，两端环境一致，写一次两端通用。
  //
  // 跨桥数据一律**分块 base64**（每块 ≤256KB 的 base64 文本），避免超长字符串：
  // - 写入：`entries[i].chunks = [base64, ...]`，桥内拼成 Uint8Array 再交给 JSZip；
  // - 读出：返回 `chunks` 数组，ArkTS 侧按序拼接。

  /** 每块原始字节数：192KB 原始 → base64 ≈256KB 文本。 */
  var ZIP_CHUNK_BYTES = 192 * 1024;

  /** 取 JSZip 全局（index.html 必须已加载 jszip.min.js）。 */
  function jszipApi() {
    var api = global.JSZip;
    if (typeof api !== 'function') {
      throw bridgeError('E_FS', 'JSZip 未加载：index.html 必须先加载 jszip.min.js 再加载 git-bridge.js');
    }
    return api;
  }

  /** 把 base64 分块数组还原成 Uint8Array（校验总大小上限，防误传超大文件）。 */
  function joinChunks(chunks, maxBytes) {
    if (!Array.isArray(chunks) || chunks.length === 0) {
      return new Uint8Array(0);
    }
    var parts = [];
    var total = 0;
    for (var i = 0; i < chunks.length; i++) {
      var bytes = base64ToBytes(String(chunks[i]));
      total += bytes.length;
      if (maxBytes && total > maxBytes) {
        throw bridgeError('E_FS', 'zip 条目超过 ' + Math.round(maxBytes / 1024 / 1024) + 'MB 上限');
      }
      parts.push(bytes);
    }
    return concatBytes(parts, total);
  }

  /** 把 Uint8Array 切成 base64 分块（每块 ≤ ZIP_CHUNK_BYTES 原始字节）。 */
  function splitChunks(bytes) {
    var chunks = [];
    for (var offset = 0; offset < bytes.length; offset += ZIP_CHUNK_BYTES) {
      var end = Math.min(offset + ZIP_CHUNK_BYTES, bytes.length);
      chunks.push(bytesToBase64(bytes.subarray(offset, end)));
    }
    return chunks;
  }

  /** 读一个文件路径的字节（不存在返回 null）。 */
  async function readFileBytes(path) {
    if (hostCall('fileExists', [path]) !== true) {
      return null;
    }
    var encoded = hostCall('readFileBase64', [path]);
    return base64ToBytes(String(encoded === undefined || encoded === null ? '' : encoded));
  }

  /** 写一个文件路径的字节（必要时建目录）。 */
  function writeFileBytes(path, bytes) {
    hostCall('mkdirp', [pathDirname(path)]);
    var ok = hostCall('writeFileBase64', [path, bytesToBase64(bytes)]);
    if (ok === false) {
      throw bridgeError('E_FS', '写入失败：' + path);
    }
  }

  /** 打开（或新建）一个 zip：损坏时按「空包」重建，避免一条坏包卡死整天附件。 */
  async function loadZip(archivePath) {
    var JSZip = jszipApi();
    var existing = await readFileBytes(archivePath);
    if (existing === null || existing.length === 0) {
      return new JSZip();
    }
    try {
      return await JSZip.loadAsync(existing);
    } catch (error) {
      return new JSZip();
    }
  }

  /**
   * `zipUpsert(archivePath, entries)`：不存在则新建，存在则合并/覆盖同名条目。
   * `entries = [{ name: 'page-1-1a2b3c4d.jpg', chunks: [base64, ...] }]`
   * 返回 `{ archivePath, bytes, entries: [{name, size}] }`。
   */
  async function opZipUpsert(args) {
    var archivePath = normalizePath(String(args.archivePath || ''));
    if (archivePath.length === 0) {
      throw bridgeError('E_FS', 'zipUpsert 需要 archivePath');
    }
    var entries = Array.isArray(args.entries) ? args.entries : [];
    if (entries.length === 0) {
      throw bridgeError('E_FS', 'zipUpsert 需要至少一个条目');
    }
    var zip = await loadZip(archivePath);
    for (var i = 0; i < entries.length; i++) {
      var item = entries[i] || {};
      var name = String(item.name || '');
      if (name.length === 0 || name.indexOf('/') >= 0 || name.indexOf('\\') >= 0) {
        throw bridgeError('E_FS', 'zip 条目名不合法：' + name);
      }
      var bytes = joinChunks(item.chunks, 8 * 1024 * 1024);
      zip.file(name, bytes, { binary: true, date: new Date(item.mtime || Date.now()) });
    }
    var out = await zip.generateAsync({
      type: 'uint8array',
      compression: 'STORE', // JPEG 已压缩，再 deflate 收益极小、耗时明显
      platform: 'UNIX'
    });
    writeFileBytes(archivePath, out);
    var listed = [];
    zip.forEach(function (relativePath, file) {
      if (!file.dir) {
        listed.push({ name: relativePath, size: file._data ? file._data.uncompressedSize : 0 });
      }
    });
    listed.sort(function (left, right) {
      return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
    });
    return { archivePath: archivePath, bytes: out.length, entries: listed };
  }

  /**
   * media.zip 条目名：`<date>/<sha16>.jpg`（导出 bundle 专用，允许一层日期目录）。
   * 与附件按天 zip 的 `page-<N>-<sha8>.jpg` 严格分开：两个命名域互不串用。
   */
  var MEDIA_ZIP_ENTRY_RE = /^\d{4}-\d{2}-\d{2}\/[0-9a-f]{16}\.jpg$/;

  /** 固定 DOS 时间（本地 1980-01-01 00:00:00）：同数据重复打包逐字节相同，不引入当前时间。 */
  function mediaZipFixedDate() {
    return new Date(1980, 0, 1, 0, 0, 0);
  }

  /**
   * 条目所属日期目录名：`<date>/<sha16>.jpg` → `<date>/`（MEDIA_ZIP_ENTRY_RE 保证恰有一层）。
   * JSZip 会给不存在的父目录隐式建条目并打「当前时间」；导出确定性要求目录条目也显式固定 DOS 时间。
   */
  function mediaZipDirOf(name) {
    return name.slice(0, name.indexOf('/') + 1);
  }

  /**
   * `zipWrite(archivePath, entries)`：整包重写一个**新** zip（不读旧包、不合并、不覆盖已有条目）。
   * 仅接受 media.zip 的 `<date>/<sha16>.jpg` 条目名；条目按名字排序、固定 DOS 时间、STORE 压缩。
   * 返回 `{ archivePath, bytes, entries: [{name,size}] }`。供导出 bundle 的 media.zip 使用。
   */
  async function opZipWrite(args) {
    var archivePath = normalizePath(String(args.archivePath || ''));
    if (archivePath.length === 0) {
      throw bridgeError('E_FS', 'zipWrite 需要 archivePath');
    }
    var entries = Array.isArray(args.entries) ? args.entries : [];
    var zip = new (jszipApi())();
    var sorted = entries.slice().sort(function (left, right) {
      var a = String((left || {}).name || '');
      var b = String((right || {}).name || '');
      return a < b ? -1 : a > b ? 1 : 0;
    });
    for (var i = 0; i < sorted.length; i++) {
      var item = sorted[i] || {};
      var name = String(item.name || '');
      if (!MEDIA_ZIP_ENTRY_RE.test(name)) {
        throw bridgeError('E_FS', 'media.zip 条目名不合法：' + name);
      }
      var bytes = joinChunks(item.chunks, 8 * 1024 * 1024);
      // 先显式写父目录条目并固定时间（每个日期目录只写一次、仍紧接其首个文件之前），
      // 否则 JSZip 隐式创建的目录条目取当前时间，两次导出跨 2 秒 DOS 边界就会得到不同字节。
      var dirName = mediaZipDirOf(name);
      if (!zip.files[dirName]) {
        zip.file(dirName, '', { binary: true, dir: true, date: mediaZipFixedDate() });
      }
      zip.file(name, bytes, { binary: true, date: mediaZipFixedDate() });
    }
    var out = await zip.generateAsync({
      type: 'uint8array',
      compression: 'STORE',
      platform: 'UNIX'
    });
    writeFileBytes(archivePath, out);
    return { archivePath: archivePath, bytes: out.length, entries: sorted.length };
  }

  /**
   * `zipList(archivePath)` → `{ archivePath, entries: [{name, size}] }`。
   * 包不存在返回空数组（不报错，调用方当「还没有附件」）。
   */
  async function opZipList(args) {
    var archivePath = normalizePath(String(args.archivePath || ''));
    if (archivePath.length === 0) {
      throw bridgeError('E_FS', 'zipList 需要 archivePath');
    }
    if (hostCall('fileExists', [archivePath]) !== true) {
      return { archivePath: archivePath, entries: [] };
    }
    var zip = await loadZip(archivePath);
    var entries = [];
    zip.forEach(function (relativePath, file) {
      if (!file.dir) {
        entries.push({ name: relativePath, size: file._data ? file._data.uncompressedSize : 0 });
      }
    });
    entries.sort(function (left, right) {
      return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
    });
    return { archivePath: archivePath, entries: entries };
  }

  /**
   * `zipRead(archivePath, entryName)` → `{ name, size, chunks: [base64, ...] }`。
   * 条目不存在返回 `{ name, size: 0, chunks: [] }`（调用方据此回退/提示）。
   */
  async function opZipRead(args) {
    var archivePath = normalizePath(String(args.archivePath || ''));
    var entryName = String(args.entryName || '');
    if (archivePath.length === 0 || entryName.length === 0) {
      throw bridgeError('E_FS', 'zipRead 需要 archivePath 与 entryName');
    }
    if (hostCall('fileExists', [archivePath]) !== true) {
      return { name: entryName, size: 0, chunks: [] };
    }
    var zip = await loadZip(archivePath);
    var file = zip.file(entryName);
    if (file === null || file === undefined) {
      return { name: entryName, size: 0, chunks: [] };
    }
    var bytes = await file.async('uint8array');
    return { name: entryName, size: bytes.length, chunks: splitChunks(bytes) };
  }

  var OP_HANDLERS = {
    init: opInit,
    clone: opClone,
    fetch: opFetch,
    pull: opPull,
    push: opPush,
    commitPaths: opCommitPaths,
    status: opStatus,
    log: opLog,
    currentBranch: opCurrentBranch,
    resolveRef: opResolveRef,
    v2Git: opV2Git,
    zipUpsert: opZipUpsert,
    zipList: opZipList,
    zipRead: opZipRead,
    zipWrite: opZipWrite
  };

  // ---------------------------------------------------------------- 入口

  /**
   * 每个桥命令的唯一失败出口：任何异常（含 normalizeError 自己也坏掉的极端情况）
   * 都必须折成 typed 错误，绝不把原始 JS throw 漏给 ArkTS。
   */
  function toBridgeFailure(error) {
    try {
      var normalized = normalizeError(error);
      if (normalized && normalized.isBridgeError === true && typeof normalized.code === 'string') {
        return normalized;
      }
      return bridgeError(E_BRIDGE, '本地 Git 桥内部出错，原始信息：' + sanitizeMessage(error && error.message !== undefined ? error.message : error));
    } catch (inner) {
      return bridgeError(E_BRIDGE, '本地 Git 桥内部出错，本次操作未完成');
    }
  }

  /**
   * 发起一次操作。**没有返回值**：结果只通过 dshGitHost.onEvent 回传。
   * 操作串行执行（Promise 链），避免并发写 .git/index 互相破坏。
   */
  function call(requestJson) {
    var request;
    try {
      request = typeof requestJson === 'string' ? JSON.parse(requestJson) : requestJson;
    } catch (error) {
      emitResult(null, bridgeError('E_GIT', '请求不是合法 JSON：' + sanitizeMessage(error && error.message)));
      return;
    }
    if (!request || typeof request !== 'object') {
      emitResult(null, bridgeError('E_GIT', '请求必须是 { id, op, args } 对象'));
      return;
    }
    var id = request.id === undefined ? null : request.id;
    var op = request.op;
    var handler = OP_HANDLERS[op];
    if (typeof handler !== 'function') {
      emitResult(id, bridgeError('E_GIT', '不支持的操作：' + sanitizeMessage(op)));
      return;
    }
    var args = request.args && typeof request.args === 'object' ? request.args : {};
    try {
      session.queue = session.queue.then(function () {
        try {
          return handler(args);
        } catch (error) {
          throw toBridgeFailure(error);
        }
      });
      session.queue = session.queue.then(
        function (data) {
          emitResult(id, null, data);
        },
        function (error) {
          emitResult(id, toBridgeFailure(error));
        }
      );
    } catch (error) {
      // 队列本身被破坏（内部不变量）：仍以 typed E_BRIDGE 回传，绝不静默丢事件
      emitResult(id, toBridgeFailure(error));
    }
  }

  // ---------------------------------------------------------------- 导出

  var internals = {
    // 纯函数工具（Node 单测与真机调试共用，不属于跨端协议）
    unionJsonl: unionJsonl,
    normalizePath: normalizePath,
    pathJoin: pathJoin,
    pathDirname: pathDirname,
    bytesToBase64: bytesToBase64,
    base64ToBytes: base64ToBytes,
    utf8Encode: utf8Encode,
    utf8Decode: utf8Decode,
    sanitizeMessage: sanitizeMessage,
    normalizeError: normalizeError,
    // mod-p0a-no-main-probe：纯判定 + 决策入口（Node 单测用 shaped refs 钉死三条分支）
    isCloneQuarantineDir: isCloneQuarantineDir,
    cloneQuarantinePrefix: CLONE_QUARANTINE_PREFIX,
    remoteHasNoRefs: remoteHasNoRefs,
    serverRefHeadNames: serverRefHeadNames,
    serverRefDisplayNames: serverRefDisplayNames,
    probeRemoteRefs: function (git, config, url) { return probeRemoteRefs(git, config, url); },
    ensureRepoInitialised: function (args) { return ensureRepoInitialised(args); },
    opClone: opClone,
    opHandlers: OP_HANDLERS,
    repoInitializedOf: function () { ensureRepo(); return repoInitialized(); },
    collectBody: collectBody,
    byteStream: byteStream,
    snapshotDeviceFiles: snapshotDeviceFiles,
    restoreDeviceFiles: restoreDeviceFiles,
    listDeviceFiles: listDeviceFiles,
    // 设备登记表（`devices/registry.jsonl`）：白名单提交 + 推送，供 Node 单测直接调
    commitPaths: opCommitPaths,
    commitPathWhitelist: COMMIT_PATH_WHITELIST.slice(),
    // 附件 zip（Node 单测直接调，不需要 WebView）：写/列/读 三个 op 的实现
    zipUpsert: opZipUpsert,
    zipList: opZipList,
    zipRead: opZipRead,
    zipWrite: opZipWrite,
    zipChunkBytes: ZIP_CHUNK_BYTES,
    mediaZipEntryRe: MEDIA_ZIP_ENTRY_RE,
    // 分支与同步状态（A2）：纯函数 + 需要真实仓库的两个 helper
    computeAheadBehind: computeAheadBehind,
    countConflicts: countConflicts,
    asArray: asArray,
    shasFromLog: shasFromLog,
    changedFromStatusMatrix: changedFromStatusMatrix,
    daysFromListFiles: daysFromListFiles,
    pathsFromJson: pathsFromJson,
    protectPathsFromJson: protectPathsFromJson,
    // b68：对端会话发布契约纯函数（与 ArkTS model/peerPublish.ts 对拍）
    isSafePeerDeviceId: isSafePeerDeviceId,
    isSafePeerSessionId: isSafePeerSessionId,
    isPublishablePeerSessionId: isPublishablePeerSessionId,
    isOwnPeerSessionPath: isOwnPeerSessionPath,
    hasPeerTempMarker: hasPeerTempMarker,
    peerSha256Hex: peerSha256Hex,
    parsePeerStagedForBridge: parsePeerStagedForBridge,
    peerMetaTextOf: peerMetaTextOf,
    peerSessionFailureOf: peerSessionFailureOf,
    commitsToReports: commitsToReports,
    sanitizeStack: sanitizeStack,
    toBridgeFailure: toBridgeFailure,
    bridgeErrorCode: E_BRIDGE,
    // 就绪握手（mod-app-git-bridge-ready）：页面自检与 Node 单测共用，不属于跨端协议
    announceReady: announceReady,
    hostReadyOf: function () { return hostReady; },
    pageLoadedAtOf: function () { return pageLoadedAt; },
    announceRetryMs: ANNOUNCE_RETRY_MS,
    announceMaxAttempts: ANNOUNCE_MAX_ATTEMPTS,
    pushPlan: pushPlan,
    branchState: branchState,
    ensureOnBranch: ensureOnBranch,
    refOid: refOid,
    branchLogDepth: BRANCH_LOG_DEPTH,
    // 已绑定会话（repoRoot/fs）的便捷包装，供 Node 单测直接调用（不用自己造 git 实例）
    branchStateOf: function (branch) {
      return branchState(gitApi(), branch);
    },
    switchBranchTo: function (branch) {
      return ensureOnBranch(gitApi(), branch);
    }
  };

  var DshGitBridge = {
    version: BRIDGE_VERSION,
    protocolVersion: PROTOCOL_VERSION,
    supportedOps: SUPPORTED_OPS.slice(),
    call: call,
    onHttpResult: onHttpResult,
    /** 重新开始就绪握手（宿主在 registerProxy 后注入调用；幂等）。 */
    announceReady: announceReady,
    /** 取出当前会话的 fs 适配器（测试/调试用；正常流程由 op 内部使用）。 */
    getInternalFs: function () {
      ensureRepo();
      return session.fs;
    },
    /**
     * 宿主代理是否**被证明**可调用：真的调通过一次 onBridgeReady。
     * （旧实现只判断 `dshGitHost` 对象存在——那正是「对象在、代理还没注册」的误判来源。）
     */
    isHostReady: function () {
      return hostReady === true;
    },
    internals: internals
  };

  global.DshGitBridge = DshGitBridge;
  if (typeof module === 'object' && module && module.exports) {
    module.exports = DshGitBridge;
  } else if (canScheduleAnnounce) {
    // 只在真实页面里自启握手：Node（vm / require）不会留下后台计时器
    announceReady();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
