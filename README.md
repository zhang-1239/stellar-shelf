# stellar-shelf · 星海书架

把书架渲染成可以走进去的 3D 星空：星系按题材分组，星星的颜色表示「未读 / 在读 / 已读完」，靠近时才显出封面。

## 功能

- 导入 EPUB / PDF / TXT / MOBI / AZW3 / DOCX / Markdown，全屏阅读器；
- 标记「未读 / 在读 / 已读完」，摘录与笔记本；
- 六种显示模式、八种中文字体；
- 纯本地：书和笔记只存在本机，不联网、不上传。

## 安装

```bash
dsh plugin add @zhangxij/stellar-shelf
```

装完重启 DSH，侧边栏出现「星海书架」。

## 数据

- 书库默认放在用户目录下的 `stellar-shelf` 数据目录，可在设置里改；
- 支持导入/导出笔记（Markdown）。

## 开发

```bash
npm pack --dry-run
node --check index.js
```

## License

MIT
