# zx-Music-Source

MusicFree 插件源。两个插件，均为单文件 CommonJS 模块，直接丢进 MusicFree 即可用。

## 插件列表

| 插件 | 文件 | 版本 | 说明 |
| --- | --- | --- | --- |
| 泽晞音乐源 | [`zx-musicfree.js`](./zx-musicfree.js) | 1.0.0 | 聚合 QQ音乐 / 网易云 / 酷我 / 酷狗 / 咪咕 五平台，每平台一条多后端优先级池：并发竞价、自动降级音质与后端、拦截试听片段、失败兜底酷狗同曲。支持自定义 QQ / 网易云 Cookie 解锁会员音质 |
| Audiomack | [`Audiomack.js`](./Audiomack.js) | 1.0.1 | Audiomack 搜索歌曲 / 专辑 / 歌单 / 歌手，榜单、评论、播放，支持链接导入。歌词自动从 LRCLIB 与网易云匹配（优先 LRC，网易云命中带翻译） |

## 安装

### 网络地址安装（推荐）

安卓版：插件管理 → 右上角 `+` → 从网络地址安装
桌面版：插件管理 → 安装插件 → 网络链接

粘贴对应插件链接：

```
https://raw.githubusercontent.com/shawun2026/zx-Music-Source/main/zx-musicfree.js
https://raw.githubusercontent.com/shawun2026/zx-Music-Source/main/Audiomack.js
```

国内网络拉 raw 慢的话，把域名换成 jsDelivr：

```
https://cdn.jsdelivr.net/gh/shawun2026/zx-Music-Source@main/zx-musicfree.js
https://cdn.jsdelivr.net/gh/shawun2026/zx-Music-Source@main/Audiomack.js
```

> jsDelivr 的 `@main` 是移动别名，边缘缓存最长 12 小时。刚 push 完它可能还在发旧版，需要立刻生效就用上面的 raw 链接。

### 本地文件安装

下载本仓库里的 `.js` 文件，插件管理 → 从本地文件安装。

## 更新

改完代码把 `version` 抬高一档（如 `1.0.1` → `1.0.2`）再 push，应用里点「更新插件」即可。版本号不动的话桌面版不会拉新。

## 说明

- 两个插件只用 MusicFree 内置模块（`axios` / `crypto-js`），无需打包
- 音源均为各平台公开接口，不托管任何音频文件
- License: MIT
