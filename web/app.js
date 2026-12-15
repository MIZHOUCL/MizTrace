/**
 * MizTrace 前端。Vue 3 运行时模板，无构建步骤，ES 模块直接由本地服务提供。
 * 交互模型：一天是一张时间板，模块是落在上面的一滴墨迹。默认全部写进日记，戳破不想写的；戳破可撤销。
 */
import { api } from './lib/api.js';
import { renderMd } from './lib/md.js';
import { dateWords, relativeDay, shiftIso, daySentence, sourcesSentence, catVar, CAT_WORD, CATS, num } from './lib/format.js';
import { t, lang, setLang, LANGS } from './lib/i18n.js';
import { DayBoard } from './components/dayboard.js';
import { Drawer } from './components/drawer.js';
import { SetupPanel } from './components/setup.js';
import { PreviewModal, SettingsModal } from './components/modals.js';
import { ListView } from './components/listview.js';
import { NotesBox } from './components/notes.js';
import { JournalLibrary } from './components/journals.js';
import { AppUpdates } from './components/app-updates.js';
import { Reports } from './components/reports.js';
import { ActivityDistribution } from './components/activity.js';
import { WorkItems } from './components/work-items.js';

const { createApp, ref, computed, reactive, watch, onMounted, nextTick } = window.Vue;

createApp({
  components: { DayBoard, Drawer, SetupPanel, PreviewModal, SettingsModal, ListView, NotesBox, JournalLibrary, AppUpdates, Reports, ActivityDistribution, WorkItems },
  setup() {
    const state = reactive({ today: '', tz: '', utcOffset: '', config: null, rootsConfigured: false, setupDone: false, platform: '', home: '', dataDir: '', configPath: '', disclosure: null });
    const date = ref('');
    const page = ref(['journals', 'reports', 'activity', 'work'].includes(localStorage.getItem('mt_page')) ? localStorage.getItem('mt_page') : 'today');
    const sidebarCollapsed = ref(localStorage.getItem('mt_sidebar_collapsed') === '1');
    function toggleSidebar() {
      sidebarCollapsed.value = !sidebarCollapsed.value;
      localStorage.setItem('mt_sidebar_collapsed', sidebarCollapsed.value ? '1' : '0');
    }
    const library = ref(null), saveRevision = ref(null);
    const L = (zh, en) => lang.value === 'en' ? en : zh;
    let dayRequest = 0;
    async function switchPage(value) {
      page.value = value;
      localStorage.setItem('mt_page', value);
      if (value === 'today' && state.config && !setupNeeded.value) await loadDay();
    }
    async function editReport(report) {
      await switchPage('journals');
      await nextTick();
      await library.value?.openSaved(report);
    }
    async function openActivityDate(localDate, scope) {
      await switchPage('journals');
      await nextTick();
      await library.value?.openDate(localDate, scope);
    }
    function openTimeline(localDate) {
      date.value = localDate;
      switchPage('today');
    }
    const loading = ref(false);
    const error = ref('');
    const modules = ref([]);
    const notes = ref({ entries: [], images: [] });
    const notesSaving = ref(false);
    const meta = reactive({ sources: null, usage: null, excludeProjects: [] });
    const view = ref(localStorage.getItem('dt_view') || 'board');
    const drawer = ref(null);
    const popping = ref({});
    const risen = ref(false);
    const toast = ref(null);
    let toastTimer = null;
    const undoStack = [];

    const draft = ref(null); // 正在显示的那篇
    const aiDraft = ref(null); // 最近一次 AI 写的：看完规则版还能切回来，不用再花一次 token
    const rulesDraft = ref(null); // 最近一次规则版
    const writing = ref(false); // 模型正在写
    const rulesBusy = ref(false); // 规则版正在生成 —— 跟 writing 分开：之前共用一个开关，规则版没回来时确认弹窗的按钮就是灰的
    const previewing = ref(false); // 正在准备发送前确认
    const preview = ref(null);
    const showSettings = ref(false);
    const sources = ref(null);
    const sourcesLoading = ref(false), sourcesError = ref('');
    let sourcesPromise;
    const testResult = ref(null);
    const testing = ref(false);
    const saving = ref(false);
    const hintSaving = ref(false);
    window.addEventListener('miztrace-before-update', (e) => {
      if (writing.value || saving.value || notesSaving.value || hintSaving.value || testing.value || showSettings.value) e.preventDefault();
    });
    const setupNeeded = computed(() => state.config && !state.setupDone && !state.rootsConfigured);

    const selectedCount = computed(() => modules.value.filter((m) => m.selected).length);
    const headline = computed(() => daySentence(modules.value, date.value, state.today));
    const subline = computed(() => sourcesSentence(meta.sources));
    const legend = computed(() => CATS.filter((c) => modules.value.some((m) => m.category === c)));
    const dateLabel = computed(() => {
      const rel = relativeDay(date.value, state.today);
      return rel ? `${dateWords(date.value)}${lang.value === 'en' ? ', ' : '，'}${rel}` : dateWords(date.value);
    });
    const aiReady = computed(() => Boolean(state.config?.ai?.configured));

    function showToast(text, undo) {
      toast.value = { text, undo };
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => (toast.value = null), 6000);
    }

    // 桌面版本地端口随启动变化，列表偏好从本机配置恢复。
    const collapsedLists = {};
    let savingList = Promise.resolve();
    window.Vue.provide('listPreferences', {
      collapsedLists,
      save(name, collapsed) {
        collapsedLists[name] = collapsed;
        savingList = savingList.then(() => api('PUT', '/api/ui/list', { name, collapsed }))
          .catch(() => showToast(L('未能保存列表布局，下次打开时可能恢复原状。', 'Could not save the list layout for next time.')));
      },
    });
    async function loadState() {
      const s = await api('GET', '/api/state');
      Object.assign(collapsedLists, s.config.ui?.collapsedLists);
      Object.assign(state, s);
      if (!sources.value) sources.value = s.settingsSources;
      if (!date.value) date.value = s.today;
    }
    async function loadSources(refresh = false) {
      if (sourcesPromise) return sourcesPromise;
      sourcesLoading.value = true; sourcesError.value = '';
      sourcesPromise = api('GET', `/api/sources${refresh ? '?refresh=1' : ''}`)
        .then((value) => { sources.value = value; })
        .catch((e) => { sourcesError.value = e.message; })
        .finally(() => { sourcesLoading.value = false; sourcesPromise = null; });
      return sourcesPromise;
    }
    /** refresh = 重新采集；不带就复用服务端两分钟内的采集结果（保存手记、戳泡泡之后不必再扫一遍）。 */
    async function loadDay({ refresh = false } = {}) {
      const requestedDate = date.value, seq = ++dayRequest;
      loading.value = true;
      error.value = '';
      try {
        const d = await api('GET', `/api/day?date=${encodeURIComponent(requestedDate)}${refresh ? '&refresh=1' : ''}`);
        if (seq !== dayRequest || requestedDate !== date.value) return;
        saveRevision.value = d.saveRevision;
        modules.value = d.modules;
        notes.value = d.notes ?? { entries: [], images: [] };
        Object.assign(meta, { sources: d.sources, usage: d.usage, excludeProjects: d.excludeProjects });
        aiDraft.value = null;
        rulesDraft.value = null;
        draft.value = d.draft ? { markdown: d.draft.markdown, clean: d.draft.clean, ...(d.draft.meta || {}), saveRevision: d.saveRevision, date: requestedDate } : null;
        if (draft.value?.source === 'ai') aiDraft.value = draft.value;
        if (drawer.value) drawer.value = modules.value.find((m) => m.key === drawer.value.key) || null;
        risen.value = true;
        setTimeout(() => (risen.value = false), 600);
      } catch (e) {
        if (seq === dayRequest) error.value = e.message;
      } finally {
        if (seq === dayRequest) loading.value = false;
      }
    }
    function shiftDate(days) {
      date.value = shiftIso(date.value, days);
      loadDay({ refresh: true });
    }
    function pickDate(e) {
      const el = e.currentTarget.querySelector('input');
      try {
        el.showPicker();
      } catch {
        el.focus();
      }
    }

    async function setSelected(m, selected, { silent } = {}) {
      const before = m.selected;
      m.selected = selected;
      try {
        await api('POST', '/api/day/override', { date: date.value, key: m.key, selected });
        m.overridden = true;
        if (!silent) {
          undoStack.push({ key: m.key, before });
          showToast(lang.value === 'en' ? `"${m.title}" ${selected ? t('writeBack') : t('dontWrite')}` : `「${m.title}」${selected ? t('writeBack') : t('dontWrite')}`, () => undo());
        }
      } catch (e) {
        m.selected = before;
        error.value = e.message;
      }
    }
    async function pop(m) {
      if (!m.selected) return setSelected(m, true);
      popping.value = { ...popping.value, [m.key]: true };
      await new Promise((r) => setTimeout(r, 360));
      popping.value = { ...popping.value, [m.key]: false };
      await setSelected(m, false);
    }
    async function undo() {
      const last = undoStack.pop();
      if (!last) return;
      const m = modules.value.find((x) => x.key === last.key);
      if (m) await setSelected(m, last.before, { silent: true });
      toast.value = null;
    }
    async function resetDay() {
      await api('POST', '/api/day/reset', { date: date.value });
      await loadDay();
      showToast(t('resetDone'));
    }
    async function excludeProject(m) {
      if (!confirm(t('excludeForever', { p: m.projectName }))) return;
      await api('POST', '/api/project/exclude', { project: m.projectName });
      await loadDay();
      showToast(t('excluded', { p: m.projectName }));
    }
    async function saveHint(m, text) {
      hintSaving.value = true;
      try {
        const r = await api('POST', '/api/day/hint', { date: date.value, key: m.key, hint: text });
        m.hint = r.hints[m.key] ?? '';
        showToast(m.hint ? t('hintSaved') : t('hintCleared'));
      } catch (e) {
        error.value = e.message;
      } finally {
        hintSaving.value = false;
      }
    }

    async function rulesJournal() {
      const requestedDate = date.value;
      rulesBusy.value = true;
      error.value = '';
      try {
        const r = await api('GET', `/api/journal?date=${encodeURIComponent(requestedDate)}&lang=${lang.value}`);
        if (date.value !== requestedDate) return;
        rulesDraft.value = { markdown: r.markdown, clean: r.clean, source: 'rules', date: requestedDate, saveRevision: r.saveRevision };
        draft.value = rulesDraft.value;
        await nextTick();
        document.querySelector('.sheet')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } catch (e) {
        error.value = e.message;
      } finally {
        rulesBusy.value = false;
      }
    }
    async function openPreview(templateId) {
      if (previewing.value) return;
      error.value = '';
      previewing.value = true;
      try {
        preview.value = await api('POST', '/api/write/preview', { date: date.value, template: templateId ?? preview.value?.template?.id, lang: lang.value });
      } catch (e) {
        error.value = e.message;
      } finally {
        previewing.value = false;
      }
    }
    async function confirmWrite(templateId) {
      if (!preview.value || previewing.value || writing.value) return;
      const { token, localDate: requestedDate } = preview.value;
      preview.value = null;
      writing.value = true;
      error.value = '';
      showToast(t('preparingDiary'));
      try {
        const r = await api('POST', '/api/write', { token, date: requestedDate, template: templateId, lang: lang.value });
        if (date.value !== requestedDate) return;
        if (r.blocked) {
          error.value = r.error;
          return;
        }
        aiDraft.value = { markdown: r.markdown, clean: r.clean, source: 'ai', usage: r.usage, model: r.model, latencyMs: r.latencyMs, downgraded: r.downgraded, template: r.template, retriedWith: r.retriedWith, date: requestedDate, saveRevision: r.saveRevision };
        if (r.retriedWith) showToast(t('retriedWith', { n: r.retriedWith }));
        draft.value = aiDraft.value;
        meta.usage = (await api('GET', `/api/day?date=${encodeURIComponent(date.value)}`)).usage;
        await nextTick();
        document.querySelector('.sheet')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } catch (e) {
        error.value = e.message;
      } finally {
        writing.value = false;
      }
    }
    async function saveDraft(edit = false) {
      if (!draft.value || saving.value) return;
      const savingDraft = draft.value;
      saving.value = true;
      try {
        const r = await api('POST', '/api/save', { date: savingDraft.date || date.value, markdown: savingDraft.markdown, source: savingDraft.source, revision: savingDraft.saveRevision || saveRevision.value });
        savingDraft.saveRevision = r.saveRevision;
        showToast(r.path ? `${t('savedTo')} ${r.path}` : L('已保存到本地日记库', 'Saved to the local journal library'));
        if (edit === true) { await switchPage('journals'); await nextTick(); await library.value?.openSaved(r); }
      } catch (e) {
        error.value = e.message;
      } finally {
        saving.value = false;
      }
    }
    async function copyDraft() {
      try {
        // 复制的是干净版：没有 [^evN] 上标和脚注，贴到哪里都是一篇日记
        await navigator.clipboard.writeText(draft.value.clean ?? draft.value.markdown);
        showToast(t('copied'));
      } catch {
        showToast(t('copyFailed'));
      }
    }

    /** 保存一条手记：它随即成为时间板上的一个泡泡（loadDay 会把模块重建一遍）。 */
    async function saveNote(entry, onSaved) {
      notesSaving.value = true;
      try {
        const r = await api('POST', '/api/day/note', entry);
        onSaved();
        if (date.value !== entry.date) return;
        notes.value = r.notes;
        await loadDay(); // 手记是一个模块，板子上要立刻出现
      } catch (e) {
        error.value = e.message;
      } finally {
        notesSaving.value = false;
      }
    }
    /** 删掉某条手记（在它的泡泡里点「删掉这条手记」）：条目与它名下的图一起消失。 */
    async function deleteNote(id) {
      if (!id) return;
      if (!confirm(t('noteDeleteConfirm'))) return;
      saving.value = true;
      try {
        const r = await api('POST', '/api/day/note/delete', { date: date.value, id });
        notes.value = r.notes;
        drawer.value = null;
        await loadDay();
        showToast(t('noteDeleted'));
      } catch (e) {
        error.value = e.message;
      } finally {
        saving.value = false;
      }
    }
    function readAsDataUrl(file) {
      return new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(fr.result);
        fr.onerror = () => reject(new Error('读不了这个文件'));
        fr.readAsDataURL(file);
      });
    }
    /** key 给了就是某个泡泡的配图（挂在那个模块上），不给就是手记的图。 */
    async function uploadImages(files, key) {
      const uploadDate = date.value;
      notesSaving.value = true;
      hintSaving.value = Boolean(key);
      try {
        for (const f of files) {
          const data = await readAsDataUrl(f);
          const r = await api('POST', '/api/day/image', { date: uploadDate, name: f.name, mime: f.type, data, key: key || undefined });
          if (date.value === uploadDate) notes.value = r.notes;
        }
        if (date.value === uploadDate) await loadDay();
      } catch (e) {
        error.value = e.message;
      } finally {
        notesSaving.value = false;
        hintSaving.value = false;
      }
    }
    async function removeImage(id) {
      try {
        const r = await api('POST', '/api/day/image/delete', { date: date.value, id });
        notes.value = r.notes;
        await loadDay();
      } catch (e) {
        error.value = e.message;
      }
    }
    /** 点日记里的上标：先展开折叠的脚注，再让浏览器跳过去。 */
    function onMdClick(e) {
      const a = e.target.closest('sup.fn a');
      if (!a) return;
      const details = e.currentTarget.querySelector('details.fns');
      if (details && !details.open) details.open = true;
    }
    async function installShell(shells) {
      saving.value = true;
      try {
        const r = await api('POST', '/api/shell/install', { shells, enable: true });
        await loadSources();
        state.config = await api('GET', '/api/config');
        const done = r.results.filter((x) => x.status === 'installed').map((x) => x.id);
        const already = r.results.filter((x) => x.status === 'already').map((x) => x.id);
        const failed = r.results.filter((x) => x.status === 'failed');
        if (failed.length) error.value = `钩子写入失败：${failed.map((f) => `${f.id}（${f.error}）`).join('、')}`;
        else if (done.length) showToast(`已装到 ${done.join('、')}。开一个新终端后敲的命令才会被记下。`);
        else if (already.length) showToast('钩子早就装好了。开一个新终端试试。');
        else showToast('没有找到可写的 shell 配置文件，请复制片段手动加。');
      } catch (e) {
        error.value = e.message;
      } finally {
        saving.value = false;
      }
    }
    async function openSettings() {
      testResult.value = null;
      showSettings.value = true;
      loadSources();
    }
    async function testAi(ai) {
      testing.value = true;
      testResult.value = null;
      try {
        testResult.value = await api('POST', '/api/ai/test', { ai });
      } catch (e) {
        testResult.value = { ok: false, error: e.message };
      } finally {
        testing.value = false;
      }
    }
    async function saveSettings(payload) {
      saving.value = true;
      try {
        state.config = await api('PUT', '/api/config', payload);
        state.setupDone = true;
        state.rootsConfigured = Boolean(payload.roots && String(payload.roots).trim());
        showSettings.value = false;
        showToast(t('settingsSaved'));
        if (page.value === 'today') await loadDay({ refresh: true });
      } catch (e) {
        error.value = e.message;
      } finally {
        saving.value = false;
      }
    }
    async function finishSetup(payload) {
      try {
        state.config = await api('PUT', '/api/config', payload);
        state.setupDone = true;
        state.rootsConfigured = true;
        await loadDay({ refresh: true });
      } catch (e) {
        error.value = e.message;
      }
    }
    async function skipSetup() {
      await finishSetup({ setupDone: true });
      state.rootsConfigured = false;
    }

    function onGlobalKey(e) {
      if (e.key === 'Escape') {
        if (preview.value) preview.value = null;
        else if (showSettings.value) showSettings.value = false;
        else if (drawer.value) drawer.value = null;
      }
    }

    const langMenu = ref(false);
    function pickLang(id) {
      setLang(id);
      langMenu.value = false;
      document.title = 'MizTrace';
    }
    onMounted(async () => {
      setLang(lang.value);
      document.addEventListener('keydown', onGlobalKey);
      document.addEventListener('click', (e) => {
        if (!e.target.closest('.langpick')) langMenu.value = false;
      });
      try {
        await loadState();
        if (setupNeeded.value) await loadSources();
        else if (page.value === 'today') await loadDay({ refresh: true });
      } catch (e) {
        error.value = e.message;
      }
    });
    watch(setupNeeded, (v) => {
      if (v && !sources.value?.candidates) loadSources();
    });

    return {
      page, library, L, switchPage, editReport, openActivityDate, openTimeline, sidebarCollapsed, toggleSidebar,
      state, date, loading, error, modules, notes, notesSaving, meta, view, drawer, popping, risen, toast, draft, aiDraft, rulesDraft, writing, rulesBusy, previewing, preview, showSettings, sources, sourcesLoading, sourcesError, loadSources, testResult, testing, saving, hintSaving, setupNeeded,
      selectedCount, headline, subline, legend, dateLabel, aiReady,
      renderMd, catVar, CAT_WORD, num, t, lang, LANGS, langMenu, pickLang,
      showAi: () => (draft.value = aiDraft.value),
      showRules: () => (draft.value = rulesDraft.value),
      loadDay, shiftDate, pickDate, pop, setSelected, undo, resetDay, excludeProject, saveHint,
      rulesJournal, openPreview, confirmWrite, saveDraft, copyDraft, openSettings, testAi, saveSettings, finishSetup, skipSetup, onMdClick, installShell, saveNote, deleteNote, uploadImages, removeImage,
      setView: (v) => {
        view.value = v;
        localStorage.setItem('dt_view', v);
      },
    };
  },
  template: `
<div class="app" :class="{'sidebar-collapsed':sidebarCollapsed}">
  <aside class="module-sidebar">
    <div class="sidebar-brand"><img src="./logo.png" alt="" width="34" height="34"><div><strong>MizTrace</strong><small>{{ L('记录，让成长可见', 'Make progress visible') }}</small></div></div>
    <button class="sidebar-toggle" @click="toggleSidebar" :aria-expanded="!sidebarCollapsed" :aria-label="sidebarCollapsed ? L('展开侧栏', 'Expand sidebar') : L('收起侧栏', 'Collapse sidebar')" :title="sidebarCollapsed ? L('展开侧栏', 'Expand sidebar') : L('收起侧栏', 'Collapse sidebar')">{{ sidebarCollapsed ? '›' : '‹' }}</button>
    <span class="sidebar-label">{{ L('我的工作空间', 'WORKSPACE') }}</span>
    <nav :aria-label="L('功能模块', 'Modules')">
      <button :class="{active:page==='today'}" :aria-label="L('今日记录', 'Today')" :title="L('今日记录', 'Today')" :aria-current="page==='today' ? 'page' : undefined" @click="switchPage('today')"><span aria-hidden="true">◷</span><div><strong>{{ L('今日记录', 'Today') }}</strong><small>{{ L('整理一天的工作痕迹', 'Your daily work traces') }}</small></div></button>
      <button :class="{active:page==='journals'}" :aria-label="L('日记库', 'Journal library')" :title="L('日记库', 'Journal library')" :aria-current="page==='journals' ? 'page' : undefined" @click="switchPage('journals')"><span aria-hidden="true">▤</span><div><strong>{{ L('日记库', 'Journal library') }}</strong><small>{{ L('回看、编辑与沉淀', 'Read, edit and reflect') }}</small></div></button>
      <button :class="{active:page==='reports'}" :aria-label="L('周报 / 月报', 'Reports')" :title="L('周报 / 月报', 'Reports')" :aria-current="page==='reports' ? 'page' : undefined" @click="switchPage('reports')"><span aria-hidden="true">▥</span><div><strong>{{ L('周报 / 月报', 'Reports') }}</strong><small>{{ L('整理成果与下一步', 'Outcomes and next steps') }}</small></div></button>
      <button :class="{active:page==='activity'}" :aria-label="L('活动分布', 'Activity distribution')" :title="L('活动分布', 'Activity distribution')" :aria-current="page==='activity' ? 'page' : undefined" @click="switchPage('activity')"><span aria-hidden="true">▦</span><div><strong>{{ L('活动分布', 'Activity distribution') }}</strong><small>{{ L('按时间、项目与来源查看', 'Explore dates, projects and sources') }}</small></div></button>
      <button :class="{active:page==='work'}" :aria-label="L('工作事项', 'Work items')" :title="L('工作事项', 'Work items')" :aria-current="page==='work' ? 'page' : undefined" @click="switchPage('work')"><span aria-hidden="true">⚯</span><div><strong>{{ L('工作事项', 'Work items') }}</strong><small>{{ L('串起跨天工作记录', 'Link traces into experience') }}</small></div></button>
    </nav>
    <div class="sidebar-bottom"><span class="local-dot"></span>{{ L('记录保存在本机', 'Records stored locally') }}</div>
  </aside>
  <div class="app-content">
  <header class="topbar">
    <span class="section-name" v-if="page==='work'">{{ L('记录 / 工作事项', 'Records / Work items') }}</span>
    <span class="section-name" v-if="page==='journals'">{{ L('记录 / 日记库', 'Records / Library') }}</span>
    <span class="section-name" v-if="page==='reports'">{{ L('回顾 / 周报与月报', 'Review / Reports') }}</span>
    <span class="section-name" v-if="page==='activity'">{{ L('分析 / 活动分布', 'Analysis / Activity distribution') }}</span>
    <template v-if="page==='today'">
    <nav class="datenav" :aria-label="t('pickDate')">
      <button class="btn quiet" @click="shiftDate(-1)" :title="t('prevDay')" :aria-label="t('prevDay')">‹</button>
      <label class="datepick" @click.prevent="pickDate"><span>{{ dateLabel }}</span><input type="date" v-model="date" @change="loadDay({refresh: true})" :aria-label="t('pickDate')"></label>
      <button class="btn quiet" @click="shiftDate(1)" :title="t('nextDay')" :aria-label="t('nextDay')" :disabled="date >= state.today">›</button>
      <button class="btn quiet" v-if="date !== state.today" @click="date = state.today; loadDay({refresh: true})">{{ t('backToday') }}</button>
      <button class="btn quiet" @click="loadDay({refresh: true})" :disabled="loading" :title="t('refreshTitle')">{{ t('refresh') }}</button>
    </nav>
    <span class="status" v-if="loading" aria-live="polite"><span class="spin"></span> {{ t('collecting') }}</span>
    <span class="status" v-else-if="writing" aria-live="polite"><span class="spin"></span> {{ t('modelWriting') }}</span>
    <span class="spacer"></span>
    <span class="seg" role="group" :aria-label="t('view')" v-if="modules.length">
      <button :class="{on: view==='board'}" @click="setView('board')">{{ t('boardView') }}</button>
      <button :class="{on: view==='list'}" @click="setView('list')">{{ t('listView') }}</button>
    </span>
    <button class="btn quiet" @click="resetDay" :title="t('resetTitle')" v-if="modules.some(m => m.overridden)">{{ t('resetDefault') }}</button>
    <button class="btn" @click="rulesJournal" :disabled="rulesBusy || loading || !modules.length" :title="loading ? t('rulesTitleBusy') : ''"><span v-if="rulesBusy" class="spin"></span> {{ t('rulesJournal') }}</button>
    <button class="btn primary" @click="openPreview()" :disabled="writing || previewing || loading || !selectedCount" :title="loading ? t('genTitleBusy') : (!selectedCount ? t('genTitleNone') : (aiReady ? '' : t('genTitleNoAi')))">
      <span v-if="writing || previewing" class="spin light"></span> {{ writing ? t('generating') : (previewing ? t('preparing') : t('genJournal')) }}
    </button>
    </template>
    <span class="spacer" v-if="page!=='today'"></span>
    <span class="langpick">
      <button class="btn quiet lang" @click="langMenu = !langMenu" :aria-label="t('lang')" aria-haspopup="listbox" :aria-expanded="langMenu"><b>{{ lang === 'en' ? 'US' : 'CN' }}</b> {{ lang === 'en' ? 'EN' : '中' }} <i>⌄</i></button>
      <ul class="langmenu" v-if="langMenu" role="listbox">
        <li v-for="l in LANGS" :key="l.id" role="option" :aria-selected="l.id === lang" :class="{on: l.id === lang}" @click="pickLang(l.id)"><b>{{ l.flag }}</b> {{ l.label }}<span v-if="l.id === lang">✓</span></li>
      </ul>
    </span>
    <button class="btn" @click="openSettings" :disabled="!state.config">{{ t('settings') }}</button>
    <app-updates></app-updates>
  </header>

  <p v-if="error" class="banner" role="alert">{{ error }} <button class="btn small quiet" @click="error=''">{{ t('close') }}</button></p>

  <journal-library v-if="state.config" :config="state.config" v-show="page==='journals'" ref="library" :active="page==='journals'" :today="state.today"></journal-library>
  <reports v-if="state.config" v-show="page==='reports'" :active="page==='reports'" :today="state.today" @edit="editReport" @settings="openSettings"></reports>
  <work-items v-if="state.config" :config="state.config" v-show="page==='work'" :active="page==='work'" :today="state.today" @open-date="openActivityDate" @collect="switchPage('activity')"></work-items>
  <activity-distribution v-if="state.config" :config="state.config" v-show="page==='activity'" :active="page==='activity'" :today="state.today" @open-date="openActivityDate" @timeline="openTimeline"></activity-distribution>
  <div v-show="page==='today'">
  <main v-if="setupNeeded">
    <setup-panel v-if="sources?.candidates" :sources="sources" :home="state.home" :platform="state.platform" @done="finishSetup" @skip="skipSetup" @lang="pickLang"></setup-panel>
    <div v-else class="empty"><p>{{ sourcesError || L('正在查找本机来源…你也可以先打开日记库。', 'Finding local sources… You can open the journal library now.') }}</p><button class="btn" @click="loadSources(true)" :disabled="sourcesLoading">{{ L('重新探测', 'Retry') }}</button><button class="btn" @click="openSettings">{{ t('settings') }}</button></div>
  </main>

  <template v-else>
    <section class="hero">
      <h1>{{ headline }}</h1>
      <p class="sub" v-if="subline">{{ subline }}</p>
      <notes-box :notes="notes" :date="date" :cutoff="state.config?.cutoffHour" :saving="notesSaving" :loading="loading" :vision="state.config && state.config.ai && state.config.ai.vision === true" @save="saveNote" @upload="uploadImages" @remove="removeImage"></notes-box>
      <p class="write-by-hand"><button class="btn small" @click="openActivityDate(date)" :disabled="loading">{{ L('挑选素材写日记', 'Write from day material') }}</button> <small>{{ L('从当天记录中挑几条，自己接着写。', 'Pick a few records and write in your own words.') }}</small></p>
      <p class="legend" v-if="legend.length"><span v-for="c in legend" :key="c" class="chip" :class="'c-' + catVar(c)"><i></i>{{ CAT_WORD[c] }}</span><span class="how">{{ t('legendHow') }}</span></p>
    </section>

    <div class="stage" :class="{withdrawer: drawer}">
      <section class="canvas">
        <div v-if="!loading && !modules.length" class="empty">
          <p>{{ t('noTraces') }}</p>
          <p class="fine">{{ subline || t('notCollected') }}</p>
          <button class="btn" @click="openSettings">{{ t('checkSources') }}</button>
        </div>
        <day-board v-else-if="view==='board'" :modules="modules" :date="date" :today="state.today" :popping="popping" :risen="risen" @open="drawer = $event" @pop="pop"></day-board>
        <list-view v-else :modules="modules" @open="drawer = $event" @toggle="setSelected"></list-view>
      </section>
      <drawer v-if="drawer" :module="drawer" :date="date" :saving="hintSaving" :vision="state.config && state.config.ai && state.config.ai.vision === true" @close="drawer = null" @pop="pop" @exclude="excludeProject" @hint="saveHint" @upload="uploadImages" @remove-image="removeImage" @delete-note="deleteNote"></drawer>
    </div>

    <section class="sheet" v-if="draft" aria-label="diary">
      <div class="tools">
        <strong>{{ draft.source==='edited' ? L('编辑后的日记', 'Edited journal') : (draft.source==='ai' ? t('aiDiary') : t('rulesDiary')) }}</strong>
        <span class="u" v-if="draft.usage">{{ draft.model }}<template v-if="draft.template">, {{ t('template') }} "{{ draft.template }}"</template>, {{ t('input') }} {{ num(draft.usage.input) }} / {{ t('output') }} {{ num(draft.usage.output) }} tokens<template v-if="draft.downgraded">, {{ draft.downgraded }} {{ t('downgraded') }}</template><template v-if="draft.retriedWith">, {{ t('retriedMeta', {n: draft.retriedWith}) }}</template></span>
        <span class="spacer"></span>
        <button class="btn small" v-if="draft.source !== 'ai' && aiDraft" @click="showAi">{{ t('backToAi') }}</button>
        <button class="btn small" v-if="draft.source === 'ai' && rulesDraft" @click="showRules">{{ t('backToRules') }}</button>
        <button class="btn small" v-if="draft.source === 'ai'" @click="openPreview()" :disabled="writing || previewing || loading || !selectedCount">{{ t('regenerate') }}</button>
        <button class="btn small" @click="copyDraft">{{ t('copyMd') }}</button>
        <button class="btn small" @click="saveDraft(true)" :disabled="saving">{{ L('保存并编辑', 'Save and edit') }}</button>
        <button class="btn small primary" @click="saveDraft(false)" :disabled="saving">{{ saving ? t('saving') : L('保存日记', 'Save journal') }}</button>
        <button class="btn small quiet" @click="draft=null">{{ t('collapse') }}</button>
      </div>
      <article class="md" v-html="renderMd(draft.markdown)" @click="onMdClick"></article>
    </section>
  </template>
  </div>
  </div>

  <preview-modal v-if="preview" :preview="preview" :writing="writing || previewing" @close="preview=null" @confirm="confirmWrite" @template="openPreview" @settings="preview=null; openSettings()"></preview-modal>
  <settings-modal v-if="showSettings" :config="state.config" :sources="sources" :sources-loading="sourcesLoading" :sources-error="sourcesError" :home="state.home" :platform="state.platform" :config-path="state.configPath" :testing="testing" :test-result="testResult" :saving="saving" @close="showSettings=false" @save="saveSettings" @test="testAi" @install-shell="installShell" @refresh-sources="loadSources(true)"></settings-modal>

  <div class="toast" v-if="toast" role="status">{{ toast.text }} <button v-if="toast.undo" @click="toast.undo()">{{ t('undo') }}</button></div>
</div>`,
}).mount('#app');
