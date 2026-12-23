# 架构

Oshawott 将 Agent 核心、浏览器操作、用户界面和页面 DOM 拆成四个组件，组件之间通过 chord 远程对象通信

共享契约位于 `src/contracts/`

| 组件 | 职责 | 运行位置 |
|:-:|:-:|:-:|
| **Engine** | 对话、模型、工具、文件和凭据 | Chromium offscreen 文档；Firefox 事件页 |
| **Broker** | 标签页、页面脚本注入、截图、原生输入和定时唤醒 | Chromium Service Worker；Firefox 事件页 |
| **Panel** | 侧边栏中的对话、设置和文件界面 | Chromium side panel；Firefox sidebar |
| **Page** | 页面工具的 DOM 实现 | 按需注入标签页，其中来自其他网站的 frame 各注入一份 |

## 连接

箭头表示调用方向，连线上是 Port 名称。Firefox 中 Engine 与 Broker 同在事件页，直接在内存中连接

```mermaid
flowchart LR
    Panel["Panel<br/>对话 · 设置 · 文件"]
    Engine["Engine<br/>Harness · 模型 · 工具"]
    Broker["Broker<br/>标签页 · 注入 · CDP · alarm"]
    DB[("IndexedDB<br/>对话 · 文件 · 凭据")]

    subgraph Tab["标签页"]
        Page["Page<br/>DOM 读写"]
    end

    Panel -- "oshawott:panel<br/>Chats · Chat · Settings · Providers" --> Engine
    Engine -- "oshawott:broker<br/>Browser" --> Broker
    Engine -- "oshawott:tab<br/>Page" --> Page
    Broker -. "注入 page.js" .-> Tab
    Broker -. "chrome.debugger（仅 Chromium）<br/>输入 · 对话框 · 网络 · 截图 · 页面代码" .-> Tab
    Engine --- DB
```

## 流程示例

```mermaid
sequenceDiagram
    participant P as Panel
    participant E as Engine
    participant B as Broker
    participant T as Page

    P->>B: ensure-engine 消息
    B->>E: 按需启动（Chromium 创建 offscreen 文档）
    Note over E: 取得 Web Lock，打开存储，Harness resume()
    P->>E: 连接 oshawott:panel，发送提示词
    E->>B: attach(tabId, frameId)
    B->>T: 注入 page.js
    T->>E: 连接 oshawott:tab
    E->>T: outline / click …
    E-->>P: 对话状态随 Durable 更新
```

元素的 ref 以所在文档的前缀开头，Engine 据此把动作发给对应的 frame；frame 内的坐标由外层文档换算成标签页视口的坐标

后台被回收时，Broker 用 alarm `oshawott:wake` 唤醒 Engine，Harness 从最后一次提交继续运行

Chromium 上，页面动作默认由 Page 定位、Broker 通过 CDP 发送可信的鼠标和键盘事件；无法原生输入时退回 Page 的 DOM 事件。Broker 只在有任务运行时保持 debugger 会话，用户在提示条上取消后，本次浏览器会话内不再附加

## Panel 状态与组件

Panel 使用 Vue 3 的 TSX，而不是 SFC：项目由 TypeScript 7 直接执行类型检查，当前 `vue-tsc` 不能消费这一编译器。TSX 同时保留现有 `tsc --noEmit` 和 esbuild 工具链，运行时不需要模板编译或 CSP 禁止的动态代码生成

Transcript 使用 Durable 的 `ConversationTranscript` 合并观察窗口、按需读取更早条目并填补重连缺口。观察窗口不是完整历史，渲染器不得假定它总能看到第一条消息或工具调用
