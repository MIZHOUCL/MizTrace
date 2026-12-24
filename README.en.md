<p align="center"><img src="./web/logo.png" width="84" alt="MizTrace"></p>
<h1 align="center">MizTrace</h1>
<p align="center">Turn AI conversations, document changes and your own notes into a daily update you can check against the original records.</p>
<p align="center"><a href="https://github.com/MIZHOUCL/MizTrace/releases/latest/download/MizTrace-Windows-x64-Setup.exe"><b>Download for Windows</b></a> · <a href="https://github.com/MIZHOUCL/MizTrace/releases/latest/download/MizTrace-macOS-arm64.dmg"><b>Download for Mac Apple Silicon</b></a> · <a href="https://github.com/MIZHOUCL/MizTrace/releases/latest/download/MizTrace-macOS-x64.dmg"><b>Download for Mac Intel</b></a> · <a href="./docs/桌面打包与发布.md#下载和安装-mac-版">Mac installation guide (中文)</a> · <a href="https://github.com/MIZHOUCL/MizTrace/releases">Releases</a> · <a href="./README.md">简体中文</a></p>

You spent the morning weighing options with an AI assistant, updated a spreadsheet after lunch and made a decision in a meeting. By the time you sit down to write your daily update, you have to dig through several conversations to remember what you chose and why.

**MizTrace is a personal work journal that runs on your computer.** Open **Today** to see questions and reply excerpts from several AI tools alongside the documents you changed. Pick the relevant records, add a line about the meeting and ask your chosen model to draft an update organized by task. Later, use those entries to prepare a weekly report, pick up an unfinished task or look up a decision from weeks ago.

**Open source under MIT · No account required · Offline drafting · Markdown export**

![Add a note about a retest, inspect the record and exclude an unrelated activity](./assets/today-en.gif)

## From an AI conversation to a daily update

Imagine organizing a book club event. In this fictional example, three records tell the story of how you handled a full guest list.

| Source | What you recorded |
| --- | --- |
| AI conversation | You asked, “What if someone cancels after the event fills up?” The assistant suggested a waiting list in signup order or a random draw. |
| Excel workbook | Since the last scan, `Book club signups.xlsx` has gained a “Waiting list” worksheet. |
| Meeting note | “We chose signup order so people can see their place in line. I'll add the policy to the signup notice tomorrow.” |

With those records selected, a short draft might read like this.

> **Book club registration** — We chose to fill cancellations in signup order instead of drawing names so everyone can see their place in line. The signup spreadsheet now includes a waiting list. Tomorrow I'll add the policy to the signup notice.

The spreadsheet shows what changed. The conversation captures the options you considered. Your note explains **why the team chose one**. If someone asks about the decision later, search for “waiting list” to find the entry.

## Where MizTrace saves time

- **Find the exchange that mattered.** For supported local sessions, MizTrace pairs your questions with excerpts from the corresponding final replies. Pick out the useful discussion without reopening each tool and copying a long conversation.
- **Show your contribution.** In operations, administration or product work, you might ask AI for a first draft, then check the figures and agree on a plan with colleagues. A short note helps distinguish what the assistant suggested from what you actually confirmed.
- **Review and copy.** MizTrace checks each paragraph's source references in the AI draft and omits passages without valid references. **Copy Markdown** removes the footnotes for you.
- **Pick up where you left off.** Connect discussions, document changes, commits and test results across several days. Reuse the same records for a handover, a weekly report or a performance review.

## What stays on your computer?

- **Collection and storage are local by default.** No account is required. Your activity, notes, journals and reports stay on disk. Save entries as Markdown in a folder of your choice.
- **Choose your sources.** Select folders and enable local sessions from WorkBuddy, Codex, Claude Code, Cursor, Copilot CLI, Kimi Code and other tools individually. What MizTrace can extract depends on the records each tool saves locally. You can turn off reply excerpts separately. Browser history, shell commands, SVN, Pi and OpenClaw are off by default.
- **Control how much of a document is read.** With **Document outlines** enabled, MizTrace can read Word headings or the first paragraph and PowerPoint slide titles. Excel comparisons use worksheet names and checksums without reading cell values. The journal library reads the contents of Markdown files in folders you add for full-text search.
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

Choose a period and preview the entries. Pick a work update, engineering report, personal review or 5W2H template, or create your own. Check an AI draft against the original passages or save an offline compilation in date order to edit and export yourself.

![Preview selected journal entries and save a local compilation without a model](./assets/reports-en.gif)

</details>

## Getting started

The [Windows x64 installer](https://github.com/MIZHOUCL/MizTrace/releases/latest/download/MizTrace-Windows-x64-Setup.exe) includes the runtime. Use the desktop update menu to check for new versions.

1. **Choose your sources.** On first launch, pick a folder you work in regularly and enable the AI tools you use.
2. **Pick what matters.** In **Today**, open a record to see the details. Click × to leave it out of the entry. Use **My notes** to capture an agreement from a call or your next step.
3. **Draft and save.** Choose **Rules-based** to draft offline. To use AI, configure your model in **Settings → Model service** and select **Write with AI**. Choose a summary, timeline, review or brief format, or create your own template. Review the text, then copy it as Markdown or save it to your journal folder.

If you send a daily update, save a preference like this in **Settings → Writing instructions** to reuse it each day.

> Write one paragraph per task. Lead with today's outcome, then explain the key decision and why we made it in one sentence. Combine repeated discussions of the same issue. Only include next steps we've agreed on.

<details>
<summary><b>Run from source</b> · macOS / Windows</summary>

On **macOS or Windows**, you can also run the local web app with Node.js 24. No project dependencies are required. For a desktop preview on macOS, see the [build and signing guide (中文)](./docs/桌面打包与发布.md#在自己的-mac-上开发或构建预览包).

```bash
git clone https://github.com/MIZHOUCL/MizTrace.git
cd MizTrace
node bin/miztrace.js ui
```

</details>

## Community and feedback

- [linux.do](https://linux.do/) · A developer community for discussing technology and sharing experiences with AI tools.
- [GitHub Issues](https://github.com/MIZHOUCL/MizTrace/issues) · Report a problem, suggest an improvement or request support for another AI tool.

## License

MizTrace is open source under the [MIT License](./LICENSE). Individuals and organizations may use, modify and redistribute it, including commercially. Keep the copyright and license notices when redistributing. See the [licensing guide (中文)](./LICENSING.md) and [third-party notices](./THIRD_PARTY_NOTICES.md).
