<p align="center">
  <img src="static/icons/icon.svg" width="88" alt="">
</p>

<h1 align="center">Oshawott</h1>

水水獭（Oshawott）是基于 [Pi Durable](https://github.com/earendil-works/pi) 的浏览器 Agent 扩展，支持 Chromium 和 Firefox。

- **持续运行**：保存对话、工具调用和任务进度，浏览器重启后继续执行
- **网页操作**：读取页面、批量提取内容、操作元素和管理标签页；结果会说明页面的变化、操作引发的请求和脚本错误，可为修改页面的操作开启确认，也可允许 Agent 在网页中运行代码，每次运行前都会展示代码并等待确认
- **不打扰你浏览**：Agent 在后台标签页中静音工作，多个对话不会同时操作同一个标签页；运行结束后可以一键关闭它留下的标签页
- **交给你操作**：遇到登录、验证码或付款时停下来请你处理，完成后接着执行；对话结束或等你处理时，工具栏图标会提示，也可在设置中开启系统通知
- **以登录身份读取**：Agent 可以直接用你在当前网站的登录身份批量读取接口、保存文件（仅限同源，Cookie 不会发往其他网站）；写请求跟随“操作网页”的确认设置
- **共享工作区**：所有对话共用一个 10 GiB 的工作区，可以上传文件和文件夹、拖放、搜索、预览，在消息中用 `@` 引用文件或打开的标签页；删除的文件保留 7 天
- **引用网页和 PDF**：选中网页文字后右键添加到对话；可以按页读取 PDF 的文字（不含扫描件）
- **Bash 与 Code Mode**：在浏览器内的沙箱中运行 Bash 命令处理文件，运行 JavaScript 处理文件和发起网络请求
- **多种模型**：支持 API Key、账号登录和自定义 OpenAI / Anthropic 兼容端点；已连接的内置服务自动从 [pi.dev](https://pi.dev) 更新模型列表
- **侧边栏界面**：流式 Markdown、浅色 / 深色主题和中英文界面

| 空状态 | 对话 | 对话（深色） | 设置（深色） | 工作区 |
|---|---|---|---|---|
| ![空状态](docs/screenshots/empty-light.png) | ![对话](docs/screenshots/chat-top-light.png) | ![对话（深色）](docs/screenshots/chat-top-dark.png) | ![设置（深色）](docs/screenshots/settings-dark.png) | ![工作区](docs/screenshots/workspace-light.png) |

## 原生输入（Chromium）

Chromium 上，Oshawott 默认通过浏览器的调试接口操作网页，因此能打开悬停菜单、滚动只响应滚轮的列表，并应答网页的对话框。Agent 工作期间浏览器会显示“已开始调试此浏览器”的提示条；点“取消”后，本次浏览器会话改用网页事件，也可以在设置中关闭“通过调试器模拟真实输入”。Firefox 没有这一接口，始终使用网页事件。

## 快速开始

需要 Node.js 26 或更高版本；构建结果位于 `dist/chromium` 和 `dist/firefox`

```sh
npm install
npm run build
```

- **Chromium**：打开 `chrome://extensions`，开启开发者模式，加载 `dist/chromium`
- **Firefox**：打开 `about:debugging#/runtime/this-firefox`，加载 `dist/firefox/manifest.json`

这样加载的 Firefox 扩展在重启后失效。长期使用请从 [GitHub Releases](https://github.com/ming-kang/Oshawott/releases/latest) 下载：Chromium 加载解压的 zip；Firefox 安装经 AMO 签名的 xpi，之后自动更新。详见[分发](docs/distribution.md)。

## 开发

组件边界见[架构](docs/architecture.md)，测试和调试见[开发](docs/development.md)。

## 许可

[MIT](LICENSE)
