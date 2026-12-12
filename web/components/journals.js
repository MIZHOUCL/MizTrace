import { api } from '../lib/api.js';
import { renderMd } from '../lib/md.js';
import { lang } from '../lib/i18n.js';
import { formatSelection } from '../lib/editor.js';
import { highlightText } from '../lib/highlight.js';
import { JournalMaterials } from './journal-materials.js';
import { JournalDirectories } from './journal-directories.js';

const { ref, computed, watch, onMounted, onBeforeUnmount, nextTick, h } = window.Vue;
const Highlight = ({ value, query, target }) => h('span', highlightText(value, query, target).map((part) =>
  part.match ? h('mark', { class: { 'hit-target': part.target } }, part.text) : part.text));
export const JournalLibrary = {
  components: { JournalDirectories, Highlight, JournalMaterials },
  props: { active: Boolean, today: String, config: Object },
  emits: ['saved'],
  setup(props, { expose, emit }) {
    const L = (zh, en) => lang.value === 'en' ? en : zh;
    const documents = ref([]), warnings = ref([]), search = ref(''), filter = ref('all');
    const searchResults = ref([]), searchWarnings = ref([]), searchTotal = ref(0), searchTruncated = ref(false);
    const materials = ref(false), materialScope = ref(null), materialVersion = ref(0);
    const activeHit = ref(null), searchBusy = ref(false), searchError = ref('');
    const selected = ref(null), text = ref(''), savedText = ref(''), editor = ref(null);
    const loading = ref(false), opening = ref(false), saving = ref(false), error = ref(''), message = ref('');
    const mode = ref('split'), newDate = ref(props.today), showCreate = ref(false), history = ref(null);
    const conflict = ref(false), historyBusy = ref(false);
    const directories = ref([]), managing = ref(false);
    const listCollapsed = ref(localStorage.getItem('mt_journal_list_collapsed') === '1');
    function toggleList() {
      listCollapsed.value = !listCollapsed.value;
      localStorage.setItem('mt_journal_list_collapsed', listCollapsed.value ? '1' : '0');
    }
    async function directoriesChanged(roots) {
      directories.value = roots;
      await refresh();
      if (selected.value?.kind === 'file' && !documents.value.some((d) => d.id === selected.value.id) && !dirty.value) {
        selected.value = null; text.value = ''; savedText.value = '';
      }
    }
    let request = 0, listRequest = 0, searchRequest = 0, previewTimer, searchTimer;
    const previewText = ref('');
    const undo = [], redo = [];
    let lastInput = 0;
    const dirty = computed(() => selected.value && text.value !== savedText.value);
    const filtered = computed(() => {
      const query = search.value.trim().toLowerCase();
      return documents.value.filter((d) => (filter.value === 'all' || d.kind === filter.value) &&
        `${d.title} ${d.date} ${d.relativePath || ''}`.toLowerCase().includes(query));
    });
    const html = computed(() => renderMd(previewText.value));
    const charCount = computed(() => text.value.length);
    const kindName = (kind) => ({ file: L('Markdown 文件', 'Markdown file'), journal: L('本地日记', 'Local journal'), draft: L('生成草稿', 'Draft'), report: L('周报 / 月报', 'Reports') })[kind];
    const timeLabel = (v) => v ? new Date(v).toLocaleString(lang.value === 'en' ? 'en-US' : 'zh-CN') : '';

    async function refresh() {
      const seq = ++listRequest;
      loading.value = true;
      try {
        const result = await api('GET', '/api/journals');
        if (seq !== listRequest) return;
        documents.value = result.documents; warnings.value = result.warnings;
        directories.value = result.directories;
        if (search.value.trim()) searchAll();
        return true;
      } catch (e) { if (seq === listRequest) error.value = e.message; }
      finally { if (seq === listRequest) loading.value = false; }
    }
    function searchAll() {
      clearTimeout(searchTimer);
      activeHit.value = null;
      const query = search.value.trim(), seq = ++searchRequest;
      searchError.value = ''; searchWarnings.value = [];
      if (!query) {
        searchResults.value = []; searchTotal.value = 0; searchTruncated.value = false; searchBusy.value = false;
        return;
      }
      searchResults.value = []; searchTotal.value = 0; searchTruncated.value = false;
      searchBusy.value = true;
      searchTimer = setTimeout(async () => {
        try {
          const params = new URLSearchParams({ q: query, kind: filter.value });
          const result = await api('GET', '/api/journals/search?' + params.toString());
          if (seq !== searchRequest) return;
          searchResults.value = result.hits; searchTotal.value = result.total;
          searchTruncated.value = result.truncated; searchWarnings.value = result.warnings;
        } catch (e) { if (seq === searchRequest) searchError.value = e.message; }
        finally { if (seq === searchRequest) searchBusy.value = false; }
      }, 220);
    }
    function canReplace() {
      if (saving.value) return false;
      return !dirty.value || confirm(L('当前编辑尚未保存。放弃这些修改并继续？', 'Discard the unsaved changes and continue?'));
    }
    function install(doc) {
      materials.value = false; materialScope.value = null;
      activeHit.value = null;
      selected.value = doc; text.value = doc.markdown.replace(/\r\n?/g, '\n'); savedText.value = text.value;
      previewText.value = doc.markdown; undo.length = 0; redo.length = 0;
      history.value = null; conflict.value = false; error.value = ''; message.value = '';
    }
    async function openDocument(id, hit = null) {
      if (!canReplace()) return false;
      const seq = ++request;
      opening.value = true; error.value = '';
      let opened = false;
      try {
        const doc = await api('GET', `/api/journals/document?id=${encodeURIComponent(id)}`);
        if (seq === request) { install(doc); opened = true; }
      } catch (e) { if (seq === request) error.value = e.message; }
      finally { if (seq === request) opening.value = false; }
      if (opened && hit && searchResults.value.includes(hit)) {
        const doc = selected.value;
        if (hit.revision && hit.revision !== doc.revision) {
          message.value = L('原文已变化，已重新搜索，请重新选择。', 'Text changed. Results refreshed; select a match again.');
          searchAll();
          return true;
        }
        activeHit.value = hit;
        if (hit.start == null) return true;
        mode.value = 'source';
        await nextTick();
        const el = editor.value;
        if (!el || seq !== request) return false;
        // The textarea normalizes CRLF; file offsets refer to the unmodified source.
        const start = doc.markdown.slice(0, hit.start).replace(/\r\n?/g, '\n').length;
        el.focus();
        el.setSelectionRange(start, start + hit.end - hit.start);
        // Measure wrapping using an offscreen copy without changing the editor's undo state.
        const mirror = el.cloneNode(false);
        mirror.style.cssText = 'position:fixed;left:-100000px;top:0;height:0;min-height:0;width:' + el.offsetWidth + 'px;overflow-y:scroll';
        mirror.value = el.value.slice(0, start);
        el.after(mirror);
        el.scrollTop = Math.max(0, mirror.scrollHeight - el.clientHeight / 2);
        mirror.remove();
        el.scrollIntoView({ block: 'nearest' });
      }
      return opened;
    }
    async function openSearchResult(hit) { await openDocument(hit.documentId, hit); }
    async function openSaved(saved) {
      await refresh();
      const entry = documents.value.find((d) => saved.path && d.path === saved.path && d.kind === 'file');
      await openDocument(entry?.id || saved.id);
    }
    async function openDate(date, scope) {
      if (opening.value || saving.value) return;
      if (selected.value?.date !== date || selected.value.kind === 'report') {
        if (!await refresh()) return;
        const dated = documents.value.filter((d) => d.date === date && d.kind !== 'report');
        const candidates = dated.some((d) => d.hasBody) ? dated.filter((d) => d.hasBody) : dated;
        const entry = candidates.find((d) => d.kind === 'journal') || candidates.find((d) => d.kind === 'file') || candidates[0];
        if (entry) { if (!await openDocument(entry.id)) return; }
        else { newDate.value = date; if (!await create()) return; }
      }
      activeHit.value = null;
      materialVersion.value++;
      materialScope.value = scope || null;
      materials.value = true;
      mode.value = 'source';
      await nextTick();
      if (editor.value) editor.value.setSelectionRange(text.value.length, text.value.length);
      editor.value?.closest('.journal-workspace')?.scrollIntoView({ block: 'start' });
    }
    async function insertMaterial(lines) {
      if (opening.value || saving.value || !selected.value || !lines) return;
      const at = editor.value?.selectionEnd ?? text.value.length;
      const before = text.value.slice(0, at), after = text.value.slice(at);
      const addition = (before && !before.endsWith('\n') ? '\n' : '') + lines + (after.startsWith('\n') ? '' : '\n');
      remember(); lastInput = 0;
      text.value = before + addition + after;
      if (mode.value === 'preview') mode.value = 'source';
      await nextTick();
      const end = at + addition.length;
      editor.value?.focus(); editor.value?.setSelectionRange(end, end);
    }
    async function create() {
      if (opening.value || !canReplace()) return;
      const seq = ++request;
      opening.value = true; error.value = '';
      try {
        const result = await api('POST', '/api/journals', { date: newDate.value });
        if (seq !== request) return;
        install(result.document); showCreate.value = false;
        if (result.existing) message.value = L('已打开当天已有记录。', 'Opened the existing entry for this date.');
        await refresh();
        await nextTick(); editor.value?.focus();
        return true;
      } catch (e) { if (seq === request) error.value = e.message; }
      finally { if (seq === request) opening.value = false; }
    }
    async function save() {
      if (!selected.value || saving.value || opening.value || !dirty.value) return;
      const doc = selected.value, submitted = text.value;
      saving.value = true; error.value = ''; message.value = '';
      try {
        const result = await api('PUT', '/api/journals/document', { id: doc.id, revision: doc.revision, markdown: submitted });
        if (selected.value?.id !== doc.id) return;
        selected.value = result; savedText.value = submitted; conflict.value = false;
        message.value = L('已保存到本机', 'Saved locally'); history.value = null;
        emit('saved'); await refresh();
      } catch (e) { error.value = e.message; conflict.value = e.status === 409; }
      finally { saving.value = false; }
    }
    function download() {
      const blob = new Blob([text.value], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob), a = document.createElement('a');
      a.href = url; a.download = `${(selected.value?.title || 'journal').replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').slice(0, 100)}.md`;
      a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    function remember() { undo.push(text.value); if (undo.length > 40) undo.shift(); redo.length = 0; }
    function input(e) {
      if (Date.now() - lastInput > 600 || !undo.length) remember();
      lastInput = Date.now(); text.value = e.target.value; message.value = '';
    }
    async function format(action) {
      if (opening.value) return;
      if (mode.value === 'preview') { mode.value = 'split'; await nextTick(); }
      const el = editor.value;
      if (!el) return;
      remember(); lastInput = 0;
      const result = formatSelection(text.value, el.selectionStart, el.selectionEnd, action);
      text.value = result.text;
      await nextTick(); el.focus(); el.setSelectionRange(result.start, result.end);
    }
    function undoEdit(reverse = false) {
      if (opening.value || !selected.value) return;
      const from = reverse ? redo : undo, to = reverse ? undo : redo;
      if (!from.length) return;
      to.push(text.value); text.value = from.pop(); lastInput = 0;
    }
    function keys(e) {
      if (!props.active || !(e.ctrlKey || e.metaKey) || document.querySelector('.overlay')) return;
      const key = e.key.toLowerCase();
      if (key === 's') { e.preventDefault(); save(); }
      else if (e.target === editor.value && ['b', 'i', 'z', 'y'].includes(key)) {
        e.preventDefault();
        if (key === 'b' || key === 'i') format(key === 'b' ? 'bold' : 'italic');
        else undoEdit(key === 'y' || e.shiftKey);
      }
    }
    function beforeUnload(e) { if (dirty.value || saving.value) { e.preventDefault(); e.returnValue = ''; } }
    async function showHistory() {
      if (!selected.value || historyBusy.value) return;
      if (history.value) { history.value = null; return; }
      const id = selected.value.id;
      historyBusy.value = true;
      try {
        const result = await api('GET', `/api/journals/history?id=${encodeURIComponent(id)}`);
        if (selected.value?.id === id) history.value = result.revisions;
      } catch (e) { error.value = e.message; }
      finally { historyBusy.value = false; }
    }
    async function restore(revision) {
      if (!canReplace()) return;
      const id = selected.value.id, seq = ++request;
      opening.value = true;
      try {
        const result = await api('GET', `/api/journals/history?id=${encodeURIComponent(id)}&revision=${revision.id}`);
        if (seq !== request || selected.value?.id !== id) return;
        remember(); text.value = result.markdown; history.value = null;
        message.value = L('历史版本已放入编辑器，检查后保存即可恢复。', 'Version loaded into the editor. Save after reviewing.');
      } catch (e) { error.value = e.message; }
      finally { if (seq === request) opening.value = false; }
    }
    function onPreviewClick(e) {
      if (e.target.closest('sup.fn a')) e.currentTarget.querySelector('.fns')?.setAttribute('open', '');
    }
    watch(text, (v) => { clearTimeout(previewTimer); previewTimer = setTimeout(() => { previewText.value = v; }, 180); });
    watch(() => props.config, () => { materials.value = false; });
    watch(() => props.active, (v) => { if (v) refresh(); });
    watch(() => props.today, (v) => { if (!newDate.value) newDate.value = v; });
    watch([search, filter], searchAll);
    onMounted(() => { if (props.active) refresh(); document.addEventListener('keydown', keys); window.addEventListener('beforeunload', beforeUnload); window.addEventListener('miztrace-before-update', beforeUnload); });
    onBeforeUnmount(() => { clearTimeout(previewTimer); clearTimeout(searchTimer); request++; listRequest++; searchRequest++; document.removeEventListener('keydown', keys); window.removeEventListener('beforeunload', beforeUnload); window.removeEventListener('miztrace-before-update', beforeUnload); });
    expose({ openSaved, openDocument, openDate, refresh });
    const searchFieldName = (field) => ({ content: L('正文', 'Content'), title: L('标题', 'Title'), date: L('日期', 'Date'), path: L('路径', 'Path') })[field];
    return { L, documents, warnings, search, filter, filtered, searchResults, searchWarnings, searchTotal, searchTruncated, searchBusy, searchError, searchFieldName, selected, text, editor, loading, opening, saving, error, message,
      directories, managing, listCollapsed, toggleList, directoriesChanged, canChangeDirectories: () => !dirty.value && !saving.value && !opening.value,
      mode, newDate, showCreate, history, conflict, historyBusy, dirty, html, charCount, kindName, timeLabel,
      refresh, openDocument, openSearchResult, activeHit, materials, materialScope, materialVersion, insertMaterial, create, save, download, input, format, undoEdit, showHistory, restore, onPreviewClick };
  },
  template: `
  <section class="journal-library" :aria-label="L('日记库', 'Journal library')">
    <header class="library-heading">
      <div><p class="eyebrow">YOUR PERSONAL ARCHIVE</p><h1>{{ L('日记库', 'Journal library') }} <span>{{ documents.length }}</span></h1><p>{{ L('让每一天的记录，都能被重新找到和继续书写。', 'Find your past days. Keep the story going.') }}</p></div>
      <div class="library-actions"><button class="btn" @click="refresh" :disabled="loading">{{ L('刷新列表', 'Refresh') }}</button><button class="btn primary" @click="showCreate = !showCreate">＋ {{ L('新建日记', 'New entry') }}</button></div>
    </header>
    <form v-if="showCreate" class="create-journal" @submit.prevent="create"><label>{{ L('日记日期', 'Date') }} <input type="date" v-model="newDate" required></label><button class="btn primary" :disabled="opening || saving">{{ L('创建 / 打开', 'Create / Open') }}</button><span class="fine">{{ L('同一天已有记录时直接打开。新日记先保存在本机。', 'Existing dates open directly. New entries are stored locally.') }}</span></form>
    <p v-for="warning in warnings" :key="warning" class="library-notice">{{ warning }}</p>
    <journal-directories v-if="managing" :directories="directories" :can-change="canChangeDirectories" @close="managing=false" @changed="directoriesChanged"></journal-directories>
    <div class="library-layout" :class="{'list-collapsed':listCollapsed}">
      <aside class="journal-list" :aria-label="L('历史日记', 'Past entries')">
        <div class="journal-list-heading"><strong v-if="!listCollapsed">{{ L('全部记录', 'All entries') }}</strong><button class="btn small quiet" @click="toggleList" :aria-expanded="!listCollapsed" :aria-label="listCollapsed ? L('展开日记列表', 'Expand journal list') : L('收起日记列表', 'Collapse journal list')" :title="listCollapsed ? L('展开日记列表', 'Expand journal list') : L('收起日记列表', 'Collapse journal list')">{{ listCollapsed ? '›' : '‹' }}</button></div>
        <button v-if="listCollapsed" class="btn small quiet collapsed-folders" @click="managing=true" :title="L('管理日记目录', 'Journal folders')" :aria-label="L('管理日记目录', 'Journal folders')">▤</button>
        <template v-if="!listCollapsed">
        <div class="journal-search"><input type="search" v-model="search" maxlength="120" :placeholder="L('搜索标题、正文、日期或路径…', 'Search titles, content, dates or paths…')" :aria-label="L('全局搜索日记', 'Search all entries')"><select v-model="filter" :aria-label="L('日记类型', 'Entry type')"><option value="all">{{ L('全部记录', 'All entries') }}</option><option value="file">{{ kindName('file') }}</option><option value="journal">{{ kindName('journal') }}</option><option value="draft">{{ kindName('draft') }}</option><option value="report">{{ kindName('report') }}</option></select></div>
        <div class="journal-entries" :aria-busy="loading || searchBusy">
          <template v-if="search.trim()">
          <p class="fine list-empty" v-if="searchBusy">{{ L('正在搜索全部记录…', 'Searching all entries…') }}</p>
          <p class="fine list-empty" v-else-if="searchError" role="alert">{{ searchError }}</p>
          <p class="fine list-empty" v-else-if="!searchResults.length">{{ L('没有找到匹配内容。', 'No matching entries.') }}</p>
          <button v-for="hit in searchResults" :key="hit.documentId + ':' + hit.field + ':' + hit.start" class="journal-entry search-result" :class="{selected: activeHit === hit}" :aria-current="activeHit === hit ? 'true' : undefined" :disabled="saving || opening" @click="openSearchResult(hit)">
            <span class="entry-date"><highlight :value="hit.date || L('未标注日期', 'Undated')" :query="search"></highlight><i v-if="selected?.id === hit.documentId && dirty" :title="L('未保存', 'Unsaved')"></i></span>
            <strong><highlight :value="hit.title" :query="search"></highlight></strong><span class="entry-source">{{ kindName(hit.kind) }} · {{ searchFieldName(hit.field) }}<template v-if="hit.line"> · {{ L('第', 'Line ') }}{{ hit.line }}{{ L('行', '') }}</template></span>
            <small class="search-excerpt"><highlight :value="hit.excerpt" :query="search" :target="hit.excerptMatchStart"></highlight></small>
          </button>
          <p class="fine list-empty" v-if="!searchBusy && searchTotal">{{ searchTotal }} {{ L('处命中', 'matches') }}<span v-if="searchTruncated"> · {{ L('仅显示前 1000 处', 'showing the first 1,000') }}</span></p>
          <p v-for="warning in searchWarnings" :key="warning" class="library-notice">{{ warning }}</p>
          </template>
          <template v-else>
          <p class="fine list-empty" v-if="loading && !documents.length">{{ L('正在读取日记…', 'Loading entries…') }}</p>
          <p class="fine list-empty" v-else-if="!filtered.length">{{ documents.length ? L('没有匹配的记录。', 'No matching entries.') : L('这里还没有日记。新建第一篇，或点击下面的「管理日记目录」选择文件夹。', 'Create an entry or choose folders below.') }}</p>
          <button v-for="doc in filtered" :key="doc.id" class="journal-entry" :class="{selected: selected?.id === doc.id}" :aria-current="selected?.id === doc.id ? 'true' : undefined" :disabled="saving || opening" @click="openDocument(doc.id)">
            <span class="entry-date">{{ doc.date || L('未标注日期', 'Undated') }}<i v-if="selected?.id === doc.id && dirty" :title="L('未保存', 'Unsaved')"></i></span><strong>{{ doc.title }}</strong><span class="entry-source">{{ kindName(doc.kind) }}</span><small v-if="doc.relativePath">{{ doc.relativePath }}</small>
          </button>
          </template>
        </div>
        <footer class="journal-list-footer"><span class="fine">{{ directories.length }} {{ L('个目录 · Markdown + 本地记录', 'folders · Markdown + local entries') }}</span><button class="btn small quiet" @click="managing=true">{{ L('管理日记目录', 'Journal folders') }} ↗</button></footer>
        </template>
      </aside>
      <section class="journal-workspace" :aria-busy="opening">
        <p v-if="error" class="library-error" role="alert">{{ error }}</p>
        <div v-if="conflict && selected" class="conflict-actions"><button class="btn small" @click="download">{{ L('导出我的编辑', 'Export my edits') }}</button><button class="btn small" @click="openDocument(selected.id)">{{ L('重新打开最新版本', 'Reopen latest version') }}</button></div>
        <div v-if="!selected" class="journal-welcome"><span class="archive-icon" aria-hidden="true">▤</span><h2>{{ L('留住记录，也留出修改的余地', 'A place for your daily story') }}</h2><p>{{ L('从左侧打开一篇日记，或开始今天的记录。', 'Open an entry on the left, or start writing today.') }}</p><button class="btn primary" @click="showCreate = true">＋ {{ L('写一篇日记', 'Write an entry') }}</button><p class="fine">{{ L('无需配置模型。支持 Markdown 编辑和预览。', 'No AI setup required. Edit and preview Markdown.') }}</p></div>
        <template v-else>
          <header class="editor-heading"><div><h2>{{ selected.title }}</h2><p :title="selected.path || ''">{{ kindName(selected.kind) }} · {{ selected.kind === 'file' ? selected.relativePath : L('保存在本地数据库', 'Stored in local database') }}</p></div><button class="btn primary" @click="save" :disabled="!dirty || saving || opening">{{ saving ? L('保存中…', 'Saving…') : L('保存', 'Save') }} <kbd>⌘ / Ctrl S</kbd></button></header>
          <div class="editor-options"><div class="seg" :aria-label="L('编辑器视图', 'Editor view')"><button :class="{on:mode==='source'}" @click="mode='source'">{{ L('编辑', 'Edit') }}</button><button :class="{on:mode==='split'}" @click="mode='split'">{{ L('分栏', 'Split') }}</button><button :class="{on:mode==='preview'}" @click="mode='preview'">{{ L('预览', 'Preview') }}</button></div><span class="spacer"></span><button class="btn small" v-if="selected.date && selected.kind !== 'report'" :aria-expanded="materials" @click="materials = !materials; materialScope = null">{{ L('当天素材', 'Day material') }}</button><button class="btn small quiet" @click="showHistory" :disabled="historyBusy || opening">{{ L('历史版本', 'Versions') }}</button><button class="btn small quiet" @click="download">{{ L('导出 .md', 'Export .md') }}</button></div>
          <journal-materials v-if="materials" :key="materialVersion" :date="selected.date" :scope="materialScope" :text="text" :disabled="opening || saving" @insert="insertMaterial" @close="materials=false"></journal-materials>
          <div v-if="history" class="version-list"><p class="fine">{{ L('最近 50 个修改前版本。载入后需要手动保存。', 'Up to 50 previous versions. Save manually after loading.') }}</p><p v-if="!history.length">{{ L('还没有历史版本。首次修改保存后会保留旧版。', 'The original version is kept when you first save an edit.') }}</p><button v-for="revision in history" :key="revision.id" class="btn small" @click="restore(revision)" :disabled="saving || opening">{{ timeLabel(revision.createdAt) }} · #{{ revision.id }}</button></div>
          <div class="markdown-toolbar" v-if="mode !== 'preview'" :aria-label="L('Markdown 格式', 'Markdown formatting')">
            <button @click="format('heading')" :title="L('标题', 'Heading')">H2</button><button @click="format('bold')" :title="L('粗体 Ctrl/⌘ B', 'Bold Ctrl/⌘ B')"><b>B</b></button><button @click="format('italic')" :title="L('斜体 Ctrl/⌘ I', 'Italic Ctrl/⌘ I')"><i>I</i></button><button @click="format('strike')" :title="L('删除线', 'Strikethrough')"><s>S</s></button><span></span><button @click="format('list')" :title="L('无序列表', 'Bullet list')">≡</button><button @click="format('ordered')" :title="L('有序列表', 'Numbered list')">1.</button><button @click="format('task')" :title="L('待办', 'Task list')">☑</button><button @click="format('quote')" :title="L('引用', 'Quote')">❞</button><button @click="format('code')" :title="L('行内代码', 'Inline code')">&lt;/&gt;</button><button @click="format('block')" :title="L('代码块', 'Code block')">{ }</button><button @click="format('link')" :title="L('链接', 'Link')">↗</button><button @click="format('table')" :title="L('表格', 'Table')">▦</button><span></span><button @click="undoEdit()" :title="L('撤销', 'Undo')">↶</button><button @click="undoEdit(true)" :title="L('重做', 'Redo')">↷</button>
          </div>
          <div class="editor-panes" :class="mode"><textarea v-show="mode !== 'preview'" ref="editor" :value="text" @input="input" :disabled="opening" spellcheck="false" :aria-label="L('Markdown 正文', 'Markdown source')" :placeholder="L('从一行文字开始…', 'Start with a line…')"></textarea><article v-show="mode !== 'source'" class="md editor-preview" v-html="html" @click="onPreviewClick"></article></div>
          <footer class="editor-status" aria-live="polite"><span :class="{unsaved:dirty}">{{ dirty ? L('● 有未保存修改', '● Unsaved changes') : L('✓ 已保存', '✓ Saved') }}</span><span>{{ charCount }} {{ L('字符', 'characters') }}</span><span class="spacer"></span><span>{{ message }}</span></footer>
          <p class="editor-note">{{ L('手动编辑的内容需重新核对事实；图片语法仅显示说明，不加载远程图片。', 'Manually edited facts need review. Image syntax displays a label without loading remote images.') }}</p>
        </template>
      </section>
    </div>
  </section>`,
};
