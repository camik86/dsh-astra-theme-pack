/**
 * Client 半边：主题皮肤包。
 *
 * 核心做法：**不使用 `ctx.theme.register()`**。
 *   自定义主题 id 不会被写进用户设置，刷新后就回到内置 light/dark —— 用户会以为皮肤没生效。
 *   所以这里用 `ctx.theme.overrideTokens()` 叠一层 token 覆盖层（持久化由我们自己用 localStorage 管），
 *   再把皮肤 id 写到 `<body data-dsh-skin="...">`，附加 CSS（滚动条、选区、body 底色渐变）全挂在那个属性下面。
 *
 * 为什么每个 token 都必须给 `{ light, dark }` 两个值：
 *   覆盖层按当前配色方案挑值。只给一个值，用户一换明暗就会撞上不可读的配色；
 *   运行时 `validateOverrides` 也会直接抛错（见 dsh-client-ui-theme 的 theme 服务实现）。
 *
 * 为什么「氛围光」渲染在 `shell.overlay` 里：
 *   槽位容器是 position:absolute + z-index:20 的浮层，它的直接子元素默认 pointer-events:auto。
 *   我们在根节点上显式写 pointer-events:none，光斑就不会吃掉任何点击。
 *   光斑本身只是纯 CSS 的径向渐变 + transform 漂移，不逐帧跑 JS，也不做网络请求。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-theme-pack',
  factory(require) {
    const React = require('react');
    const ReactDOM = require('react-dom');
    const h = React.createElement;
    const { useState, useEffect, useRef, useCallback } = React;

    // ════════════════════════════════════════════════════════════════
    // 0. 常量
    // ════════════════════════════════════════════════════════════════

    const PACKAGE_ID = '@local/dsh-theme-pack';
    /** locale 命名空间；必须全局唯一，后面注册槽位时用得上。 */
    const NS = 'dsh-theme-pack';
    /** token 覆盖层的身份。同一个 source 重复调用会原地替换旧层，不会越叠越多。 */
    const TOKEN_SOURCE = PACKAGE_ID;
    const STYLE_ID = 'dsh-theme-pack-style';
    /** 持久化 key：皮肤 id / 氛围光开关。前缀按施工说明书统一用 dsh-studio. */
    const SKIN_KEY = 'dsh-studio.skin';
    const AMBIENT_KEY = 'dsh-studio.skin.ambient';
    /** body 上的皮肤属性名：附加 CSS 与启动恢复都依赖它。 */
    const SKIN_ATTR = 'data-dsh-skin';
    const PANEL_WIDTH = 268;
    /** 弹层要盖过应用内所有浮层（shell.overlay 是 z-index:20，设置面板更高）。 */
    const PANEL_Z_INDEX = 2147482000;

    // ════════════════════════════════════════════════════════════════
    // 1. 皮肤定义
    // ════════════════════════════════════════════════════════════════

    /**
     * 覆盖层要改的 token 清单：键名是皮肤调色板里的简写，值是真正的 CSS 变量。
     * 只覆盖「底色 / 表面 / 边框 / 品牌色 / 文字」这几层 ——
     * 成功、警告、错误这些语义色不动，红就该一直是红。
     */
    const TOKEN_MAP = {
      base: '--dsw-alias-bg-base',
      layer1: '--dsw-alias-bg-layer-1',
      layer2: '--dsw-alias-bg-layer-2',
      layer3: '--dsw-alias-bg-layer-3',
      overlay: '--dsw-alias-bg-overlay',
      sidebar: '--dsw-specific-sidebar-fill',
      border1: '--dsw-alias-border-l1',
      border2: '--dsw-alias-border-l2',
      border3: '--dsw-alias-border-l3',
      brand: '--dsw-alias-brand-primary',
      brandFg: '--dsw-alias-label-primary-foreground',
      buttonHover: '--dsw-alias-button-primary-hover',
      label1: '--dsw-alias-label-primary',
      label2: '--dsw-alias-label-secondary',
      label3: '--dsw-alias-label-tertiary',
      link: '--dsw-alias-link',
      hover: '--dsw-alias-interactive-bg-hover',
    };

    /**
     * 把「浅色一份、深色一份」的调色板拼成覆盖层需要的 `{ light, dark }` 对。
     *
     * 任一模式缺失就整条跳过：少覆盖一个 token 只是回落到官方默认色（不会崩），
     * 而传半对进去会直接让 overrideTokens 抛错、整个皮肤都挂掉。
     *
     * @param {Record<string, string>} light 浅色方案下的取值
     * @param {Record<string, string>} dark 深色方案下的取值
     * @returns {Record<string, { light: string, dark: string }>} token 覆盖字典
     */
    function buildTokens(light, dark) {
      const tokens = {};
      for (const [key, variable] of Object.entries(TOKEN_MAP)) {
        if (typeof light[key] !== 'string' || typeof dark[key] !== 'string') continue;
        tokens[variable] = { light: light[key], dark: dark[key] };
      }
      return tokens;
    }

    /**
     * 再补一个由调色板派生出来的 token。
     * 派生值拿不到（调色板缺键）就跳过，保持 overrideTokens 的入参永远成对合法。
     */
    function addDerivedToken(tokens, variable, light, dark) {
      if (typeof light !== 'string' || typeof dark !== 'string') return;
      tokens[variable] = { light, dark };
    }

    /**
     * 定义一套皮肤。
     *
     * @param {object} spec 皮肤规格：
     *   · id      持久化与 data 属性用的稳定标识
     *   · name    { zh, en } 显示名（同时会灌进 locale 词典）
     *   · emoji   侧边栏收起态与色卡上的小图标
     *   · light / dark  两份调色板（键名见 TOKEN_MAP）
     *   · ambient 氛围光斑颜色：light/dark 各三个 rgba
     * @returns {object} 规整后的皮肤
     */
    function assetUrl(rel) {
      if (typeof require === 'function' && typeof require.asset === 'function') {
        return require.asset('plugins/@local/dsh-theme-pack/assets/' + rel);
      }
      return '/plugins/@local/dsh-theme-pack/assets/' + rel;
    }

    function defineSkin(spec) {
      const tokens = buildTokens(spec.light, spec.dark);
      // 聊天输入区、选择器、模块面板这几块「表面」不单列颜色，
      // 直接复用调色板里的邻近层级：少维护三组重复值，也不会漏染某块表面。
      addDerivedToken(tokens, '--dsw-alias-bg-module-platform', spec.light.layer2, spec.dark.layer3);
      addDerivedToken(tokens, '--dsw-specific-input-major', spec.light.layer1, spec.dark.layer2);
      addDerivedToken(tokens, '--dsw-specific-selector', spec.light.layer2, spec.dark.layer2);
      return {
        id: spec.id,
        name: spec.name,
        emoji: spec.emoji,
        ambient: spec.ambient,
        wallpaper: typeof spec.wallpaper === 'string' ? assetUrl(spec.wallpaper) : null,
        customCss: typeof spec.customCss === 'string' ? spec.customCss : '',
        tokens,
      };
    }

    /**
     * 预置皮肤：4 套高定材质主题 + 6 套经典配色。
     *
     * 挑选原则：
     *   · 深色态用低明度底色 + 高饱和品牌色，浅色态把品牌色压暗到 4.5:1 以上的对比度；
     *   · 4 套高定主题附带专属纯 CSS 材质层（玻璃内高光、点阵网格、暖纸影调、聚焦微光），零 JS 帧开销。
     */
    const SKINS = [
      defineSkin({
        id: 'obsidian-glass',
        name: { zh: '黑曜玻璃', en: 'Obsidian Glass' },
        emoji: '💎',
        wallpaper: 'obsidian-glass.jpg',
        light: {
          base: '#f2f4f8', layer1: '#ffffff', layer2: '#e9edf4', layer3: '#ffffff',
          overlay: 'rgba(255, 255, 255, 0.88)', sidebar: '#e7ebf2',
          border1: '#d8dee9', border2: '#c0cadb', border3: '#9aa8bf',
          brand: '#0f172a', brandFg: '#f8fafc', buttonHover: '#1e293b',
          label1: '#0f172a', label2: '#475569', label3: '#64748b',
          link: '#0284c7', hover: 'rgba(15, 23, 42, 0.06)',
        },
        dark: {
          base: '#090a0f', layer1: '#10121a', layer2: '#161924', layer3: '#1d2130',
          overlay: 'rgba(16, 18, 26, 0.84)', sidebar: '#0b0d13',
          border1: 'rgba(255, 255, 255, 0.08)', border2: 'rgba(255, 255, 255, 0.14)', border3: 'rgba(255, 255, 255, 0.24)',
          brand: '#93c5fd', brandFg: '#070b14', buttonHover: '#bfdbfe',
          label1: '#f1f5f9', label2: '#94a3b8', label3: '#64748b',
          link: '#7dd3fc', hover: 'rgba(255, 255, 255, 0.07)',
        },
        ambient: {
          light: ['rgba(148, 163, 184, 0.16)', 'rgba(125, 211, 252, 0.14)', 'rgba(196, 181, 253, 0.10)'],
          dark: ['rgba(147, 197, 253, 0.14)', 'rgba(226, 232, 240, 0.07)', 'rgba(99, 102, 241, 0.11)'],
        },
        customCss: `
body[data-dsh-skin="obsidian-glass"] .dshwb-card,
body[data-dsh-skin="obsidian-glass"] .dsh-theme-panel {
  backdrop-filter: blur(16px) saturate(140%);
  -webkit-backdrop-filter: blur(16px) saturate(140%);
  box-shadow: inset 0 1px 0 rgba(255,255,255,0.45), 0 8px 28px rgba(15,23,42,0.06);
}
body[data-dsh-skin="obsidian-glass"][data-ds-dark-theme] .dshwb-card,
body[data-dsh-skin="obsidian-glass"][data-ds-dark-theme] .dsh-theme-panel {
  background: linear-gradient(180deg, rgba(255,255,255,0.045), rgba(255,255,255,0.015));
  box-shadow: inset 0 1px 0 rgba(255,255,255,0.10), 0 12px 32px rgba(0,0,0,0.42);
}
body[data-dsh-skin="obsidian-glass"][data-ds-dark-theme] .dshwb-hero {
  background: radial-gradient(640px 220px at 12% 0%, rgba(147,197,253,0.12), transparent 70%), linear-gradient(180deg, rgba(255,255,255,0.05), rgba(255,255,255,0.015));
  box-shadow: inset 0 1px 0 rgba(255,255,255,0.12);
}
body[data-dsh-skin="obsidian-glass"][data-ds-dark-theme] pre,
body[data-dsh-skin="obsidian-glass"][data-ds-dark-theme] code {
  border-color: rgba(255,255,255,0.09);
}
body[data-dsh-skin="obsidian-glass"][data-ds-dark-theme] [data-composer-card]:focus-within,
body[data-dsh-skin="obsidian-glass"][data-ds-dark-theme] textarea:focus {
  box-shadow: 0 0 0 1px rgba(147,197,253,0.42), 0 0 22px rgba(56,189,248,0.12);
}
`,
      }),
      defineSkin({
        id: 'quanta-hud',
        name: { zh: '量子星舰', en: 'Quanta HUD' },
        emoji: '🛸',
        wallpaper: 'quanta-hud.jpg',
        light: {
          base: '#eef4f8', layer1: '#f8fbfd', layer2: '#e4eef5', layer3: '#ffffff',
          overlay: 'rgba(248, 251, 253, 0.92)', sidebar: '#e2ecf3',
          border1: '#c5d8e6', border2: '#9ec0d8', border3: '#6ba0c4',
          brand: '#0369a1', brandFg: '#f0f9ff', buttonHover: '#075985',
          label1: '#082032', label2: '#33546d', label3: '#587890',
          link: '#0284c7', hover: 'rgba(3, 105, 161, 0.08)',
        },
        dark: {
          base: '#060b14', layer1: '#0b1322', layer2: '#101c31', layer3: '#152540',
          overlay: 'rgba(11, 19, 34, 0.90)', sidebar: '#050911',
          border1: 'rgba(56, 189, 248, 0.16)', border2: 'rgba(56, 189, 248, 0.28)', border3: 'rgba(56, 189, 248, 0.46)',
          brand: '#38bdf8', brandFg: '#03131f', buttonHover: '#7dd3fc',
          label1: '#e6f4ff', label2: '#94b8d7', label3: '#6082a3',
          link: '#38bdf8', hover: 'rgba(56, 189, 248, 0.10)',
        },
        ambient: {
          light: ['rgba(14, 165, 233, 0.13)', 'rgba(99, 102, 241, 0.09)', 'rgba(6, 182, 212, 0.11)'],
          dark: ['rgba(56, 189, 248, 0.16)', 'rgba(34, 211, 238, 0.10)', 'rgba(59, 130, 246, 0.13)'],
        },
        customCss: `
body[data-dsh-skin="quanta-hud"] [data-dsh-workbench] {
  background-image: radial-gradient(rgba(3,105,161,0.13) 1px, transparent 1px);
  background-size: 22px 22px;
}
body[data-dsh-skin="quanta-hud"][data-ds-dark-theme] [data-dsh-workbench] {
  background-image: radial-gradient(rgba(56,189,248,0.13) 1px, transparent 1px);
  background-size: 22px 22px;
}
body[data-dsh-skin="quanta-hud"][data-ds-dark-theme] .dshwb-card,
body[data-dsh-skin="quanta-hud"][data-ds-dark-theme] .dsh-theme-panel {
  background: linear-gradient(180deg, rgba(16,28,49,0.88), rgba(9,16,30,0.92));
  box-shadow: inset 0 1px 0 rgba(56,189,248,0.28), 0 8px 26px rgba(0,0,0,0.45);
}
body[data-dsh-skin="quanta-hud"][data-ds-dark-theme] .dshwb-hero {
  background: linear-gradient(135deg, rgba(56,189,248,0.12), rgba(11,19,34,0.90) 55%, rgba(99,102,241,0.10));
  border-color: rgba(56,189,248,0.32);
  box-shadow: inset 0 1px 0 rgba(125,211,252,0.35), 0 0 28px rgba(56,189,248,0.08);
}
body[data-dsh-skin="quanta-hud"][data-ds-dark-theme] pre {
  border-left: 2px solid rgba(56,189,248,0.55) !important;
}
body[data-dsh-skin="quanta-hud"][data-ds-dark-theme] [data-composer-card]:focus-within {
  box-shadow: 0 0 0 1px rgba(56,189,248,0.55), 0 0 24px rgba(56,189,248,0.16);
}
`,
      }),
      defineSkin({
        id: 'editorial-warm',
        name: { zh: '暖咖纸墨', en: 'Editorial Warm' },
        emoji: '☕',
        wallpaper: 'editorial-warm.jpg',
        light: {
          base: '#f6f1e9', layer1: '#fcf9f3', layer2: '#eee6d9', layer3: '#ffffff',
          overlay: '#faf6ef', sidebar: '#ece4d7',
          border1: '#dfd5c5', border2: '#cbbda8', border3: '#b09e85',
          brand: '#b85332', brandFg: '#fffaf5', buttonHover: '#9a4326',
          label1: '#26201a', label2: '#635648', label3: '#8a7b6a',
          link: '#b85332', hover: 'rgba(184, 83, 50, 0.08)',
        },
        dark: {
          base: '#171412', layer1: '#201c19', layer2: '#292420', layer3: '#332d27',
          overlay: '#1d1916', sidebar: '#13110f',
          border1: '#352e28', border2: '#4a4038', border3: '#63564b',
          brand: '#de8362', brandFg: '#1f0f09', buttonHover: '#ea9b7e',
          label1: '#f2eae1', label2: '#bfb1a2', label3: '#8e8071',
          link: '#e49374', hover: 'rgba(222, 131, 98, 0.11)',
        },
        ambient: {
          light: ['rgba(217, 119, 87, 0.12)', 'rgba(214, 179, 132, 0.14)', 'rgba(180, 130, 90, 0.08)'],
          dark: ['rgba(222, 131, 98, 0.12)', 'rgba(180, 130, 86, 0.09)', 'rgba(245, 198, 145, 0.06)'],
        },
        customCss: `
body[data-dsh-skin="editorial-warm"] .dshwb-card,
body[data-dsh-skin="editorial-warm"] .dsh-theme-panel {
  box-shadow: inset 0 1px 0 rgba(255,250,242,0.7), 0 4px 16px rgba(68,48,30,0.06);
}
body[data-dsh-skin="editorial-warm"][data-ds-dark-theme] .dshwb-card,
body[data-dsh-skin="editorial-warm"][data-ds-dark-theme] .dsh-theme-panel {
  background: linear-gradient(180deg, rgba(255,238,220,0.03), rgba(255,238,220,0.01));
  box-shadow: inset 0 1px 0 rgba(255,230,204,0.07), 0 8px 24px rgba(0,0,0,0.32);
}
body[data-dsh-skin="editorial-warm"][data-ds-dark-theme] .dshwb-hero {
  background: radial-gradient(600px 200px at 85% 0%, rgba(222,131,98,0.12), transparent 65%), linear-gradient(180deg, rgba(255,240,224,0.035), rgba(255,240,224,0.01));
}
body[data-dsh-skin="editorial-warm"][data-ds-dark-theme] [data-composer-card]:focus-within {
  box-shadow: 0 0 0 1px rgba(222,131,98,0.45), 0 0 18px rgba(222,131,98,0.10);
}
`,
      }),
      defineSkin({
        id: 'tokyo-rain',
        name: { zh: '东京雨夜', en: 'Tokyo Rain' },
        emoji: '🌧️',
        wallpaper: 'tokyo-rain.jpg',
        light: {
          base: '#f1f3fa', layer1: '#fafbff', layer2: '#e6eaf6', layer3: '#ffffff',
          overlay: 'rgba(250, 251, 255, 0.90)', sidebar: '#e4e8f5',
          border1: '#cfd6ec', border2: '#b0bce0', border3: '#8a9cd0',
          brand: '#4f46e5', brandFg: '#ffffff', buttonHover: '#4338ca',
          label1: '#151933', label2: '#49527a', label3: '#707aa3',
          link: '#0284c7', hover: 'rgba(79, 70, 229, 0.08)',
        },
        dark: {
          base: '#0c0f1d', layer1: '#13182d', layer2: '#1a213d', layer3: '#222b4d',
          overlay: 'rgba(19, 24, 45, 0.88)', sidebar: '#090c18',
          border1: 'rgba(129, 140, 248, 0.16)', border2: 'rgba(129, 140, 248, 0.28)', border3: 'rgba(232, 121, 169, 0.42)',
          brand: '#60a5fa', brandFg: '#070c1a', buttonHover: '#93c5fd',
          label1: '#edf1ff', label2: '#a4b0d6', label3: '#7380ad',
          link: '#f472b6', hover: 'rgba(96, 165, 250, 0.10)',
        },
        ambient: {
          light: ['rgba(99, 102, 241, 0.13)', 'rgba(236, 72, 153, 0.10)', 'rgba(56, 189, 248, 0.12)'],
          dark: ['rgba(56, 189, 248, 0.15)', 'rgba(232, 121, 169, 0.13)', 'rgba(99, 102, 241, 0.15)'],
        },
        customCss: `
body[data-dsh-skin="tokyo-rain"][data-ds-dark-theme] .dshwb-card,
body[data-dsh-skin="tokyo-rain"][data-ds-dark-theme] .dsh-theme-panel {
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  background: linear-gradient(165deg, rgba(26,33,61,0.82), rgba(15,20,38,0.88));
  box-shadow: inset 0 1px 0 rgba(147,197,253,0.18), 0 10px 28px rgba(4,6,18,0.52);
}
body[data-dsh-skin="tokyo-rain"][data-ds-dark-theme] .dshwb-hero {
  background: radial-gradient(520px 220px at 8% 0%, rgba(56,189,248,0.16), transparent 68%), radial-gradient(480px 220px at 92% 100%, rgba(232,121,169,0.14), transparent 68%), rgba(19,24,45,0.86);
  border-color: rgba(129,140,248,0.28);
}
body[data-dsh-skin="tokyo-rain"][data-ds-dark-theme] [data-composer-card]:focus-within {
  box-shadow: 0 0 0 1px rgba(96,165,250,0.48), 0 0 24px rgba(232,121,169,0.14);
}
`,
      }),
      defineSkin({
        id: 'aurora',
        name: { zh: '极光', en: 'Aurora' },
        emoji: '🌌',
        light: {
          base: '#eef6ff', layer1: '#ffffff', layer2: '#e7f2fd', layer3: '#ffffff',
          overlay: '#f6faff', sidebar: '#e1eefc',
          border1: '#cfe2f4', border2: '#aecde9', border3: '#8db6dc',
          brand: '#0e7490', brandFg: '#ffffff', buttonHover: '#0b5c73',
          label1: '#0b1b2b', label2: '#3f6280', label3: '#5f82a0',
          link: '#0e7490', hover: 'rgba(14, 116, 144, 0.08)',
        },
        dark: {
          base: '#0b1220', layer1: '#111c30', layer2: '#16243c', layer3: '#1b2c47',
          overlay: '#0e1830', sidebar: '#08101d',
          border1: '#1e3350', border2: '#2b4770', border3: '#3a5c8a',
          brand: '#6ee7ff', brandFg: '#04121a', buttonHover: '#9af0ff',
          label1: '#eaf6ff', label2: '#a9c6e6', label3: '#7f9dc0',
          link: '#7dd3fc', hover: 'rgba(110, 231, 255, 0.10)',
        },
        ambient: {
          light: ['rgba(56, 189, 248, 0.16)', 'rgba(167, 139, 250, 0.14)', 'rgba(110, 231, 255, 0.12)'],
          dark: ['rgba(110, 231, 255, 0.17)', 'rgba(167, 139, 250, 0.15)', 'rgba(56, 189, 248, 0.11)'],
        },
      }),
      defineSkin({
        id: 'cyberpunk',
        name: { zh: '赛博朋克', en: 'Cyberpunk' },
        emoji: '🌃',
        light: {
          base: '#fdf3fb', layer1: '#ffffff', layer2: '#f9e9f6', layer3: '#ffffff',
          overlay: '#fff8fe', sidebar: '#f6e2f1',
          border1: '#f0c9e4', border2: '#e3a9d2', border3: '#cf7db8',
          brand: '#c0268a', brandFg: '#ffffff', buttonHover: '#9d1e6f',
          label1: '#2b0b25', label2: '#6d2b5f', label3: '#8f5a80',
          link: '#0e7490', hover: 'rgba(192, 38, 138, 0.09)',
        },
        dark: {
          base: '#10061a', layer1: '#1a0b2e', layer2: '#241040', layer3: '#2d1450',
          overlay: '#170a28', sidebar: '#0b0414',
          border1: '#3b1b63', border2: '#5b2a91', border3: '#7a3fb5',
          brand: '#ff2e97', brandFg: '#1a0010', buttonHover: '#ff5fae',
          label1: '#ffe6f7', label2: '#d9a9e8', label3: '#a87ccb',
          link: '#00e5ff', hover: 'rgba(255, 46, 151, 0.10)',
        },
        ambient: {
          light: ['rgba(232, 121, 249, 0.16)', 'rgba(34, 211, 238, 0.13)', 'rgba(255, 46, 151, 0.10)'],
          dark: ['rgba(255, 46, 151, 0.16)', 'rgba(0, 229, 255, 0.13)', 'rgba(168, 85, 247, 0.14)'],
        },
      }),
      defineSkin({
        id: 'sakura',
        name: { zh: '樱粉', en: 'Sakura' },
        emoji: '🌸',
        light: {
          base: '#fff7fa', layer1: '#ffffff', layer2: '#fff0f6', layer3: '#ffffff',
          overlay: '#fffafc', sidebar: '#ffe9f2',
          border1: '#fbd7e5', border2: '#f5b6d0', border3: '#ee8fba',
          brand: '#be185d', brandFg: '#ffffff', buttonHover: '#9d174d',
          label1: '#2b0d19', label2: '#7a3a52', label3: '#9c6478',
          link: '#be185d', hover: 'rgba(190, 24, 93, 0.08)',
        },
        dark: {
          base: '#1a1014', layer1: '#24161d', layer2: '#2e1c25', layer3: '#38222d',
          overlay: '#201318', sidebar: '#140c10',
          border1: '#4a2b38', border2: '#6b3f51', border3: '#8a5468',
          brand: '#f472b6', brandFg: '#2a0a18', buttonHover: '#f993c8',
          label1: '#ffeaf3', label2: '#e3b6c8', label3: '#b98a9c',
          link: '#f9a8d4', hover: 'rgba(244, 114, 182, 0.12)',
        },
        ambient: {
          light: ['rgba(251, 113, 133, 0.14)', 'rgba(244, 114, 182, 0.14)', 'rgba(196, 181, 253, 0.12)'],
          dark: ['rgba(244, 114, 182, 0.15)', 'rgba(192, 132, 252, 0.12)', 'rgba(251, 113, 133, 0.10)'],
        },
      }),
      defineSkin({
        id: 'deepsea',
        name: { zh: '深海', en: 'Deep sea' },
        emoji: '🌊',
        light: {
          base: '#f0f9ff', layer1: '#ffffff', layer2: '#e6f4fb', layer3: '#ffffff',
          overlay: '#f5fbff', sidebar: '#ddf0fa',
          border1: '#c7e4f2', border2: '#9ccfe6', border3: '#6cb5d6',
          brand: '#0e7490', brandFg: '#ffffff', buttonHover: '#0b5c73',
          label1: '#06202e', label2: '#35586b', label3: '#587a8d',
          link: '#0e7490', hover: 'rgba(14, 116, 144, 0.08)',
        },
        dark: {
          base: '#07131f', layer1: '#0c1f31', layer2: '#112a41', layer3: '#163552',
          overlay: '#0a1a2b', sidebar: '#04101a',
          border1: '#16374f', border2: '#225172', border3: '#2f6b94',
          brand: '#22d3ee', brandFg: '#03212b', buttonHover: '#67e8f9',
          label1: '#e0f7ff', label2: '#9cc6d9', label3: '#6f9cb2',
          link: '#67e8f9', hover: 'rgba(34, 211, 238, 0.10)',
        },
        ambient: {
          light: ['rgba(34, 211, 238, 0.18)', 'rgba(59, 130, 246, 0.13)', 'rgba(14, 165, 233, 0.10)'],
          dark: ['rgba(34, 211, 238, 0.13)', 'rgba(59, 130, 246, 0.14)', 'rgba(20, 184, 166, 0.10)'],
        },
      }),
      defineSkin({
        id: 'forest',
        name: { zh: '森林', en: 'Forest' },
        emoji: '🌲',
        light: {
          base: '#f4fbf7', layer1: '#ffffff', layer2: '#eaf7ef', layer3: '#ffffff',
          overlay: '#f7fdf9', sidebar: '#e3f5ea',
          border1: '#cceddb', border2: '#a4dcc0', border3: '#77c7a2',
          brand: '#047857', brandFg: '#ffffff', buttonHover: '#065f46',
          label1: '#0c2419', label2: '#37614c', label3: '#5a846c',
          link: '#047857', hover: 'rgba(4, 120, 87, 0.08)',
        },
        dark: {
          base: '#0c1512', layer1: '#13211c', layer2: '#1a2c25', layer3: '#22382f',
          overlay: '#0f1b17', sidebar: '#09120e',
          border1: '#22402f', border2: '#325c45', border3: '#467a5c',
          brand: '#34d399', brandFg: '#04221a', buttonHover: '#6ee7b7',
          label1: '#e6fff4', label2: '#a7d9c0', label3: '#79ac93',
          link: '#6ee7b7', hover: 'rgba(52, 211, 153, 0.10)',
        },
        ambient: {
          light: ['rgba(52, 211, 153, 0.15)', 'rgba(163, 230, 53, 0.10)', 'rgba(20, 184, 166, 0.10)'],
          dark: ['rgba(52, 211, 153, 0.15)', 'rgba(132, 204, 22, 0.09)', 'rgba(20, 184, 166, 0.11)'],
        },
      }),
      defineSkin({
        id: 'sunset',
        name: { zh: '日落', en: 'Sunset' },
        emoji: '🌇',
        light: {
          base: '#fff8f1', layer1: '#ffffff', layer2: '#fff1e4', layer3: '#ffffff',
          overlay: '#fffaf5', sidebar: '#ffeedd',
          border1: '#f8dcc4', border2: '#f0bd95', border3: '#e59a6a',
          brand: '#c2410c', brandFg: '#ffffff', buttonHover: '#9a3412',
          label1: '#2b1408', label2: '#7a4a2b', label3: '#9c6a48',
          link: '#c2410c', hover: 'rgba(194, 65, 12, 0.08)',
        },
        dark: {
          base: '#1a0f0a', layer1: '#26170f', layer2: '#322017', layer3: '#3f2a1e',
          overlay: '#21130c', sidebar: '#150c07',
          border1: '#4a2c1d', border2: '#6b3f28', border3: '#8c5535',
          brand: '#fb923c', brandFg: '#2a1003', buttonHover: '#fdba74',
          label1: '#fff2e6', label2: '#e6b894', label3: '#b98d6c',
          link: '#fdba74', hover: 'rgba(251, 146, 60, 0.12)',
        },
        ambient: {
          light: ['rgba(251, 146, 60, 0.16)', 'rgba(244, 63, 94, 0.11)', 'rgba(250, 204, 21, 0.10)'],
          dark: ['rgba(251, 146, 60, 0.17)', 'rgba(244, 63, 94, 0.13)', 'rgba(250, 204, 21, 0.08)'],
        },
      }),
    ];

    /** 按 id 找皮肤；找不到返回 null（= 官方默认配色）。 */
    function findSkin(id) {
      if (typeof id !== 'string') return null;
      for (const skin of SKINS) if (skin.id === id) return skin;
      return null;
    }

    /** 取皮肤某个 token 的 light/dark 值；皮肤未覆盖该 token 时给一组中性兜底，避免卡片预览裂开。 */
    function tokenOf(skin, variable) {
      const pair = skin.tokens[variable];
      if (pair !== undefined) return pair;
      return { light: '#9ca3af', dark: '#4b5563' };
    }

    // ════════════════════════════════════════════════════════════════
    // 2. 词典（皮肤名从 SKINS 里自动生成，避免两处维护）
    // ════════════════════════════════════════════════════════════════

    const BASE_ZH = {
      'entry.label': '皮肤',
      'panel.title': '主题皮肤',
      'panel.hint': '点一下立即生效，刷新后仍会保留。',
      'ambient': '氛围光效',
      'close': '关闭',
      'title.switch': '切换主题皮肤',
      'skin.default': '默认',
      'card.current': '当前',
      // 设置页（设置 → 外观）：皮肤不再挤在侧边栏底部，而是有自己的整页。
      'settings.label': '外观',
      'settings.title': '主题皮肤',
      'settings.desc': '挑一套配色，整个界面立刻换装。选择记在本机，刷新后仍然生效。',
      'settings.ambientHint': '氛围光效会在界面底层铺几团缓慢漂移的光晕；只影响观感，不挡点击。',
    };

    const BASE_EN = {
      'entry.label': 'Skin',
      'panel.title': 'Theme skins',
      'panel.hint': 'Changes apply instantly and are remembered after reload.',
      'ambient': 'Ambient glow',
      'close': 'Close',
      'title.switch': 'Switch theme skin',
      'skin.default': 'Default',
      'card.current': 'Current',
      'settings.label': 'Appearance',
      'settings.title': 'Theme skins',
      'settings.desc': 'Pick a palette and the whole interface re-skins instantly. Your choice is remembered after reload.',
      'settings.ambientHint': 'The ambient glow drifts a few soft light patches under the interface. Visual only; it never blocks clicks.',
    };

    const zh = { ...BASE_ZH };
    const en = { ...BASE_EN };
    for (const skin of SKINS) {
      zh['skin.' + skin.id] = skin.name.zh;
      en['skin.' + skin.id] = skin.name.en;
    }

    // ════════════════════════════════════════════════════════════════
    // 3. 持久化（隐私模式下 localStorage 会抛，全部包 try/catch）
    // ════════════════════════════════════════════════════════════════

    function readStored(key) {
      try {
        return window.localStorage.getItem(key);
      } catch {
        return null;
      }
    }

    function writeStored(key, value) {
      try {
        window.localStorage.setItem(key, value);
      } catch {
        /* 隐私模式 / 配额满：这一轮记不住就算了，不影响本次会话 */
      }
    }

    function clearStored(key) {
      try {
        window.localStorage.removeItem(key);
      } catch {
        /* 同上 */
      }
    }

    /** 读回上次选的皮肤；存着的是已下线的 id 时按「默认」处理，不要卡在坏状态。 */
    function readStoredSkin() {
      const stored = readStored(SKIN_KEY);
      if (stored === null) return null;
      return findSkin(stored) === null ? null : stored;
    }

    /** 氛围光默认开；只有明确存了 'off' 才算关。 */
    function readStoredAmbient() {
      return readStored(AMBIENT_KEY) !== 'off';
    }

    // ════════════════════════════════════════════════════════════════
    // 4. 模块级状态（两个槽位组件共享）
    // ════════════════════════════════════════════════════════════════

    /**
     * 当前皮肤状态。
     * 每次变化都换成一个**新对象**：React 的 setState 靠引用相等判断要不要重渲染。
     */
    let state = { skinId: null, ambient: true };
    const skinListeners = new Set();

    /** apply 时填进来的宿主服务；组件只在 apply 之后才会渲染，因此这里一定是就绪的。 */
    const runtime = { ctx: null, theme: null };
    /** 当前 token 覆盖层的 disposer；换皮肤时先撤旧的，避免留下半层颜色。 */
    let disposeTokens = null;

    function getSkinState() {
      return state;
    }

    function emitSkinChange() {
      for (const listener of [...skinListeners]) {
        try {
          listener();
        } catch (error) {
          // 单个订阅者崩掉不能连累其他订阅者（比如按钮挂了，氛围层还得跟着换色）
          console.warn('[dsh-theme-pack] 皮肤状态订阅回调出错', error);
        }
      }
    }

    function subscribeSkin(listener) {
      skinListeners.add(listener);
      return () => {
        skinListeners.delete(listener);
      };
    }

    /** 组件侧的订阅：状态在模块作用域，不需要 Provider 层层传。 */
    function useSkinState() {
      const [snapshot, setSnapshot] = useState(getSkinState);
      useEffect(() => subscribeSkin(() => setSnapshot(getSkinState())), []);
      return snapshot;
    }

    /** 当前是浅色还是深色方案；读 theme 快照的 active.colorScheme，拿不到时按深色兜底。 */
    function readColorScheme() {
      try {
        const snapshot = runtime.theme.getTheme();
        return snapshot.active.colorScheme === 'light' ? 'light' : 'dark';
      } catch {
        return 'dark';
      }
    }

    /**
     * 氛围光要和 token 一样跟着明暗切换换色，所以必须知道当前配色方案。
     *
     * 覆盖层本身不会改变 `colorScheme`（它只换 token 值），
     * 但用户手动切明暗时快照会变 —— 这里只读快照、不写任何设置。
     */
    function useColorScheme() {
      const [scheme, setScheme] = useState(readColorScheme);
      useEffect(() => {
        const ctx = runtime.ctx;
        if (ctx === null) return undefined;
        const off = ctx.on('theme/change', () => setScheme(readColorScheme()));
        return () => {
          if (typeof off === 'function') off();
        };
      }, []);
      return scheme;
    }

    // ════════════════════════════════════════════════════════════════
    // 5. 应用到 DOM（token 覆盖层 + body 属性 + 持久化）
    // ════════════════════════════════════════════════════════════════

    /** 撤掉当前 token 覆盖层；重复调用安全。 */
    function disposeTokenLayer() {
      if (disposeTokens === null) return;
      const dispose = disposeTokens;
      disposeTokens = null;
      try {
        dispose();
      } catch (error) {
        console.warn('[dsh-theme-pack] 撤掉 token 覆盖层失败', error);
      }
    }

    /**
     * 切换皮肤的唯一入口。
     *
     * @param {string|null} id 皮肤 id；null 表示回到官方默认配色
     * @param {boolean} persist 是否写入 localStorage（启动恢复时不写，避免回写旧值）
     */
    function applySkinToDom(id, persist) {
      const skin = findSkin(id);
      const nextId = skin === null ? null : skin.id;

      disposeTokenLayer();

      if (skin !== null && runtime.theme !== null) {
        try {
          disposeTokens = runtime.theme.overrideTokens(TOKEN_SOURCE, skin.tokens);
        } catch (error) {
          // token 校验失败时宁可回到默认配色，也不要让界面停在半套皮肤上
          console.warn('[dsh-theme-pack] 应用皮肤 token 失败，已回到默认配色', error);
          disposeTokens = null;
        }
      }

      // 附加 CSS（滚动条、选区、body 渐变）全挂在 data-dsh-skin 上；
      // 选「默认」时属性一并删掉，界面立刻回到官方样式。
      try {
        if (nextId === null) document.body.removeAttribute(SKIN_ATTR);
        else document.body.setAttribute(SKIN_ATTR, nextId);
      } catch {
        /* body 还没挂上时忽略：apply 之后组件才会渲染，这时不会发生 */
      }

      if (persist) {
        if (nextId === null) clearStored(SKIN_KEY);
        else writeStored(SKIN_KEY, nextId);
      }

      state = { skinId: nextId, ambient: state.ambient };
      emitSkinChange();
    }

    /** 氛围光开关；只影响光斑层，不动 token。 */
    function setAmbientEnabled(enabled) {
      const next = enabled === true;
      if (state.ambient === next) return;
      if (next) clearStored(AMBIENT_KEY);
      else writeStored(AMBIENT_KEY, 'off');
      state = { skinId: state.skinId, ambient: next };
      emitSkinChange();
    }

    // ════════════════════════════════════════════════════════════════
    // 6. 颜色小工具 + 附加样式表
    // ════════════════════════════════════════════════════════════════

    /** 给 #rrggbb 加透明度；不是六位 hex 就原样返回（渐变自己会兜底）。 */
    function withAlpha(hex, alpha) {
      const match = /^#([0-9a-fA-F]{6})$/.exec(String(hex));
      if (match === null) return hex;
      const value = Number.parseInt(match[1], 16);
      const r = (value >> 16) & 255;
      const g = (value >> 8) & 255;
      const b = value & 255;
      return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + alpha + ')';
    }

    /**
     * 每套皮肤在 body 上留一层很淡的底色渐变。
     *
     * 说明：应用主体的 frame 自带不透明底色，这层渐变大多数时候被盖住，
     * 但在标题栏留白、窗口圆角等边缘处会透出来 —— 作为「换皮肤了」的第一眼信号。
     * 明暗两套各写一份，跟随官方 `body[data-ds-dark-theme]` 属性切换。
     */
    const SKIN_BODY_CSS = SKINS.map(function (skin) {
      const base = tokenOf(skin, '--dsw-alias-bg-base');
      const brand = tokenOf(skin, '--dsw-alias-brand-primary');
      const lightWash = 'radial-gradient(1100px 620px at 10% -10%, ' + withAlpha(brand.light, 0.16)
        + ', transparent 62%), radial-gradient(900px 600px at 96% 0%, ' + withAlpha(brand.light, 0.12)
        + ', transparent 58%)';
      const darkWash = 'radial-gradient(1100px 620px at 10% -10%, ' + withAlpha(brand.dark, 0.18)
        + ', transparent 62%), radial-gradient(900px 600px at 96% 0%, ' + withAlpha(brand.dark, 0.14)
        + ', transparent 58%)';
      return ''
        + 'body[' + SKIN_ATTR + '="' + skin.id + '"]{\n'
        + '  background-color: ' + base.light + ';\n'
        + '  background-image: ' + lightWash + ';\n'
        + '  background-attachment: fixed;\n'
        + '}\n'
        + 'body[' + SKIN_ATTR + '="' + skin.id + '"][data-ds-dark-theme]{\n'
        + '  background-color: ' + base.dark + ';\n'
        + '  background-image: ' + darkWash + ';\n'
        + '  background-attachment: fixed;\n'
        + '}\n';
    }).join('\n');

    /**
     * 不随皮肤变化的样式：细滚动条、选区、我们自己的按钮/面板/光斑。
     *
     * 所有类名都带 dsh-theme- / dsh-skin- 前缀，绝不碰别的插件的类和 DOM。
     */
    const BASE_CSS = `
/* ── 细滚动条：只改形状，颜色仍走 token，明暗和皮肤都会自动跟上 ── */
body::-webkit-scrollbar,
body ::-webkit-scrollbar{width:8px;height:8px}
body::-webkit-scrollbar-track,
body ::-webkit-scrollbar-track{background:transparent}
body::-webkit-scrollbar-thumb,
body ::-webkit-scrollbar-thumb{
  background:var(--dsw-alias-border-l2);border-radius:8px;
  border:2px solid transparent;background-clip:content-box;
}
body::-webkit-scrollbar-thumb:hover,
body ::-webkit-scrollbar-thumb:hover{
  background:var(--dsw-alias-border-l3);background-clip:content-box;
}

/* ── 选区用皮肤品牌色（只在皮肤生效时接管，默认主题保持官方样式） ── */
body[${SKIN_ATTR}]::selection,
body[${SKIN_ATTR}] ::selection{
  background:var(--dsw-alias-brand-primary);
  color:var(--dsw-alias-label-primary-foreground);
}

/* body 本身的底色过渡，让切皮肤时不至于硬闪 */
body{transition:background-color 260ms ease}

/* ── 侧边栏里的入口按钮 ── */
.dsh-theme-entry{
  display:flex;align-items:center;gap:8px;
  height:32px;padding:0 8px;
  border:1px solid transparent;border-radius:8px;
  background:transparent;color:var(--dsw-alias-label-primary);
  font:inherit;font-size:13px;line-height:1;
  cursor:pointer;text-align:left;
  transition:background 120ms ease,border-color 120ms ease,color 120ms ease;
}
.dsh-theme-entry[data-wide="true"]{width:100%;flex:1 1 0;min-width:0;justify-content:flex-start}
.dsh-theme-entry[data-wide="false"]{
  width:36px;height:36px;padding:0;justify-content:center;border-radius:12px;flex:0 0 auto;
}
.dsh-theme-entry:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dsh-theme-entry:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.dsh-theme-entry-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-theme-entry[data-wide="false"] .dsh-theme-entry-label{display:none}
.dsh-theme-chip{
  flex:none;width:16px;height:16px;border-radius:5px;
  border:1px solid var(--dsw-alias-border-l2);
  box-shadow:inset 0 0 0 1px rgba(255,255,255,0.07);
}

/* ── 会话顶栏入口：28×28 图标按钮，尺寸对齐官方 utilities ── */
.dsh-theme-entry.dsh-theme-entry-header{
  width:28px;height:28px;padding:0;justify-content:center;border-radius:8px;
  color:var(--dsw-alias-label-secondary);
}
.dsh-theme-entry.dsh-theme-entry-header:hover{color:var(--dsw-alias-label-primary)}
.dsh-theme-entry.dsh-theme-entry-header[aria-expanded="true"]{
  background:var(--dsw-alias-interactive-bg-hover);
  color:var(--dsw-alias-label-primary);
}
.dsh-theme-entry-header{flex:0 0 auto;align-self:center}

/* ── 设置 → 外观：整页皮肤画廊 ── */
.dsh-theme-settings{
  display:flex;flex-direction:column;gap:10px;
  height:100%;overflow-y:auto;box-sizing:border-box;
  padding:20px 24px 40px;
  color:var(--dsw-alias-label-primary);
}
.dsh-theme-settings-title{margin:0;font-size:17px;font-weight:600;letter-spacing:.2px}
.dsh-theme-settings > .dsh-theme-hint{padding:0}
.dsh-theme-settings-grid{
  display:grid;grid-template-columns:repeat(auto-fill,minmax(188px,1fr));gap:8px;
  margin-top:4px;
}
.dsh-theme-settings-grid .dsh-theme-card{padding:8px;border:1px solid var(--dsw-alias-border-l1)}
.dsh-theme-settings-grid .dsh-theme-card[aria-pressed="true"]{border-color:var(--dsw-alias-brand-primary)}
.dsh-theme-settings-grid .dsh-theme-default{grid-column:1 / -1}
.dsh-theme-settings-ambient{
  display:flex;flex-direction:column;gap:6px;margin-top:6px;padding-top:14px;
  border-top:1px solid var(--dsw-alias-border-l1);
}
.dsh-theme-settings-ambient .dsh-theme-toggle{max-width:420px}
.dsh-theme-settings-ambient .dsh-theme-toggle:disabled{opacity:.55;cursor:default}

/* ── 弹出面板 ── */
.dsh-theme-panel{
  display:flex;flex-direction:column;gap:10px;
  padding:12px;border-radius:16px;
  font-family:inherit;color:var(--dsw-alias-label-primary);
  outline:none;
  animation:dsh-theme-panel-in 170ms cubic-bezier(.2,.9,.3,1.15);
}
@keyframes dsh-theme-panel-in{
  from{opacity:0;transform:translateY(8px) scale(.97)}
  to{opacity:1;transform:none}
}
.dsh-theme-head{display:flex;align-items:center;gap:8px;padding:0 2px}
.dsh-theme-head-title{flex:1;min-width:0;font-size:13px;font-weight:600;letter-spacing:.2px}
.dsh-theme-glyph{flex:none;opacity:.85}

.dsh-theme-card{
  display:flex;flex-direction:column;gap:6px;
  padding:6px;border-radius:12px;
  border:1px solid transparent;background:transparent;
  font-family:inherit;color:inherit;text-align:left;cursor:pointer;
  transition:background 140ms ease,border-color 140ms ease,transform 140ms ease;
}
.dsh-theme-card:hover{
  background:var(--dsw-alias-interactive-bg-hover);
  border-color:var(--dsw-alias-border-l2);
}
.dsh-theme-card:active{transform:scale(.985)}
.dsh-theme-card[aria-pressed="true"]{
  border-color:var(--dsw-alias-brand-primary);
  background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,transparent);
}
.dsh-theme-card:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.dsh-theme-swatch{
  height:34px;border-radius:8px;
  border:1px solid var(--dsw-alias-border-l1);
  box-shadow:inset 0 0 0 1px rgba(255,255,255,.05);
}
.dsh-theme-grid{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.dsh-theme-card-label{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:500;line-height:1.2}
.dsh-theme-card-emoji{font-size:13px;line-height:1;flex:none}
.dsh-theme-card-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-theme-check{flex:none;font-size:11px;font-weight:700;color:var(--dsw-alias-brand-primary)}

/* 「默认」整行：色卡在左、文字在右 */
.dsh-theme-default{flex-direction:row;align-items:center;gap:10px;padding:7px 8px}
.dsh-theme-default .dsh-theme-swatch{width:52px;height:32px;flex:none}
.dsh-theme-default .dsh-theme-card-label{flex:1;min-width:0}

.dsh-theme-close{
  display:flex;align-items:center;justify-content:center;
  width:24px;height:24px;padding:0;flex:none;
  border:none;border-radius:8px;background:transparent;
  color:var(--dsw-alias-label-secondary);
  font:inherit;font-size:13px;line-height:1;cursor:pointer;
  transition:background 120ms ease,color 120ms ease;
}
.dsh-theme-close:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dsh-theme-close:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}

.dsh-theme-toggle{
  display:flex;align-items:center;justify-content:space-between;gap:8px;
  width:100%;padding:6px 8px;
  border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:transparent;
  font:inherit;font-size:12px;color:var(--dsw-alias-label-secondary);
  cursor:pointer;transition:background 120ms ease,color 120ms ease,border-color 120ms ease;
}
.dsh-theme-toggle:hover{
  background:var(--dsw-alias-interactive-bg-hover);
  border-color:var(--dsw-alias-border-l2);
  color:var(--dsw-alias-label-primary);
}
.dsh-theme-toggle:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.dsh-theme-track{
  position:relative;flex:none;width:30px;height:16px;border-radius:9px;
  background:var(--dsw-alias-border-l2);transition:background 160ms ease;
}
.dsh-theme-track[data-on="true"]{background:var(--dsw-alias-brand-primary)}
.dsh-theme-thumb{
  position:absolute;top:2px;left:2px;width:12px;height:12px;border-radius:50%;
  background:var(--dsw-alias-bg-base);
  box-shadow:0 1px 2px rgba(0,0,0,.3);
  transition:transform 160ms ease;
}
.dsh-theme-track[data-on="true"] .dsh-theme-thumb{transform:translateX(14px)}
.dsh-theme-hint{
  margin:0;padding:0 4px;
  font-size:11px;line-height:1.5;
  color:var(--dsw-alias-label-tertiary);
}

/* ── 氛围光斑：纯 CSS 漂移，GPU 只做 transform ── */
.dsh-theme-glow{
  position:absolute;border-radius:50%;pointer-events:none;
  opacity:.9;will-change:transform;
}
.dsh-theme-glow-a{animation:dsh-theme-drift-a 42s ease-in-out infinite alternate}
.dsh-theme-glow-b{animation:dsh-theme-drift-b 52s ease-in-out infinite alternate}
.dsh-theme-glow-c{animation:dsh-theme-drift-c 60s ease-in-out infinite alternate}
@keyframes dsh-theme-drift-a{
  from{transform:translate3d(-2%,-1%,0) scale(1)}
  to{transform:translate3d(5%,4%,0) scale(1.16)}
}
@keyframes dsh-theme-drift-b{
  from{transform:translate3d(2%,2%,0) scale(1.1)}
  to{transform:translate3d(-4%,-5%,0) scale(.94)}
}
@keyframes dsh-theme-drift-c{
  from{transform:translate3d(-3%,2%,0) scale(.96)}
  to{transform:translate3d(3%,-3%,0) scale(1.12)}
}

/* 尊重系统「减少动态效果」：光斑静止、面板不弹入、开关不滑动 */
@media (prefers-reduced-motion: reduce){
  .dsh-theme-glow{animation:none !important}
  .dsh-theme-panel{animation:none}
  .dsh-theme-card,.dsh-theme-track,.dsh-theme-thumb,.dsh-theme-entry{transition:none}
}
`;

    const SKIN_CUSTOM_CSS = SKINS.map((skin) => skin.customCss || '').filter(Boolean).join('\n');

    /** 把不随皮肤变化的部分、每套皮肤的 body 规则与专属材质层拼成完整样式表。 */
    function buildStyleSheet() {
      return BASE_CSS + '\n' + SKIN_BODY_CSS + '\n' + SKIN_CUSTOM_CSS;
    }

    /** 挂载附加样式；返回清理函数（移除自己创建的那个 style 节点）。 */
    function mountStyleTag() {
      const stale = document.getElementById(STYLE_ID);
      if (stale !== null) stale.remove();
      const tag = document.createElement('style');
      tag.id = STYLE_ID;
      tag.textContent = buildStyleSheet();
      document.head.appendChild(tag);
      return () => {
        tag.remove();
      };
    }

    // ════════════════════════════════════════════════════════════════
    // 7. 小图标
    // ════════════════════════════════════════════════════════════════

    /** 调色盘图标（描边 + 实心颜料点），侧边栏入口与默认肤色卡共用。 */
    function PaletteGlyph(props) {
      const size = typeof props.size === 'number' ? props.size : 16;
      return h('svg', {
        viewBox: '0 0 24 24',
        width: size,
        height: size,
        'aria-hidden': true,
        focusable: 'false',
        className: 'dsh-theme-glyph',
        style: { display: 'block' },
      },
        h('path', {
          d: 'M12 3a9 9 0 1 0 0 18 1.9 1.9 0 0 0 1.5-3.05 1.65 1.65 0 0 1 1.26-2.7h2.1A4.15 4.15 0 0 0 21 11.1 9 9 0 0 0 12 3Z',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinejoin: 'round',
        }),
        h('circle', { cx: 8.4, cy: 9.6, r: 1.15, fill: 'currentColor' }),
        h('circle', { cx: 11.2, cy: 6.9, r: 1.15, fill: 'currentColor' }),
        h('circle', { cx: 15.1, cy: 7.6, r: 1.15, fill: 'currentColor' }),
        h('circle', { cx: 7.6, cy: 13.4, r: 1.15, fill: 'currentColor' }));
    }

    // ════════════════════════════════════════════════════════════════
    // 8. 皮肤色卡预览
    // ════════════════════════════════════════════════════════════════

    /**
     * 色卡预览：左浅右深，各点一个品牌色圆点。
     *
     * 用皮肤自己的 light/dark 值直接拼内联渐变（而不是 CSS 变量），
     * 这样在浅色偏好下也能一眼看出一套皮肤「深色时长什么样」。
     */
    function previewBackground(skin) {
      if (skin === null) {
        return 'radial-gradient(circle at 26% 50%, #0f1115 0 9px, transparent 10px),'
          + ' radial-gradient(circle at 74% 50%, #f9fafb 0 9px, transparent 10px),'
          + ' linear-gradient(135deg, #ffffff 0 46%, #151517 46% 100%)';
      }
      if (skin.wallpaper) {
        return 'url(' + JSON.stringify(skin.wallpaper) + ') center / cover no-repeat';
      }
      const base = tokenOf(skin, '--dsw-alias-bg-base');
      const brand = tokenOf(skin, '--dsw-alias-brand-primary');
      return 'radial-gradient(circle at 26% 50%, ' + brand.light + ' 0 9px, transparent 10px),'
        + ' radial-gradient(circle at 74% 50%, ' + brand.dark + ' 0 9px, transparent 10px),'
        + ' linear-gradient(135deg, ' + base.light + ' 0 46%, ' + base.dark + ' 46% 100%)';
    }

    /** 侧边栏入口右侧的小色标：用皮肤品牌色的明暗两半，比纯色更有辨识度。 */
    function chipBackground(skin) {
      if (skin === null) {
        return 'conic-gradient(from 210deg, #9ca3af, #4b5563, #9ca3af)';
      }
      const brand = tokenOf(skin, '--dsw-alias-brand-primary');
      return 'linear-gradient(135deg, ' + brand.light + ' 0%, ' + brand.dark + ' 100%)';
    }

    // ════════════════════════════════════════════════════════════════
    // 9. 弹出面板
    // ════════════════════════════════════════════════════════════════

    /** 取本地化函数；极端情况下 t 没注入时退化成显示 key，至少不会崩。 */
    function localeOf(props) {
      return typeof props.t === 'function' ? props.t : (key) => key;
    }

    /**
     * 皮肤面板：六个色卡 + 「默认」+ 氛围光开关。
     * 通过 ReactDOM.createPortal 挂到 body，才能不受侧边栏的 overflow 裁剪。
     */
    function SkinPanel(props) {
      const t = localeOf(props);
      const snapshot = useSkinState();
      const activeSkin = findSkin(snapshot.skinId);

      const panelStyle = {
        position: 'fixed',
        left: props.position.left,
        // 两种锚法：从按钮上方往上长（侧边栏时代留下的），或从按钮下方往下长（会话顶栏）。
        ...(typeof props.position.top === 'number'
          ? { top: props.position.top }
          : { bottom: props.position.bottom }),
        width: props.position.width,
        maxHeight: props.position.maxHeight,
        overflowY: 'auto',
        zIndex: PANEL_Z_INDEX,
        boxSizing: 'border-box',
        padding: 12,
        borderRadius: 16,
        border: '1px solid var(--dsw-alias-border-l2)',
        // 先给一个不透明兜底色，再用 color-mix 做玻璃拟态：
        // 若浏览器不支持 color-mix，后一条声明整条被丢弃，兜底色仍然生效。
        backgroundColor: 'var(--dsw-alias-bg-layer-1)',
        background: 'color-mix(in srgb, var(--dsw-alias-bg-layer-1) 88%, transparent)',
        backdropFilter: 'blur(20px) saturate(1.25)',
        WebkitBackdropFilter: 'blur(20px) saturate(1.25)',
        boxShadow: '0 24px 60px -18px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255, 255, 255, 0.05) inset',
        color: 'var(--dsw-alias-label-primary)',
        fontFamily: 'inherit',
        outline: 'none',
      };

      const head = h('div', { className: 'dsh-theme-head' },
        h(PaletteGlyph, { size: 15 }),
        h('span', { className: 'dsh-theme-head-title' }, t('panel.title')),
        h('button', {
          type: 'button',
          className: 'dsh-theme-close',
          'aria-label': t('close'),
          title: t('close'),
          onClick: props.onClose,
        }, '\u2715'));

      // 「默认」放整行：它是回到官方配色的入口，不该和六套皮肤挤在格子里。
      const defaultCard = h('button', {
        type: 'button',
        className: 'dsh-theme-card dsh-theme-default',
        'aria-pressed': snapshot.skinId === null,
        title: t('skin.default'),
        onClick: () => applySkinToDom(null, true),
      },
        h('span', { className: 'dsh-theme-swatch', style: { background: previewBackground(null) }, 'aria-hidden': true }),
        h('span', { className: 'dsh-theme-card-label' },
          h('span', { className: 'dsh-theme-card-name' }, t('skin.default')),
          snapshot.skinId === null
            ? h('span', { className: 'dsh-theme-check', 'aria-hidden': true }, '\u2713')
            : null));

      const cards = SKINS.map((skin) => {
        const active = snapshot.skinId === skin.id;
        return h('button', {
          key: skin.id,
          type: 'button',
          className: 'dsh-theme-card',
          'aria-pressed': active,
          title: t('skin.' + skin.id) + (active ? ' · ' + t('card.current') : ''),
          onClick: () => applySkinToDom(skin.id, true),
        },
          h('span', { className: 'dsh-theme-swatch', style: { background: previewBackground(skin) }, 'aria-hidden': true }),
          h('span', { className: 'dsh-theme-card-label' },
            h('span', { className: 'dsh-theme-card-emoji', 'aria-hidden': true }, skin.emoji),
            h('span', { className: 'dsh-theme-card-name' }, t('skin.' + skin.id)),
            active ? h('span', { className: 'dsh-theme-check', 'aria-hidden': true }, '\u2713') : null));
      });

      const footer = activeSkin === null
        ? h('p', { className: 'dsh-theme-hint' }, t('panel.hint'))
        : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
          h('button', {
            type: 'button',
            className: 'dsh-theme-toggle',
            role: 'switch',
            'aria-checked': snapshot.ambient,
            title: t('ambient'),
            onClick: () => setAmbientEnabled(!snapshot.ambient),
          },
            h('span', null, t('ambient')),
            h('span', {
              className: 'dsh-theme-track',
              'data-on': snapshot.ambient ? 'true' : 'false',
              'aria-hidden': true,
            }, h('span', { className: 'dsh-theme-thumb' }))),
          h('p', { className: 'dsh-theme-hint' }, t('panel.hint')));

      return h('div', {
        ref: props.panelRef,
        className: 'dsh-theme-panel',
        role: 'dialog',
        'aria-label': t('panel.title'),
        tabIndex: -1,
        style: panelStyle,
      }, head, defaultCard, h('div', { className: 'dsh-theme-grid' }, cards), footer);
    }

    // ════════════════════════════════════════════════════════════════
    // 10. 会话顶栏入口（原来挂在侧边栏底部，会和「余额」插件抢同一行）
    // ════════════════════════════════════════════════════════════════

    /**
     * `conversation.session.header.utilities` 里的入口：一个调色板图标按钮，
     * 点开面板从按钮下方往下长。
     *
     * 为什么不再挂 `sidebar.footer.action`：那个槽位是「设置旁边的一排动作」，
     * 是 flex 横向排布；余额插件在里面放了一个整行宽的块，我们再塞一个图标
     * 就会被挤到余额那一行的右端，看起来像两个插件打架。
     * 会话顶栏是官方给会话工具留的独立座位，宽度和间距都由它分配，互不干扰。
     */
    function SkinHeaderEntry(props) {
      const t = localeOf(props);
      const snapshot = useSkinState();
      const skin = findSkin(snapshot.skinId);

      const [open, setOpen] = useState(false);
      const [position, setPosition] = useState(null);
      const buttonRef = useRef(null);
      const panelRef = useRef(null);
      const focusedRef = useRef(false);

      const measure = useCallback(() => {
        const node = buttonRef.current;
        if (node === null) return;
        const rect = node.getBoundingClientRect();
        const width = Math.max(200, Math.min(PANEL_WIDTH, window.innerWidth - 16));
        // 贴着按钮右缘往左展开；再夹进视口，避免顶栏靠右时面板跑出屏幕。
        const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
        const top = Math.max(8, rect.bottom + 8);
        // 面板从按钮下方往下长，底部留 16px；超出就在面板内部滚动。
        const maxHeight = Math.max(220, window.innerHeight - top - 16);
        setPosition({ left, top, width, maxHeight });
      }, []);

      // 打开时：量位置、装 Esc / 点外部关闭、窗口尺寸变化时重新量。
      useEffect(() => {
        if (!open) {
          focusedRef.current = false;
          return undefined;
        }
        measure();
        const onKeyDown = (event) => {
          if (event.key === 'Escape') setOpen(false);
        };
        const onPointerDown = (event) => {
          const target = event.target;
          if (panelRef.current !== null && panelRef.current.contains(target)) return;
          if (buttonRef.current !== null && buttonRef.current.contains(target)) return;
          setOpen(false);
        };
        const onLayout = () => measure();
        document.addEventListener('keydown', onKeyDown, true);
        document.addEventListener('pointerdown', onPointerDown, true);
        window.addEventListener('resize', onLayout);
        window.addEventListener('scroll', onLayout, true);
        return () => {
          document.removeEventListener('keydown', onKeyDown, true);
          document.removeEventListener('pointerdown', onPointerDown, true);
          window.removeEventListener('resize', onLayout);
          window.removeEventListener('scroll', onLayout, true);
        };
      }, [open, measure]);

      // 面板真正挂上后把焦点挪进去一次（键盘用户按 Esc / Tab 都更顺）。
      useEffect(() => {
        if (!open || position === null || focusedRef.current) return;
        const node = panelRef.current;
        if (node === null) return;
        focusedRef.current = true;
        try {
          node.focus({ preventScroll: true });
        } catch {
          node.focus();
        }
      }, [open, position]);

      const name = skin === null ? t('skin.default') : t('skin.' + skin.id);
      const label = t('title.switch') + ' · ' + name;

      const panel = open && position !== null
        ? ReactDOM.createPortal(
          h(SkinPanel, {
            t,
            position,
            panelRef,
            onClose: () => setOpen(false),
          }),
          document.body,
        )
        : null;

      const glyph = skin === null
        ? h(PaletteGlyph, { size: 17 })
        : h('span', {
          style: { fontSize: 15, lineHeight: 1 },
          'aria-hidden': true,
        }, skin.emoji);

      return h(React.Fragment, null,
        h('button', {
          ref: buttonRef,
          type: 'button',
          className: 'dsh-theme-entry dsh-theme-entry-header',
          'data-wide': 'false',
          'aria-haspopup': 'dialog',
          'aria-expanded': open,
          'aria-label': label,
          title: label,
          onClick: () => setOpen((previous) => !previous),
        }, glyph),
        panel);
    }

    // ════════════════════════════════════════════════════════════════
    // 10b. 设置 → 外观（整页）
    // ════════════════════════════════════════════════════════════════

    /**
     * 设置里的一整页「外观」：皮肤不再是一个藏在侧边栏里的小按钮，
     * 而是有地方可以慢慢挑 —— 七张色卡 + 氛围光开关。
     */
    function SkinSettingsPage(props) {
      const t = localeOf(props);
      const snapshot = useSkinState();
      const activeSkin = findSkin(snapshot.skinId);

      const defaultCard = h('button', {
        key: 'dsh-theme-default-card',
        type: 'button',
        className: 'dsh-theme-card dsh-theme-default',
        'aria-pressed': snapshot.skinId === null,
        title: t('skin.default'),
        onClick: () => applySkinToDom(null, true),
      },
        h('span', { className: 'dsh-theme-swatch', style: { background: previewBackground(null) }, 'aria-hidden': true }),
        h('span', { className: 'dsh-theme-card-label' },
          h('span', { className: 'dsh-theme-card-name' }, t('skin.default')),
          snapshot.skinId === null
            ? h('span', { className: 'dsh-theme-check', 'aria-hidden': true }, '\u2713')
            : null));

      const cards = SKINS.map((skin) => {
        const active = snapshot.skinId === skin.id;
        return h('button', {
          key: skin.id,
          type: 'button',
          className: 'dsh-theme-card',
          'aria-pressed': active,
          title: t('skin.' + skin.id) + (active ? ' · ' + t('card.current') : ''),
          onClick: () => applySkinToDom(skin.id, true),
        },
          h('span', { className: 'dsh-theme-swatch', style: { background: previewBackground(skin) }, 'aria-hidden': true }),
          h('span', { className: 'dsh-theme-card-label' },
            h('span', { className: 'dsh-theme-card-emoji', 'aria-hidden': true }, skin.emoji),
            h('span', { className: 'dsh-theme-card-name' }, t('skin.' + skin.id)),
            active ? h('span', { className: 'dsh-theme-check', 'aria-hidden': true }, '\u2713') : null));
      });

      return h('div', { className: 'dsh-theme-settings' },
        h('h2', { className: 'dsh-theme-settings-title' }, t('settings.title')),
        h('p', { className: 'dsh-theme-hint' }, t('settings.desc')),
        h('div', { className: 'dsh-theme-settings-grid' }, [defaultCard, ...cards]),
        h('div', { className: 'dsh-theme-settings-ambient' },
          h('button', {
            type: 'button',
            className: 'dsh-theme-toggle',
            role: 'switch',
            'aria-checked': snapshot.ambient,
            disabled: activeSkin === null,
            title: t('settings.ambientHint'),
            onClick: () => setAmbientEnabled(!snapshot.ambient),
          },
            h('span', null, t('ambient')),
            h('span', {
              className: 'dsh-theme-track',
              'data-on': snapshot.ambient ? 'true' : 'false',
              'aria-hidden': true,
            }, h('span', { className: 'dsh-theme-thumb' }))),
          h('p', { className: 'dsh-theme-hint' }, t('settings.ambientHint'))),
        h('p', { className: 'dsh-theme-hint' }, t('panel.hint')));
    }

    // ════════════════════════════════════════════════════════════════
    // 11. 氛围光层
    // ════════════════════════════════════════════════════════════════

    /** 三个光斑的固定位置/尺寸：换皮肤只换颜色，布局保持一致。 */
    const GLOW_LAYOUT = [
      { className: 'dsh-theme-glow dsh-theme-glow-a', style: { width: '62vmax', height: '62vmax', left: '-18vmax', top: '-20vmax' } },
      { className: 'dsh-theme-glow dsh-theme-glow-b', style: { width: '56vmax', height: '56vmax', right: '-16vmax', bottom: '-22vmax' } },
      { className: 'dsh-theme-glow dsh-theme-glow-c', style: { width: '44vmax', height: '44vmax', left: '32vw', top: '18vh' } },
    ];

    /**
     * `shell.overlay` 里的全屏氛围层。
     *
     * 关键点：
     *   · 根节点 `pointer-events:none` —— 槽位容器给我们这些直接子元素默认加了 auto，必须显式覆盖；
     *   · 光斑再叠一层 `pointer-events:none`，双保险；
     *   · 没有皮肤或用户关了氛围光时整个返回 null，不留空节点。
     */
    function AmbientLayer() {
      const snapshot = useSkinState();
      const scheme = useColorScheme();
      const skin = findSkin(snapshot.skinId);

      if (skin === null || !snapshot.ambient) return null;

      const colors = scheme === 'light' ? skin.ambient.light : skin.ambient.dark;
      const glows = GLOW_LAYOUT.map((layout, index) => h('div', {
        key: layout.className,
        className: layout.className,
        'aria-hidden': true,
        style: {
          ...layout.style,
          pointerEvents: 'none',
          background: 'radial-gradient(circle at center, ' + colors[index] + ' 0%, transparent 70%)',
        },
      }));

      const wallpaperNode = skin.wallpaper
        ? h('div', {
          key: 'dsh-theme-wallpaper-' + skin.id,
          'aria-hidden': true,
          style: {
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            backgroundImage: 'url(' + JSON.stringify(skin.wallpaper) + ')',
            backgroundSize: 'cover',
            backgroundPosition: 'center',
            backgroundRepeat: 'no-repeat',
            opacity: scheme === 'dark' ? 0.38 : 0.14,
            mixBlendMode: scheme === 'dark' ? 'screen' : 'multiply',
            transition: 'opacity 320ms ease',
          },
        })
        : null;

      return h('div', {
        'aria-hidden': true,
        style: {
          position: 'fixed',
          inset: 0,
          zIndex: 0,
          pointerEvents: 'none',
          overflow: 'hidden',
        },
      }, wallpaperNode, glows);
    }

    // ════════════════════════════════════════════════════════════════
    // 12. 插件入口
    // ════════════════════════════════════════════════════════════════

    return {
      inject: ['slots', 'locale', 'theme'],
      apply(ctx) {
        runtime.ctx = ctx;
        runtime.theme = ctx.theme;

        // 先把上次选的皮肤恢复好，再注册槽位：
        // 槽位一注册就会渲染，晚一步的话首帧会先闪一下默认配色。
        state = { skinId: readStoredSkin(), ambient: readStoredAmbient() };
        applySkinToDom(state.skinId, false);

        ctx.effect(() => mountStyleTag(), 'dsh-theme-pack: 附加样式');
        ctx.effect(() => () => {
          // 插件被停用 / 卸载时把覆盖层与 body 属性收干净，
          // 不能让界面停在「半套皮肤、词典却已经走了」的状态。
          // 注意：**不清 localStorage** —— 下次启用时用户的皮肤选择还在。
          disposeTokenLayer();
          try {
            document.body.removeAttribute(SKIN_ATTR);
          } catch {
            /* body 不在就算了，反正整个页面可能要重载 */
          }
        }, 'dsh-theme-pack: 卸载还原');
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-theme-pack: 词典');

        /**
         * 把皮肤能力暴露成一个客户端服务，交给「工作台」渲染。
         *
         * 为什么不再自己注册 UI：用户要求「现有界面保持整洁，功能都塞进工作台」。
         * 本包因此只做两件事：管皮肤状态 + 提供 `skins` 服务；
         * 唯一的视觉产物是「选了皮肤才出现」的氛围光层（属于外观，不是功能面板）。
         */
        ctx.provide('skins', {
          /** 官方默认配色的色卡预览（7 张卡里的「默认」）。 */
          defaultPreview: () => previewBackground(null),
          /** 皮肤目录：id / emoji / 中英文名 / 色卡预览背景。 */
          list: () => SKINS.map((skin) => ({
            id: skin.id,
            emoji: skin.emoji,
            name: { zh: skin.name.zh, en: skin.name.en },
            preview: previewBackground(skin),
          })),
          getState: () => getSkinState(),
          subscribe: subscribeSkin,
          apply: (id) => applySkinToDom(findSkin(id) === null ? null : id, true),
          setAmbient: (on) => setAmbientEnabled(Boolean(on)),
        });

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'skin-ambient',
          order: 5,
          locale: NS,
        }, AmbientLayer));
      },
    };
  },
});
