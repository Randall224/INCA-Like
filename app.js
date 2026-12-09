/* app.js — INCA Like main application. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var P = window.Parsers;

  var state = {
    mode: 'online',
    model: null,          // parsed A2L
    image: null,          // parsed HEX image
    chars: [], meas: [],
    selectedChars: new Set(),   // multi-select characteristic names
    openChars: new Set(),       // which selected cards are expanded
    selectedMeas: new Set(),
    signalPoints: {},     // name -> [{t,v}]
    playing: false, playTimer: 0, playT: 0,
    speed: 1, loop: false,
    connected: false,
    view: 'data',         // Measurement panel: 'data' (default) or 'curve'
    edits: {},            // name#idx -> {raw, physical, source}
    filter: 'all', search: '',
    collapsed: { tree: false, editor: false, meas: false },
    collapsedGroups: new Set(),
    panelW: { tree: null, graphics: null },
    focusSignal: null,
    livePoints: {},
    fileSeries: {},   // name -> [{t,v}] imported from ASC/CSV (own time axis)
    models: {},       // name -> {chars, meas, totalMeas, model, edits, selected, open, report}
    a2lReport: null,   // { file, model } of the last parsed A2L, for the compatibility dialog
    currentA2l: '',    // identity of the loaded A2L (persistence key)
    diagConnected: false,   // UDS 诊断会话（与标定会话互斥）
    flashPlan: null,        // {addr, bytes, name} pending UDS download
    history: [], hIndex: -1,
    dsA: null, dsB: null,   // selected datasets for comparison
    lastDiff: null,
    dids: [],          // [{id,name,type,writable,hex,decoded,err,ts}]
    didPollTimer: 0,
    dirty: false,
    files: { a2l: [], hex: [] },   // imported file names (data kept in demo data model)
    manualW: { tree: false },
    opts: { grid: true, diff: true, enumAxis: true },
    graph: null,
    cursorMode: 0,
    tips: {},
    warningCount: 0
  };

  var HELP = [
    { cat: '快速开始', title: '加载示例数据', body: '点 About ▾ → 示例数据，载入合成灯光台的参数、轴点和测量信号。参考页取自生成的 HEX。' },
    { cat: '快速开始', title: '导入自己的 A2L 与 HEX', body: '先导入 A2L，再导入 Intel HEX / S19。A2L 必须是 Simulink 生成后经 a2ltool 从 ELF 更新过地址的 updated 版；地址全是 0x0000 的占位符版会被拒绝。' },
    { cat: '模式', title: 'Online / Offline 模式', body: 'Offline：对 A2L + HEX 数据文件做离线编辑，导出 CSV。Online：连 XCP 从站，读写 ECU RAM 参数并采集 Measurement。默认 Online，但首版先交付离线数据层。' },
    { cat: '参数树', title: '搜索与筛选', body: '搜索框按子序列模糊匹配参数名 / 地址 / 符号名；下方 chip 可筛选 VALUE / VAL_BLK / MEASUREMENT。命中数显示在栏底。' },
    { cat: '参数树', title: 'VALUE 与 VAL_BLK', body: 'VALUE 是标量；VAL_BLK 是数值块，按连续地址展开成多值，标注 [VAL_BLK]。本参考 A2L 有 139 个 VALUE + 1 个 VAL_BLK。' },
    { cat: '编辑区', title: '参考页 / 工作页', body: '参考页来自 HEX，只读；你的修改落在工作页。两列同时显示，差异行高亮（可在 Display ▾ 关闭）。这是 INCA / TSMaster 的通用防呆模型。' },
    { cat: '编辑区', title: '参考值从哪来', body: '参考页直接读 HEX 的实际字节。地址在文件里没有覆盖、或该参数全部为 0xFF 时标 N/A（不臆造值）；若整个标定段 >95% 为 0x00，判定为空白标定区，整段按 N/A 处理。0 是合法值，不会因为等于 0 就被藏起来。' },
    { cat: '编辑区', title: '导出 CSV', body: '点「导出 CSV」把参数表导出为 11 列：名称 / 地址 / 类型 / 参考值 / 工作值 / 下限 / 上限 / 单位 / 转换 / 符号 / 状态。服务后续数据集对比。' },
    { cat: '测量', title: '导入测量文件（ASC/CSV）', body: 'About ▾ → 导入测量文件：ASC 日志按 CAN ID 各成一条曲线（默认取前两字节大端 u16），测量 CSV 按列名成曲线。导入后时间轴统一从 0 对齐，可与 XCP/DAQ 曲线同屏对照。' },
    { cat: '编辑区', title: '同时打开多份 A2L', body: '导入过的每份 A2L 都会保留自己的参数集与工作页。点顶栏 A2L chip → 已导入列表 → 选另一份即切换（工作页、选中状态各自独立），用于对比新旧构建，不必反复重新导入。' },
    { cat: '编辑区', title: '在线调完怎么固化', body: 'XCP 连接后逐步写入 RAM 调参 → 点「全部回读」把 ECU 当前值同步进工作页（固化前对账）→ 导出范围选「整文件」，以生产用的 HEX/S19 为底替换标定段 → 得到可直接给刷写工具的新文件，刷一次即固化。' },
    { cat: '编辑区', title: '撤销 / 重做', body: 'Ctrl+Z 撤销一步，Ctrl+Shift+Z 或 Ctrl+Y 重做（焦点在输入框内时用浏览器自带的撤销）。只记录工作页的改动快照，最多 60 步。' },
    { cat: '数据集', title: '保存与对比', body: 'About ▾ → 数据集对比…：把当前工作页存成命名快照（只存修改值），可随时「应用」切回。勾选 A / B 两份后点「对比 A ↔ B」，列出 不同 / 仅 A 有 / 仅 B 有 三类差异与 Δ，可导出 CSV。' },
    { cat: '在线', title: '标定连接（XCP）', body: '顶栏 Connect 只建立标定通道 = XCP。接口可选 demo（内置模拟，无需硬件）或 pcan（本机桥接，需 python bridge/manager.py）。CAN ID / 波特率从 A2L 读取，可在连接对话框改。没有 XCP 的 ECU 用不了这条通道——请走离线标定，或只用诊断读 DID。' },
    { cat: '在线', title: '诊断（UDS，独立入口）', body: '顶栏「诊断」是与标定分开的窗口：0x22 读 DID、0x2E 写 DID、0x31 例程、500ms 周期刷新。它不参与标定，也不能按 A2L 地址读写参数。连接诊断会自动断开标定连接（同一 CAN 通道只能有一个会话）。demo 提供中性示例 DID。' },
    { cat: '在线', title: 'XCP 写入只改 RAM', body: 'DOWNLOAD 写的是 ECU RAM，断电即丢失。顶栏「未固化」标记常驻；断开时弹提示。真正固化需 UDS 刷写（当前只留接口，未实现）。写入前校验地址在 CALROM 可写段。' },
    { cat: '曲线', title: '勾选 MEASUREMENT', body: '在参数树筛选 MEASUREMENT，点行即可把它加入曲线。每个信号一个通道，独立纵轴；颜色按加入顺序分配。' },
    { cat: '曲线', title: '游标与缩放', body: '「单游标」放下 A，单击图像任意位置可移动 A，底部显示该时刻时间；「双游标」放 A、B 两端，底部显示 A 时间、B 时间与 Δt（测距），两条线可各自拖动。再点同一按钮取消。鼠标中键平移、滚轮缩放、SEL 框选、ALL/X/Y 复位。' },
    { cat: '曲线', title: '底部时间行', body: '最左 t 是当前回放时间（不是鼠标读数）；右边 Begin/End/Div 是数据范围与刻度间隔。' },
    { cat: '布局', title: '分隔条与折叠', body: '两栏之间的分隔条可拖动，双击复位；栏标题的 ‹ 折叠该栏，两栏都折叠时左侧出现共用竖栏，点名字展开。' },
    { cat: '布局', title: '全屏', body: '曲线标题栏「全屏」铺满窗口，Esc 退出。' },
    { cat: '显示', title: 'Display 菜单', body: '网格、差异高亮、纵轴含义。勾选后菜单不自动收起，鼠标移开才关。' },
    { cat: '在线', title: '在线测量采集', body: '勾选 MEASUREMENT 后点 Start：以 50ms 周期采集。demo 从站用内置定时器；PCAN 桥发 daq_subscribe，由桥用 SHORT_UPLOAD 轮询（任何从站都支持，无需配置 DAQ 列表）。速度可选 1×/2×/5×，All data 回放整段记录，循环勾选后到 12s 归零。每信号保留最近 900 个点。' },
    { cat: '在线', title: '全部写入 / 全部回读', body: '编辑区标题栏「全部写入」把所有已选参数的工作页值依次写入 ECU RAM；「全部回读」从 ECU 读回全部已选参数并刷新参考页，用于固化前对账。单个参数可直接在输入框改完按 Enter 即时写入。' },
    { cat: '在线', title: '导入参数配置 CSV', body: '编辑区标题栏「导入」读取先前导出的 CSV，把其中的工作值恢复到工作页——换机、重开会话后快速还原现场。追加还是覆盖由弹窗决定。' },
    { cat: '在线', title: '连接参数说明', body: '接口 demo 为内置模拟从站；PCAN 需先运行 bridge/pcan_bridge.py（python-can + PCAN-Basic），通道如 PCAN_USBBUS1。Master ID 是主机→ECU 的 CAN ID，Slave ID 是 ECU→主机。波特率按 ECU 网络实际值填。' },
    { cat: '在线', title: '导出标定数据', body: 'About ▾ → 导出标定数据：格式支持 Intel HEX / Motorola S19 / 原始 BIN；范围三选——仅改动参数（推荐）、整个标定段（需已载入数据文件作基线）、整文件。对话框显示改动数、标定段范围、文件覆盖率、32 位累加校验和。BIN 在整文件/整段范围下禁用。' },
    { cat: '在线', title: 'UDS 刷写流程', body: '诊断窗口选 HEX/S19/BIN 文件（自动解析基址），点两次「开始刷写」确认后执行常规流程：0x10 编程会话 → 0x27 安全访问 → 0x31 擦除例程 → 0x34 请求下载 → 0x36 分块传输 → 0x37 退出。demo ECU 完整实现全部服务（密钥 = 种子 XOR 1A 2B 3C 4D，擦除 RID 0xFF10）；PCAN 真机时解锁与擦除需按目标 ECU 规范提供 keyFn 与 RID，0x78 响应挂起由桥接层持续等待。' },
    { cat: '在线', title: 'UDS DID 工具', body: '诊断窗口输入 DID（如 F190）加入列表，或从 CSV 导入（列：id,name,type,writable）。读 = 0x22，写 = 0x2E（行内输入原始 HEX），「测试例程」跑 0x31 0x0203。周期刷新每 500ms 轮询全部 DID，只更新对应行，不重建表格。' },
    { cat: '数据集', title: '备份与恢复', body: '「备份全部」把所有数据集导出为 .json 归档（可换机）；「恢复备份」从 .json 导入，追加到当前 A2L 名下。数据集按 A2L 隔离：切换 A2L 后看到的是它自己的数据集。' },
    { cat: '曲线', title: 'Data / Curve 视图', body: 'Data：信号名 + 当前值表格，适合盯数。Curve：左侧信号列表 + 右侧多通道曲线，点列表项加粗聚焦该通道，× 移除。曲线上不重复标注信号名。' },
    { cat: '曲线', title: 'MAP / CURVE 参数编辑', body: 'VAL_BLK 若声明为 MAP/CURVE，编辑区按网格表渲染：X/Y 轴值、单元格物理值直接编辑，改动高亮。Z 轴（内部值）列表随格子联动。' },
    { cat: '编辑区', title: '来源与转换列', body: '来源列标注当前值出处：hex（数据文件字节）、user（你改的）、demo（无数据文件时的模拟值）。转换列显示 COMPU_METHOD 名，鼠标悬停看全名；写入的原始字节由它决定编码方式。' },
    { cat: '参数树', title: '行内信息', body: '每行 = 勾选框 + 类型徽章 + 名称 + 地址。名称过长省略，悬停看全文（含地址、符号）；面板拖窄到 250px 以下时自动收起地址列，把宽度让给名称。' },
    { cat: '会话', title: '自动保存与清除', body: '工作页与选择状态每 1.5 秒自动写入本机浏览器（About ▾ → 保存工作页 立即保存）。换 A2L / 清缓存不影响数据文件本身；「清除保存的会话…」会删掉所有已保存状态，二次确认后执行。' },
    { cat: '工具', title: 'A2L 兼容性报告', body: 'About ▾ → A2L 兼容性报告：列出解析出的 CHARACTERISTIC / MEASUREMENT / AXIS / COMPU_METHOD / RECORD_LAYOUT / MEMORY_SEGMENT 数量，以及被跳过的条目和原因——A2L 导入后建议先看一眼。' },
    { cat: '工具', title: '帮助搜索', body: '顶栏输入支持子序列模糊匹配（如 cbl 命中「标定」相关条目），命中字符高亮，右侧显示命中数。' },
    { cat: '排查', title: '写不进去？', body: '依次检查：① 是否已 Connect（Offline 模式下写入按钮置灰）；② 参数是否已勾选进编辑区；③ toast 是否提示否定响应——0x22/0x2E 被 ECU 拒绝时错误码显示在 toast；④ demo 从站地址必须与 A2L 一致。' },
    { cat: '排查', title: 'A2L 导入被拒？', body: '地址全为 0x0000 的占位 A2L（Simulink 直接导出、未过 a2ltool 更新地址）会被拒绝。先在 Simulink 侧生成 updated 版（从 ELF 回填地址）再导入。' },
    { cat: '排查', title: '曲线没有数据？', body: '① 勾选了 MEASUREMENT 但没点 Start——采集不会自动开始；② 真机模式下确认桥接进程已启动、信号带 ECU 地址（无地址的信号会被订阅拒绝）；③ 导入的 ASC/CSV 测量文件信号与当前勾选同名才会叠加显示。' },
];

  function toast(msg, kind) {
    var el = $('toast'); el.textContent = msg;
    el.className = 'toast' + (kind ? ' ' + kind : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.classList.add('hidden'); }, 3200);
  }
  function fmtNum(v) {
    if (v == null) return '—';
    if (typeof v !== 'number' || !isFinite(v)) return String(v);
    return Math.abs(v) >= 1000 ? v.toFixed(0) : (Math.round(v * 1000) / 1000).toString();
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  var TYPE_NAMES = { UBYTE: 'uint8', SBYTE: 'int8', UWORD: 'uint16', SWORD: 'int16',
    ULONG: 'uint32', SLONG: 'int32', FLOAT32_IEEE: 'float32', FLOAT64_IEEE: 'float64', BOOLEAN: 'bool' };
  function displayType(dt) { return TYPE_NAMES[dt] || dt || '—'; }
  function hex(addr) { return '0x' + (addr >>> 0).toString(16).toUpperCase().padStart(8, '0'); }
  function fuzzy(text, q) {
    // contiguous substring only — user feedback: scattered-character hits are noise
    if (!q) return true;
    return String(text).toLowerCase().indexOf(q.toLowerCase()) >= 0;
  }
  function subseq(text, q) {
    var t = String(text).toLowerCase(), k = 0;
    for (var i = 0; i < t.length && k < q.length; i++) if (t[i] === q[k]) k++;
    return k === q.length;
  }

  /* ---------- tooltips: rely on native title only (one bubble, light background) ---------- */
  function bindTooltips() { /* no-op: native title tooltips are used exclusively */ }

  /* ---------- status ---------- */
  function setStatus(kind, text) {
    // status pill removed per user request; connection state is shown by Connect button + volatile tag
    var btn = $('btnConnect');
    btn.textContent = state.connected ? 'Disconnect' : 'Connect';
    btn.classList.toggle('active', state.connected);
  }
  function setMode(mode) {
    state.mode = mode;
    document.querySelectorAll('[data-mode]').forEach(function (b) {
      b.classList.toggle('active', b.dataset.mode === mode);
    });
    var online = mode === 'online';
    // keep Connect clickable in Offline mode so we can show a helpful hint (user feedback #7)
    $('btnStart').disabled = !online || !state.connected;
    $('volatileTag').classList.toggle('hidden', !(online && state.connected));
    if (!online && state.connected) disconnectDemo();
    renderEditor();
  }

  /* ---------- session persistence (localStorage) ----------
     Keyed by A2L identity (name + object counts) so a session is only restored
     into the *same* database. Files themselves are never stored — only the
     working-page edits and the selection. */
  var STORE_KEY = 'inca_like.sessions.v1';
  var MAX_SESSIONS = 5;

  function readStore() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; }
    catch (e) { return {}; }
  }
  function writeStore(obj) {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(obj)); return true; }
    catch (e) { return false; }   // quota / private mode: persistence is best-effort
  }
  function sessionId() {
    var m = state.model;
    if (!m || !state.chars.length) return null;
    if (m.sessionFingerprint) return state.currentA2l + '|file|' + m.sessionFingerprint;
    return (state.currentA2l || 'unknown') + '|' + state.chars.length + '|' + (state.totalMeas || 0);
  }
  function markDirty() { state.dirty = true; }
  function saveSession(silent) {
    var id = sessionId();
    if (!id) return false;
    var store = readStore();
    var payload = {
      ts: Date.now(),
      a2l: state.currentA2l || '',
      edits: state.edits,
      selected: Array.from(state.selectedChars),
      open: Array.from(state.openChars),
      meas: Array.from(state.selectedMeas),
      focus: state.focusSignal
    };
    if (!Object.keys(payload.edits).length && !payload.selected.length && !payload.meas.length) {
      delete store[id];                       // nothing worth keeping
    } else {
      store[id] = payload;
    }
    // keep the store small: drop the oldest sessions
    var keys = Object.keys(store).sort(function (a, b) { return (store[b].ts || 0) - (store[a].ts || 0); });
    keys.slice(MAX_SESSIONS).forEach(function (k) { delete store[k]; });
    var ok = writeStore(store);
    if (ok) { state.dirty = false; if (!silent) toast('已保存工作页（' + Object.keys(payload.edits).length + ' 项修改）', 'ok'); }
    else if (!silent) toast('无法本地保存（浏览器禁止存储）', 'err');
    return ok;
  }
  function restoreSession() {
    var id = sessionId();
    if (!id) return 0;
    var store = readStore(), rec = store[id];
    if (!rec) return 0;
    state.edits = rec.edits || {};
    (rec.selected || []).forEach(function (n) {
      if (state.chars.some(function (c) { return c.n === n; })) state.selectedChars.add(n);
    });
    (rec.open || []).forEach(function (n) { state.openChars.add(n); });
    (rec.meas || []).forEach(function (n) {
      if (state.meas.some(function (m) { return m.n === n; })) state.selectedMeas.add(n);
    });
    state.focusSignal = rec.focus || null;
    return Object.keys(state.edits).length + state.selectedChars.size + state.selectedMeas.size;
  }
  function clearSessions() {
    writeStore({});
    toast('已清除本地保存的会话', 'ok');
  }
  function savedSessionCount() { return Object.keys(readStore()).length; }

  /* ---------- UDS flashing (0x34 / 0x36 / 0x37) ----------
     Closes the loop: edit → export → flash, without any XCP on the target. */
  function flashParseFile(file, cb) {
    var rd = new FileReader();
    var isBin = /\.bin$/i.test(file.name);
    rd.onload = function () {
      try {
        if (isBin) {
          var u8 = new Uint8Array(rd.result);
          var base = parseInt($('flashAddr').value, 16);
          if (!isFinite(base)) base = 0;
          cb({ addr: base >>> 0, bytes: u8, name: file.name });
          return;
        }
        var text;
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(rd.result); }
        catch (e) { text = new TextDecoder('gbk').decode(rd.result); }
        var img = P.parseHex(text, /\.s19$/i.test(file.name) ? 's19' : 'intel');
        var chunks = img.segments.slice().sort(function (a, b) { return a.start - b.start; });
        if (!chunks.length) { toast('文件里没有数据记录', 'err'); return; }
        // flatten from the lowest address; gaps become 0xFF and are reported
        var start = chunks[0].start, end = start;
        chunks.forEach(function (c) { end = Math.max(end, c.start + c.bytes.length); });
        var out = new Uint8Array(end - start).fill(0xFF);
        chunks.forEach(function (c) { out.set(c.bytes, c.start - start); });
        cb({ addr: start >>> 0, bytes: out, name: file.name });
      } catch (e) { toast('解析失败：' + e.message, 'err'); }
    };
    if (isBin) rd.readAsArrayBuffer(file); else rd.readAsArrayBuffer(file);
  }

  function flashProgress(pct) {
    var bar = $('flashBar');
    if (!bar) return;
    bar.style.width = Math.max(0, Math.min(100, pct)) + '%';
    bar.classList.toggle('on', pct > 0 && pct < 100);
  }
  function flashSetStatus(text, cls) {
    var el = $('flashStatus');
    el.textContent = text;
    el.classList.toggle('ok', cls === 'ok');
    el.classList.toggle('err', cls === 'err');
  }

  var flashPending = null;
  function flashPick(file) {
    flashParseFile(file, function (plan) {
      state.flashPlan = plan;
      flashPending = null;
      $('btnFlashStart').textContent = '开始刷写';
      if (/[.-]bin$/i.test(plan.name)) $('flashAddr').value = hexA(plan.addr);
      else $('flashAddr').value = hexA(plan.addr);   // show the address parsed from the file
      var pick = $('flashPick');
      if (pick) { pick.textContent = '换个文件'; pick.classList.add('has'); }
      flashProgress(0);
      flashSetStatus(plan.name + ' · ' + hexA(plan.addr) + ' · ' + plan.bytes.length + ' 字节');
    });
  }

  function flashStart() {
    if (!state.diagConnected) { toast('请先在诊断窗口连接（UDS）', 'err'); return; }
    if (!state.flashPlan) { toast('请先选择 HEX / S19 / BIN 文件', 'err'); return; }
    var plan = state.flashPlan;
    if (!flashPending) {
      // two-step confirm: flashing overwrites ECU memory, never auto-run it
      flashPending = true;
      $('btnFlashStart').textContent = '确认刷写';
      flashSetStatus('将写入 ' + hexA(plan.addr) + ' 起 ' + plan.bytes.length + ' 字节，再点一次确认');
      setTimeout(function () {
        if (flashPending) { flashPending = null; $('btnFlashStart').textContent = '开始刷写'; flashSetStatus('已取消（超时）'); }
      }, 6000);
      return;
    }
    flashPending = null;
    $('btnFlashStart').disabled = true;
    $('btnFlashStart').textContent = '刷写中…';
    flashSetStatus('0 / ' + plan.bytes.length + ' 字节');
    // 常规刷写流程：0x10 编程会话 → demo 再演示 0x27 解锁 + 0x31 擦除 → 0x34/0x36/0x37。
    // PCAN 时 0x27/0x31 需按目标 ECU 的规范提供 keyFn/eraseRid；0x78 挂起由桥负责等待。
    var demoFull = (state.diagIface || 'demo') === 'demo';
    Live.udsFlash(plan.addr, plan.bytes, {
      blockSize: 256,
      session: 2,
      security: demoFull ? { level: 1, keyFn: window.UDS.demoKey } : null,
      eraseRid: demoFull ? 0xFF10 : null,
      onProgress: function (done, total) {
        var pct = Math.round(done * 100 / total);
        flashProgress(pct);
        flashSetStatus(done + ' / ' + total + ' 字节（' + pct + '%）');
      }
    }).then(function (res) {
      var sum = res && res.length >= 5 ? UDS.toHex(res.slice(1, 5)) : '—';
      $('btnFlashStart').disabled = false;
      $('btnFlashStart').textContent = '开始刷写';
      flashProgress(100);
      flashSetStatus('刷写完成 · 校验和 0x' + sum, 'ok');
      toast('UDS 刷写完成：' + plan.bytes.length + ' 字节 @' + hexA(plan.addr) + '（checksum 0x' + sum + '）', 'ok');
    }).catch(function (err) {
      $('btnFlashStart').disabled = false;
      $('btnFlashStart').textContent = '开始刷写';
      flashProgress(0);
      flashSetStatus('刷写失败：' + err.message, 'err');
      toast('刷写失败：' + err.message, 'err');
    });
  }

  /* ---------- undo / redo ----------
     Snapshots of `state.edits` only; cheap and enough for calibration work. */
  var HIST_MAX = 60;

  function histReset() {
    state.history = [cloneEdits(state.edits)];
    state.hIndex = 0;
  }
  function histPush() {
    if (!state.history) histReset();
    var snap = cloneEdits(state.edits);
    if (JSON.stringify(snap) === JSON.stringify(state.history[state.hIndex] || {})) return;
    state.history = state.history.slice(0, state.hIndex + 1);
    state.history.push(snap);
    if (state.history.length > HIST_MAX) state.history.shift();
    state.hIndex = state.history.length - 1;
  }
  function histApply(delta) {
    if (!state.history || state.history.length < 2) { toast('没有可回退的修改', ''); return; }
    var next = state.hIndex + delta;
    if (next < 0 || next >= state.history.length) { toast(delta < 0 ? '已经到最早一步' : '已经到最新一步', ''); return; }
    state.hIndex = next;
    state.edits = cloneEdits(state.history[next]);
    markDirty();
    renderTree(); renderEditor();
    toast(delta < 0 ? '已撤销一步（剩余 ' + state.hIndex + ' 步可回退）' : '已重做一步', '');
  }

  /* ---------- measurement recordings (ASC / CSV) ----------
     Lets calibration parameters and bus signals share one time axis. Files are
     only plotted. */
  function importMeasureFile(file) {
    var rd = new FileReader();
    rd.onload = function () {
      var text;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(rd.result); }
      catch (e) { text = new TextDecoder('gbk').decode(rd.result); }
      var res;
      try { res = MeasureFiles.parseAny(text, file.name, { align: 'zero' }); }
      catch (e) { toast('解析失败：' + e.message, 'err'); return; }
      if (!res.series.length) {
        toast('没有可用的时间序列（ASC 需要 Rx/Tx 帧；CSV 需要时间列 + 数值列）', 'err'); return;
      }
      var added = 0;
      res.series.forEach(function (s) {
        var name = s.name;
        if (state.fileSeries[name]) name = name + ' (' + file.name + ')';
        state.fileSeries[name] = s.points;
        state.selectedMeas.add(name);
        added++;
      });
      markDirty();
      renderMeas(); refreshGraph();
      setView('curve');
      var span = 0;
      Object.keys(state.fileSeries).forEach(function (n) {
        var p = state.fileSeries[n];
        if (p.length) span = Math.max(span, p[p.length - 1].t);
      });
      toast('已导入 ' + file.name + '：' + added + ' 条信号' +
        (res.frameCount ? '（' + res.frameCount + ' 帧）' : '') +
        '，时间轴从 0 对齐，跨度 ' + span.toFixed(3) + ' s', 'ok');
    };
    rd.readAsArrayBuffer(file);
  }

  /* ---------- datasets (working-page snapshots) ----------
     A dataset is just a named copy of `state.edits`, so comparing two of them
     answers "哪个标定版本更好" without touching files. */
  var DS_KEY = 'inca_like.datasets.v1';
  var MAX_DATASETS = 20;

  function dsRead() {
    try { return JSON.parse(localStorage.getItem(DS_KEY) || '[]') || []; }
    catch (e) { return []; }
  }
  function dsWrite(list) {
    try {
      var keep = list.slice().sort(function (a, b) { return (b.ts || 0) - (a.ts || 0); }).slice(0, MAX_DATASETS);
      localStorage.setItem(DS_KEY, JSON.stringify(keep));
      return true;
    } catch (e) { return false; }
  }
  function dsCurrent() {
    if (!state.currentA2l) return [];
    return dsRead().filter(function (d) { return d.a2l === state.currentA2l; });
  }
  function dsIndexToGlobal() {
    // dataset rows are filtered per A2L; map a visible index back to the stored list
    var all = dsRead(), mine = dsCurrent(), out = [];
    mine.forEach(function (d) {
      var i = all.findIndex(function (x) { return x.ts === d.ts && x.name === d.name; });
      if (i >= 0) out.push(i);
    });
    return out;
  }
  function cloneEdits(src) {
    var out = {};
    Object.keys(src || {}).forEach(function (k) {
      var v = src[k];
      out[k] = { raw: v.raw, physical: v.physical, source: v.source };
    });
    return out;
  }

  function openDatasets() {
    closePopovers();
    renderDatasets();
    $('dsDialog').classList.remove('hidden');
  }
  function renderDatasets() {
    var mine = dsCurrent();
    var html = '<div class="ds-row head"><span>A</span><span>B</span><span>名称</span><span>修改项</span>' +
      '<span>保存时间</span><span></span></div>';
    if (!mine.length) {
      html += '<div class="ds-hint">没有数据集</div>';
    }
    mine.forEach(function (d, i) {
      var ts = new Date(d.ts);
      html += '<div class="ds-row' + (state.dsA === i ? ' selA' : '') + (state.dsB === i ? ' selB' : '') +
        '" data-i="' + i + '">' +
        '<input type="radio" name="dsA" data-i="' + i + '" ' + (state.dsA === i ? 'checked' : '') + ' title="选为 A">' +
        '<input type="radio" name="dsB" data-i="' + i + '" ' + (state.dsB === i ? 'checked' : '') + ' title="选为 B">' +
        '<span class="nm" title="' + esc(d.name) + '">' + esc(d.name) + '</span>' +
        '<span class="cnt">' + Object.keys(d.edits || {}).length + '</span>' +
        '<span class="ts">' + ts.toLocaleString('zh-CN', { hour12: false }) + '</span>' +
        '<span class="acts"><button data-act="apply" data-i="' + i + '">应用</button>' +
        '<button data-act="del" data-i="' + i + '">删除</button></span></div>';
    });
    $('dsList').innerHTML = html;
    $('dsNote').textContent = '共 ' + mine.length + ' 份 · 只存工作页改动值，不存 A2L/HEX 文件';
    if ($('btnDsExport')) $('btnDsExport').disabled = !(state.lastDiff && state.lastDiff.rows.length);
    if (!mine.length && $('dsDiff')) {
      $('dsDiff').innerHTML = '<div class="ds-diff-empty">还没有可对比的数据集<br>先改几个参数值，再点「保存当前工作页」</div>';
    }

    // Do NOT re-render the list on radio change: rebuilding the rows detaches
    // the node the user is about to click next, which silently drops the pick.
    $('dsList').querySelectorAll('input[name=dsA]').forEach(function (r) {
      r.onchange = function () { state.dsA = +r.dataset.i; markDsSelection(); };
    });
    $('dsList').querySelectorAll('input[name=dsB]').forEach(function (r) {
      r.onchange = function () { state.dsB = +r.dataset.i; markDsSelection(); };
    });
    $('dsList').querySelectorAll('button[data-act]').forEach(function (b) {
      b.onclick = function () {
        var list = dsCurrent(), d = list[+b.dataset.i];
        if (!d) return;
        if (b.dataset.act === 'apply') applyDataset(d);
        else deleteDataset(d);
      };
    });
  }
  function markDsSelection() {
    document.querySelectorAll('#dsList .ds-row[data-i]').forEach(function (row) {
      var i = +row.dataset.i;
      row.classList.toggle('selA', state.dsA === i);
      row.classList.toggle('selB', state.dsB === i);
    });
  }
  function saveDataset() {
    if (!state.currentA2l) { toast('请先载入 A2L', 'err'); return; }
    var edits = cloneEdits(state.edits);
    if (!Object.keys(edits).length) { toast('工作页没有修改，先改一个值再保存', 'err'); return; }
    var all = dsRead();
    var name = ($('dsName').value || '').trim() ||
      ('数据集 ' + (dsCurrent().length + 1) + ' · ' + new Date().toLocaleTimeString('zh-CN', { hour12: false }));
    all.push({ name: name, ts: Date.now(), a2l: state.currentA2l, edits: edits });
    if (!dsWrite(all)) { toast('浏览器拒绝存储（空间不足或隐私模式）', 'err'); return; }
    $('dsName').value = '';
    renderDatasets();
    toast('已保存数据集「' + name + '」（' + Object.keys(edits).length + ' 项修改）', 'ok');
  }
  function applyDataset(d) {
    state.edits = cloneEdits(d.edits);
    state.selectedChars.clear();
    Object.keys(state.edits).forEach(function (k) {
      var name = k.lastIndexOf('#') > 0 ? k.slice(0, k.lastIndexOf('#')) : k;
      if (state.chars.some(function (c) { return c.n === name; })) {
        state.selectedChars.add(name); state.openChars.add(name);
      }
    });
    markDirty();
    renderTree(); renderEditor();
    toast('已应用数据集「' + d.name + '」：' + Object.keys(state.edits).length + ' 项修改', 'ok');
  }
  function deleteDataset(d) {
    var all = dsRead();
    var i = all.findIndex(function (x) { return x.ts === d.ts && x.name === d.name; });
    if (i >= 0) all.splice(i, 1);
    dsWrite(all);
    state.dsA = null; state.dsB = null;
    renderDatasets();
    toast('已删除数据集「' + d.name + '」');
  }

  function exportDatasets() {
    var all = dsRead();
    if (!all.length) { toast('还没有任何数据集', 'err'); return; }
    var payload = { tool: 'INCA_Like', kind: 'datasets', version: 1, exportedAt: new Date().toISOString(), datasets: all };
    var text = JSON.stringify(payload, null, 1);
    state.lastDatasetsJson = text;   // kept for verification / re-use
    downloadFile('inca_datasets_' + new Date().toISOString().slice(0, 10) + '.json', text, 'application/json');
    toast('已导出 ' + all.length + ' 份数据集', 'ok');
  }
  function importDatasets(file) {
    var rd = new FileReader();
    rd.onload = function () {
      var data;
      try { data = JSON.parse(rd.result); }
      catch (e) { toast('不是有效的 JSON 文件', 'err'); return; }
      var incoming = Array.isArray(data) ? data : (data.datasets || []);
      if (!incoming.length) { toast('文件里没有数据集', 'err'); return; }
      var all = dsRead(), added = 0;
      incoming.forEach(function (d) {
        if (!d || !d.a2l || !d.edits) return;
        var dup = all.some(function (x) { return x.name === d.name && x.a2l === d.a2l && x.ts === d.ts; });
        if (dup) return;
        all.push({ name: d.name || '导入数据集', ts: d.ts || Date.now(), a2l: d.a2l, edits: d.edits });
        added++;
      });
      dsWrite(all);
      renderDatasets();
      toast('已导入 ' + added + ' 份数据集' + (added < incoming.length ? '（' + (incoming.length - added) + ' 份重复已跳过）' : ''), added ? 'ok' : '');
    };
    rd.readAsText(file);
  }

  function compareDatasets() {
    var mine = dsCurrent();
    if (state.dsA == null || state.dsB == null || state.dsA === state.dsB) {
      toast('请分别勾选 A 与 B 两份数据集', 'err'); return;
    }
    var A = mine[state.dsA], B = mine[state.dsB];
    if (!A || !B) { toast('数据集已变化，请重新选择', 'err'); return; }
    var keys = {};
    Object.keys(A.edits || {}).forEach(function (k) { keys[k] = 1; });
    Object.keys(B.edits || {}).forEach(function (k) { keys[k] = 1; });
    var rows = [];
    Object.keys(keys).sort().forEach(function (k) {
      var va = A.edits[k] ? A.edits[k].physical : null;
      var vb = B.edits[k] ? B.edits[k].physical : null;
      var kind = (va == null) ? 'onlyB' : (vb == null) ? 'onlyA'
        : (Math.abs(va - vb) > 1e-9 ? 'changed' : 'same');
      if (kind === 'same') return;
      rows.push({ key: k, name: k.lastIndexOf('#') > 0 ? k.slice(0, k.lastIndexOf('#')) : k,
        idx: k.lastIndexOf('#') > 0 ? k.slice(k.lastIndexOf('#') + 1) : '0', a: va, b: vb, kind: kind });
    });
    state.lastDiff = { a: A.name, b: B.name, rows: rows };
    if (!rows.length) {
      $('dsDiff').innerHTML = '<div class="ds-hint">两份数据集完全一致（各 ' +
        Object.keys(A.edits || {}).length + ' 项修改）。</div>';
      if ($('btnDsExport')) $('btnDsExport').disabled = true;
      return;
    }
    var html = '<table><thead><tr><th>参数</th><th>元素</th><th>A · ' + esc(A.name) + '</th><th>B · ' +
      esc(B.name) + '</th><th>Δ</th><th>状态</th></tr></thead><tbody>';
    var label = { changed: '不同', onlyA: '仅 A 有', onlyB: '仅 B 有' };
    rows.forEach(function (r) {
      var delta = (r.a != null && r.b != null) ? fmtNum(+(r.b - r.a).toFixed(4)) : '—';
      html += '<tr class="' + r.kind + '"><td>' + esc(r.name) + '</td><td class="mono">' + esc(r.idx) + '</td>' +
        '<td class="mono">' + (r.a == null ? '—' : esc(r.a)) + '</td>' +
        '<td class="mono">' + (r.b == null ? '—' : esc(r.b)) + '</td>' +
        '<td class="mono">' + esc(delta) + '</td><td>' + label[r.kind] + '</td></tr>';
    });
    html += '</tbody></table>';
    $('dsDiff').innerHTML = html;
    if ($('btnDsExport')) $('btnDsExport').disabled = false;
    toast('对比完成：' + rows.length + ' 处差异', 'ok');
  }

  function exportDiffCsv() {
    if (!state.lastDiff || !state.lastDiff.rows.length) { toast('请先做一次对比', 'err'); return; }
    var lines = ['Parameter,Index,DatasetA,' + 'ValueA,DatasetB,ValueB,Delta,Status'];
    lines[0] = 'Parameter,Index,DatasetA,ValueA,DatasetB,ValueB,Delta,Status';
    state.lastDiff.rows.forEach(function (r) {
      lines.push([r.name, r.idx, state.lastDiff.a, r.a == null ? '' : r.a,
        state.lastDiff.b, r.b == null ? '' : r.b,
        (r.a != null && r.b != null) ? (r.b - r.a) : '', r.kind].join(','));
    });
    downloadFile('dataset_diff.csv', lines.join('\n') + '\n', 'text/csv');
    toast('已导出差异 CSV（' + state.lastDiff.rows.length + ' 行）', 'ok');
  }

  /* ---------- calibration export ----------
     Edits → bytes → Intel HEX / S19 / BIN. This is the calibration path for an
     ECU that has no XCP: export the block, flash it with your own loader. */
  function isLittleEndian() {
    return !(state.model && state.model.meta && state.model.meta.byteOrder === 'MSB_FIRST');
  }
  function calSegment() {
    var segs = (state.model && state.model.memorySegments) || [];
    var cal = segs.filter(function (s) { return /CALROM|CALRAM/i.test(s.name) && s.length; })[0];
    if (cal) return cal;
    var lo = null, hi = null;
    state.chars.forEach(function (c) {
      if (c.a == null) return;
      var end = c.a + (c.s || 1);
      if (lo === null || c.a < lo) lo = c.a;
      if (hi === null || end > hi) hi = end;
    });
    return lo === null ? null : { name: '(地址跨度)', start: lo, length: hi - lo };
  }
  function hexA(v) { return '0x' + (v >>> 0).toString(16).toUpperCase(); }

  function openCalExport() {
    closePopovers();
    if (!state.chars.length) { toast('请先载入 A2L（或用示例数据）', 'err'); return; }
    var col = Exporters.collect(state.chars, state.edits, { littleEndian: isLittleEndian() });
    var seg = calSegment();
    var segTxt = seg ? hexA(seg.start) + ' ~ ' + hexA(seg.start + seg.length) + '（' + seg.name + '）' : '未知';
    var main = '<b>' + col.applied + '</b> 个改动值待导出' +
      (col.skipped.length ? '，<span class="warn">' + col.skipped.length + ' 项跳过</span>' : '');
    var opt = $('calScope').querySelector('option[value=segment]');
    opt.disabled = !state.image || !seg;
    var optW = $('calScope').querySelector('option[value=whole]');
    optW.disabled = !state.image;
    if (optW.disabled && $('calScope').value === 'whole') $('calScope').value = 'changes';
    if (opt.disabled && $('calScope').value === 'segment') $('calScope').value = 'changes';
    var cs = Exporters.checksum(col.chunks);
    var cov = '';
    if (state.image && seg) {
      var got = Exporters.coveredBytes(state.image, seg.start, seg.length);
      cov = '　·　文件覆盖 ' + got + '/' + seg.length + '（' + Math.round(got * 100 / seg.length) + '%）';
    } else if (!state.image) {
      cov = '　·　未载入数据文件';
    }
    var lines = ['标定段 ' + segTxt + cov];
    lines.push('改动校验和 0x' + ('0000000' + cs.toString(16).toUpperCase()).slice(-8) + '（32 位累加）');
    if (state.lastExport) {
      lines.push('上次：' + state.lastExport.name + '（' + state.lastExport.applied + ' 个值 / ' + state.lastExport.bytes + ' 字节）');
    }
    $('calSummary').innerHTML = '<div class="cal-sum">' + main +
      lines.map(function (l) { return '<br><span class="sub">' + esc(l) + '</span>'; }).join('') + '</div>';
    $('calNote').textContent = state.image
      ? '「整个标定段 / 整文件」会以已载入的数据文件为基线，把改动值覆盖上去。'
      : '未载入数据文件：导出文件只包含改动块本身的字节。';
    $('calNote').dataset.extra = col.skipped.length
      ? ' 跳过示例：' + col.skipped.slice(0, 2).map(function (x) { return x.name + '（' + x.reason + '）'; }).join('；')
      : '';
    syncCalFormats();
    $('calExportDialog').classList.remove('hidden');
    setTimeout(function () { $('calScope').focus(); }, 30);
  }
  /* BIN cannot express holes or multiple segments → forbid it for whole-file. */
  function syncCalFormats() {
    var whole = $('calScope').value === 'whole';
    var binOpt = $('calFormat').querySelector('option[value=bin]');
    binOpt.disabled = whole;
    if (whole && $('calFormat').value === 'bin') $('calFormat').value = 'hex';
    var base = whole
      ? '以已载入的生产 HEX/S19 为底，只替换标定段；代码段原样保留，可直接给刷写工具。'
      : (state.image
        ? '整段导出会以当前已载入的数据文件为基线，覆盖改动值。'
        : '当前未载入数据文件，只能导出改动块（不含未修改的基线数据）。');
    $('calNote').textContent = base + ($('calNote').dataset.extra || '');
  }

  function doCalExport() {
    var fmt = $('calFormat').value;
    var scope = $('calScope').value;
    var seg = calSegment();
    var chunks, applied = 0, skipped = [];
    var coverage = '';
    if (scope === 'whole') {
      if (!state.image) { toast('整文件导出需要先载入生产用的 HEX / S19', 'err'); return; }
      if (fmt === 'bin') { toast('整文件不支持 BIN（多段无法表达空洞），请选 HEX 或 S19', 'err'); return; }
      var w = Exporters.collectWhole(state.chars, state.edits, state.image, seg,
        { littleEndian: isLittleEndian() });
      chunks = w.chunks; applied = w.applied; skipped = w.skipped;
      coverage = '，基线 ' + w.baseBytes + ' 字节' + (w.outside ? '，' + w.outside + ' 项在标定段外被忽略' : '');
    } else if (scope === 'segment') {
      if (!state.image || !seg) { toast('整段导出需要先载入数据文件与 A2L', 'err'); return; }
      var r = Exporters.collectRange(state.chars, state.edits, state.image, seg.start, seg.length,
        { littleEndian: isLittleEndian() });
      chunks = r.chunks; applied = r.applied; skipped = r.skipped;
      // bytes absent from the base file are omitted, not filled with 0x00
      coverage = '，基线覆盖 ' + r.covered + '/' + seg.length + ' 字节';
    } else {
      var c = Exporters.collect(state.chars, state.edits, { littleEndian: isLittleEndian() });
      chunks = c.chunks; applied = c.applied; skipped = c.skipped;
    }
    if (!chunks.length) { toast(applied ? '没有可导出的数据' : '工作页没有修改，先改一个值再导出', 'err'); return; }

    var st = Exporters.stats(chunks);
    var base = (state.currentA2l || 'calibration').replace(/\.a2l$/i, '');
    var text = null, bytes = null, name = '', mime = 'text/plain';
    var suffix = scope === 'whole' ? '_full' : '_cal';
    if (fmt === 'hex') { text = Exporters.intelHex(chunks, {}); name = base + suffix + '.hex'; }
    else if (fmt === 's19') {
      var shortSum = ('0000000' + Exporters.checksum(chunks).toString(16).toUpperCase()).slice(-8);
      text = Exporters.srec(chunks, { name: (base.substr(0, 11) + ' ' + shortSum).substr(0, 20) });
      name = base + suffix + '.s19';
    }
    else { var b = Exporters.bin(chunks); bytes = b.bytes; name = base + suffix + '.bin'; mime = 'application/octet-stream'; }

    state.lastExport = { name: name, text: text, start: st.start, bytes: st.bytes, applied: applied, scope: scope };
    downloadFile(name, text != null ? text : bytes, mime);
    $('calExportDialog').classList.add('hidden');
    var csum = ('0000000' + Exporters.checksum(chunks).toString(16).toUpperCase()).slice(-8);
    toast('已导出 ' + name + '：' + applied + ' 个值，' + st.bytes + ' 字节，校验和 0x' + csum + coverage +
      (skipped.length ? '，' + skipped.length + ' 项跳过' : '') +
      (fmt === 'bin' ? '（基址 ' + hexA(st.start) + '）' : ''), 'ok');
  }

  function downloadFile(name, data, mime) {
    try {
      var blob = new Blob([data], { type: mime || 'text/plain' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
    } catch (e) { toast('浏览器拒绝下载：' + e.message, 'err'); }
  }

  /* ---------- A2L compatibility report ---------- */
  function closePopovers() {
    document.querySelectorAll('.dd-pop').forEach(function (p) { p.classList.add('hidden'); });
    document.querySelectorAll('.file-menu').forEach(function (m) { m.classList.add('hidden'); });
  }
  function openA2lReport() {
    closePopovers();
    if (!state.a2lReport) { toast('尚未导入 A2L', 'err'); return; }
    renderA2lReport();
    $('a2lReportDialog').classList.remove('hidden');
  }
  function renderA2lReport() {
    var r = state.a2lReport, cp = r.compat || {}, n = r.counts || {};
    var rows = [
      ['文件', r.file],
      ['字符量 (CHARACTERISTIC)', n.chars || 0],
      ['测量量 (MEASUREMENT)', n.meas || 0],
      ['轴点 (AXIS_PTS)', n.axes || 0],
      ['转换方法 (COMPU_METHOD)', n.compu || 0],
      ['记录布局 (RECORD_LAYOUT)', n.layouts || 0],
      ['内存段 (MEMORY_SEGMENT)', n.segments || 0]
    ];
    var segs = (state.model && state.model.memorySegments) || [];
    var outside = 0, readable = 0;
    state.chars.forEach(function (c) {
      if (c.a == null) return;
      var inSeg = !segs.length || segs.some(function (sg) { return c.a >= sg.start && c.a < sg.start + sg.length; });
      if (!inSeg) outside++;
      if (state.image && Exporters.coveredBytes(state.image, c.a, c.s || 1) === (c.s || 1)) readable++;
    });
    var warnRows = [
      ['未知参数类型', cp.unknownTypes || 0],
      ['未知数据类型', cp.unknownDataTypes || 0],
      ['未知 RECORD_LAYOUT', cp.missingLayouts || 0],
      ['未知 COMPU_METHOD', cp.missingCompu || 0],
      ['CURVE / MAP 参数', cp.curveMap || 0],
      ['轴描述 (AXIS_DESCR)', cp.axisCount || 0],
      ['地址占位符', n.placeholders || 0],
      ['地址不在任何内存段', outside],
      ['参考值可读（文件覆盖）', state.image ? readable + ' / ' + state.chars.length : '未载入数据']
    ];
    function cell(label, val, warn) {
      return '<div class="' + (warn ? 'warn' : '') + '"><span>' + esc(label) + '</span><b>' + esc(val) + '</b></div>';
    }
    var html = '<p class="report-sub">解析全程只做结构读取，遇到不认识的字段会如实报出，不会猜测或静默错位。</p>' +
      '<div class="report-grid">' + rows.map(function (x) { return cell(x[0], x[1]); }).join('') + '</div>' +
      '<div class="report-grid">' + warnRows.map(function (x) { return cell(x[0], x[1], x[1] > 0); }).join('') + '</div>';
    var notes = (cp.notes || []).slice();
    if (!notes.length && !(n.placeholders > 0)) {
      html += '<div class="report-ok">未发现兼容性问题：字段全部按 ASAP2 语义解析成功。</div>';
    }
    if (notes.length) {
      html += '<p class="report-sub" style="margin-top:10px">未能识别的条目（前 60 条）：</p><ul class="report-notes">' +
        notes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('') + '</ul>';
    }
    $('reportBody').innerHTML = html;
  }
  function reportIssueCount(m) {
    var cp = m.compat || {};
    return (cp.unknownTypes || 0) + (cp.unknownDataTypes || 0) + (cp.missingLayouts || 0) +
      (cp.missingCompu || 0) + (cp.notes ? cp.notes.length : 0);
  }

  /* ---------- multiple A2L sessions ----------
     Each imported A2L keeps its own parameter set and working page, so you can
     compare two databases (e.g. old/new build) without re-importing. */
  function stashA2l() {
    if (!state.currentA2l || !state.chars.length) return;
    if (state.dirty) saveSession(true);
    state.models[state.model.menuName || state.currentA2l] = {
      filename: state.currentA2l,
      chars: state.chars, meas: state.meas, totalMeas: state.totalMeas,
      model: state.model, report: state.a2lReport, image: state.image, blankBase: state.blankBase,
      hexName: $('chipHex').querySelector('.fc-name').textContent, warningCount: state.warningCount,
      edits: state.edits,
      selected: Array.from(state.selectedChars),
      open: Array.from(state.openChars)
    };
  }
  function projectImage(image, name) {
    state.image = image;
    var chip = $('chipHex');
    chip.classList.toggle('empty', !name);
    chip.querySelector('.fc-name').textContent = name || '未导入';
    chip.title = '当前数据：' + (name || '未导入');
  }
  function switchA2l(name) {
    var m = state.models[name];
    if (!m) { toast('这份 A2L 需要重新导入（会话里没有缓存）', 'err'); return; }
    if (state.model === m.model) return;
    stashA2l();
    if (state.connected) disconnectDemo();
    projectImage(m.image, m.hexName === '未导入' ? null : m.hexName);
    state.blankBase = m.blankBase;
    state.warningCount = m.warningCount;
    state.currentA2l = m.filename;
    state.chars = m.chars; state.meas = m.meas; state.totalMeas = m.totalMeas;
    state.model = m.model; state.a2lReport = m.report;
    state.edits = m.edits || {};
    state.selectedChars.clear(); (m.selected || []).forEach(function (n) { state.selectedChars.add(n); });
    state.openChars.clear(); (m.open || []).forEach(function (n) { state.openChars.add(n); });
    state.selectedMeas.clear(); state.signalPoints = {}; state.livePoints = {};
    state.focusSignal = null;
    histReset();
    $('chipA2l').querySelector('.fc-name').textContent = name;
    $('chipA2l').classList.remove('empty');
    renderTree(); renderEditor(); renderMeas(); refreshGraph();
    $('playInfo').textContent = '已切换到 ' + name + ' · ' + state.chars.length + ' 标定量 / ' +
      state.totalMeas + ' 测量量';
    toast('已切换 A2L：' + name + '（工作页与选中状态各自独立）', 'ok');
  }

  /* ---------- file loading ---------- */
  function loadDemo() {
    var d = window.DEMO_DATA;
    if (!d) { toast('示例数据未找到（demo-data.js 缺失）', 'err'); return; }
    stashA2l();
    if (state.connected) disconnectDemo();
    state.image = P.parseHex(d.referenceHex, 'intel'); state.blankBase = false;
    state.chars = d.characteristics.map(function (c) { return Object.assign({}, c); });
    state.meas = d.measurements.slice();
    state.totalMeas = d.totalMeasurements;
    state.model = { syntheticDemo: true, axisPts: d.axisPts, meta: d.meta, compuMethods: d.compuMethods, recordLayouts: d.recordLayouts, memorySegments: d.meta.memorySegments };
    state.edits = {};
    state.livePoints = {};
    state.selectedChars.clear(); state.openChars.clear(); state.collapsedGroups.clear();
    state.selectedMeas.clear(); state.fileSeries = {};
    state.signalPoints = {};
    state.warningCount = d.issues.length;
    state.currentA2l = d.meta.a2lName || 'demo';
    state.a2lReport = {
      file: d.meta.a2lName,
      compat: { notes: [] },
      counts: {
        chars: d.characteristics.length, meas: d.totalMeasurements,
        axes: Object.keys(d.axisPts).length, compu: Object.keys(d.compuMethods || {}).length,
        layouts: Object.keys(d.recordLayouts || {}).length,
        segments: (d.meta.memorySegments || []).length, placeholders: 0
      }
    };
    $('chipA2l').classList.remove('empty');
    $('chipA2l').querySelector('.fc-name').textContent = d.meta.a2lName;
    $('chipA2l').title = '当前 A2L：' + d.meta.a2lName + ' · ' + state.chars.length + ' 标定量 / ' + state.totalMeas + ' 测量量';
    $('chipHex').classList.remove('empty');
    $('chipHex').querySelector('.fc-name').textContent = d.meta.hexName;
    $('chipHex').title = '当前数据：' + d.meta.hexName + ' · 参考页取自该文件的实际字节';
    trackFile('a2l', d.meta.a2lName); trackFile('hex', d.meta.hexName);
    var restoredDemo = restoreSession();
    histReset();
    renderTree();
    renderEditor();
    generateDemoSignals();
    stashA2l();
    $('playInfo').textContent = '示例：' + state.chars.length + ' 标定量 / ' + state.totalMeas + ' 测量量 · 参考页 N/A ' + state.warningCount + ' 项';
    toast('已加载示例数据（合成灯光台）' +
      (restoredDemo ? ' · 已恢复上次会话 ' + restoredDemo + ' 项' : ''), 'ok');
  }

  // Content identity for automatic session restore, including pages served over plain HTTP.
  // Calculate once per import; filenames and object counts alone can match across builds.
  function fileFingerprint(buffer) {
    var bytes = new Uint8Array(buffer), a = 0x811c9dc5, b = 5381;
    for (var i = 0; i < bytes.length; i++) {
      a = Math.imul(a ^ bytes[i], 16777619);
      b = Math.imul(b, 33) ^ bytes[i];
    }
    return [bytes.length, a >>> 0, b >>> 0].join('-');
  }

  function importA2l(file) {
    var rd = new FileReader();
    rd.onload = function () {
      var buf = rd.result;
      var text;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
      catch (e) { text = new TextDecoder('gbk').decode(buf); }
      var m = P.parseA2l(text);
      m.sessionFingerprint = fileFingerprint(buf);
      var menuName = file.name, version = 1;
      while (state.models[menuName] && (state.models[menuName].filename !== file.name ||
             state.models[menuName].model.sessionFingerprint !== m.sessionFingerprint)) {
        menuName = file.name + ' (' + (++version) + ')';
      }
      m.menuName = menuName;
      // Use the CHARACTERISTIC-specific counter: placeholderCount also includes
      // MEASUREMENT placeholders, so comparing it to characteristics.length fails.
      var placeholderChars = m.placeholderChars || m.characteristics.filter(function (c) { return c.placeholder; }).length;
      if (m.characteristics.length && placeholderChars === m.characteristics.length) {
        toast('此 A2L 地址全是 0x0000 占位符，请用 a2ltool 从 ELF 更新地址后再导入', 'err');
        return;
      }
      stashA2l();
      if (state.connected) disconnectDemo();
      projectImage(null, null);
      state.blankBase = false; state.warningCount = 0;
      state.model = m;
      state.currentA2l = file.name;
      state.a2lReport = {
        file: file.name,
        compat: m.compat || {},
        counts: {
          chars: m.characteristics.length, meas: m.measurements.length,
          axes: Object.keys(m.axisPts || {}).length,
          compu: Object.keys(m.compuMethods).length,
          layouts: Object.keys(m.recordLayouts).length,
          segments: m.memorySegments.length,
          placeholders: m.placeholderChars || 0
        }
      };
      state.chars = m.characteristics.map(function (c) {
        return { n: c.name, t: c.type, a: c.address, s: c.size, dt: c.dataType, readOnly: c.readOnly, byteOrder: c.byteOrder, unsupportedAccess: c.unsupportedAccess, cm: c.compuMethod,
          u: c.unit, lo: c.lower, hi: c.upper, sy: c.symbol, r: null, p: null, st: 'N/A', demo: false,
          cnt: c.count || 0, ax: c.axes || [] };
      });
      state.meas = m.measurements.slice(0, 400).map(function (c) {
        return { n: c.name, a: c.address, dt: c.dataType, readOnly: c.readOnly, byteOrder: c.byteOrder, unsupportedAccess: c.unsupportedAccess, cm: c.compuMethod, u: c.unit, lo: c.lower, hi: c.upper, sy: c.symbol };
      });
      state.totalMeas = m.measurements.length;
      state.edits = {};
      state.selectedChars.clear(); state.openChars.clear();
      // a new A2L invalidates every previously selected signal and its waveform
      state.selectedMeas.clear(); state.signalPoints = {}; state.livePoints = {}; state.fileSeries = {};
      state.focusSignal = null;
      if (state.graph) state.graph.highlightName = null;
      $('chipA2l').classList.remove('empty');
      $('chipA2l').querySelector('.fc-name').textContent = menuName;
      trackFile('a2l', menuName);
      var restoredImport = restoreSession();
      histReset();
      renderTree(); renderEditor(); renderMeas();
      var issues = reportIssueCount(m);
      toast('A2L 已导入：' + state.chars.length + ' 标定量 / ' + state.totalMeas + ' 测量量' +
        (restoredImport ? ' · 恢复 ' + restoredImport + ' 项上次修改' : '') +
        (issues ? ' · ' + issues + ' 项兼容性提示' : ' · 兼容性无异常'), issues ? '' : 'ok');
      stashA2l();
      if (issues) renderA2lReport(), $('a2lReportDialog').classList.remove('hidden');
    };
    rd.readAsArrayBuffer(file);
  }

  /* HEX files are many small records; a single-segment read returns null for
     anything spanning records, so assemble from every overlapping segment. */
  function readBytesMerged(img, addr, len) {
    var parts = Exporters.rangeChunks(img, addr, len), covered = 0, i;
    for (i = 0; i < parts.length; i++) covered += parts[i].bytes.length;
    if (covered !== len) return null;              // incomplete → N/A, never padded
    var out = new Uint8Array(len);
    for (i = 0; i < parts.length; i++) out.set(parts[i].bytes, parts[i].addr - addr);
    return out;
  }

  /* A calibration segment that is entirely 0x00 is an un-programmed placeholder
     (e.g. srec_cat -fill 0x00). Reading those bytes as "value = 0" would be
     misleading, so the whole segment is reported as blank instead. */
  function detectBlankBase(img) {
    if (!img) return null;
    var segs = (state.model && state.model.memorySegments) || [];
    var seg = segs.filter(function (x) { return /CALROM|CALRAM/i.test(x.name) && x.length; })[0];
    if (!seg) return null;
    var chunks = Exporters.rangeChunks(img, seg.start, seg.length);
    var covered = 0;
    for (var i = 0; i < chunks.length; i++) covered += chunks[i].bytes.length;
    if (covered < seg.length * 0.9) return { blank: false, seg: seg, covered: covered };
    var zeros = 0;
    for (var k = 0; k < chunks.length; k++) {
      var b = chunks[k].bytes;
      for (var j = 0; j < b.length; j++) if (b[j] === 0) zeros++;
    }
    // A few non-zero bytes do not make it real calibration data: treat a
    // segment that is >95% zero as an un-programmed placeholder.
    var ratio = covered ? zeros / covered : 0;
    return { blank: ratio >= 0.95, seg: seg, covered: covered, zeros: zeros, ratio: ratio };
  }

  function importHex(file) {
    var rd = new FileReader();
    rd.onload = function () {
      var buf = rd.result;
      var text;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
      catch (e) { text = new TextDecoder('gbk').decode(buf); }
      if (/\.csv$/i.test(file.name)) {
        var csv = P.parseCsv(text);
        toast('CSV 已读入（' + csv.rows.length + ' 行）；后续用于数据集对比', 'ok');
        return;
      }
      var img = P.parseHex(text, /\.s19$/i.test(file.name) ? 's19' : 'intel');
      state.image = img;
      var blank = detectBlankBase(img);
      state.blankBase = !!(blank && blank.blank);
      var na = 0, filled = 0;
      state.chars.forEach(function (c) {
        var bytes = readBytesMerged(img, c.a, c.s || 1);
        var allFF = bytes && bytes.every(function (b) { return b === 0xFF; });
        if (bytes && !state.blankBase && !allFF) {
          c.r = P.decodeValue(bytes, c.dt, littleEndian(c));
          c.p = P.physical(c.r, state.model && state.model.compuMethods[c.cm]);
          c.st = 'OK'; c.demo = false; filled++;
        } else { c.r = null; c.p = null; c.st = 'N/A'; c.demo = false; na++; }
      });
      state.warningCount = na;
      $('chipHex').classList.remove('empty');
      $('chipHex').querySelector('.fc-name').textContent = file.name;
      trackFile('hex', file.name);
      renderTree(); renderEditor();
      if (state.blankBase) {
        $('chipHex').title = '当前数据：' + file.name + ' · 标定段全为 0x00，判定为空白标定区';
        toast('HEX 已导入：' + img.count + ' 字节。标定段 ' + blank.seg.name + ' 有 ' +
          (blank.ratio * 100).toFixed(1) + '% 为 0x00（疑为空白填充），参考页按 N/A 处理，不做回填。', 'err');
      } else {
        toast('HEX 已导入：' + img.count + ' 字节，' + filled + ' 个参数有值，' + na + ' 个无有效值（N/A）',
          na && !filled ? '' : 'ok');
      }
    };
    rd.readAsArrayBuffer(file);
  }

  /* ---------- tree ---------- */
  function renderTree() {
    var q = state.search.toLowerCase();
    var list = state.chars.map(function (c, i) { return { o: c, i: i, kind: 'CHARACTERISTIC' }; })
      .concat(state.meas.map(function (m, i) { return { o: m, i: i, kind: 'MEASUREMENT' }; }));
    list = list.filter(function (e) {
      // Filter chips are VALUE / VAL_BLK / MEASUREMENT; tree rows are typed CHARACTERISTIC
      // with an `o.t` subtype. Match on the displayed subtype, not the row container kind.
      var subtype = e.kind === 'MEASUREMENT' ? 'MEASUREMENT' : e.o.t;
      if (state.filter !== 'all' && subtype !== state.filter) return false;
      if (q && !fuzzy(e.o.n, q) && !fuzzy(hex(e.o.a), q) && !fuzzy(e.o.sy || '', q)) return false;
      return true;
    });
    $('treeCount').textContent = list.length + ' / ' + (state.chars.length + state.meas.length);
    $('treeFoot').textContent = state.warningCount
      ? '⚠ ' + state.warningCount + ' 个标定量在 HEX 中无有效值（N/A，不回填）'
      : (state.chars.length ? '全部标定量均有有效参考值' : '');
    if (!list.length) {
      $('treeBody').innerHTML = '<div class="empty-hint">' + (state.chars.length
        ? '没有匹配的参数。'
        : '尚未导入数据<br><span class="sub">点右上角 <b>About ▾ → 示例数据</b><br>或导入 A2L + 数据文件</span>') + '</div>';
      return;
    }
    var groups = {};
    list.forEach(function (e) {
      var g = e.kind === 'MEASUREMENT' ? 'MEASUREMENT' : e.o.t;
      (groups[g] = groups[g] || []).push(e);
    });
    function hl(text) {
      // highlight the matched subsequence in pale yellow
      var s = String(text), ql = state.search.toLowerCase();
      if (!ql) return esc(s);
      var si = s.toLowerCase().indexOf(ql);
      if (si >= 0) return esc(s.slice(0, si)) + '<mark class="hit">' + esc(s.slice(si, si + ql.length)) + '</mark>' + esc(s.slice(si + ql.length));
      // subsequence match: mark each matched character run
      var out = '', k = 0;
      for (var i = 0; i < s.length; i++) {
        if (k < ql.length && s[i].toLowerCase() === ql[k]) { out += '<mark class="hit">' + esc(s[i]) + '</mark>'; k++; }
        else out += esc(s[i]);
      }
      return out;
    }
    var html = '';
    Object.keys(groups).forEach(function (g) {
      var folded = state.collapsedGroups.has(g);
      html += '<div class="tree-group clickable' + (folded ? ' collapsed' : '') + '" data-group="' + esc(g) + '" title="点击折叠 / 展开该分组"><span class="caret">▾</span>' + esc(g) +
        '<span class="grp-count">' + groups[g].length + '</span></div>';
      if (folded) return;
      groups[g].forEach(function (e) {
        var picked = e.kind === 'MEASUREMENT' ? state.selectedMeas.has(e.o.n) : state.selectedChars.has(e.o.n);
        html += '<div class="tree-row' + (picked ? ' selected' : '') + '" data-kind="' + e.kind + '" data-i="' + e.i + '" title="' +
          esc(e.o.n) + ' · ' + hex(e.o.a) + ' · ' + esc(e.o.dt || '') + ' · ' + esc(e.o.sy || '') + '">' +
          '<span class="pick' + (picked ? ' on' : '') + '"></span>' +
          '<span class="kind ' + (e.kind === 'MEASUREMENT' ? 'MEASUREMENT' : e.o.t) + '">' +
            (e.kind === 'MEASUREMENT' ? 'M' : e.o.t === 'VAL_BLK' ? 'B' : 'V') + '</span>' +
          '<span class="nm">' + hl(e.o.n) + '</span>' +
          '<span class="addr">' + hex(e.o.a) + '</span></div>';
      });
    });
    $('treeBody').innerHTML = html;
    $('treeBody').querySelectorAll('.tree-group').forEach(function (g) {
      g.addEventListener('click', function () {
        var name = g.dataset.group;
        if (state.collapsedGroups.has(name)) state.collapsedGroups.delete(name);
        else state.collapsedGroups.add(name);
        renderTree();
      });
    });
    $('treeBody').querySelectorAll('.tree-row').forEach(function (row) {
      row.addEventListener('click', function () {
        if (row.dataset.kind === 'MEASUREMENT') toggleSignal(+row.dataset.i);
        else toggleChar(state.chars[+row.dataset.i].n);
      });
    });
  }
  function toggleChar(name) {
    if (state.selectedChars.has(name)) {
      state.selectedChars.delete(name); state.openChars.delete(name);
    } else {
      state.selectedChars.add(name); state.openChars.add(name);
    }
    renderTree(); renderEditor();
  }

  /* ---------- resizable table columns ----------
     table-layout:fixed + complementary resizing: dragging a divider grows the left
     column by exactly the amount it shrinks the right neighbour, so total width
     never changes and other columns stay put. (feedback #2) */
  var colW = { param: {}, meas: {} };
  function colCells(table, idx) {
    return table.querySelectorAll('tr > *:nth-child(' + (idx + 1) + ')');
  }
  function setColW(table, idx, w) {
    var cells = colCells(table, idx);
    cells.forEach(function (c) { c.style.width = w + 'px'; c.style.minWidth = w + 'px'; c.style.maxWidth = w + 'px'; });
  }
  /* Light-weight decoration: only append the grip spans. All measuring happens on
     mousedown, because calling getBoundingClientRect per column during every render
     caused layout thrashing (140 cards × 7 columns ≈ seconds of forced reflow). */
  function bindColResizers(scope, table, key) {
    var ths = table.querySelectorAll('thead th');
    if (!ths.length) return;
    for (var idx = 0; idx < ths.length - 1; idx++) {
      var th = ths[idx];
      if (th.querySelector('.col-resizer')) continue;
      th.style.position = 'relative';
      var h = document.createElement('span');
      h.className = 'col-resizer';
      h.title = '拖动调整列宽（双击复位）';
      h.dataset.col = idx;
      th.appendChild(h);
    }
    // re-apply widths the user already chose (style-only, no layout reads)
    var saved = colW[key];
    Object.keys(saved).forEach(function (i) {
      if (i === '_tableW') return;
      if (saved[i] != null && +i < ths.length) setColW(table, +i, saved[i]);
    });
    if (saved._tableW) { table.style.width = saved._tableW + 'px'; table.style.minWidth = '100%'; }
  }
  function installColResizeDelegation() {
    function handler(e) {
      var grip = e.target.closest && e.target.closest('.col-resizer');
      if (!grip) return;
      var table = grip.closest('table');
      if (!table) return;
      var key = table.id === 'measDataTable' ? 'meas' : 'param';
      var idx = +grip.dataset.col;
      e.preventDefault(); e.stopPropagation();
      grip.classList.add('dragging');
      var x0 = e.clientX;
      // measure once, at drag start
      var w0 = colCells(table, idx)[0].getBoundingClientRect().width;
      var tableW0 = table.getBoundingClientRect().width;
      var lastW = w0, lastTableW = tableW0;
      function mv(ev) {
        var d = ev.clientX - x0;
        var nl = Math.max(30, w0 + d);
        // Excel-style: only the dragged column changes width; everything to its
        // right shifts along, keeping its own width. (feedback #7)
        lastW = nl;
        lastTableW = tableW0 + (nl - w0);
        setColW(table, idx, nl);
        table.style.width = lastTableW + 'px';
        table.style.minWidth = '100%';
      }
      function up() {
        grip.classList.remove('dragging');
        colW[key][idx] = lastW;
        colW[key]._tableW = lastTableW;
        window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', up);
      }
      window.addEventListener('mousemove', mv); window.addEventListener('mouseup', up);
    }
    // NOTE: grips live in <thead>; binding to <tbody> would never see them.
    $('editorBody').addEventListener('mousedown', handler);
    $('measDataView').addEventListener('mousedown', handler);
    function resetHandler(e) {
      var grip = e.target.closest && e.target.closest('.col-resizer');
      if (!grip) return;
      var table = grip.closest('table'); if (!table) return;
      var key = table.id === 'measDataTable' ? 'meas' : 'param';
      var idx = +grip.dataset.col;
      delete colW[key][idx]; delete colW[key]._tableW;
      var ths = table.querySelectorAll('thead th');
      for (var i = 0; i < ths.length; i++) setColW(table, i, '');
      table.style.width = ''; table.style.minWidth = '';
    }
    $('editorBody').addEventListener('dblclick', resetHandler);
    $('measDataView').addEventListener('dblclick', resetHandler);
  }

  /* ---------- editor ---------- */
  var ecuValues = new WeakMap();
  function conversion(c) { return state.model && state.model.compuMethods[c.cm]; }
  function littleEndian(c) { return c.byteOrder ? c.byteOrder === 'MSB_LAST' : isLittleEndian(); }
  function editorValue(c) {
    // All working values are keyed by "name#index", including element 0.
    if (state.edits[c.n + '#0']) return state.edits[c.n + '#0'];
    if (state.edits[c.n]) return state.edits[c.n];   // legacy key from early demo
    return { raw: c.r, physical: c.p, source: c.demo ? 'demo' : (c.st === 'OK' ? 'hex' : 'na') };
  }
  /* ---------- CURVE / MAP block reading & editing ----------
     Axis values come from an AXIS_PTS object when the A2L references one;
     otherwise a linear axis is synthesised from the declared limits and the
     element count is reported as "推算" so it is never mistaken for real data. */
  function axisInfo(c, which) {
    var ax = (c.ax || [])[which];
    if (!ax) return null;
    var count = ax.max || 0;
    if (!count) return null;
    var vals = null, synth = false;
    var ap = state.model && state.model.axisPts && state.model.axisPts[ax.ref];
    if (ap && ap.count) {
      count = ap.count;
      vals = readBlockValues(ap.address, count, c.dt).values;
    }
    if (!vals) {
      synth = true;
      var lo = isFinite(ax.lower) ? ax.lower : 0;
      var hi = isFinite(ax.upper) ? ax.upper : (count - 1);
      vals = [];
      for (var i = 0; i < count; i++) vals.push(count > 1 ? lo + (hi - lo) * i / (count - 1) : lo);
    }
    return { values: vals, count: count, ref: ax.ref || '', synth: synth };
  }
  function blockCount(c) {
    if (c.t === 'CURVE') { var a = axisInfo(c, 0); return a ? a.count : 0; }
    if (c.t === 'MAP') {
      var x = axisInfo(c, 0), y = axisInfo(c, 1);
      return x && y ? x.count * y.count : 0;
    }
    return 0;
  }
  function readBlockValues(addr, count, dt, le) {
    var size = DATA_TYPE_SIZE(dt), out = new Array(count), missing = 0;
    var bytes = addr != null && state.image ? readBytesMerged(state.image, addr, size * count) : null;
    for (var i = 0; i < count; i++) {
      if (!bytes) { out[i] = null; missing++; continue; }
      var chunk = bytes.subarray(i * size, (i + 1) * size);
      out[i] = P.decodeValue(chunk, dt, le == null ? isLittleEndian() : le);
    }
    return { values: out, missing: missing };
  }
  function DATA_TYPE_SIZE(dt) {
    var map = { UBYTE: 1, SBYTE: 1, UWORD: 2, SWORD: 2, ULONG: 4, SLONG: 4,
      FLOAT32_IEEE: 4, FLOAT32_TASKING: 4, FLOAT64_IEEE: 8, BOOLEAN: 1, A_UINT64: 8, A_INT64: 8 };
    return map[dt] || 1;
  }
  /* Values currently shown for element i: user edit → HEX block → demo value. */
  function blockValue(c, i, blk) {
    var e = state.edits[c.n + '#' + i];
    if (e) return e.physical;
    if (blk && blk[i] != null) return P.physical(blk[i], conversion(c));
    if (i === 0 && c.p != null) return c.p;
    return null;
  }
  function srcChip(src) {
    if (src === 'demo') return '<span class="src-chip demo">demo</span>';
    if (src === 'hex') return '<span class="src-chip">hex</span>';
    if (src === 'user') return '<span class="src-chip user">user</span>';
    return '—';
  }
  function cardBody(c, rows) {
    if (c.t === 'MAP') return renderMapGrid(c);
    if (c.t === 'CURVE') return renderCurveGrid(c);
    return axisNote(c) +
      '<table class="val-table"><thead><tr><th>#</th><th>Lower</th><th>Upper</th><th>单位</th>' +
      '<th>工作页 (可编辑)</th><th>转换</th><th>来源</th></tr></thead><tbody>' + rows + '</tbody></table>';
  }
  function renderCurveGrid(c) {
    var ax = axisInfo(c, 0);
    if (!ax) return '<div class="card-note">A2L 未给出曲线轴描述，无法画出一维表。</div>';
    var blk = readBlockValues(c.a, ax.count, c.dt, littleEndian(c)).values;
    var rows = '';
    for (var i = 0; i < ax.count; i++) {
      rows += '<tr><td class="mono">' + esc(fmtNum(ax.values[i])) + '</td>' +
        '<td><input class="val-input' + (state.edits[c.n + '#' + i] ? ' changed' : '') + '" data-name="' + esc(c.n) +
        '" data-idx="' + i + '" value="' +
        esc(blockValue(c, i, blk) == null ? '' : blockValue(c, i, blk)) + '"></td></tr>';
    }
    return '<div class="map-wrap"><table class="val-table map-table"><thead><tr><th>轴 ' +
      esc(ax.ref || '（推算）') + '</th><th>值</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<div class="card-note">' + (ax.synth ? '轴值为按上下限线性推算' : '轴值从 AXIS_PTS 读取') +
      '（' + ax.count + ' 点）。</div>';
  }
  function renderMapGrid(c) {
    var x = axisInfo(c, 0), y = axisInfo(c, 1);
    if (!x || !y) return '<div class="card-note">A2L 未给出完整的两轴描述，无法画出二维表。</div>';
    var blk = readBlockValues(c.a, x.count * y.count, c.dt, littleEndian(c)).values;
    var html = '<div class="map-wrap"><table class="val-table map-table"><thead><tr><th class="yaxis"></th>';
    for (var cx = 0; cx < x.count; cx++) html += '<th class="mono">' + esc(fmtNum(x.values[cx])) + '</th>';
    html += '</tr></thead><tbody>';
    for (var ry = 0; ry < y.count; ry++) {
      // a plain cell + inline-block label: a sticky <th> refused to honour any width
      html += '<tr><td class="yaxis mono"><span class="ylab">' + esc(fmtNum(y.values[ry])) + '</span></td>';
      for (var cc = 0; cc < x.count; cc++) {
        var idx = ry * x.count + cc, v = blockValue(c, idx, blk);
        var edited = !!state.edits[c.n + '#' + idx];
        html += '<td><input class="val-input map-cell' + (edited ? ' changed' : '') + '" data-name="' + esc(c.n) +
          '" data-idx="' + idx + '" value="' + esc(v == null ? '' : v) + '"></td>';
      }
      html += '</tr>';
    }
    html += '</tbody></table></div><div class="card-note">行 = Y 轴 ' +
      esc((c.ax[1] || {}).ref || '（推算）') + '，列 = X 轴 ' + esc((c.ax[0] || {}).ref || '（推算）') +
      '；' + (x.synth || y.synth ? '部分轴值为线性推算，' : '') + '按行优先写入地址 0x' + c.a.toString(16).toUpperCase() + '。</div>';
    return html;
  }

  function axisNote(c) {
    if (c.t !== 'CURVE' && c.t !== 'MAP') return '';
    var ax = c.ax || [];
    var detail = ax.map(function (a) {
      return a.ref + '（' + (a.max || 0) + ' 点，' + a.lower + '~' + a.upper + '）';
    }).join('；');
    return '<div class="card-note">' + esc(c.t) + ' 参数：本版只显示第 1 个值' +
      (ax.length ? '，轴为 ' + esc(detail) : '，A2L 未提供轴描述') +
      '。二维表格 / 热力图编辑排在 P3。</div>';
  }
  function renderEditor() {
    var n = state.selectedChars.size;
    $('editorCount').textContent = '已选 ' + n;
    // Buttons live in the panel head; only their enabled state changes here.
    var hasData = state.chars.length > 0;
    $('btnWriteAll').disabled = !(state.mode === 'online' && state.connected) || !n;
    // grey out when there is nothing to export (no A2L, or nothing selected)
    $('btnExport').disabled = !hasData || !n;
    $('btnImportCfg').disabled = !hasData;

    if (!n) {
      $('editorBody').innerHTML = '<div class="empty-hint">在左侧勾选参数（VALUE / VAL_BLK）<br>' +
        '<span class="sub">勾选后，这里按参数列出可展开的工作页编辑区</span></div>';
      $('editorFoot').textContent = state.chars.length ? '已导入 ' + state.chars.length + ' 个标定量' : '';
      return;
    }
    var writable = state.mode === 'online' && state.connected;
    var html = '';
    state.chars.forEach(function (c) {
      if (!state.selectedChars.has(c.n)) return;
      var open = state.openChars.has(c.n);
      var isBlk = c.t === 'VAL_BLK';
      var count = isBlk ? (c.cnt || 8) : 1;
      var rows = '';
      for (var i = 0; i < count; i++) {
        var suffix = isBlk ? '[' + i + ']' : '—';
        var demoP = isBlk ? (c.b && c.b[i] != null ? c.b[i] : null) : c.p;
        var refP = isBlk ? (c.st === 'OK' ? demoP : null) : c.p;
        var work = state.edits[c.n + '#' + i] || state.edits[c.n] ||
          // source reflects where the reference value came from: HEX byte, demo value, or nothing
          { raw: null, physical: demoP, source: c.demo ? 'demo' : (c.st === 'OK' ? 'hex' : 'na') };
        var diff = c.st !== 'OK' || (refP != null && work.physical != null && Math.abs(refP - work.physical) > 1e-9);
        rows += '<tr class="' + (diff && state.opts.diff ? 'diff' : '') + '">' +
          '<td class="mono">' + esc(suffix) + '</td>' +
          '<td class="mono">' + esc(c.lo) + '</td><td class="mono">' + esc(c.hi) + '</td>' +
          '<td>' + esc(c.u || '—') + '</td>' +
          '<td><input class="val-input' + (work.source === 'demo' ? ' changed' : '') + '" type="text" data-name="' + esc(c.n) + '" data-idx="' + i + '" value="' + esc(work.physical == null ? '' : work.physical) + '"></td>' +
          '<td class="mono" title="' + esc(c.cm || '') + '">' + esc(c.cm || '—') + '</td>' +
          '<td>' + srcChip(work.source) + '</td>' +
          '</tr>';
      }
      var workNow = state.edits[c.n + '#0'] || { physical: c.p };
      var ecu = ecuValues.get(c);
      var ecuDiff = ecu && workNow.physical != null &&
        Math.abs(workNow.physical - ecu.physical) > 1e-9;
      html += '<div class="param-card' + (open ? ' open' : '') + '" data-name="' + esc(c.n) + '">' +
        '<div class="param-card-head"><span class="pc-caret">▸</span><span class="pc-name">' + esc(c.n) + '</span>' +
        '<span class="pc-meta">' + esc(c.t) + ' · ' + hex(c.a) + ' · ' + esc(displayType(c.dt)) + '</span>' +
        '<span class="pc-ecu' + (ecuDiff ? ' diff' : '') + '" title="ECU 当前值（读取 ECU 得到）；与工作页不同时标橙">' +
          'ECU ' + (ecu ? esc(P.fmtValue(ecu.physical, '')) : 'N/A') + '</span>' +
        '<button class="pc-del" title="从编辑区移除">×</button></div>' +
        (open ? '<div class="param-card-body"><div class="btn-row">' +
          '<button class="action-btn primary btn-write" ' + (writable ? '' : 'disabled') + ' title="写入 ECU RAM（XCP DOWNLOAD），断电丢失">写入 ECU</button>' +
          '<button class="action-btn btn-read" ' + (writable ? '' : 'disabled') + ' title="从 ECU 重新读取（SHORT_UPLOAD）">读取 ECU</button>' +
          '<button class="action-btn btn-revert" title="放弃本参数的所有修改">还原</button></div>' +
          cardBody(c, rows) + '</div>' : '') +
        '</div>';
    });
    $('editorBody').innerHTML = html;
    $('editorBody').querySelectorAll('.val-table').forEach(function (t) { bindColResizers($('editorBody'), t, 'param'); });
    $('editorFoot').textContent = writable
      ? '写入 ECU 只改 RAM，断电丢失；固化需 UDS 刷写（当前未实现）'
      : '工作页修改仅保存在本工具内；写入 ECU 需先连接';

    $('editorBody').querySelectorAll('.param-card-head').forEach(function (h) {
      h.addEventListener('click', function (e) {
        var name = h.parentElement.dataset.name;
        if (e.target.classList.contains('pc-del')) {
          state.selectedChars.delete(name); state.openChars.delete(name);
          markDirty(); renderTree(); renderEditor(); return;
        }
        if (state.openChars.has(name)) state.openChars.delete(name); else state.openChars.add(name);
        markDirty(); renderEditor();
      });
    });
    $('editorBody').querySelectorAll('.val-input').forEach(function (inp) {
      function commitValue() {
        var name = inp.dataset.name, idx = +inp.dataset.idx, v = inp.value.trim() ? Number(inp.value) : NaN;
        if (!isFinite(v)) { toast('请输入有效数字', 'err'); renderEditor(); return false; }
        var c = state.chars.find(function (x) { return x.n === name; });
        var raw = P.rawFromPhysical(v, conversion(c));
        if (!Number.isFinite(raw)) { toast('无法转换为原始值', 'err'); renderEditor(); return false; }
        state.edits[name + '#' + idx] = { raw: raw, physical: v, source: 'user' };
        inp.classList.add('changed');
        markDirty(); histPush();
        renderTree();
        return true;
      }
      inp.addEventListener('change', commitValue);
      inp.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        if (!commitValue()) return;
        var name = inp.dataset.name;
        var c = state.chars.filter(function (x) { return x.n === name; })[0];
        if (c && state.mode === 'online' && state.connected) writeEcu(c);
        else toast('请先切换到 Online 并连接 ECU 后再写入', 'err');
      });
    });
    $('editorBody').querySelectorAll('.btn-write').forEach(function (b) {
      b.onclick = function () {
        var name = b.closest('.param-card').dataset.name;
        var c = state.chars.filter(function (x) { return x.n === name; })[0];
        if (c) writeEcu(c);
      };
    });
    $('editorBody').querySelectorAll('.btn-read').forEach(function (b) {
      b.onclick = function () {
        var name = b.closest('.param-card').dataset.name;
        var cc = state.chars.filter(function (x) { return x.n === name; })[0];
        if (cc) readEcu(cc);
      };
    });
    $('editorBody').querySelectorAll('.btn-revert').forEach(function (b) {
      b.onclick = function () {
        var name = b.closest('.param-card').dataset.name;
        Object.keys(state.edits).forEach(function (k) { if (k.indexOf(name + '#') === 0 || k === name) delete state.edits[k]; });
      histPush();
        renderEditor(); toast('已还原 ' + name);
      };
    });
  }

  function elementCount(c) {
    if (c.t === 'VALUE') return 1;
    if (c.t === 'VAL_BLK') return c.cnt;
    return blockCount(c);
  }
  async function writeWorking(c) {
    if (!Number.isInteger(c.a) || c.a < 0) throw new Error('缺少地址');
    if (c.readOnly) throw new Error('A2L 声明为只读');
    if (!state.connected || Live.protocol() !== 'xcp') throw new Error('未连接 XCP');
    var count = elementCount(c), size = P.DATA_TYPES[c.dt];
    if (!Number.isSafeInteger(count) || count < 1 || !size || c.a + count * size > 0x100000000) throw new Error('未知元素布局');
    var segments = (state.model.memorySegments || []).filter(function (s) { return /CALROM|CALRAM/i.test(s.name); });
    if (segments.length && !segments.some(function (s) {
      return c.a >= s.start && c.a + count * size <= s.start + s.length;
    })) throw new Error('写入超出标定段');
    if (count === 1) {
      await Live.writeChar(c, editorValue(c).physical, conversion(c), littleEndian(c));
    } else {
      var bytes = new Uint8Array(count * size);
      for (var i = 0; i < count; i++) {
        var edit = state.edits[c.n + '#' + i];
        var original = state.image && readBytesMerged(state.image, c.a + i * size, size);
        if (edit || !original) {
          var value = edit ? edit.physical : c.b && c.b[i];
          bytes.set(Live.scalarBytes(c, value, conversion(c), littleEndian(c)), i * size);
        } else {
          Live.validate(c, conversion(c));
          bytes.set(original, i * size);
        }
      }
      await Live.writeBlock(c.a, bytes);
    }
    ecuValues.delete(c);
  }
  function writeEcu(c) {
    return writeWorking(c).then(function () {
      renderEditor(); toast('已写入 ' + c.n + '（RAM）', 'ok');
    }).catch(function (err) { toast('写入失败：' + err.message, 'err'); });
  }
  async function readWorking(c, sync) {
    if (!Number.isInteger(c.a) || c.a < 0) throw new Error('缺少地址');
    var observations = [], size = P.DATA_TYPES[c.dt], count = elementCount(c);
    var model = state.model, session = ecuValues;
    if (!Number.isSafeInteger(count) || count < 1 || !size || c.a + count * size > 0x100000000) throw new Error('未知元素布局');
    for (var i = 0; i < count; i++) {
      var element = Object.assign({}, c, { a: c.a + i * size });
      observations.push(await Live.readChar(element, conversion(c), littleEndian(c)));
    }
    if (model !== state.model || session !== ecuValues) throw new Error('项目或连接已切换');
    ecuValues.set(c, observations[0]);
    var changed = false;
    if (sync) observations.forEach(function (value, i) {
      var key = c.n + '#' + i;
      var prev = state.edits[key] || (i === 0 && editorValue(c));
      if (!prev || prev.raw !== value.raw) {
        state.edits[key] = { raw: value.raw, physical: value.physical, source: 'user' };
        changed = true;
      }
    });
    return changed;
  }
  /* Read every selected parameter from the ECU and mirror it into the working
     page, so what you export is exactly what ran on the bench. */
  function readAll() {
    if (!(state.mode === 'online' && state.connected)) { toast('请先切换到 Online 并连接 ECU', 'err'); return; }
    var list = state.chars.filter(function (c) { return state.selectedChars.has(c.n); });
    if (!list.length) { toast('请先勾选要回读的参数', 'err'); return; }
    var i = 0, changed = 0, failed = 0, session = ecuValues, model = state.model;
    $('btnReadAll').disabled = true;
    (function next() {
      if (session !== ecuValues || model !== state.model) {
        $('btnReadAll').disabled = false; return;
      }
      if (i >= list.length) {
        $('btnReadAll').disabled = false;
        histPush(); markDirty(); renderEditor();
        toast('已回读 ' + list.length + ' 个参数：' + changed + ' 个与工作页不同（已同步）' +
          (failed ? '，' + failed + ' 个失败' : ''), failed ? 'err' : 'ok');
        return;
      }
      var c = list[i++];
      readWorking(c, true).then(function (updated) {
        if (updated) changed++;
      }).catch(function () { failed++; }).then(next);
    })();
  }

  function writeAll() {
    if (!(state.mode === 'online' && state.connected)) { toast('请先切换到 Online 并连接 ECU', 'err'); return; }
    var todo = state.chars.filter(function (c) { return state.selectedChars.has(c.n); });
    if (!todo.length) { toast('没有可写入的参数', 'err'); return; }
    var done = 0, failed = 0, session = ecuValues, model = state.model;
    function next(i) {
      if (i >= todo.length) {
        toast('XCP DOWNLOAD 全部写入：成功 ' + done + (failed ? '，失败 ' + failed : '') + '（仅 RAM）',
          failed ? 'err' : 'ok');
        renderEditor(); return;
      }
      if (session !== ecuValues || model !== state.model) { toast('项目或连接已切换，已停止批量写入', 'err'); return; }
      writeWorking(todo[i]).then(function () {
        done++; next(i + 1);
      }).catch(function () { failed++; next(i + 1); });
    }
    next(0);
  }
  function readEcu(c) {
    if (!state.connected) { toast('请先连接 ECU', 'err'); return; }
    return readWorking(c, false).then(function () {
      var v = ecuValues.get(c).physical;
      renderEditor();
      var w = state.edits[c.n + '#0'];
      if (w && w.physical != null && Math.abs(w.physical - v) > 1e-9) {
        toast('ECU 当前值 = ' + v + '；工作页为 ' + w.physical + '（尚未写入）', '');
      } else {
        toast('XCP SHORT_UPLOAD ← ' + c.n + ' = ' + v);
      }
    }).catch(function (err) {
      toast('读取失败：' + err.message, 'err');
    });
  }
  function exportCsv() {
    var head = ['Name', 'Address', 'Type', 'ReferenceValue', 'WorkingValue', 'LowerLimit', 'UpperLimit', 'Unit', 'CompuMethod', 'SymbolLink', 'Status'];
    var lines = [head.join(',')];
    state.chars.forEach(function (c) {
      var w = editorValue(c);
      lines.push([c.n, hex(c.a), c.t, c.st === 'OK' ? c.p : '', w.physical == null ? '' : w.physical,
        c.lo, c.hi, c.u || '', c.cm || '', c.sy || '', c.st + (w.source === 'demo' ? '/demo' : '')]
        .map(function (x) { return '"' + String(x == null ? '' : x).replace(/"/g, '""') + '"'; }).join(','));
    });
    var blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'INCA_Like_export.csv';
    a.click(); URL.revokeObjectURL(a.href);
    toast('已导出参数配置 CSV（' + state.chars.length + ' 行）', 'ok');
  }

  function importCfg(file, mode) {
    var rd = new FileReader();
    rd.onload = function () {
      var text;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(rd.result); }
      catch (e) { text = new TextDecoder('gbk').decode(rd.result); }
      var csv = P.parseCsv(text);
      if (!csv.header.length) { toast('CSV 为空或格式不正确', 'err'); return; }
      var nameKey = csv.header.filter(function (h) { return /^name$/i.test(h); })[0];
      var workKey = csv.header.filter(function (h) { return /^workingvalue$/i.test(h); })[0];
      if (!nameKey || !workKey) { toast('需要 Name 与 WorkingValue 两列（可用本工具导出的 CSV）', 'err'); return; }
      var byName = {};
      state.chars.forEach(function (c) { byName[c.n] = c; });
      if (mode === 'overwrite') { state.edits = {}; state.selectedChars.clear(); state.openChars.clear(); }
      var applied = 0, missing = 0;
      csv.rows.forEach(function (r) {
        var name = r[nameKey]; if (!name || !byName[name]) { missing++; return; }
        var v = parseFloat(r[workKey]);
        if (!isFinite(v)) return;
        state.edits[name + '#0'] = { raw: P.rawFromPhysical(v, state.model && state.model.compuMethods[byName[name].cm]), physical: v, source: 'user' };
        state.selectedChars.add(name); state.openChars.add(name);
        applied++;
      });
      renderTree(); renderEditor();
      toast('已' + (mode === 'overwrite' ? '覆盖' : '追加') + '导入配置：应用 ' + applied + ' 项' +
        (missing ? '，' + missing + ' 项在 A2L 中不存在' : ''), applied ? 'ok' : 'err');
    };
    rd.readAsArrayBuffer(file);
  }

  function exportMeas() {
    var head = ['Name', 'Value', 'Address', 'Type', 'LowerLimit', 'UpperLimit', 'Unit'];
    var lines = [head.join(',')];
    state.selectedMeas.forEach(function (n) {
      var m = state.meas.filter(function (x) { return x.n === n; })[0] || {};
      var isFile = !!(state.fileSeries && state.fileSeries[n]);
      var pts = state.signalPoints[n];
      var v = pts && pts.length ? pts[pts.length - 1].v : '';
      lines.push([n, v, hex(m.a || 0), m.dt || '', m.lo, m.hi, m.u || '']
        .map(function (x) { return '"' + String(x == null ? '' : x).replace(/"/g, '""') + '"'; }).join(','));
    });
    var blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'INCA_Like_measurement.csv';
    a.click(); URL.revokeObjectURL(a.href);
    toast('已导出测量信号 CSV（' + state.selectedMeas.size + ' 行）', 'ok');
  }

  function importMeas(file, mode) {
    var rd = new FileReader();
    rd.onload = function () {
      var text;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(rd.result); }
      catch (e) { text = new TextDecoder('gbk').decode(rd.result); }
      var csv = P.parseCsv(text);
      var nameKey = csv.header.filter(function (h) { return /^name$/i.test(h); })[0];
      if (!nameKey) { toast('需要 Name 列（可用本工具导出的 CSV）', 'err'); return; }
      var byName = {};
      state.meas.forEach(function (m) { byName[m.n] = m; });
      if (mode === 'overwrite') { state.selectedMeas.clear(); state.signalPoints = {}; state.focusSignal = null; }
      var added = 0, missing = 0;
      csv.rows.forEach(function (r) {
        var name = r[nameKey]; if (!name) return;
        if (!byName[name]) { missing++; return; }
        state.selectedMeas.add(name);
        if (!state.signalPoints[name]) state.signalPoints[name] = makeSeries(byName[name]);
        added++;
      });
      renderTree(); renderMeas(); refreshGraph();
      toast('已' + (mode === 'overwrite' ? '覆盖' : '追加') + '导入测量信号：' + added + ' 个' +
        (missing ? '，' + missing + ' 个在 A2L 中不存在' : ''), added ? 'ok' : 'err');
    };
    rd.readAsArrayBuffer(file);
  }

  /* ---------- signals / curve ---------- */
  function generateDemoSignals() {
    var picks = state.meas.slice(0, 4);
    picks.forEach(function (m) { if (!state.signalPoints[m.n]) state.signalPoints[m.n] = makeSeries(m); });
    picks.forEach(function (m) { state.selectedMeas.add(m.n); });
    renderMeas();
    refreshGraph();
  }
  function makeSeries(m) {
    var pts = [], n = 600, dt = 0.02, seed = 0;
    for (var i = 0; i < m.n.length; i++) seed = (seed * 31 + m.n.charCodeAt(i)) >>> 0;
    var lo = isFinite(m.lo) ? m.lo : 0, hi = isFinite(m.hi) ? m.hi : 100;
    var span = hi - lo; if (!isFinite(span) || span <= 0) { lo = 0; hi = 100; span = 100; }
    var mid = lo + span * 0.5, amp = span * 0.18;
    for (var k = 0; k < n; k++) {
      var t = k * dt;
      var v = mid + amp * Math.sin(t * (0.8 + (seed % 7) * 0.11) + (seed % 100) / 20)
        + amp * 0.25 * Math.sin(t * 3.3 + seed % 13);
      pts.push({ t: t, v: v });
    }
    return pts;
  }
  function toggleSignal(i) {
    var m = state.meas[i]; if (!m) return;
    if (state.selectedMeas.has(m.n)) state.selectedMeas.delete(m.n);
    else {
      state.selectedMeas.add(m.n);
      if (!state.signalPoints[m.n]) state.signalPoints[m.n] = makeSeries(m);
    }
    renderTree(); renderMeas(); refreshGraph();
  }
  /* Data view: signal + current value in one table. Curve view: signal list beside canvas. */
  function renderMeas() {
    var order = [], i = 0;
    state.selectedMeas.forEach(function (n) { order.push(n); });
    function curVal(n) {
      var lp = state.livePoints && state.livePoints[n];
      if (lp && lp.length) return lp[lp.length - 1].v;
      var pts = state.signalPoints[n];
      return pts && pts.length ? pts[pts.length - 1].v : null;
    }
    function typeLabel(dt) {
      // ASAP2 names → C type names (user feedback #3)
      var label = displayType(dt);
      return label === dt ? esc(dt) : esc(label) + ' <span style="color:#aaa;font-size:9px">(' + esc(dt) + ')</span>';
    }
    function lim(v, dt) {
      // Simulink A2L often declares ±FLT_MAX limits even for UBYTE signals;
      // show datatype-appropriate bounds instead of nonsense like 1879673808.
      if (!isFinite(v)) return '—';
      var lo = -1e9, hi = 1e9;
      if (/UBYTE|BOOLEAN/.test(dt)) { lo = 0; hi = 255; }
      else if (/SBYTE/.test(dt)) { lo = -128; hi = 127; }
      else if (/UWORD/.test(dt)) { lo = 0; hi = 65535; }
      else if (/SWORD/.test(dt)) { lo = -32768; hi = 32767; }
      if (Math.abs(v) > 1e9) return (v < 0 ? lo : hi);
      return v;
    }
    var rows = '';
    order.forEach(function (n) {
      var m = state.meas.filter(function (x) { return x.n === n; })[0] || {};
      var isFile = !!(state.fileSeries && state.fileSeries[n]);
      var v = curVal(n);
      rows += '<tr class="meas-data-body-row on" data-n="' + esc(n) + '">' +
        '<td>' + esc(n) + '</td>' +
        '<td class="mono">' + (v == null ? '—' : P.fmtValue(v, '')) + '</td>' +
        '<td class="mono">' + (isFile ? 'file' : hex(m.a || 0)) + '</td><td title="' +
          esc(isFile ? '测量文件记录' : displayType(m.dt) + ' / ' + m.dt) + '">' + (isFile ? '记录' : typeLabel(m.dt)) + '</td>' +
        '<td class="mono">' + esc(lim(m.lo, m.dt)) + '</td><td class="mono">' + esc(lim(m.hi, m.dt)) + '</td>' +
        '<td><button class="mini-btn meas-del" data-n="' + esc(n) + '" title="移除该信号">×</button></td></tr>';
    });
    $('measDataBody').innerHTML = rows;
    $('btnExportMeas').disabled = order.length === 0;
    $('btnImportMeas').disabled = state.meas.length === 0;
    bindColResizers($('measDataView'), $('measDataTable'), 'meas');
    $('measEmpty').classList.toggle('hidden', order.length > 0);

    var clist = '';
    order.forEach(function (n, k) {
      var color = window.GRAPH_PALETTE[k % window.GRAPH_PALETTE.length];
      clist += '<div class="curve-sig-item"><i class="dot" style="background:' + color + '"></i><span class="nm" title="' + esc(n) + '">' + esc(n) + '</span><button class="x" data-n="' + esc(n) + '" title="移除">×</button></div>';
    });
    $('curveSigList').innerHTML = clist || '<div class="empty-hint" style="padding:14px 8px;font-size:10px">未选信号</div>';
    document.querySelectorAll('.meas-del, .curve-sig-item .x').forEach(function (x) {
      x.onclick = function (e) {
        e.stopPropagation();
        state.selectedMeas.delete(x.dataset.n);
        if (state.focusSignal === x.dataset.n) state.focusSignal = null;
        renderTree(); renderMeas(); refreshGraph();
      };
    });
    // click the row (not the ×) to emphasise that curve
    $('curveSigList').querySelectorAll('.curve-sig-item').forEach(function (it) {
      var nm = it.querySelector('.nm').textContent;
      it.style.cursor = 'pointer';
      if (state.focusSignal === nm) it.classList.add('active');
      it.onclick = function (e) {
        if (e.target.classList.contains('x')) return;
        state.focusSignal = (state.focusSignal === nm) ? null : nm;
        if (state.graph) state.graph.highlightName = state.focusSignal;
        renderMeas();
        if (state.graph) state.graph.draw();
      };
    });
  }
  function setView(v) {
    state.view = v;
    $('btnViewData').classList.toggle('active', v === 'data');
    $('btnViewCurve').classList.toggle('active', v === 'curve');
    $('measDataView').classList.toggle('hidden', v !== 'data');
    $('curveView').classList.toggle('hidden', v !== 'curve');
    // Curve 视图的信号名已在左侧列表里，图内不再重画一遍
    if (state.graph) state.graph.hideLabels = (v === 'curve');
    if (v === 'curve') setTimeout(function () { state.graph.draw(); }, 30);
  }

  /* ---------- DID view (UDS 0x22 / 0x2E, works without XCP) ---------- */
  function didById(id) {
    for (var i = 0; i < state.dids.length; i++) if (state.dids[i].id === id) return state.dids[i];
    return null;
  }
  function addDid(id) {
    if (!(id >= 0 && id <= 0xFFFF)) return false;
    if (didById(id)) return false;
    var known = (Live.udsDids() || []).filter(function (d) { return d.id === id; })[0];
    state.dids.push({
      id: id, name: known ? known.name : '', type: known ? known.type : '', writable: known ? known.writable : false,
      hex: '', decoded: '', err: '', ts: 0
    });
    renderDid();
    return true;
  }
  function renderDid() {
    var body = $('didList');
    if (!body) return;
    var st = $('diagStatus');
    if (st) {
      st.textContent = state.diagConnected ? ('已连接 · ' + (state.diagIface || 'demo')) : '未连接';
      st.classList.toggle('on', state.diagConnected);
      st.classList.remove('busy');
    }
    var dc = $('btnDiagDisconnect');
    if (dc) dc.disabled = !state.diagConnected;
    var oldEmpty = $('didEmpty');
    if (oldEmpty) oldEmpty.classList.add('hidden');
    if (!state.dids.length) {
      body.innerHTML = '<div class="did-empty-row">' + (state.diagConnected
        ? '还没有 DID。<br>输入 ID 后点「添加」，或点「全部读取」。'
        : '未连接。<br>点上方「连接」后会自动载入示例 DID，也可以手动添加。') + '</div>';
      return;
    }
    var html = '<div class="did-row head"><span>DID</span><span>名称</span><span>解码值</span>' +
      '<span>原始 HEX</span><span>写入值</span><span></span></div>';
    state.dids.forEach(function (d, i) {
      html += '<div class="did-row" data-i="' + i + '" data-id="' + d.id + '">' +
        '<span class="id">0x' + d.id.toString(16).toUpperCase() + '</span>' +
        '<span class="nm" title="' + esc(d.name) + '">' + esc(d.name || '—') +
          (d.writable ? '<span class="did-badge">可写</span>' : '') + '</span>' +
        '<span class="val dec' + (d.err ? ' err' : '') + '" title="' + esc(d.err || d.decoded) + '">' +
          esc(d.err ? d.err : (d.decoded || '—')) + '</span>' +
        '<span class="val raw" title="' + esc(d.hex) + '">' + esc(d.hex || '—') + '</span>' +
        '<input class="hexin" data-i="' + i + '" value="' + esc(d.writeHex || '') + '" placeholder="如 0102">' +
        '<span class="acts"><button data-act="read" data-i="' + i + '" title="0x22 读取">读</button>' +
          '<button data-act="write" data-i="' + i + '" title="0x2E 写入">写</button></span>' +
        '</div>';
    });
    body.innerHTML = html;
    body.querySelectorAll('button[data-act]').forEach(function (b) {
      b.onclick = function () {
        var d = state.dids[+b.dataset.i];
        if (!d) return;
        if (b.dataset.act === 'read') readDid(d);
        else writeDidRow(d);
      };
    });
    body.querySelectorAll('.hexin').forEach(function (inp) {
      inp.onchange = function () { state.dids[+inp.dataset.i].writeHex = inp.value; };
    });
  }
  /* Polling hits every 500 ms; rebuilding the table each time would steal focus
     from the input the user is typing in, so update only the affected row. */
  function updateDidRow(d) {
    var row = document.querySelector('#didList .did-row[data-id="' + d.id + '"]');
    if (!row) { renderDid(); return; }
    var dec = row.querySelector('.val.dec'), raw = row.querySelector('.val.raw');
    if (dec) {
      dec.textContent = d.err ? d.err : (d.decoded || '—');
      dec.title = d.err || d.decoded || '';
      dec.classList.toggle('err', !!d.err);
    }
    if (raw) { raw.textContent = d.hex || '—'; raw.title = d.hex || ''; }
  }
  function exportDids() {
    if (!state.dids.length) { toast('DID 列表为空', 'err'); return; }
    var lines = ['id,name,type,writable'];
    state.dids.forEach(function (d) {
      lines.push(['0x' + d.id.toString(16).toUpperCase(), d.name || '', d.type || '', d.writable ? 1 : 0].join(','));
    });
    var csv = lines.join('\n') + '\n';
    state.lastDidCsv = csv;
    downloadFile('did_list.csv', csv, 'text/csv');
    toast('已导出 ' + state.dids.length + ' 条 DID', 'ok');
  }
  function importDids(file) {
    var rd = new FileReader();
    rd.onload = function () {
      var buf = rd.result, text;
      if (typeof buf === 'string') text = buf;
      else {
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
        catch (e) { text = new TextDecoder('gbk').decode(buf); }
      }
      var rows = P.parseCsv(text).rows;
      if (!rows.length) { toast('CSV 没有数据行', 'err'); return; }
      var added = 0, updated = 0;
      rows.forEach(function (r) {
        var raw = (r.id || r.ID || r.did || '').trim();
        var id = parseInt(raw, 16);
        if (!(id >= 0 && id <= 0xFFFF)) return;
        var name = r.name || r.Name || '';
        var type = (r.type || r.Type || '').toLowerCase();
        var writable = /^(1|true|yes|y)$/i.test(String(r.writable || r.Writable || '').trim());
        var exist = didById(id);
        if (exist) {
          exist.name = name || exist.name; exist.type = type || exist.type;
          exist.writable = writable || exist.writable;
          updated++;
        } else {
          state.dids.push({ id: id, name: name, type: type, writable: writable,
            hex: '', decoded: '', err: '', ts: 0, writeHex: '' });
          added++;
        }
      });
      renderDid();
      toast('DID 表已导入：新增 ' + added + ' 条' + (updated ? '，更新 ' + updated + ' 条' : ''), added || updated ? 'ok' : 'err');
    };
    rd.readAsArrayBuffer(file);   // decoded above so GBK CSVs also work
  }

  function readDid(d) {
    if (!state.diagConnected) { toast('请先在诊断窗口连接', 'err'); return Promise.resolve(); }
    return Live.udsRead(d.id).then(function (bytes) {
      d.hex = UDS.toHex(bytes);
      d.decoded = UDS.decodeDid(bytes, d.type);
      d.err = ''; d.ts = Date.now();
      updateDidRow(d);
      return bytes;
    }).catch(function (err) {
      d.err = err.message; d.decoded = '';
      updateDidRow(d);
    });
  }
  function writeDidRow(d) {
    if (!state.diagConnected) { toast('请先在诊断窗口连接', 'err'); return; }
    if (!d.writeHex) { toast('请先填写要写入的十六进制值', 'err'); return; }
    Live.udsWrite(d.id, UDS.fromHex(d.writeHex)).then(function () {
      toast('UDS 0x2E 写入 0x' + d.id.toString(16).toUpperCase() + ' 成功', 'ok');
      return readDid(d);
    }).catch(function (err) {
      d.err = err.message; updateDidRow(d);
      toast('写入失败：' + err.message, 'err');
    });
  }
  function startDidPoll(on) {
    clearInterval(state.didPollTimer);
    if (!on) return;
    if (!state.diagConnected) { toast('请先在诊断窗口连接', 'err'); $('didPoll').checked = false; return; }
    state.didPollTimer = setInterval(function () {
      state.dids.forEach(function (d) { readDid(d); });
    }, 500);
  }
  function refreshGraph() {
    var series = [], i = 0;
    state.selectedMeas.forEach(function (n) {
      series.push({
        name: n, unit: '', color: window.GRAPH_PALETTE[i % window.GRAPH_PALETTE.length],
        points: (state.livePoints && state.livePoints[n] && state.livePoints[n].length)
          ? state.livePoints[n]
          : ((state.fileSeries && state.fileSeries[n]) ? state.fileSeries[n] : (state.signalPoints[n] || []))
      });
      i++;
    });
    state.graph.highlightName = state.focusSignal;
    state.graph.setSeries(series);
    state.graph.highlightName = state.focusSignal;
    $('canvasEmpty').classList.toggle('hidden', series.length > 0);
    if (series.length) {
      var all = series[0].points;
      $('footBegin').textContent = all.length ? all[0].t.toFixed(3) : '—';
      $('footEnd').textContent = all.length ? all[all.length - 1].t.toFixed(3) : '—';
      var p0 = series[0].points;
      $('footDiv').textContent = p0.length >= 2 ? ((p0[1].t - p0[0].t) * 5).toFixed(2) : '—';
    } else {
      $('footBegin').textContent = '—'; $('footEnd').textContent = '—'; $('footDiv').textContent = '—';
    }
  }

  /* ---------- cursor readout (A / B / Δ) ---------- */
  function updateCursorReadout() {
    var el = $('footTime');
    var gph = state.graph;
    if (!gph) return;
    var cs = gph.cursors || [];
    if (state.cursorMode === 2 && cs.length >= 2) {
      var a = cs[0], b = cs[1];
      el.textContent = 'A = ' + a.toFixed(3) + ' s   B = ' + b.toFixed(3) + ' s   Δt = ' +
        Math.abs(b - a).toFixed(3) + ' s';
    } else if (state.cursorMode === 1 && cs.length >= 1) {
      el.textContent = 't = ' + cs[0].toFixed(3) + ' s';
    } else {
      el.textContent = 't = ' + state.playT.toFixed(3) + ' s';
    }
  }

  /* ---------- playback ---------- */
  function startPlay() {
    if (!state.connected) { toast('请先连接 XCP 从站', 'err'); return; }
    if (state.playing) return;
    var names = Array.from(state.selectedMeas);
    if (!names.length) { toast('请先勾选 MEASUREMENT 信号', 'err'); return; }
    state.playing = true; state.playT = 0;
    state.livePoints = {};
    $('playInfo').textContent = '轮询采集中… ' + names.length + ' 信号';
    var started = performance.now();
    state.playTimer = setInterval(function () {
      state.playT = (performance.now() - started) / 1000;
      if (state.cursorMode === 0) $('footTime').textContent = 't = ' + state.playT.toFixed(3) + ' s';
      if (!state.loop && state.playT >= 12) stopPlay();
    }, 50);
    // 真机采集需要地址与字节数：按当前 A2L 的 MEASUREMENT 组装订阅元数据
    var meta = {};
    names.forEach(function (n) {
      var m = state.meas.filter(function (x) { return x.n === n; })[0] || {};
      meta[n] = { a: m.a || 0, size: DATA_TYPE_SIZE(m.dt), dt: m.dt, littleEndian: littleEndian(m), compu: conversion(m), unsupportedAccess: m.unsupportedAccess, cm: m.cm };
    });
    Live.startDaq(names, function (values, sampleTime) {
      Object.keys(values).forEach(function (n) {
        var arr = state.livePoints[n] || (state.livePoints[n] = []);
        arr.push({ t: sampleTime, v: values[n] });
        if (arr.length > 900) arr.shift();
      });
      refreshGraph();
      if (state.view === 'data') renderMeas();
    }, meta, pollError).catch(pollError);
    function pollError(err) { toast('轮询失败：' + err.message, 'err'); stopPlay(); }
  }
  function stopPlay() {
    state.playing = false; clearInterval(state.playTimer);
    if (window.Live) Live.stopDaq();
    $('playInfo').textContent = '已停止';
  }

  /* ---------- connect ---------- */
  function openConnect() {
    closePopovers();
    // connected → click disconnects directly (user asked for a cancel path)
    if (state.connected) { disconnectDemo(); return; }
    if (state.mode !== 'online') {
      toast('当前为 Offline 模式，请先切换到 Online 再连接 XCP', 'err');
      return;
    }
    $('connectDialog').classList.remove('hidden');
  }
  function closeConnect() { $('connectDialog').classList.add('hidden'); }
  function doConnect() {
    closeConnect();
    if (state.diagConnected) diagDisconnect();
    var project = state.model;
    var iface = $('connIface').value;
    var cfg = {
      iface: iface,
      channel: $('connChannel').value,
      baud: parseInt($('connBaud').value, 10) || 250000,
      master: parseInt($('connMaster').value, 16) || 0x520,
      slave: parseInt($('connSlave').value, 16) || 0x525,
      wsUrl: 'ws://127.0.0.1:8770/xcp'
    };
    setStatus('connecting', 'Connecting');
    $('playInfo').textContent = '正在建立 XCP 会话…';
    Live.connect(cfg, { measurements: state.meas, characteristics: state.chars, reference: state.model && state.model.syntheticDemo && state.image, littleEndian: isLittleEndian() })
      .then(function (info) {
        if (project !== state.model || state.mode !== 'online') { Live.disconnect(); setStatus('', 'Offline'); return; }
        state.connected = true;
        setStatus('live', 'Connected');
        $('btnStart').disabled = false;
        $('volatileTag').classList.remove('hidden');
        renderEditor();
        $('playInfo').textContent = 'XCP 会话已建立（协议 v' + (info.protocol || 1) + '，CTO ' + (info.maxCto || 8) + '/DTO ' + (info.maxDto || 8) + '）';
        toast(iface === 'demo' ? '已连接内置 XCP demo 从站' :
          '已连接 PCAN 桥接（0x' + cfg.master.toString(16) + ' / 0x' + cfg.slave.toString(16) + ' / ' + cfg.baud + '）', 'ok');
        if (state.selectedChars.size) refreshEcuValues();
      })
      .catch(function (err) {
        setStatus('', 'Offline');
        $('playInfo').textContent = '连接失败';
        toast('连接失败：' + err.message, 'err');
      });
  }
  /* UDS session: no XCP needed on the target — used for DID diagnostics. */
  function diagConnect() {
    var iface = $('diagIface').value;
    var req = parseInt($('diagReq').value, 16) || 0x7E0;
    var resp = parseInt($('diagResp').value, 16) || 0x7E8;
    // one CAN adapter, one session: close the calibration link first
    if (state.connected) disconnectDemo();
    $('diagStatus').textContent = '连接中…';
    $('diagStatus').classList.remove('on');
    $('diagStatus').classList.add('busy');
    Live.connectUds({
      iface: iface, channel: 'PCAN_USBBUS1', baud: 500000, req: req, resp: resp,
      wsUrl: 'ws://127.0.0.1:8771/uds'
    }).then(function () {
      state.diagConnected = true;
      state.diagIface = iface;
      var known = Live.udsDids() || [];
      state.dids = known.map(function (d) {
        return { id: d.id, name: d.name, type: d.type, writable: d.writable,
          hex: '', decoded: '', err: '', ts: 0, writeHex: '' };
      });
      renderDid();
      toast(iface === 'demo'
        ? '诊断已连接 demo ECU（' + state.dids.length + ' 个示例 DID）'
        : '诊断已连接 PCAN UDS（0x' + req.toString(16) + ' / 0x' + resp.toString(16) + '）', 'ok');
    }).catch(function (err) {
      state.diagConnected = false;
      renderDid();
      toast('诊断连接失败：' + err.message, 'err');
    });
  }
  function diagDisconnect() {
    clearInterval(state.didPollTimer);
    if ($('didPoll')) $('didPoll').checked = false;
    state.diagConnected = false;
    renderDid();
    return Live.disconnect().catch(function (err) { toast('释放桥接失败：' + err.message, 'err'); });
  }


  /* pull current ECU values for every selected characteristic */
  function refreshEcuValues() {
    var list = state.chars.filter(function (c) { return state.selectedChars.has(c.n); });
    var i = 0, session = ecuValues, model = state.model;
    function next() {
      if (session !== ecuValues || model !== state.model) return;
      if (i >= list.length) { renderEditor(); return; }
      var c = list[i++];
      readWorking(c, false).catch(function () {}).then(next);
    }
    next();
  }
  function disconnectDemo() {
    if (!state.connected) return;
    clearInterval(state.didPollTimer);
    if ($('didPoll')) $('didPoll').checked = false;
    // optimistic: flip the UI immediately, close the session in the background
    state.connected = false; ecuValues = new WeakMap();
    setStatus('', 'Offline');
    $('btnStart').disabled = true;
    $('volatileTag').classList.add('hidden');
    stopPlay();
    renderEditor();
    $('playInfo').textContent = '连接已断开';
    toast('标定连接已断开。XCP 修改仅在 ECU RAM，断电丢失；固化需刷写（离线标定导出）。', 'err');
    return Live.disconnect().catch(function (err) { toast('释放桥接失败：' + err.message, 'err'); });
  }

  /* ---------- help ---------- */
  function renderHelp(q) {
    q = (q || '').trim().toLowerCase();
    var list = HELP.filter(function (h) {
      return !q || subseq(h.title, q) || subseq(h.cat, q) || subseq(h.body.replace(/<[^>]*>/g, ''), q);
    });
    $('helpCount').textContent = q ? (list.length + ' / ' + HELP.length + ' 条') : (HELP.length + ' 条');
    $('helpList').innerHTML = list.map(function (h) {
      return '<div class="help-item"><div class="hline"><span class="hcat">' + esc(h.cat) +
        '</span><span class="htitle">' + esc(h.title) + '</span></div>' +
        '<div class="hbody">' + esc(h.body) + '</div></div>';
    }).join('') || '<div class="empty-hint">没有匹配的条目。</div>';
  }

  /* ---------- dropdown / layout ---------- */
  function closeMenus() {
    document.querySelectorAll('.dd').forEach(function (d) { d.classList.remove('open'); });
    document.querySelectorAll('.dd-pop').forEach(function (p) { p.classList.add('hidden'); });
  }
  function bindMenus() {
    document.querySelectorAll('.dd-btn').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        var dd = btn.parentElement, pop = dd.querySelector('.dd-pop');
        var was = dd.classList.contains('open');
        closeMenus();
        if (!was) { dd.classList.add('open'); pop.classList.remove('hidden'); }
      });
    });
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.dd')) closeMenus();
    });
    document.querySelectorAll('.dd').forEach(function (dd) {
      var t = 0;
      dd.addEventListener('mouseleave', function () { t = setTimeout(closeMenus, 220); });
      dd.addEventListener('mousemove', function () { clearTimeout(t); });
    });
  }
  function bindLayout() {
    function drag(resizer, getW, setW, minW, resetW, invert, getMax) {
      resizer.addEventListener('mousedown', function (e) {
        e.preventDefault(); resizer.classList.add('dragging');
        var x0 = e.clientX, w0 = getW();
        var cap = getMax ? getMax() : (innerWidth - 360);
        function mv(ev) {
          var d = invert ? -(ev.clientX - x0) : (ev.clientX - x0);
          var lo = Math.min(minW, cap);
          setW(Math.max(lo, Math.min(cap, w0 + d)));
        }
        function up() {
          resizer.classList.remove('dragging');
          window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', up);
        }
        window.addEventListener('mousemove', mv); window.addEventListener('mouseup', up);
      });
      resizer.addEventListener('dblclick', function () { setW(resetW); });
    }
    drag($('resizer1'), function () { return $('treePanel').offsetWidth; }, function (w) {
      state.panelW.tree = w;
      $('treePanel').style.flex = '0 0 ' + w + 'px'; $('treePanel').style.width = w + 'px';
      state.graph.draw();
    }, 180, 280, function () {
      return innerWidth - ($('graphicsPanel').offsetWidth || 0) - 380 - 10;
    });
    // resizer2 divides editor (flex) and graphics: dragging RIGHT must make the editor
    // wider, i.e. the graphics panel NARROWER — invert the delta. (user feedback #9)
    drag($('resizer2'), function () { return $('graphicsPanel').offsetWidth; }, function (w) {
      state.panelW.graphics = w;
      $('graphicsPanel').style.flex = '0 0 ' + w + 'px'; $('graphicsPanel').style.width = w + 'px';
      state.graph.draw();
    }, 460, Math.round(innerWidth * 0.42), true, function () {
      // never squeeze the editor below 380px
      return innerWidth - $('treePanel').offsetWidth - 380 - 10;
    });
    drag($('resizerSig'), function () { return $('curveSigList').offsetWidth; }, function (w) {
      $('curveSigList').style.flex = '0 0 ' + w + 'px'; $('curveSigList').style.width = w + 'px';
      state.graph.draw();
    }, 100, 160);
    $('btnCollapseTree').onclick = function () { togglePanel('tree'); };
    $('btnCollapseEditor').onclick = function () { togglePanel('editor'); };
    $('btnCollapseMeas').onclick = function () { togglePanel('meas'); };
    $('railTree').onclick = function () { togglePanel('tree'); };
    $('railEditor').onclick = function () { togglePanel('editor'); };
    $('railMeas').onclick = function () { togglePanel('meas'); };
  }
  /* Panel sizing: exactly one panel grows to absorb leftover space.
     Priority: editor > graphics > tree (whichever is visible first).
     This covers every collapse combination, including "only tree" and
     "tree + graphics" which previously left empty space. */
  function relayoutPanels() {
    var tree = $('treePanel'), ed = $('editorPanel'), gr = $('graphicsPanel');
    var c = state.collapsed;
    [tree, ed, gr].forEach(function (p) { p.style.flex = ''; p.style.width = ''; p.style.minWidth = ''; });
    var treeVis = !c.tree, edVis = !c.editor, grVis = !c.meas;
    var tw = state.panelW.tree || 280;
    var gw = state.panelW.graphics;
    // narrow tree: drop the address column so the parameter name keeps its width
    tree.classList.toggle('narrow', tw < 250);

    if (edVis) {
      ed.style.flex = '1 1 auto';
      if (treeVis) { tree.style.flex = '0 0 ' + tw + 'px'; tree.style.width = tw + 'px'; }
      if (grVis) {
        var want = gw || Math.round(innerWidth * 0.42);
        var capG = innerWidth - (treeVis ? tw : 0) - 380 - 10;
        var useG = Math.max(300, Math.min(want, capG));
        gr.style.flex = '0 0 ' + useG + 'px';
        gr.style.width = useG + 'px';
      }
    } else if (grVis) {
      // editor collapsed → graphics takes all remaining space
      gr.style.flex = '1 1 auto';
      if (treeVis) { tree.style.flex = '0 0 ' + tw + 'px'; tree.style.width = tw + 'px'; }
    } else if (treeVis) {
      // only the tree remains → let it fill the workspace
      tree.style.flex = '1 1 auto';
    }

    // a divider only makes sense where two visible panels touch:
    //   tree | editor            → resizer1
    //   editor | graphics        → resizer2
    //   tree | graphics          → resizer1 (editor collapsed away, feedback #1)
    var showR1 = (treeVis && edVis) || (treeVis && !edVis && grVis);
    var showR2 = (edVis && grVis);
    $('resizer1').style.display = showR1 ? '' : 'none';
    $('resizer2').style.display = showR2 ? '' : 'none';

    var ws = document.querySelector('.workspace');
    ws.classList.toggle('editor-collapsed', c.editor);
    ws.classList.toggle('meas-collapsed', c.meas);
    setTimeout(function () { state.graph.draw(); }, 30);
  }
  function togglePanel(which) {
    state.collapsed[which] = !state.collapsed[which];
    var ids = { tree: 'treePanel', editor: 'editorPanel', meas: 'graphicsPanel' };
    $(ids[which]).classList.toggle('collapsed', state.collapsed[which]);
    var any = state.collapsed.tree || state.collapsed.editor || state.collapsed.meas;
    $('panelRail').classList.toggle('show', any);
    $('railTree').classList.toggle('hidden', !state.collapsed.tree);
    $('railEditor').classList.toggle('hidden', !state.collapsed.editor);
    $('railMeas').classList.toggle('hidden', !state.collapsed.meas);
    relayoutPanels();
  }

  /* ---------- import mode chooser ---------- */
  var pendingImport = null;
  function askImportMode(title, onChoose) {
    pendingImport = onChoose;
    $('importTitle').textContent = title;
    $('importDialog').classList.remove('hidden');
  }
  function finishImport(mode) {
    $('importDialog').classList.add('hidden');
    var cb = pendingImport; pendingImport = null;
    if (cb) cb(mode);
  }

  /* ---------- clearing data when a file is removed ---------- */
  function clearHex() {
    state.image = null; state.blankBase = false;
    state.chars.forEach(function (c) { c.r = null; c.p = null; c.st = 'N/A'; c.demo = false; c.b = null; });
    state.warningCount = state.chars.length;
    $('chipHex').title = '当前数据：未导入（点击切换 / 删除）';
    renderTree(); renderEditor(); renderMeas();
    toast('已移除数据文件，参考页恢复为 N/A', 'ok');
  }
  function clearA2l() {
    if (state.connected) disconnectDemo();
    projectImage(null, null);
    if (state.model) delete state.models[state.model.menuName || state.currentA2l];
    state.model = null; state.image = null;
    state.chars = []; state.meas = []; state.totalMeas = 0;
    state.selectedChars.clear(); state.openChars.clear();
    state.selectedMeas.clear(); state.signalPoints = {}; state.edits = {};
    state.collapsedGroups.clear();
    state.warningCount = 0;
    $('chipA2l').title = '当前 A2L：未导入（点击切换 / 删除）';
    $('editorCount').textContent = '已选 0';
    $('btnExport').disabled = true;
    $('btnImportCfg').disabled = true;
    $('btnWriteAll').disabled = true;
    $('btnExportMeas').disabled = true;
    $('btnImportMeas').disabled = true;
    renderTree(); renderEditor(); renderMeas(); refreshGraph();
    toast('已移除 A2L，参数与信号已清空', 'ok');
  }

  /* ---------- file chip menus ---------- */
  function renderFileMenu(kind) {
    var menu = $(kind === 'a2l' ? 'fileMenuA2l' : 'fileMenuHex');
    var list = state.files[kind];
    var current = kind === 'a2l'
      ? ($('chipA2l').querySelector('.fc-name').textContent)
      : ($('chipHex').querySelector('.fc-name').textContent);
    var html = '<div class="file-menu-head"><span>' + (kind === 'a2l' ? '已导入 A2L' : '已导入数据') +
      '</span><span class="file-menu-hint">点击切换 / ×删除</span></div><div class="file-menu-list">';
    if (!list.length) html += '<div class="file-menu-empty">（无）用顶栏导入按钮添加文件</div>';
    list.forEach(function (f) {
      var active = f === current;
      var cached = kind === 'a2l' ? !!state.models[f] : f === current;
      html += '<div class="file-menu-item' + (active ? ' active' : '') + (cached ? '' : ' stale') +
        '" data-f="' + esc(f) + '">' +
        '<span class="fm-dot">' + (active ? '●' : '') + '</span>' +
        '<span class="fm-name">' + esc(f) + (cached ? '' : '（需重新导入）') + '</span>' +
        '<button class="fm-del" data-f="' + esc(f) + '" title="删除">×</button></div>';
    });
    menu.innerHTML = html + '</div>';
    menu.querySelectorAll('.fm-del').forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        state.files[kind] = state.files[kind].filter(function (x) { return x !== b.dataset.f; });
        if (kind === 'a2l') delete state.models[b.dataset.f];
        if (current === b.dataset.f) {
          var chip = $(kind === 'a2l' ? 'chipA2l' : 'chipHex');
          chip.querySelector('.fc-name').textContent = '未导入'; chip.classList.add('empty');
          // deleting the active file must also drop its parsed data (feedback #1)
          if (kind === 'a2l') clearA2l(); else clearHex();
        }
        renderFileMenu(kind);
        menu.classList.add('hidden');
      };
    });
    menu.querySelectorAll('.file-menu-item').forEach(function (it) {
      it.onclick = function (e) {
        if (e.target.classList.contains('fm-del')) return;
        if (kind === 'a2l' && state.models[it.dataset.f]) {
          switchA2l(it.dataset.f);
          menu.classList.add('hidden');
          return;
        }
        toast(kind === 'a2l'
          ? '这份 A2L 需要重新导入后才能切换（未缓存解析结果）'
          : '请重新导入该数据文件以切换参考页', '');
        renderFileMenu(kind); menu.classList.add('hidden');
      };
    });
  }
  function bindFileChips() {
    [['chipA2l', 'fileMenuA2l', 'a2l'], ['chipHex', 'fileMenuHex', 'hex']].forEach(function (t) {
      var chip = $(t[0]), menu = $(t[1]), kind = t[2];
      chip.addEventListener('click', function (e) {
        e.stopPropagation();
        renderFileMenu(kind);
        var was = menu.classList.contains('hidden');
        document.querySelectorAll('.file-menu').forEach(function (m) { m.classList.add('hidden'); });
        if (was) menu.classList.remove('hidden');
      });
    });
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.chip-wrap')) document.querySelectorAll('.file-menu').forEach(function (m) { m.classList.add('hidden'); });
    });
  }
  function trackFile(kind, name) {
    var list = state.files[kind];
    var i = list.indexOf(name);
    if (i >= 0) list.splice(i, 1);
    list.unshift(name);
  }

  /* ---------- init ---------- */
  function init() {
    Live.onState(function (info) {
      if (!info.connected && state.connected) disconnectDemo();
      if (!info.connected && state.diagConnected) diagDisconnect();
    });
    state.graph = new window.GraphicsView($('plot'), {
      onCursor: function () { updateCursorReadout(); }
    });
    bindTooltips(); bindMenus(); bindLayout(); bindFileChips(); installColResizeDelegation();
    renderHelp(''); renderTree(); renderEditor(); renderMeas();
    setView('data');
    refreshGraph();

    document.querySelectorAll('[data-mode]').forEach(function (b) {
      b.addEventListener('click', function () { setMode(b.dataset.mode); });
    });
    document.querySelectorAll('.filter-chip').forEach(function (b) {
      b.addEventListener('click', function () {
        document.querySelectorAll('.filter-chip').forEach(function (x) { x.classList.remove('active'); });
        b.classList.add('active'); state.filter = b.dataset.kind; renderTree();
      });
    });
    $('treeSearch').addEventListener('input', function () { state.search = this.value.trim(); renderTree(); });
    $('btnClearSearch').onclick = function () { $('treeSearch').value = ''; state.search = ''; renderTree(); };
    $('btnDemo').onclick = function () { closeMenus(); loadDemo(); };
    $('btnHelp').onclick = function () { closeMenus(); $('helpDialog').classList.remove('hidden'); $('helpSearch').value = ''; renderHelp(''); $('helpSearch').focus(); };
    $('btnHelpClose').onclick = function () { $('helpDialog').classList.add('hidden'); };
    $('helpDialog').addEventListener('click', function (e) { if (e.target === $('helpDialog')) $('helpDialog').classList.add('hidden'); });
    $('helpSearch').addEventListener('input', function () { renderHelp(this.value); });
    $('btnConnect').onclick = openConnect;
    $('btnConnClose').onclick = closeConnect;
    $('btnConnCancel').onclick = closeConnect;
    $('btnConnOk').onclick = doConnect;
    $('connectDialog').addEventListener('click', function (e) { if (e.target === $('connectDialog')) closeConnect(); });
    $('btnViewData').onclick = function () { setView('data'); };
    $('btnViewCurve').onclick = function () { setView('curve'); };
    $('btnDidAdd').onclick = function () {
      var v = ($('didAddInput').value || '').trim();
      var id = parseInt(v, 16);
      if (!(id >= 0 && id <= 0xFFFF)) { toast('请输入 0~0xFFFF 的十六进制 DID', 'err'); return; }
      if (!addDid(id)) { toast('该 DID 已在列表中', ''); return; }
      $('didAddInput').value = '';
      var d = didById(id); if (d) readDid(d);
    };
    $('didAddInput').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); $('btnDidAdd').click(); }
    });
    $('btnDidReadAll').onclick = function () {
      if (!state.diagConnected) { toast('请先在诊断窗口连接', 'err'); return; }
      var i = 0;
      (function next() {
        if (i >= state.dids.length) return;
        readDid(state.dids[i++]).then(function () { setTimeout(next, 60); });
      })();
    };
    $('btnDidRoutine').onclick = function () {
      if (!state.diagConnected) { toast('请先在诊断窗口连接', 'err'); return; }
      Live.udsRoutine(0x0203, 0x01).then(function (res) {
        toast('例程 0x0203 启动成功，返回 ' + UDS.toHex(res), 'ok');
      }).catch(function (err) { toast('例程失败：' + err.message, 'err'); });
    };
    $('didPoll').onchange = function () { startDidPoll(this.checked); };
    $('btnLoadA2l').onclick = function () { $('fileA2l').click(); };
    $('btnLoadHex').onclick = function () { $('fileHex').click(); };
    $('fileA2l').onchange = function () { if (this.files[0]) importA2l(this.files[0]); this.value = ''; };
    $('fileHex').onchange = function () { if (this.files[0]) importHex(this.files[0]); this.value = ''; };
    $('btnImportCfg').onclick = function () { $('fileCfg').click(); };
    $('fileCfg').onchange = function () {
      var f = this.files[0]; this.value = '';
      if (f) askImportMode('导入参数配置', function (mode) { importCfg(f, mode); });
    };
    $('btnExport').onclick = exportCsv;
    $('btnWriteAll').onclick = writeAll;
    $('btnImportMeas').onclick = function () { $('fileMeas').click(); };
    $('fileMeas').onchange = function () {
      var f = this.files[0]; this.value = '';
      if (f) askImportMode('导入测量信号', function (mode) { importMeas(f, mode); });
    };
    $('btnExportMeas').onclick = exportMeas;
    if ($('flashFile')) $('flashFile').onchange = function () { if (this.files[0]) flashPick(this.files[0]); this.value = ''; };
    if ($('btnFlashStart')) $('btnFlashStart').onclick = flashStart;
    if ($('btnImportMeasFile')) $('btnImportMeasFile').onclick = function () { $('fileMeasRec').click(); };
    if ($('fileMeasRec')) $('fileMeasRec').onchange = function () { if (this.files[0]) importMeasureFile(this.files[0]); this.value = ''; };
    document.addEventListener('keydown', function (e) {
      var tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;   // keep native editing
      var mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      if (e.key === 'z' || e.key === 'Z') { e.preventDefault(); histApply(e.shiftKey ? 1 : -1); }
      else if (e.key === 'y' || e.key === 'Y') { e.preventDefault(); histApply(1); }
    });
    if ($('btnReadAll')) $('btnReadAll').onclick = readAll;
    $('calScope').onchange = syncCalFormats;
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      ['calExportDialog', 'dsDialog', 'diagDialog', 'a2lReportDialog', 'importDialog', 'connectDialog'].forEach(function (id) {
        var el = $(id);
        if (el && !el.classList.contains('hidden')) {
          el.classList.add('hidden');
          if (id === 'importDialog') finishImport(null);
        }
      });
    });
    $('btnDsDump').onclick = exportDatasets;
    $('btnDsLoad').onclick = function () { $('dsFile').click(); };
    $('dsFile').onchange = function () { if (this.files[0]) importDatasets(this.files[0]); this.value = ''; };
    $('btnDidExport').onclick = exportDids;
    $('btnDidImport').onclick = function () { $('didFile').click(); };
    $('didFile').onchange = function () { if (this.files[0]) importDids(this.files[0]); this.value = ''; };
    $('btnDatasets').onclick = openDatasets;
    $('btnDsSave').onclick = saveDataset;
    $('btnDsCompare').onclick = compareDatasets;
    $('btnDsExport').onclick = exportDiffCsv;
    $('btnDsClose').onclick = function () { $('dsDialog').classList.add('hidden'); };
    $('btnDsOk').onclick = function () { $('dsDialog').classList.add('hidden'); };
    $('dsDialog').addEventListener('click', function (e) {
      if (e.target === $('dsDialog')) $('dsDialog').classList.add('hidden');
    });
    $('btnExportCal').onclick = openCalExport;
    $('btnCalOk').onclick = doCalExport;
    $('btnCalClose').onclick = function () { $('calExportDialog').classList.add('hidden'); };
    $('btnCalCancel').onclick = function () { $('calExportDialog').classList.add('hidden'); };
    $('calExportDialog').addEventListener('click', function (e) {
      if (e.target === $('calExportDialog')) $('calExportDialog').classList.add('hidden');
    });
    $('btnDiag').onclick = function () { closePopovers(); renderDid(); $('diagDialog').classList.remove('hidden'); };
    $('btnDiagConnect').onclick = diagConnect;
    $('btnDiagDisconnect').onclick = diagDisconnect;
    $('btnDiagClose').onclick = function () { $('diagDialog').classList.add('hidden'); };
    $('btnDiagOk').onclick = function () { $('diagDialog').classList.add('hidden'); };
    $('diagDialog').addEventListener('click', function (e) {
      if (e.target === $('diagDialog')) $('diagDialog').classList.add('hidden');
    });
    $('btnA2lReport').onclick = openA2lReport;
    $('btnReportClose').onclick = function () { $('a2lReportDialog').classList.add('hidden'); };
    $('btnReportOk').onclick = function () { $('a2lReportDialog').classList.add('hidden'); };
    $('a2lReportDialog').addEventListener('click', function (e) {
      if (e.target === $('a2lReportDialog')) $('a2lReportDialog').classList.add('hidden');
    });
    $('btnImportAppend').onclick = function () { finishImport('append'); };
    $('btnImportOverwrite').onclick = function () { finishImport('overwrite'); };
    $('btnImportCancel').onclick = function () { finishImport(null); };
    $('btnImportClose').onclick = function () { finishImport(null); };
    $('importDialog').addEventListener('click', function (e) { if (e.target === $('importDialog')) finishImport(null); });
    $('btnStart').onclick = startPlay;
    $('btnStop').onclick = stopPlay;
    $('selSpeed').onchange = function () { state.speed = this.value === 'all' ? 10 : parseFloat(this.value); };
    $('chkLoop').onchange = function () { state.loop = this.checked; };
    function setCursorMode(mode) {
      state.cursorMode = (state.cursorMode === mode) ? 0 : mode;   // click again = off
      var gph = state.graph;
      gph.cursorMode = state.cursorMode;
      var s0 = gph.viewStart !== null ? gph.viewStart : 0;
      var s1 = gph.viewEnd !== null ? gph.viewEnd : 1;
      if (state.cursorMode === 1) gph.cursors = [s0 + (s1 - s0) * 0.5];
      else if (state.cursorMode === 2) gph.cursors = [s0 + (s1 - s0) * 0.35, s0 + (s1 - s0) * 0.65];
      else gph.cursors = [];
      $('btnCursor1').classList.toggle('active', state.cursorMode === 1);
      $('btnCursor2').classList.toggle('active', state.cursorMode === 2);
      gph.draw();
      updateCursorReadout();
    }
    $('btnCursor1').onclick = function () { setCursorMode(1); };
    $('btnCursor2').onclick = function () { setCursorMode(2); };
    $('btnFit').onclick = function () { state.graph.fitAll(); };
    $('btnFitX').onclick = function () { state.graph.fitX(); };
    $('btnFitY').onclick = function () { state.graph.fitY(); };
    // Fullscreen is a toggle button: label stays "全屏", active state marks it on;
    // clicking again (or Esc) leaves fullscreen. (feedback #4)
    $('btnFullscreen').onclick = function () {
      var p = $('graphicsPanel'), on = !p.classList.contains('focused');
      p.classList.toggle('focused', on);
      document.body.classList.toggle('focus-mode', on);
      this.classList.toggle('active', on);
      setTimeout(function () { state.graph.draw(); }, 30);
    };
    document.querySelectorAll('[data-opt]').forEach(function (c) {
      c.addEventListener('change', function () {
        state.opts[c.dataset.opt] = c.checked;
        if (c.dataset.opt === 'grid') state.graph.showGrid = c.checked;
        state.graph.draw();
        if (c.dataset.opt === 'diff') renderEditor();
      });
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (!$('helpDialog').classList.contains('hidden')) { $('helpDialog').classList.add('hidden'); return; }
        if (!$('connectDialog').classList.contains('hidden')) { closeConnect(); return; }
        closeMenus();
        if ($('graphicsPanel').classList.contains('focused')) $('btnFullscreen').click();
      }
    });
    window.addEventListener('resize', function () { relayoutPanels(); });
    relayoutPanels();
    // persist the working page: flush on a short timer, on hide, and on unload
    setInterval(function () { if (state.dirty) saveSession(true); }, 1500);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden && state.dirty) saveSession(true);
    });
    window.addEventListener('beforeunload', function () { if (state.dirty) saveSession(true); });
    $('btnSaveSession').onclick = function () { saveSession(false); };
    $('btnClearSession').onclick = clearSessions;
    window.INCA = { state: state, calSegment: calSegment, isLittleEndian: isLittleEndian };
    setMode('online');
    // startup is intentionally blank — demo data loads only via About ▾ → 示例数据
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
