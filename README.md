<p align="center"><img src="./web/logo.png" width="84" alt="MizTrace"></p>
<h1 align="center">MizTrace · 觅迹</h1>
<p align="center">在本机把一天的工作记下来，隔了几周也能找回当时的思路。</p>
<p align="center"><a href="https://github.com/MIZHOUCL/MizTrace/releases/latest/download/MizTrace-Windows-x64-Setup.exe"><b>下载 Windows 版</b></a> · <a href="./docs/桌面打包与发布.md#免费在自己的-mac-上使用">macOS 使用指南</a> · <a href="https://github.com/MIZHOUCL/MizTrace/releases">更新记录</a> · <a href="./README.en.md">English</a></p>

下班前打开 **今日记录**，就能按时间看到改过的文档、Git 提交和 AI 对话。点开一段看原始记录，去掉无关的内容，再补一句会议结论或复测结果。可以自己写，用本地规则排成日记，也可以预览后交给你选的模型润色。

![在今日记录中补一条复测手记，查看详情，再把无关活动移出日记](./assets/today-zh.gif)

## 数据留在哪儿，哪些会发出去？

- **默认在本机采集和保存。** 无需注册。手记、活动记录、日记和报告保存在本地，也可以把日记存成 Markdown，放到自己的笔记目录。
- **自己选来源。** 指定扫描目录，按工具开关 Codex、Claude Code、Copilot CLI、Kimi Code 等会话，还能单独关闭 AI 回复摘录。浏览记录、终端、SVN、Pi 和 OpenClaw 默认关闭。
- **用 AI 前先看内容。** 在界面里选好日记素材或报告原文，展开预览，确认后才发给你配置的模型。日记开启图片支持时，选中素材里的原图也会发送。无需 API Key 就能搜索、补写、关联事项和导出。

开启 SVN 远程提交查询会连接版本库。桌面版默认向 GitHub 检查更新，可在「更新」菜单关闭，检查时不上传日记。

## 写完以后，还能这样用

下面的演示使用虚构的图书借阅和读书会记录。点击展开查看操作。

<details>
<summary><b>日记库</b> · 搜「续借」，直接跳到某天写过的那一句</summary>

跨日记、草稿、报告和已添加的 Markdown 目录搜索。每处命中都有上下文和高亮，点一下就能定位原文。收起列表后可以专心编辑、预览和查看历史版本。

![搜索续借，查看多处命中并跳到原文，收起日记列表](./assets/library-zh.gif)

</details>

<details>
<summary><b>工作事项</b> · 把几天里的提问、文档改动和提交串成一件事</summary>

在本机按工单号、文件和对话找关联。可以切换日期补选记录，写下自己的贡献、结果和验证方式。核实后，用项目别名导出简历片段，原始对话和内部验证笔记留在本机。

![核对到期提醒的跨天记录，填写贡献和结果，导出项目经历](./assets/work-zh.gif)

</details>

<details>
<summary><b>活动分布</b> · 忘了周二下午做过什么，就从那一格补写</summary>

按项目、来源或时段查看活动。点热力图里的某个小时，选几条记录插入当天日记。记录之间的时间跨度不等于工时。

![从活动热力图定位读书会准备时段，选取两条记录插入日记](./assets/activity-zh.gif)

</details>

<details>
<summary><b>周报 / 月报</b> · 选择要汇报的几篇日记，保留原文依据</summary>

选日期、模板和素材，逐篇预览。可以用 AI 整理进展并核对引文，或离线保存一份按日期排好的素材汇编，自己编辑后导出。

![选择本周的日记，核对原文并在本机保存素材汇编](./assets/reports-zh.gif)

</details>

## 开始使用

**Windows x64** 安装包自带运行环境。首次打开时选择目录和来源。已安装的版本可在桌面菜单「更新 → 检查更新…」查看新版。

**macOS 和 Windows** 也能直接运行本地网页。安装 Node.js 24 后执行以下命令，无需安装项目依赖。Mac 桌面预览包与签名说明见[使用指南](./docs/桌面打包与发布.md#免费在自己的-mac-上使用)。

```bash
git clone https://github.com/MIZHOUCL/MizTrace.git
cd MizTrace
node bin/miztrace.js ui
```

个人自用免费，包括自己写周报交给公司。企业统一部署、团队共享系统或对外商业服务需另行授权。详见[授权说明](./LICENSING.md)和 [LICENSE](./LICENSE)。
