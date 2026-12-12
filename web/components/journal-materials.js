import { api } from '../lib/api.js';
import { dayEvents, inScope, sourceName, projectName, L } from '../lib/activity.js';
import { sourcesSentence } from '../lib/format.js';

const { ref, computed, watch } = window.Vue;
export const JournalMaterials = {
  props: { date: String, scope: Object, text: String, disabled: Boolean },
  emits: ['insert', 'close'],
  setup(props, { emit }) {
    const events = ref([]), busy = ref(false), error = ref(''), summary = ref('');
    const query = ref(''), source = ref(''), limit = ref(40), scoped = ref(false);
    const checked = ref(new Set()), fresh = ref(new Set()), changed = ref(new Set());
    const highlights = ref(true);
    let request = 0;
    async function load(refresh = false) {
      const date = props.date, seq = ++request;
      busy.value = true; error.value = ''; summary.value = '';
      try {
        if (refresh) {
          const day = await api('POST', '/api/activity/collect', { date });
          if (request !== seq) return;
          summary.value = sourcesSentence(day.sources);
        }
        const next = await dayEvents(date);
        if (request !== seq) return;
        const previous = new Map(events.value.map((e) => [e.id, e]));
        changed.value = new Set(refresh ? next.filter((e) => previous.has(e.id) &&
          (previous.get(e.id).excerpt !== e.excerpt || previous.get(e.id).occurredAt !== e.occurredAt)).map((e) => e.id) : []);
        fresh.value = new Set(refresh ? next.filter((e) => !previous.has(e.id)).map((e) => e.id) : []);
        events.value = next;
        checked.value = new Set(next.filter((e) => checked.value.has(e.id) && previous.has(e.id) && !changed.value.has(e.id)).map((e) => e.id));
        query.value = ''; source.value = ''; limit.value = 40; highlights.value = !props.scope?.eventIds;
        scoped.value = !refresh && Boolean(props.scope);
        if (refresh) summary.value = L('新增 ' + fresh.value.size + ' 条，更新 ' + changed.value.size + ' 条。',
          fresh.value.size + ' added, ' + changed.value.size + ' updated. ') + summary.value;
      } catch (e) { if (request === seq) error.value = e.message; }
      finally { if (request === seq) busy.value = false; }
    }
    watch(() => [props.date, props.scope], () => { events.value = []; load(); }, { immediate: true });
    const available = computed(() => events.value.filter((event) => !scoped.value || inScope(event, props.scope)));
    const sources = computed(() => [...new Set(available.value.map((e) => e.sourceType))]);
    const existing = computed(() => new Set(props.text.split('\n').map((line) => line.trim())));
    const requests = computed(() => new Map(available.value.filter((e) => e.sourceType === 'session').map((e) => [e.id, e])));
    const lines = computed(() => available.value.map((e) => {
        const project = e.projectId === 'notes' || e.projectId === 'web' ? '' : projectName(e) + ' · ';
        const text = project + sourceName(e.sourceType) + L('：', ': ') + e.excerpt;
        const line = '- ' + e.time + ' · ' + text.replace(/([\\[\]*_`<>])/g, '\\$1');
        const prompt = e.promptId && requests.value.get(e.promptId);
        const question = prompt && prompt.projectId === e.projectId ? prompt.excerpt : '';
        return { ...e, label: text, question, line };
      }));
    const focusLines = computed(() => lines.value.filter((e) => e.focus));
    const searching = computed(() => Boolean(source.value || query.value.trim()));
    const useFocus = computed(() => highlights.value && focusLines.value.length > 0 && !searching.value);
    const filtered = computed(() => useFocus.value ? focusLines.value : lines.value.filter((e) =>
      (!source.value || e.sourceType === source.value) && (e.label + ' ' + e.question).toLowerCase().includes(query.value.trim().toLowerCase())));
    function showHighlights(value) {
      highlights.value = value; query.value = ''; source.value = ''; limit.value = 40;
    }
    const picked = computed(() => lines.value.filter((e) => checked.value.has(e.id) && !existing.value.has(e.line.trim())));
    function insert() {
      if (props.disabled || !picked.value.length) return;
      emit('insert', [...new Set(picked.value.map((e) => e.line))].join('\n'));
      checked.value = new Set();
    }
    return { L, sourceName, load, busy, error, summary, query, source, limit, scoped, checked, fresh, changed, lines, focusLines, useFocus, showHighlights, searching, sources, filtered, picked, insert, used: (e) => existing.value.has(e.line.trim()) };
  },
  template: `
    <section class="materials" :aria-label="L('当天素材','Day material')">
      <header>
        <strong>{{ date }} · {{ scoped ? (scope?.title || L('这段活动','This block')) : L('当天素材','Day material') }}</strong>
        <button v-if="scoped" class="btn small" @click="scoped=false; source=''; query=''">{{ L('查看全天','Show full day') }}</button>
        <button class="btn small" :title="L('只采集已配置的本机来源，跳过远程 SVN','Local sources only; skips remote SVN')" :disabled="busy || disabled" @click="load(true)">{{ L('重新采集当天','Rescan day') }}</button>
        <button class="btn small quiet" @click="$emit('close')">{{ L('收起','Close') }}</button>
      </header>
      <p class="fine" v-if="busy">{{ L('正在读取…','Loading…') }}</p>
      <p v-else-if="error" role="alert">{{ error }}</p>
      <template v-else>
        <p v-if="summary" class="fine" role="status">{{ summary }}</p>
        <div v-if="focusLines.length && focusLines.length < lines.length" class="material-switch">
          <button type="button" :aria-pressed="useFocus" @click="showHighlights(true)">{{ L('精选','Highlights') }} {{ focusLines.length }}</button>
          <button type="button" :aria-pressed="!useFocus" @click="showHighlights(false)">{{ L('全部','All') }} {{ lines.length }}</button>
          <small>{{ searching ? L('正在全部素材中筛选','Filtering all records') : L('优先显示手记、提交、文档变化和关键对话','Notes, commits, document changes and key exchanges first') }}</small>
        </div>
        <div class="materials-actions">
          <input type="search" v-model="query" :placeholder="L('查找项目或记录…','Find a project or record…')" :aria-label="L('筛选当天素材','Filter day material')">
          <select v-model="source" :aria-label="L('素材来源','Material source')"><option value="">{{ L('全部来源','All sources') }}</option><option v-for="s in sources" :key="s" :value="s">{{ sourceName(s) }}</option></select>
          <button class="btn primary small" :disabled="disabled || !picked.length" @click="insert">{{ L('插入选中素材','Insert selected') }} ({{ picked.length }})</button>
        </div>
        <div class="materials-list">
          <label v-for="e in filtered.slice(0,limit)" :key="e.id" :class="{used:used(e)}">
            <input type="checkbox" :value="e.id" v-model="checked" :disabled="used(e) || disabled">
            <time>{{ e.time }}</time><span>
              <small v-if="e.question" class="material-question" :title="e.question">{{ L('回应：','In reply to: ') }}{{ e.question }}</small>
              <b v-if="used(e)">{{ L('已插入','Inserted') }}</b><b v-else-if="fresh.has(e.id)">{{ L('新增','New') }}</b><b v-else-if="changed.has(e.id)">{{ L('已更新','Updated') }}</b><b v-else-if="e.focus === 'change'">{{ L('文档变化','Document change') }}</b>{{ e.label }}</span>
          </label>
          <button class="btn small quiet" v-if="filtered.length>limit" @click="limit+=40">{{ L('显示更多','Show more') }}</button>
          <p v-if="!filtered.length" class="fine">{{ query || source ? L('没有匹配的素材。','No matches.') : L('没有已采集的素材。可重新采集当天已配置的来源。','No material yet. Rescan your configured sources for this day.') }}</p>
        </div>
        <small>{{ L('仅插入勾选的摘录，按时间排列。可撤销，保存后生效。','Only checked excerpts are inserted, in time order. Undo or save after review.') }}</small>
      </template>
    </section>`,
};
