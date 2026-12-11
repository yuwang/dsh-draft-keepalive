# dsh-draft-keepalive

**主页**：https://github.com/yuwang/dsh-draft-keepalive

[![npm version](https://img.shields.io/npm/v/dsh-draft-keepalive)](https://www.npmjs.com/package/dsh-draft-keepalive)
[![downloads](https://img.shields.io/npm/dt/dsh-draft-keepalive)](https://www.npmjs.com/package/dsh-draft-keepalive)
[![GitHub issues](https://img.shields.io/github/issues/yuwang/dsh-draft-keepalive)](https://github.com/yuwang/dsh-draft-keepalive/issues)
[![license](https://img.shields.io/github/license/yuwang/dsh-draft-keepalive)](https://github.com/yuwang/dsh-draft-keepalive/blob/main/LICENSE)

保留输入框里还没发送的图片和文件：切走再切回来它们还在，点开放大后可以左右翻页。

Keeps unsent draft attachments across conversation switches, and pages through them once enlarged.

问题和新想法请提到 [Issues](https://github.com/yuwang/dsh-draft-keepalive/issues/new)，PR 同样欢迎。

---

## 解决什么问题

DSH 会按会话保存**文字**草稿，但还没发送的图片和文件只在浏览器内存里。离开该会话时它们被释放，回来只剩你打的字。

这个插件把未发送的附件按会话存进本机浏览器的 IndexedDB。回到该会话时，经官方草稿通道（`createDrafts` + `addAttachments`）重建回输入框，缩略图、删除、上传进度、发送流程都沿用 DSH 自己的实现。消息发出或手动删掉附件后，记录立即清除。

| 你的操作 | 结果 |
| --- | --- |
| 粘贴图片，切到别的会话，再切回来 | 图片还在输入框里，可以直接发送 |
| 刷新页面、重启应用后再回到该会话 | 仍在（桌面应用；浏览器里要求地址端口不变，见「已知限制」） |
| 在别的会话里继续聊天 | 互不影响，各自保留各自的草稿 |
| 发送这条消息 | 转为持久附件，本插件随即删掉这条记录 |
| 手动删掉附件 | 立刻删掉记录 |
| 切走后一直不回来 | 记录 7 天后自动清理 |

这些动作都在后台完成，没有新增按钮或面板。输入框上方的附件栏改由本插件渲染，外观与行为照原生复刻，目的是让「点开放大」进入本插件的可翻页视图。

## 放大视图的左右翻页

点输入框里的草稿图片，打开放大视图：

```
‹        [        大图        ]        ›
                2 / 5    关闭
```

- 两侧箭头或键盘 **← / →** 切换，到两端回环；底部显示「第几张 / 共几张」。
- **Esc** 或点遮罩关闭。
- 放大视图渲染在整页浮层上，不会被输入框卡片裁切。
- 附件栏本身是 64px 缩略图、隐藏滚动条的横向导轨、边缘翻页箭头、删除按钮和上传进度条。
- 计数与按钮文案跟随界面语言。

## 安装

从 npm 装（推荐，预构建，装得快）：

```bash
dsh plugin add dsh-draft-keepalive
```

从 GitHub 装（拿到的是仓库最新代码）：

```bash
dsh plugin add git+https://github.com/yuwang/dsh-draft-keepalive
```

也可以在 DSH 的 Plugins 页面里装：

- **插件 → 发现 → 搜索** `dsh-draft-keepalive` → 安装
- **插件 → 添加插件 → 输入准确包名** `dsh-draft-keepalive` → 安装

本地开发时用目录安装：

```bash
dsh plugin --profile desktop add /path/to/dsh-draft-keepalive
```

## 用法

装好并启用即可，不需要配置，也没有需要打开的页面。

1. 在某个会话里粘贴一张图，先不发送。
2. 切到别的会话做点别的事。
3. 切回来，图片仍在输入框里，接着按发送即可。

## 已知限制

- 放大翻页只作用于**未发送**的草稿图片。已经发出去的历史消息图片仍是 DSH 原生的单图灯箱，那一层要改同样得接管原生渲染槽位，本插件暂不做。
- 附件栏由本插件接管（`conversation.input.attachments`），属于**阴影原生 UI**。DSH 升级后若原生附件栏改了行为或观感，本插件不会自动跟随。
- 附件被拒时只显示「上传失败」，不说明触发的是哪项限制，理由只放在 `title` 里，也没有一键重试。
- 附件的字节存在**本机浏览器的 IndexedDB** 里，不上传、不跨设备同步。换一台机器、换一个浏览器就看不到。
- 用浏览器打开 DSH 时，存储跟着地址走：`http://127.0.0.1:端口` 里的端口一变就是另一套存储，旧记录还在磁盘上但读不到。桌面应用的 origin 固定为 `dsh-app://app`，不受影响，所以**跨重启保留只在桌面应用里可靠**。
- 只会保留你没发送的附件；发送成功或手动删除后，记录立即清除，不会再回填。
- 单个会话最多存 **25 MB**，超过就直接不保存，界面上没有提示，回退成 DSH 原本行为。
- 最多保留 **40 个**会话，满额后挤掉最旧的；**7 天**未变动的记录会被清理。这两种清理都不提示。
- 已经发送出去的图片由 DSH 保存在 `DSH_HOME` 下，和本插件无关。
- 插件没有加载成功时无法自我提示，界面上和正常工作没有区别，只能看控制台有没有 `storage ready`。
- 这是 Web 客户端能力，桌面应用和浏览器里的 DSH 界面都会加载它；只在终端里用的 profile 不适用。
- 需要改上面几个上限时，编辑 `client.js` 顶部的 `MAX_SESSION_BYTES`、`MAX_SESSIONS`、`MAX_AGE_MS`。

## 更新日志

见 [CHANGELOG.md](CHANGELOG.md)。

## 许可证

MIT，见 [LICENSE](./LICENSE)。
