# INCA Like — 网页版 ECU 标定工具

浏览器里运行的 ECU 参数标定工具：离线编辑标定数据文件、在线（XCP）读写 ECU 参数并采集测量信号、诊断（UDS）读写 DID、标定数据导出与 UDS 刷写。纯前端实现（无构建步骤、无框架），PCAN 硬件通过一个本地 Python 桥接入。

## 快速开始

**离线 / demo 在线（推荐，零依赖）**

```bash
cd INCA-Like
python -m http.server 8767
# 浏览器打开 http://127.0.0.1:8767/
```

也可以直接双击 `index.html`。在线模式选 `demo` 即可连接内置 XCP 模拟从站，不需要装任何 Python 包。

**接真实 PCAN**

```bash
pip install -r bridge/requirements.txt    # websockets + python-can
python bridge/manager.py                  # 托管页面 + 按需拉起桥接
```

浏览器里点 Connect → 接口选 `pcan`，填通道（默认 `PCAN_USBBUS1`）、波特率、Master/Slave ID，管理器会自动启动 `bridge/pcan_bridge.py`。PCAN 驱动需安装 PEAK 的 PCAN-Basic。

**示例数据**：从 About ▾ → 示例数据打开虚拟灯光台。开关、亮度、曲线、二维表与测量信号均为合成；参考镜像和模拟从站采用同一组初始字节。

## 功能总览

| 模块 | 入口 | 说明 |
|---|---|---|
| 离线标定 | 导入 A2L + HEX/S19 | 参数树 → 参考页/工作页编辑 → 导出标定数据 |
| 在线标定 | 顶栏 Connect（XCP） | 读写 ECU RAM 参数、50ms 实时采集曲线 |
| 诊断 | 顶栏 诊断（UDS） | DID 读写、例程控制、UDS 刷写；不需要 ECU 支持 XCP |
| 数据集 | About ▾ → 数据集对比 | 工作页快照、应用、两两对比、差异 CSV |
| 测量文件 | About ▾ → 导入测量文件 | ASC / 测量 CSV，时间轴对齐 |

标定通道（XCP）与诊断（UDS）互斥：同一 CAN 通道只能一个会话，连接诊断会先断开标定连接，反之亦然。UDS 是 DID 级访问，不能替代按地址的标定读写。

## 推荐工作流：在线调参 → 一次刷写固化

1. **载入生产用的 S19/HEX**（刷写工具真正吃的基线文件，不是 ECU 里临时的那份）；
2. Connect 连 XCP，逐个/批量写入 RAM 调参，同时看采集曲线或外部测量文件；
3. 调到满意后点**全部回读**：把 ECU 当前值读回工作页对账（"我导出的 = 台架上跑的"），可 `Ctrl+Z` 撤销；
4. `About ▾ → 导出标定数据…` → 范围选**整文件**：以第 1 步的文件为底只替换标定段，保留原有代码段；
5. 用诊断窗口刷写或你现有的刷写工具烧这一次，完成固化。

没有 XCP 的 ECU 走离线路径：A2L + 数据文件 → 改工作页 → 导出标定段 → 刷写。

## UDS 刷写（诊断窗口）

常规刷写流程（ISO 14229）：

```
0x10 编程会话 → 0x27 安全访问（可选） → 0x31 擦除例程（可选）
  → 0x34 请求下载 → 0x36 分块传输（循环） → 0x37 退出传输
```

- 选 HEX / S19 / BIN 后自动解析起始地址与长度（BIN 用「基址」输入框）；
- 两步确认：第一次点「开始刷写」变为「确认刷写」，6 秒内不确认自动取消；
- 块大小按 ECU 返回的 `maxNumberOfBlockLength` 自适应（默认 256 字节），块序号递增回绕；
- `0x78`（responsePending）由桥接层持续等待，不重发请求——擦除/写入耗时的常态；
- 完成后显示 ECU 返回的 32 位累加校验和。

**demo 与真机的差异**：demo ECU 完整实现全部服务（密钥 = 种子 XOR `1A 2B 3C 4D`，擦除 RID `0xFF10`），可端到端演练。接真机时 `0x27` 的 keyFn 与 `0x31` 的擦除 RID 需按目标 ECU 的刷写规范在代码里提供（`app.js` 中 `Live.udsFlash` 的调用参数处），`0x10` 与下载/传输/退出对任何标准 UDS 从站通用。

管理器为每次 PCAN 连接启动一个独占桥接进程。断开完成后可以重新选择协议、速率和 CAN ID。受管桥在客户端离线后退出，启动后 10 秒内没有客户端接入也会退出。

## 在线采集说明

- 读参数：`SHORT_UPLOAD` 按地址读；卡片头的 `ECU` 徽标显示 ECU 当前值，与工作页不同时变橙。
- 写参数使用 `SET_MTA` 和 `DOWNLOAD`。单项与批量写入使用 A2L 数值字节序以及 IDENTICAL 或 LINEAR 转换。卡片的 ECU 徽标由回读更新。
- demo 和 PCAN 都由浏览器用 `SHORT_UPLOAD` 逐信号轮询，与标定操作共用队列。目标扫描周期为 50 ms，实际周期受通信耗时影响。每点使用主机收到响应时的相对时间，每信号保留最近 900 点。
- 当前支持经典 CAN、8 字节 CTO、字节寻址和地址扩展 0。停止采集会取消本地轮询。同步标准 XCP DAQ 和 ECU 事件时间戳尚未实现。

## 数据集与会话

- **数据集**（About ▾ → 数据集对比）：把工作页存成命名快照，按 A2L 隔离，最多 20 份；应用快照自动勾选相关参数；A/B 两两对比列出「不同 / 仅 A 有 / 仅 B 有」与 Δ；`备份全部 / 恢复备份` 打包成 `.json` 归档换机。
- **会话持久化**：工作页修改与选中状态按 A2L 身份自动存到 `localStorage`（编辑后 1.5s、切标签页、关页面时各刷一次），关页面重开自动恢复；最多 5 份，超出淘汰最旧。只存修改值和选中项，从不存 A2L/HEX 文件。

## 离线导出格式

| 格式 | 说明 |
|---|---|
| Intel HEX | 扩展线性地址记录（type 04），标准 32 字节/行，两补校验 |
| Motorola S19 | S0 头（含校验和）+ S3 数据 + S5 计数 + S7 结束，单补校验 |
| 原始 BIN | 从最低地址开始，空洞填 `0xFF`；整文件/整段范围下禁用 |

- 范围三选：仅改动参数（推荐）/ 整个标定段（需已载入数据文件作基线）/ 整文件；
- 缺失不编造：基线没覆盖的字节不会写成 `0x00`，导出报告基线覆盖率；
- 跳过项（地址缺失、值非法等）在对话框列出原因。

## A2L 兼容性

解析器按 ASAP2 语义定位字段而非固定下标：类型按类型表识别、`RECORD_LAYOUT`/`COMPU_METHOD` 用定义表反查、上下限兼容 Simulink 25.x 的占位数字与 `Deposit` 关键字两种排布；支持 `AXIS_PTS` / `AXIS_DESCR`。

A2L 必须是经 `a2ltool` 从 ELF 更新过地址的版本；地址全为 `0x0000` 占位符的原始 Simulink 导出会被拒绝。

导入后查看 `About ▾ → A2L 兼容性报告`：各类对象计数 + 逐条未识别项。遇到不认识的东西如实报出，不猜、不静默错位。

## CURVE / MAP 编辑与测量文件

- VAL_BLK 声明为 CURVE/MAP 时按网格表渲染，单元格直接编辑、改动高亮；「写入 ECU」走整块下载；
- `About ▾ → 导入测量文件`：ASC 日志按 CAN ID 成曲线（默认前两字节大端 u16）、测量 CSV 按列名成曲线；时间轴统一从 0 对齐，可与采集曲线同屏对照。

## 界面与操作

- 三栏：参数树 / 参数编辑区 / Measurement，分隔条拖动调宽（双击复位），标题栏 `‹` 折叠，折叠组合左侧竖栏恢复；
- 曲线：Data / Curve 两视图；单游标（全通道该时刻数值）、双游标（Δt 测距）；滚轮缩放、中键平移、框选放大、ALL/X/Y 复位、全屏（Esc 退出）；
- 编辑：Enter 即写单参数，`Ctrl+Z` / `Ctrl+Shift+Z`（或 `Ctrl+Y`）撤销重做（最多 60 步）；
- 多 A2L：顶栏 chip 切换已导入的多份 A2L，工作页与数据集各自独立；
- `Esc` 关闭任意弹窗；不可用操作一律置灰。

## 文件结构

| 文件 | 职责 |
|---|---|
| `index.html` | 页面骨架：顶栏、模式切换、三栏、全部对话框 |
| `style.css` | 全部样式 |
| `parsers.js` | A2L / Intel HEX / S19 / CSV 解析与值编解码 |
| `xcp.js` | XCP-on-CAN 协议子集 + 浏览器内 demo 从站 + DAQ 订阅 |
| `uds.js` | UDS（ISO 14229）子集 + ISO-TP 分帧 + demo ECU（DID / 安全访问 / 刷写） |
| `exporters.js` | 工作页改动 → Intel HEX / S19 / BIN，校验与覆盖率 |
| `measurefiles.js` | ASC / 测量 CSV 解析，时间轴归零 |
| `live.js` | 会话层：XCP/UDS 连接管理、读写、DAQ、刷写 |
| `graphics.js` | Canvas 曲线：多通道、游标、缩放、框选 |
| `app.js` | 全部界面逻辑：三栏联动、编辑区、数据集、帮助系统 |
| `demo-data.js` | 可重建的合成灯光台数据与 Intel HEX 镜像 |
| `tools/gen-demo.js` | 运行 `node tools/gen-demo.js` 重建公共示例；不读取外部标定文件 |
| `bridge/manager.py` | 本地管理器：托管页面、按需启动/停止 PCAN 桥接（标准库） |
| `bridge/pcan_bridge.py` | WebSocket ↔ PCAN：XCP 转发 + UDS ISO-TP（0x78 等待）+ 采集订阅 |

## 回归测试

CDP 断言脚本位于 `.tmp/`（不入库），针对浏览器实例（`--remote-debugging-port=9223`）逐个运行，共 24 套约 480 项断言，覆盖：解析、编辑、在线读写、采集订阅、UDS/DID、常规刷写流程（含 0x78）、数据集、导出、撤销、持久化、布局与界面细节。

```bash
cd INCA-Like
node sim-bridge-check.js               # 模拟桥验证采集订阅链路
node flash2-check.js                   # 常规刷写流程（0x27/0x31/0x78）
```

## 已知限制

- 真机（PCAN 上的 XCP / UDS）未验证：协议实现按标准来，但需接硬件后确认时序细节；
- 真机刷写的 `0x27` 密钥算法与 `0x31` 擦除 RID 需按 ECU 规范配置；
- 无标准 XCP DAQ list（浏览器经桥发送 `SHORT_UPLOAD` 轮询）；
- A2L 兼容性以 Simulink 生成 + 一份标准布局样本为准，其它工具链导出可能需要补规则；
- 原始数据文件（`.a2l` / `.hex` / `.s19`）不入库；`demo-data.js` 只由合成生成器生成。私有转换请运行 `node tools/convert-local.js input.a2l input.hex /path/outside/checkout/private.js`，输出须为仓库外的新文件。
