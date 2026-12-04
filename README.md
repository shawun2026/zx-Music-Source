# zx-Music-Source

MusicFree 插件源。两个插件，均为单文件 CommonJS 模块，直接丢进 MusicFree 即可用。

## 插件列表

| 插件 | 文件 | 版本 | 说明 |
| --- | --- | --- | --- |
| 泽晞音乐源 | [`zx-musicfree.js`](./zx-musicfree.js) | 1.1.0 | 聚合 QQ音乐 / 网易云 / 酷我 / 酷狗 / 咪咕 五平台，每平台一条多后端优先级池：并发竞价、自动降级音质与后端、拦截试听片段、失败兜底酷狗同曲。支持搜索单曲 / 专辑 / 歌手 / 歌单，可自定义 QQ / 网易云 Cookie 解锁会员音质 |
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

### 本地文件安装

下载本仓库里的 `.js` 文件，插件管理 → 从本地文件安装。


## Cookie 配置（解锁高音质）
## QQ音乐
1、 打开 https://y.qq.com ，右上角登录（QQ 或微信扫码）。
2、 登录后按 F12。
3、 切到 Network（网络）标签。
4、 刷新一下页面，在请求列表里点任意一条发往 u.y.qq.com 或 c.y.qq.com 的请求（筛框里输 y.qq.com 就能过滤出来）。
5、 右侧 Headers → 往下找 Request Headers → Cookie。
6、 右键那一整串 → 复制。

## 网易云音乐
1/ 打开 https://music.163.com ，右上角登录（扫码最快，手机网易云扫一下）。
2/ 登录后按 F12 打开开发者工具。
3/ 切到 Application（中文版叫「应用」）标签。
4/ 左侧 Storage → Cookies → 点 。
5/ https://music.163.com。
6/在列表里找名字是 MUSIC_U 的那一行，双击 Value 列，全选复制。

## 说明

- 两个插件只用 MusicFree 内置模块（`axios` / `crypto-js`），无需打包
- 音源均为各平台公开接口，不托管任何音频文件
- License: MIT
