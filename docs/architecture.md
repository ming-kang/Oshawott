# 架构

Oshawott 将 Agent 核心、浏览器操作、用户界面和页面 DOM 拆成四个组件，组件之间通过 chord 远程对象通信

| 组件 | 职责 | 运行位置 |
|:-:|:-:|:-:|
| **Engine** | 对话、模型、工具、文件和凭据 | Chromium offscreen 文档；Firefox 事件页 |
| **Broker** | 标签页、页面脚本注入、截图、原生输入和定时唤醒 | Chromium Service Worker；Firefox 事件页 |
| **Panel** | 侧边栏中的对话、工作区和设置界面 | Chromium side panel；Firefox sidebar |
| **Page** | 页面工具的 DOM 实现 | 按需注入标签页，其中来自其他网站的 frame 各注入一份 |

## 连接

箭头表示调用方向。Firefox 中 Engine 与 Broker 同在事件页，直接在内存中连接

```mermaid
flowchart LR
    Panel["Panel<br/>对话 · 工作区 · 设置"]
    Engine["Engine<br/>Harness · 模型 · 工具"]
    Broker["Broker<br/>标签页 · 注入 · CDP · alarm"]
    DB[("IndexedDB<br/>对话 · 文件目录 · 凭据")]
    Content[("文件内容<br/>OPFS · IndexedDB")]

    subgraph Tab["标签页"]
        Page["Page<br/>DOM 读写"]
    end

    Panel -- "对话 · 工作区 · 设置 · 模型服务" --> Engine
    Panel -- "上传 · 预览 · 下载" --> Content
    Engine -- "浏览器操作" --> Broker
    Engine -- "页面工具" --> Page
    Broker -. "注入页面脚本" .-> Tab
    Broker -. "chrome.debugger（仅 Chromium）<br/>输入 · 对话框 · 网络 · 截图 · 页面代码" .-> Tab
    Engine --- DB
    Engine --- Content
```

## 设计约束

元素 ref 的文档前缀在浏览器重启后继续递增，避免旧对话中的 ref 很快又指向另一个文档的元素

浏览器会回收后台，之后由 alarm 等事件唤醒，因此后台的事件监听器必须在脚本顶层同步注册

## 工作区

文件内容写入后不再改变，修改文件是写入新内容再改目录，因此 Panel 可以直接读写内容，大文件不经过与 Engine 的连接。只有 Engine 修改目录；没有进入目录的内容（例如中断的上传）在 Engine 下次启动时清理

每条 Bash 命令使用一个新的 Worker，因为 WebAssembly 运行中只能靠结束 Worker 来停止

## Panel 状态与组件

Panel 使用 Vue 3 的 TSX，而不是 SFC：项目由 TypeScript 7 直接执行类型检查，当前 `vue-tsc` 不能消费这一编译器。TSX 同时保留现有 `tsc --noEmit` 和 esbuild 工具链，运行时不需要模板编译或 CSP 禁止的动态代码生成

对话的观察窗口不是完整历史，渲染器不得假定它总能看到第一条消息或工具调用
