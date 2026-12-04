# dsh-draft-keepalive

**主页**：https://github.com/yuwang/dsh-draft-keepalive

[![npm version](https://img.shields.io/npm/v/dsh-draft-keepalive)](https://www.npmjs.com/package/dsh-draft-keepalive)
[![downloads](https://img.shields.io/npm/dt/dsh-draft-keepalive)](https://www.npmjs.com/package/dsh-draft-keepalive)
[![GitHub issues](https://img.shields.io/github/issues/yuwang/dsh-draft-keepalive)](https://github.com/yuwang/dsh-draft-keepalive/issues)
[![license](https://img.shields.io/github/license/yuwang/dsh-draft-keepalive)](https://github.com/yuwang/dsh-draft-keepalive/blob/main/LICENSE)

**Keeps unsent draft attachments across conversation switches, and lets you page through them once enlarged.** Paste an image, look at another conversation, come back: it is still in the composer, and a click opens a viewer with previous/next.

**切走再切回来，输入框里还没发送的图片和文件还在；点开放大后能左右翻页。**

如果它帮到你，欢迎到 [GitHub](https://github.com/yuwang/dsh-draft-keepalive) 点个 Star、到 [Issues](https://github.com/yuwang/dsh-draft-keepalive/issues/new) 提问题，也欢迎直接提交 PR。

---

## 它解决什么

DSH 会按会话保存**文字**草稿，但还没发送的图片和文件只存在于浏览器内存里：离开这个会话时它们被释放，回来只剩下你打的字，图没了。

这个插件把那些还没发送的附件按会话存进本机浏览器的 IndexedDB；回到该会话时，经**官方草稿通道**（`createDrafts` + `addAttachments`）把它们重建回输入框，缩略图、删除、上传进度、发送流程都还是 DSH 自己的那套。发送成功或你手动删掉附件后，记录立即清除。

| 你的操作 | 结果 |
| --- | --- |
| 粘贴图片，切到别的会话，再切回来 | 图片还在输入框里，可以直接发送 |
| 刷新页面、重启应用后再回到该会话 | 仍在（字节存在浏览器 IndexedDB 里） |
| 在别的会话里继续聊天 | 互不影响，各自保留各自的草稿 |
| 发送这条消息 | 转为持久附件，本插件随即删掉这条记录 |
| 手动删掉附件 | 立刻删掉记录 |
| 切走后一直不回来 | 记录 7 天后自动清理 |

保留这部分的动作完全在后台，没有新增按钮或面板。输入框上方的附件栏改由本插件渲染（外观与行为照原生复刻），这样才能让「点开放大」进入本插件的可翻页视图。

## 点开放大后能左右翻

点输入框里的草稿图片，会打开一个放大视图：

```
‹        [        大图        ]        ›
                2 / 5    关闭
```

- 两侧箭头或键盘 **← / →** 切换，到两端回环；底部显示「第几张 / 共几张」。
- **Esc** 或点遮罩关闭。
- 放大视图渲染在整页浮层上，不会被输入框卡片裁切。
- 附件栏本身仍是 64px 缩略图 + 隐藏滚动条 + 边缘翻页箭头 + 删除按钮 + 上传进度条，外观照原生实现复刻。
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

## 用起来是什么样

装好、启用，就结束了——不需要配置，也没有需要打开的页面。

1. 在某个会话里粘贴一张图，先不发送。
2. 切到别的会话做点别的事。
3. 切回来：图片仍在输入框里，接着按发送即可。

## 已知边界

- 放大翻页只作用于**未发送**的草稿图片。已经发出去的历史消息图片仍是 DSH 原生的单图灯箱——那一层要改同样得接管原生渲染槽位，本插件暂不做。
- 附件栏由本插件接管（`conversation.input.attachments`），属于**阴影原生 UI**：DSH 升级后若原生附件栏改了行为或观感，本插件不会自动跟随。拒绝提示简化为 `title`，文件卡片为近似复刻。
- 附件的字节存在**本机浏览器的 IndexedDB** 里，不上传、不跨设备同步；换一台机器或换一个浏览器就看不到。
- 只会保留你没发送的附件；发送成功或手动删除后，记录立即清除，不会再回填。
- 单个会话最多存 **25 MB**，超过就不再持久化（回退成 DSH 原本行为）；最多保留 **40 个**会话；**7 天**未变动的记录会被清理。
- 已经发送出去的图片本来就由 DSH 持久保存在 `DSH_HOME` 下，切回来一定在，和本插件无关。
- 这是 Web 客户端能力，作用于桌面应用和浏览器里的 DSH 界面；只在终端里用的 profile 不适用。
- 需要改上面几个上限时，编辑 `client.js` 顶部的 `MAX_SESSION_BYTES`、`MAX_SESSIONS`、`MAX_AGE_MS`。

## 更新日志

见 [CHANGELOG.md](CHANGELOG.md)。

## 许可证

MIT，见 [LICENSE](./LICENSE)。
