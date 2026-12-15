import { api } from '../lib/api.js';
import { ListPane } from './list-pane.js';
import { L, clock, sourceName, projectName } from '../lib/activity.js';
import { shiftIso } from '../lib/format.js';
import { highlightText } from '../lib/highlight.js';
import { WorkExperience } from './work-experience.js';

const { computed, ref, watch, onBeforeUnmount, h } = window.Vue;
const Highlight = ({ text, query }) => h('span', highlightText(text, query).map((p) => p.match ? h('mark', p.text) : p.text));
const statusName = (id) => ({ ongoing: L('进行中', 'In progress'), done: L('已结束', 'Closed'), paused: L('暂搁', 'Paused') })[id];
const reasonName = ({ kind, label } = {}) => ({
  start: L('最早记录', 'First record'), turn: L('同一轮对话', 'Same turn'),
  name: L('提到文件 · ', 'Named file · ') + label,
  path: L('同一文件 · ', 'Same file · ') + label, ticket: L('同一编号 · ', 'Same ticket · ') + label,
  topic: L('共同短语 · ', 'Shared phrase · ') + label, manual: L('手动加入', 'Added manually'),
})[kind];
const keyOf = (item) => item.id || item.refs[0]?.id || 'new';
const clean = (text) => text.trim().toLowerCase();
const matches = (text, query) => String(text || '').toLowerCase().includes(clean(query));
const blank = { title: '', projectId: '', contribution: '', outcome: '', verification: '', next: '', status: 'ongoing', refs: [], ignored: [] };
export const WorkItems = {
  components: { ListPane, WorkExperience, Highlight },
  props: { active: Boolean, today: String, config: Object },
  emits: ['open-date', 'collect'],
  setup(props, { emit }) {
    const data = ref({ candidates: [], items: [], events: [] }), busy = ref(false), error = ref(''), message = ref('');
    const end = ref(props.today), days = ref(7), project = ref(''), query = ref(''), tab = ref('candidates');
    const selected = ref(null), draft = ref(null), before = ref(''), picking = ref(false), portfolio = ref(false);
    const pickQuery = ref(''), pickType = ref(''), limit = ref(25), history = ref(null), listLimit = ref(40);
    const dirty = computed(() => draft.value && JSON.stringify(draft.value) !== before.value);
    const events = computed(() => new Map(data.value.events.map((e) => [e.id, e])));
    const projects = computed(() => {
      const map = new Map();
      for (const r of [...data.value.events, ...data.value.items]) map.set(r.projectId, projectName(r));
      return map;
    });
    const currentProjects = computed(() => new Set(data.value.events.filter((e) => e.inRange).map((e) => e.projectId)));
    const draftProjects = computed(() => new Set([draft.value?.projectId, ...currentProjects.value].filter(Boolean)));
    const list = (key) => data.value[key].filter((i) => (!project.value || project.value === i.projectId) &&
      (!clean(query.value) || [i.title, i.projectName, i.contribution, i.outcome, i.next, i.verification].some((s) => matches(s, query.value)) ||
        i.refs.some((r) => matches(events.value.get(r.id)?.excerpt, query.value))));
    const candidates = computed(() => list('candidates'));
    const saved = computed(() => list('items'));
    const visible = computed(() => tab.value === 'items' ? saved.value : candidates.value);
    const targets = computed(() => data.value.items.filter((i) => i.projectId === draft.value?.projectId));
    const eligible = computed(() => draft.value && ['contribution', 'outcome', 'verification'].every((k) => draft.value[k].trim()));
    const hasIssues = computed(() => draft.value?.refs.some((r) => r.issue));
    const ready = computed(() => draft.value?.title.trim() && !hasIssues.value && draft.value.refs.length &&
      draft.value.refs.some((r) => events.value.get(r.id)?.projectId === draft.value.projectId));
    const rangeLabel = (item) => {
      const dates = item.refs.map((r) => r.date || events.value.get(r.id)?.date).filter(Boolean);
      return dates[0] === dates.at(-1) ? dates[0] : dates[0] + ' – ' + dates.at(-1);
    };
    const sourceCount = (item) => new Set(item.refs.map((r) => events.value.get(r.id)?.sourceType).filter(Boolean)).size;
    const time = (event) => clock(event.occurredAt, data.value.timeZone);
    const allowed = () => !busy.value && (!dirty.value || confirm(L('当前事项有未保存的修改，放弃并继续？', 'Discard unsaved work item changes?')));
    function install(item) {
      expanded.value.clear();
      selected.value = item || null;
      draft.value = item ? JSON.parse(JSON.stringify({ ...blank, ...item })) : null;
      before.value = JSON.stringify(draft.value); history.value = null; picking.value = false;
      pickQuery.value = ''; pickType.value = ''; limit.value = 25; error.value = ''; message.value = '';
    }
    function select(item) { if (allowed()) install(item); }
    function show(key) { if (allowed()) { tab.value = key; listLimit.value = 40; install(visible.value[0]); } }
    function newItem() {
      if (!allowed()) return;
      const id = currentProjects.value.has(project.value) ? project.value : currentProjects.value.values().next().value;
      install({ projectId: id, projectName: projects.value.get(id), refs: [], manual: true }); picking.value = true;
    }
    function resetProject() {
      draft.value.projectName = projects.value.get(draft.value.projectId);
      draft.value.refs = []; pickQuery.value = ''; pickType.value = ''; picking.value = true;
    }
    watch([query, project], () => {
      listLimit.value = 40;
      if (dirty.value || busy.value || draft.value?.manual || picking.value) return;
      if (!visible.value.length && (saved.value.length || candidates.value.length)) tab.value = saved.value.length ? 'items' : 'candidates';
      if (!visible.value.includes(selected.value)) install(visible.value[0]);
    });

    const expanded = ref(new Map());
    async function expand(event) {
      if (expanded.value.delete(event.id)) return;
      const { id, date, stamp } = event;
      try {
        const { text } = await api('POST', '/api/work-items/evidence', { id, date, stamp });
        if (event === events.value.get(id) && chosen.value.has(id)) expanded.value.set(id, text);
      } catch (e) { error.value = e.message; }
    }
    const chosen = computed(() => new Set(draft.value?.refs.map((r) => r.id)));
    const timeline = computed(() => {
      const dates = new Map();
      for (const ref of draft.value?.refs || []) {
        const event = ref.issue === 'missing' ? null : events.value.get(ref.id);
        const date = event?.date || ref.date;
        if (!dates.has(date)) dates.set(date, []);
        dates.get(date).push({ event, ref });
      }
      return [...dates].sort(([a], [b]) => a.localeCompare(b)).map(([date, rows]) => ({ date,
        rows: rows.sort((a, b) => Date.parse(a.event?.occurredAt) - Date.parse(b.event?.occurredAt)),
        ids: rows.filter((r) => r.event && !r.ref.issue).map((r) => r.ref.id) }));
    });
    const suggestions = computed(() => (draft.value?.suggestions || []).filter((r) => !chosen.value.has(r.id) && !draft.value.ignored.includes(r.id)));
    const available = computed(() => data.value.events.filter((e) => e.inRange && !chosen.value.has(e.id) &&
      (e.projectId === draft.value?.projectId || e.sourceType === 'note')).reverse());
    const sourceTypes = computed(() => [...new Set(available.value.map((e) => e.sourceType))]);
    const options = computed(() => available.value.filter((e) => (!pickType.value || e.sourceType === pickType.value) && matches(e.date + ' ' + e.excerpt, pickQuery.value)));
    watch([pickType, pickQuery], () => { limit.value = 25; });
    function add(id, reason = { kind: 'manual' }) {
      if (chosen.value.has(id)) return;
      draft.value.refs.push({ id, reason });
      draft.value.ignored = draft.value.ignored.filter((i) => i !== id);
      if (pickType.value && !sourceTypes.value.includes(pickType.value)) pickType.value = '';
    }
    function combine(event) {
      const target = targets.value.find((i) => i.id === event.target.value);
      event.target.value = '';
      if (!target || busy.value || hasIssues.value) return;
      const extra = draft.value.refs.filter((r) => !target.refs.some((own) => own.id === r.id));
      if (target.refs.length + extra.length > 100) {
        error.value = L('合并后会超过 100 条记录，请先移除不需要的记录。','Remove some records first. Each item can hold 100.'); return;
      }
      if (['title','contribution','outcome','verification','next','status'].some((k) => draft.value[k] !== (selected.value[k] ?? blank[k])) &&
          !confirm(L('只并入选中的记录，采用已有事项的名称和描述。继续？','Only transfer records and keep the saved item’s text?'))) return;
      query.value = ''; project.value = ''; tab.value = 'items';
      install(target);
      for (const ref of extra) add(ref.id, ref.reason);
    }
    function remove(id) {
      draft.value.refs = draft.value.refs.filter((r) => r.id !== id);
      if (!draft.value.ignored.includes(id)) draft.value.ignored.push(id);
      if (!chosen.value.size) picking.value = true;
    }
    function journal(day) { emit('open-date', day.date, { eventIds: day.ids, title: draft.value.title || L('事项记录', 'Work item') }); }
    let seq = 0;
    async function load(id = selected.value?.id, notice = '', range = {}) {
      const n = ++seq;
      busy.value = true; error.value = '';
      const to = range.to || end.value || props.today, count = range.days || days.value;
      const from = shiftIso(to, 1 - count);
      const keep = range.keep && (dirty.value || draft.value?.manual || picking.value);
      const previous = events.value;
      try {
        const refs = keep ? [...new Map([...draft.value.refs, ...selected.value.refs].map(({ id, date }) =>
          [id, { id, date: previous.get(id)?.date || date }])).values()] : [];
        const next = refs.length ? await api('POST', '/api/work-items/query', { from, to, refs })
          : await api('GET', '/api/work-items?' + new URLSearchParams({ from, to }));
        if (n !== seq) return;
        days.value = count; end.value = next.to;
        listLimit.value = 40; limit.value = 25;
        data.value = next;
        if (!projects.value.has(project.value)) project.value = '';
        const target = id && next.items.find((i) => i.id === id);
        if (keep) {
          // 范围变化不替用户保存或替换草稿。来源变化必须重新核对，不能静默采用新指纹。
          expanded.value.clear();
          const recheck = item => {
            item.refs = item.refs.map(r => {
              const current = events.value.get(r.id), old = previous.get(r.id);
              if (!current || (current.projectId !== item.projectId && current.sourceType !== 'note')) {
                return { ...r, date: r.date || old?.date, issue: 'missing' };
              }
              if (r.issue === 'missing' || old?.stamp !== current.stamp) return { ...r, issue: 'changed' };
              return r;
            });
            item.suggestions = target?.suggestions || [];
            if (item.id && (item.refs.some(r => r.issue) || target?.stale || target?.version !== item.version)) {
              item.reviewed = false;
              item.stale = true;
            }
            return item;
          };
          selected.value = recheck(JSON.parse(before.value));
          before.value = JSON.stringify(selected.value);
          recheck(draft.value);
          if (!sourceTypes.value.includes(pickType.value)) pickType.value = '';
          message.value = '';
          return;
        }
        if (target) tab.value = 'items';
        if (!visible.value.length) tab.value = saved.value.length ? 'items' : 'candidates';
        install(visible.value.find((i) => i.id && i.id === id) || visible.value[0]);
        message.value = notice;
      } catch (e) { if (n === seq) error.value = e.message; }
      finally { if (n === seq) busy.value = false; }
    }
    async function refresh(range = {}) {
      if (!busy.value) await load(selected.value?.id, '', { ...range, keep: true });
    }
    async function changeRange(control, field) {
      const value = control.value;
      if (field === 'days') await refresh({ days: Number(value) });
      else if (value && value <= props.today && control.validity.valid) await refresh({ to: value });
      // 请求失败或日期无效时，让控件与仍在显示的记录一致。
      control.value = field === 'days' ? days.value : end.value;
    }
    watch(() => props.active, (active) => { if (active && !dirty.value && !busy.value) load(); }, { immediate: true });
    watch(() => props.config, () => { if (!dirty.value && props.active) load(); });
    function warn(event) { if (dirty.value || busy.value) event.preventDefault(); }
    window.addEventListener('beforeunload', warn);
    window.addEventListener('miztrace-before-update', warn);
    onBeforeUnmount(() => { seq++; window.removeEventListener('beforeunload', warn); window.removeEventListener('miztrace-before-update', warn); });

    async function save(reviewed) {
      if (busy.value || !ready.value) return;
      busy.value = true; error.value = ''; message.value = '';
      try {
        const refs = draft.value.refs.map((r) => {
          const { id, date, stamp } = events.value.get(r.id);
          return { id, date, stamp };
        });
        const result = await api('PUT', '/api/work-items', { ...draft.value, refs, reviewed });
        query.value = ''; project.value = ''; tab.value = 'items';
        await load(result.id, reviewed ? L('已核实，可用于项目经历。', 'Verified. Ready for your résumé.') : L('已保存到我的事项。','Saved to My work.'));
      } catch (e) { error.value = e.message; }
      finally { busy.value = false; }
    }
    async function erase() {
      if (busy.value || !confirm(L('删除这件事项及其全部版本？原始记录会保留。','Delete this item and all its versions? The original records will remain.'))) return;
      busy.value = true;
      try {
        const { id, version } = selected.value;
        await api('POST', '/api/work-items/delete', { id, version });
        install(null); await load(null, L('事项已删除。', 'Item deleted.'));
      } catch (e) { error.value = e.message; }
      finally { busy.value = false; }
    }
    async function versions() {
      if (history.value) { history.value = null; return; }
      const { id, version } = selected.value;
      try {
        const result = await api('POST', '/api/work-items/history', { id, version });
        if (selected.value?.id === id && selected.value.version === version) history.value = result.versions;
      } catch (e) { error.value = e.message; }
    }
    return { L, sourceName, statusName, projectName, reasonName, keyOf, data, end, days, changeRange, draftProjects, busy, error, message,
      query, project, projects, tab, visible, candidates, saved, draft, selected, dirty, hasIssues, eligible, ready, time, timeline,
      events, expanded, expand, picking, pickQuery, pickType, currentProjects, sourceTypes, suggestions, options, limit, listLimit, history, portfolio,
      select, show, newItem, install, resetProject, add, remove, combine, targets, save, erase, versions, refresh, journal, rangeLabel, sourceCount };
  },
  template: `
  <main class="activity-page work-page">
    <header class="activity-heading">
      <div><p class="eyebrow">{{ portfolio ? 'PROJECT EXPERIENCE' : 'WORK THREADS' }}</p>
        <h1>{{ portfolio ? L('项目经历','Project experience') : L('工作事项','Work items') }}</h1>
        <p>{{ portfolio ? L('把核实过的工作整理为简历素材。','Build résumé material from verified work.') : L('把散落在对话、文件和提交里的同一件事，沿着时间接起来。','Follow one task across conversations, files and commits.') }}</p>
      </div>
      <div class="activity-actions">
        <button class="btn" @click="portfolio=!portfolio" :disabled="busy">{{ portfolio ? L('‹ 回到工作事项','‹ Back to work') : L('项目经历','Project experience') }}</button>
        <button class="btn primary" v-if="!portfolio" :disabled="busy || !currentProjects.size" @click="newItem">＋ {{ L('手动新建','New item') }}</button>
      </div>
    </header>
    <work-experience v-if="portfolio" :items="data.items" :selected="dirty ? null : selected" @back="portfolio=false"></work-experience>
    <template v-else>
      <div class="activity-filters">
        <label>{{ L('查找记录','Scan records') }}<select :value="days" :disabled="busy" @change="changeRange($event.target,'days')"><option :value="1">{{ L('当天','One day') }}</option><option :value="7">{{ L('近 7 天','7 days') }}</option><option :value="30">{{ L('近 30 天','30 days') }}</option></select></label>
        <label>{{ L('截至','Through') }}<input type="date" :value="end" :max="today" :disabled="busy" @change="changeRange($event.target,'to')"></label>
        <label>{{ L('项目','Project') }}<select v-model="project" :disabled="busy"><option value="">{{ L('全部项目','All projects') }}</option><option v-for="[id,name] in projects" :key="id" :value="id">{{ name }}</option></select></label>
        <label class="work-search">{{ L('搜索','Search') }}<input type="search" v-model="query" :placeholder="L('事项、文件名、工单号…','Title, file, ticket…')"></label>
        <button class="btn" @click="refresh()" :disabled="busy">{{ busy ? L('读取中…','Loading…') : L('刷新关联','Refresh') }}</button>
      </div>
      <p v-if="error" class="activity-notice" role="alert">{{ error }}</p>
      <p v-if="message && !dirty" class="work-success" role="status">{{ message }}</p>
      <p v-if="data.truncated" class="activity-notice">{{ L('关联窗口已达 5000 条记录，请缩小日期范围。','5,000 records reached. Narrow the date range.') }}</p>
      <div class="work-grid">
        <list-pane class="work-rail" name="work" :heading="L('事项列表','Work items')"
          :expand-label="L('展开事项列表','Expand work item list')" :collapse-label="L('收起事项列表','Collapse work item list')">
          <div class="seg"><button :class="{on:tab==='candidates'}" @click="show('candidates')">{{ L('发现','Discover') }} {{ candidates.length }}</button><button :class="{on:tab==='items'}" @click="show('items')">{{ L('我的事项','My work') }} {{ saved.length }}</button></div>
          <p>{{ tab==='items' ? L('已保存的事项跨日期保留。','Saved work stays across dates.') : L('本机关联建议 · 选一件核对','Local suggestions · select to review') }}</p>
          <div class="work-cards">
            <button v-for="item in visible.slice(0,listLimit)" :key="keyOf(item)" class="work-card" :class="{chosen:selected && keyOf(selected)===keyOf(item)}" @click="select(item)">
              <small>{{ projectName(item) }} <b v-if="item.stale" class="work-warn">{{ L('待复核','Recheck') }}</b><b v-else-if="item.suggestions?.length">＋{{ item.suggestions.length }} {{ L('新记录','new') }}</b><b v-else-if="item.reviewed">✓ {{ L('已核实','Verified') }}</b><b v-else-if="item.id">{{ statusName(item.status) }}</b></small>
              <strong><highlight :text="item.title" :query="query"/></strong>
              <span>{{ rangeLabel(item) }}</span>
              <span>{{ sourceCount(item) }} {{ L('类来源','sources') }} · {{ item.refs.length }} {{ L('条记录','records') }}</span>
              <em v-if="item.next && item.status!=='done'">{{ L('下一步：','Next: ') }}{{ item.next }}</em>
            </button>
            <button class="btn small" v-if="visible.length>listLimit" @click="listLimit+=40">{{ L('查看更多','More') }}</button>
          </div>
          <p v-if="!visible.length">{{ tab==='items' ? L('这里还没有匹配的事项。','No matching items yet.') : L('当前没有匹配的建议。','No matching suggestions.') }}</p>
        </list-pane>

        <section class="work-detail" v-if="draft" :inert="busy">
          <div class="work-meta">
            <select v-if="draft.manual" v-model="draft.projectId" @change="resetProject" :aria-label="L('所属项目','Item project')"><option v-for="id in draftProjects" :key="id" :value="id">{{ projects.get(id) || draft.projectName }}</option></select>
            <strong v-else>{{ projectName(draft) }}</strong>
            <small v-if="draft.id">v{{ draft.version }} · {{ dirty || draft.stale ? L('待复核','Recheck') : draft.reviewed ? L('已核实','Verified') : L('未核实','Not verified') }}</small>
            <small v-else>{{ draft.manual ? L('手动新建','New') : L('建议关联 · 尚未保存','Suggested · not saved') }}</small>
            <select v-if="!draft.id && !draft.manual && targets.length" value="" :aria-label="L('并入已有事项','Add to saved item')" :disabled="!draft.refs.length || hasIssues" @change="combine">
              <option value="" disabled>{{ L('并入已有事项…','Add to saved item…') }}</option><option v-for="item in targets" :key="item.id" :value="item.id">{{ item.title }}</option>
            </select>
            <button v-if="draft.id" class="btn small quiet" @click="versions">{{ L('版本记录','Versions') }}</button>
            <button v-if="draft.id" class="btn small quiet danger" @click="erase">{{ L('删除','Delete') }}</button>
          </div>
          <div class="work-history" v-if="history"><article v-for="v in history" :key="v.version"><strong>v{{ v.version }} · {{ v.title }}</strong> <small>{{ new Date(v.updated).toLocaleString() }} · {{ v.reviewed ? L('当时已核实','Verified then') : L('未核实','Unverified') }}</small><p v-for="k in ['contribution','outcome','verification','next']" :key="k" v-show="v[k]">{{ v[k] }}</p></article></div>
          <div class="work-title"><input v-model="draft.title" maxlength="120" :aria-label="L('事项名称','Item title')" :placeholder="L('给这件事起个名字','Name this work item')"><select :aria-label="L('事项进度','Progress')" v-model="draft.status"><option v-for="s in ['ongoing','paused','done']" :key="s" :value="s">{{ statusName(s) }}</option></select></div>
          <div class="work-fields">
            <label>{{ L('我的贡献','My contribution') }}<textarea v-model="draft.contribution" rows="2" maxlength="2000" :placeholder="L('我具体负责了哪一步？','What was my part?')"></textarea></label>
            <label>{{ L('实际结果','Outcome') }}<textarea v-model="draft.outcome" rows="2" maxlength="2000" :placeholder="L('实际发生了什么？未解决也可以记。','What changed? Unresolved is fine.')"></textarea></label>
            <label>{{ L('验证方式','Verification') }}<input v-model="draft.verification" maxlength="2000" :placeholder="L('如：对照三张异常订单复测','e.g. Rechecked three orders')"></label>
            <label>{{ L('下一步','Next step') }}<input v-model="draft.next" maxlength="2000" :placeholder="L('下次打开时，从哪里继续？','Where should I pick up?')"></label>
          </div>
          <div class="work-section"><h2>{{ L('关联记录','Evidence') }} <small>{{ draft.refs.length }} {{ L('条','records') }} · {{ timeline.length }} {{ L('天','days') }}</small></h2><button class="btn small" @click="picking=!picking">{{ picking ? L('收起选材','Close picker') : L('＋ 补选记录','＋ Add records') }}</button></div>
          <p v-if="hasIssues" class="activity-notice">{{ L('原始记录已变化。请核对新版或移除失效引用，之前的确认已暂停使用。','Sources changed. Review the updated records or remove unavailable ones before reuse.') }}</p>
          <div v-if="suggestions.length" class="work-suggestions">
            <strong>{{ L('可能是后续进展','Possible follow-ups') }}</strong>
            <div v-for="r in suggestions" :key="r.id" class="work-option"><span><small>{{ events.get(r.id).date }} · {{ sourceName(events.get(r.id).sourceType) }} · {{ reasonName(r.reason) }}</small>{{ events.get(r.id).excerpt }}</span><button class="btn small" @click="add(r.id,r.reason)">{{ L('加入','Add') }}</button><button class="btn small quiet" @click="remove(r.id)">{{ L('忽略','Ignore') }}</button></div>
          </div>

          <div v-if="picking" class="work-picker">
            <div class="activity-actions"><input type="search" :aria-label="L('查找可加入的记录','Find records')" v-model="pickQuery" :placeholder="L('文件、对话、手记或日期…','File, prompt, note, date…')">
              <select v-model="pickType" :aria-label="L('记录来源','Record source')"><option value="">{{ L('全部来源','All sources') }}</option><option v-for="s in sourceTypes" :key="s" :value="s">{{ sourceName(s) }}</option></select></div>
            <small>{{ data.from }} – {{ data.to }} · {{ L('本项目记录和手记。切换日期会保留已选记录。','Project records and notes. Selected records stay when dates change.') }}</small>
            <div class="work-pick-list">
              <div v-for="event in options.slice(0,limit)" :key="event.id" class="work-option"><span><small>{{ event.date }} · {{ time(event) }} · {{ sourceName(event.sourceType) }}</small><highlight :text="event.excerpt" :query="pickQuery"/></span><button class="btn small" :disabled="draft.refs.length>=100" @click="add(event.id)">{{ L('加入','Add') }}</button></div>
              <button v-if="limit<options.length" class="btn small" @click="limit+=25">{{ L('查看更多','More') }}</button>
              <p v-if="!options.length" role="status">{{ L('这段时间没有其他匹配的记录。','No more matches in this date range.') }}
                <button v-if="days < 30" class="btn small" :disabled="busy" @click="refresh({days:30})">{{ L('扩大到近 30 天','Search 30 days') }}</button>
                <span v-else>{{ L('调整上方的「截至」日期可以查找更早的记录。','Change the Through date above to look further back.') }}</span>
              </p>
            </div>
          </div>
          <div class="work-timeline">
            <section v-for="day in timeline" :key="day.date">
              <header><strong>{{ day.date }}</strong><button class="btn small quiet" :disabled="!day.ids.length" @click="journal(day)">{{ L('写这天的日记 ↗','Write for this day ↗') }}</button></header>
              <div class="work-row" v-for="{event,ref:link} in day.rows" :key="link.id">
                <template v-if="event">
                  <time>{{ time(event) }}</time>
                  <div><span class="activity-source-tag">{{ sourceName(event.sourceType) }}</span>
                    <small v-if="link.reason" :title="events.get(link.reason.related)?.excerpt">{{ reasonName(link.reason) }}</small>
                    <small v-if="event.sourceType==='session-reply'">{{ L(' · AI 陈述，待验证',' · AI statement only') }}</small>
                    <p :class="{'work-full':expanded.has(event.id)}"><highlight :text="expanded.get(event.id) || event.excerpt" :query="query || link.reason?.label"/></p>
                    <button class="btn small quiet" v-if="event.expandable" :aria-expanded="expanded.has(event.id)" @click="expand(event)">{{ expanded.has(event.id) ? L('收起原文','Collapse') : L('展开原文','Show original') }}</button>
                    <button v-if="link.issue==='changed'" class="btn small" @click="delete link.issue">{{ L('内容有变 · 采用新版','Changed · use latest') }}</button>
                  </div>
                </template>
                <span v-else class="work-warn">{{ L('来源不可用，请移除','Source unavailable. Remove this link.') }}</span>
                <button class="btn quiet small" @click="remove(link.id)">{{ L('移除','Remove') }}</button>
              </div>
            </section>
          </div>
          <footer class="work-save">
            <small v-if="!ready">{{ L('需要名称和至少一条本项目的有效记录。','Add a title and a valid project record.') }}</small>
            <small v-else-if="!eligible">{{ L('可先保存。补齐贡献、结果和验证后，可核实用于简历。', 'Save now. Add contribution, outcome and verification for résumé use.') }}</small>
            <small v-else>{{ dirty ? L('修改尚未保存','Unsaved changes') : L('核实后可用于项目经历','Verify to use in a résumé') }}</small>
            <button class="btn small quiet" v-if="dirty" @click="install(selected)">{{ L('还原','Reset') }}</button>
            <button class="btn" :class="{primary:!eligible}" :disabled="busy || !ready || (draft.id && !dirty && !draft.reviewed)" @click="save(false)">{{ draft.reviewed && !dirty ? L('取消核实','Unverify') : L('保存事项','Save item') }}</button>
            <button class="btn primary" v-if="eligible && (!draft.reviewed || dirty)" :disabled="busy || !ready" @click="save(true)">{{ L('核实并保存','Verify & save') }}</button>
            <button class="btn primary" v-if="draft.reviewed && !dirty" @click="portfolio=true">{{ L('用于项目经历','Use in résumé') }}</button>
          </footer>
        </section>
        <section class="work-detail" v-else-if="!busy">
          <div class="activity-empty"><h2>{{ query || project ? L('没有匹配的事项','No matches') : L('从一条线索开始','Start with a single record') }}</h2>
            <p>{{ L('同项目里的提问、文件操作和提交，会按工单号、文件或共同短语找出联系。没有自动匹配时，可以自己挑选记录和手记。','Prompts, edits and commits are connected by ticket, file or shared phrase within each project. You can also pick records and notes yourself.') }}</p>
            <button v-if="currentProjects.size" class="btn" @click="newItem">{{ L('从记录新建','Choose records') }}</button>
            <button class="btn" @click="$emit('collect')">{{ L('去活动分布补采','Collect missing days') }}</button>
          </div>
        </section>
      </div>
    </template>
  </main>`,
};
