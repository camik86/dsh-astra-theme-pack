# 主题包 · dsh-astra-theme-pack

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) Web GUI 提供十套配色皮肤，并附带可选的缓慢漂移氛围光效。皮肤切换面板由同作者的 [dsh-astra-workbench](https://github.com/camik86/dsh-astra-workbench) 工作台提供。

> 社区插件，不是 DeepSeek 官方产品。

## 皮肤

带壁纸的材质主题（四套）：黑曜玻璃、量子星舰、暖咖纸墨、东京雨夜。

纯配色主题（六套）：极光、赛博朋克、樱粉、深海、森林、日落。

每套皮肤都为明暗两种模式分别提供配色，跟随 DSH 的明暗模式切换。

## 功能

- 通过 `ctx.theme.overrideTokens()` 叠加主题配色令牌，为浅色和深色模式分别提供值；不改写官方主题设置，选择保存在浏览器 `localStorage`。
- 四套材质主题自带壁纸与专用样式；另六套只改配色，不加载壁纸。
- 选中皮肤后可在工作台开启或关闭氛围光效。氛围光位于 `shell.overlay` 的独立浮层，根节点禁用指针事件，不阻塞正常操作；由纯 CSS 渐变与位移实现，不逐帧运行 JS。
- 本包管理皮肤状态、注册 `skins` 客户端服务并渲染氛围光层；可见的色卡切换界面在工作台里。请与 `dsh-astra-workbench` 一起安装，只装本包不会出现切换入口。
- 本包不发起网络请求。

## 安装

需要同时安装工作台与主题包（先后均可）。

```text
plugin_manager install_bundle github:camik86/dsh-astra-workbench
plugin_manager install_bundle github:camik86/dsh-astra-theme-pack
```

或在终端（profile 按你的环境替换）：

```bash
dsh plugin --profile desktop add github:camik86/dsh-astra-workbench
dsh plugin --profile desktop add github:camik86/dsh-astra-theme-pack
```

装好后从侧栏图标打开「工作台」，在「主题皮肤」卡片中点击色卡即可切换；「默认」恢复官方配色，选中皮肤后可用开关单独控制氛围光效。

本包包名保持为 `dsh-astra-theme-pack`，与桌面 profile 的本地链接安装以及客户端模块 id 一致；从 GitHub 安装时使用上面的仓库地址即可，并不是用包名作为公开安装地址。

## 兼容性

面向 DSH Desktop/Web 0.3.0-rc.4 的界面与主题服务；在 CLI 0.2.2-rc.5 的隔离 profile 中已验证可安装并进入配置树，未做界面回归。DSH 升级后若类名或 token 变化，可能需要更新样式规则。

## 许可

[MIT](LICENSE)；包含的壁纸与图形为本项目美术资源。
