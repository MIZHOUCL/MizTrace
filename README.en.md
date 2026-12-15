<p align="center"><img src="./web/logo.png" width="84" alt="MizTrace"></p>
<h1 align="center">MizTrace</h1>
<p align="center">Keep a work journal on your computer and find the details weeks later.</p>
<p align="center"><a href="https://github.com/MIZHOUCL/MizTrace/releases/latest/download/MizTrace-Windows-x64-Setup.exe"><b>Download for Windows</b></a> · <a href="./docs/桌面打包与发布.md#免费在自己的-mac-上使用">macOS guide (中文)</a> · <a href="https://github.com/MIZHOUCL/MizTrace/releases">Releases</a> · <a href="./README.md">简体中文</a></p>

Open **Today** at the end of the day to see document changes, Git commits and AI conversations in order. Open a bubble to check the source, leave out anything irrelevant and add a note about a meeting or a test result. Write your own entry, create a draft offline, or preview the material and ask your chosen model to write a draft.

![Add a note about a retest, inspect the record and exclude an unrelated activity](./assets/today-en.gif)

## What stays on your computer?

- **Collection and storage are local by default.** No account is required. Your activity, notes, journals and reports stay on disk. Save entries as Markdown in a folder of your choice.
- **Choose your sources.** Pick folders and enable tools such as Codex, Claude Code, Copilot CLI and Kimi Code individually. You can turn off AI reply excerpts separately. Browser history, shell commands, SVN, Pi and OpenClaw are off by default.
- **Review before sending.** Select activities for a journal or source texts for a report. The app shows a preview before sending them to your configured model. If image support is enabled, journal requests include original images attached to the selected material. Search, editing, work items and export all work without an API key.

Optional remote SVN history queries contact the repository server. The desktop app checks GitHub for updates without sending journal data. You can turn this off in the Updates menu.

## Find and reuse past work

Expand any example below. All demos use fictional library and book club records.

<details>
<summary><b>Journal library</b> · Search for “renewal” and jump to the exact sentence</summary>

Search entries, drafts, reports and Markdown folders together. Each match shows highlighted text in context. Open a result to select the matching words, then collapse the list to edit, preview or check earlier versions.

![Search for renewal, jump between highlighted matches and collapse the list](./assets/library-en.gif)

</details>

<details>
<summary><b>Work items</b> · Follow one issue across conversations, documents and commits</summary>

MizTrace finds related records locally using ticket numbers, files and conversations. Pick records across dates and add your contribution, outcome and verification notes. Export verified work under a public project name for your résumé. The export leaves out raw conversations and internal verification notes.

![Review the history of a reminder fix and turn verified results into a résumé entry](./assets/work-en.gif)

</details>

<details>
<summary><b>Activity distribution</b> · Reconstruct Tuesday afternoon from the heatmap</summary>

Filter by project, source or time. Select an hour to see its records, then insert the ones you want into that day’s journal. Time between records is only an estimate of activity coverage.

![Select a time slot and insert two book club records into a journal](./assets/activity-en.gif)

</details>

<details>
<summary><b>Weekly and monthly reports</b> · Pick the entries you want to share</summary>

Choose a period, template and sources. Preview the original text, then generate a report with references or save an offline compilation to edit and export yourself.

![Preview selected journal entries and save a local compilation without a model](./assets/reports-en.gif)

</details>

## Getting started

The **Windows x64** installer includes the runtime. Choose your folders and sources on first launch. Use the desktop update menu to check for new versions.

On **macOS or Windows**, you can also run the local web app with Node.js 24. No project dependencies are required. For a desktop preview on macOS, see the [build and signing guide (中文)](./docs/桌面打包与发布.md#免费在自己的-mac-上使用).

```bash
git clone https://github.com/MIZHOUCL/MizTrace.git
cd MizTrace
node bin/miztrace.js ui
```

Free for individual use, including preparing your own reports for work. Organization-wide deployments, shared systems and commercial services require a separate license. See [LICENSE](./LICENSE) and the [licensing guide (中文)](./LICENSING.md).
