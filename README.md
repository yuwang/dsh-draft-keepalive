# dsh-draft-keepalive

**主页**：https://github.com/yuwang/dsh-draft-keepalive

[![npm version](https://img.shields.io/npm/v/dsh-draft-keepalive)](https://www.npmjs.com/package/dsh-draft-keepalive)
[![downloads](https://img.shields.io/npm/dt/dsh-draft-keepalive)](https://www.npmjs.com/package/dsh-draft-keepalive)
[![GitHub issues](https://img.shields.io/github/issues/yuwang/dsh-draft-keepalive)](https://github.com/yuwang/dsh-draft-keepalive/issues)
[![license](https://img.shields.io/github/license/yuwang/dsh-draft-keepalive)](https://github.com/yuwang/dsh-draft-keepalive/blob/main/LICENSE)

**Keeps unsent draft attachments across conversation switches.** Paste an image, look at another conversation, come back: it is still in the composer.

**切走再切回来，输入框里还没发送的图片和文件还在。**

如果它帮到你，欢迎到 [GitHub](https://github.com/yuwang/dsh-draft-keepalive) 点个 Star、到 [Issues](https://github.com/yuwang/dsh-draft-keepalive/issues/new) 提问题，也欢迎直接提交 PR。

---

## 它解决什么

DSH 会按会话保存**文字**草稿，但还没发送的图片和文件只存在于浏览器内存里：离开这个会话时它们被释放，回来只剩下你打的字，图没了。

这个插件让那个会话在你离开后继续存活，直到它的输入框里不再有未发送附件。回来后原生附件栏原样恢复——缩略图、删除、上传进度、发送流程都还是 DSH 自己的那套。

| 你的操作 | 结果 |
| --- | --- |
| 粘贴图片，切到别的会话，再切回来 | 图片还在输入框里，可以直接发送 |
| 在别的会话里继续聊天 | 互不影响，各自保留各自的草稿 |
| 发送这条消息 | 转为持久附件，本插件随即释放这个会话 |
| 手动删掉附件 | 立刻释放 |
| 切走后一直不回来 | 最多保留 2 小时后释放 |

它是**纯后台**插件：没有新增按钮、标签页或面板，界面上看不到任何变化。它只是不让附件被丢掉，展示仍然由 DSH 原本的附件栏负责。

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

- 附件只保存在浏览器内存里。**刷新页面、重启应用、或在另一个窗口打开同一个会话，附件栏仍然是空的**——这种时候只有文字草稿能恢复。
- 只会保留你没发送的附件，**不会**把它上传、复制或写到磁盘。
- 同时最多保留 **8 个**会话；再多时挤掉最旧的那个。
- 每个被保留的会话从最后一次观察到未发送附件起，**2 小时后**过期释放。
- 已经发送出去的图片本来就由 DSH 持久保存在 `DSH_HOME` 下，切回来一定在，和本插件无关。
- 这是 Web 客户端能力，作用于桌面应用和浏览器里的 DSH 界面；只在终端里用的 profile 不适用。
- 需要改上面两个上限时，编辑 `client.js` 顶部的 `RETAIN_TTL_MS` 和 `MAX_RETAINED_SESSIONS`。

## 更新日志

见 [CHANGELOG.md](CHANGELOG.md)。

## 许可证

MIT，见 [LICENSE](./LICENSE)。
