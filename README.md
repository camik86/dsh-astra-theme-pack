# 主题包 · dsh-theme-pack

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) Web GUI 提供多套可一键切换的主题皮肤，包括黑曜玻璃、东京雨夜、暖调编辑台、QUANTA 仪表等氛围，以及缓慢变化的背景光效。

> 社区插件，不是 DeepSeek 官方产品。

## 功能

- 通过 `ctx.theme.overrideTokens()` 叠加主题颜色，同时适配明暗两套配色。
- 自带壁纸与主题专用样式；支持本地持久化选择，不写死官方主题设置。
- 氛围光效位于独立浮层，不阻塞正常操作。
- 与同作者的工作台插件搭配时，可从工作台切换皮肤；单独安装也可以使用。

## 安装

```text
plugin_manager install_bundle github:camik86/dsh-theme-pack
```

或在终端（profile 按你的环境替换）：

```bash
dsh plugin --profile desktop add github:camik86/dsh-theme-pack
```

包名保持为 `@local/dsh-theme-pack`，便于与当前桌面 profile 中的本地链接安装保持一致；GitHub 安装使用上面的仓库地址即可。

## 兼容性

面向 DSH Desktop/Web 0.3.0-rc.4 的界面与主题服务。DSH 升级后若类名或 token 变化，可能需要更新样式规则。

## 许可

[MIT](LICENSE)；包含的壁纸与图形为本项目美术资源。
