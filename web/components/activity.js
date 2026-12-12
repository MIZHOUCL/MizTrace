import { ActivityCollect } from './activity-collect.js';
import { api } from '../lib/api.js';
import { durationWords, shiftIso } from '../lib/format.js';
import { L, clock, dayEvents, inScope, projectName, sourceName } from '../lib/activity.js';

const { ref, shallowRef, computed, watch, nextTick } = window.Vue;
const hours = Array.from({ length: 24 }, (_, hour) => hour);
const weekday = (date) => (new Date(date + 'T12:00:00Z').getUTCDay() + 6) % 7;
const fullHour = (hour) => String(hour).padStart(2, '0') + ':00';
const minutes = (n) => durationWords(n) || L('0 分钟', '0 min');

export const ActivityDistribution = {
  components: { ActivityCollect },
  props: { active: Boolean, today: String, config: Object },
  emits: ['open-date', 'timeline'],
  setup(props, { emit }) {
    const from = ref(''), to = ref(''), project = ref(''), source = ref(''), gap = ref(90);
    const data = shallowRef(null), loading = ref(false), error = ref('');
    const showCollect = ref(false), collecting = ref(false);
    const weekly = ref(false), cell = ref(null), blocksPanel = ref(null), limit = ref(20);
    const opened = ref(''), details = shallowRef([]), detailLimit = ref(40), detailError = ref(''), reading = ref(false);
    const choices = ref([]), sourceOptions = ref([]);
    const recorded = shallowRef(null), libraryWarning = ref(false), moreDates = ref(false);
    const unwritten = computed(() => recorded.value && data.value
      ? data.value.daily.filter((day) => !recorded.value.has(day.date)).reverse() : []);
    let coverageRequest = 0;
    async function checkCoverage() {
      const seq = ++coverageRequest;
      recorded.value = null; libraryWarning.value = false;
      try {
        const library = await api('GET', '/api/journals');
        if (seq !== coverageRequest) return;
        libraryWarning.value = library.warnings.length > 0;
        recorded.value = new Set(library.documents.filter((d) => d.kind !== 'report' && d.date && d.hasBody).map((d) => d.date));
      } catch { if (seq === coverageRequest) libraryWarning.value = true; }
    }
    let request = 0, detailRequest = 0;
    const rows = computed(() => {
      if (!data.value) return [];
      const { range, daily } = data.value;
      const dates = new Map(daily.map((d) => [d.date, d.hours]));
      const out = [];
      if (weekly.value) {
        const names = L(['周一','周二','周三','周四','周五','周六','周日'], ['Mon','Tue','Wed','Thu','Fri','Sat','Sun']);
        names.forEach((name, i) => out.push({ key: i, label: name, title: name, bins: Array(24).fill(0) }));
        for (const d of daily) d.hours.forEach((n, h) => { out[weekday(d.date)].bins[h] += n; });
      } else {
        for (let day = range.to; day >= range.from; day = shiftIso(day, -1)) {
          out.push({ key: day, label: day.slice(5), title: day, bins: dates.get(day) || Array(24).fill(0) });
        }
      }
      return out;
    });
    const peak = computed(() => Math.max(1, ...rows.value.flatMap((row) => row.bins)));
    const heat = (n) => 'heat-' + Math.ceil(Math.sqrt(n / peak.value) * 5);
    const cellTitle = (row, hour) => row.title + ' ' + fullHour(hour) + ' · ' + (row.bins[hour] ? row.bins[hour] + L(' 条记录', ' events') : L('无采集记录', 'No records'));
    const blocks = computed(() => (data.value?.blocks || []).filter((b) => !cell.value ||
      ((weekly.value ? weekday(b.date) : b.date) === cell.value.key && b.hours.includes(cell.value.hour))));
    function clearCell() {
      cell.value = null; limit.value = 20; opened.value = ''; detailRequest++;
    }
    function reset() { project.value = ''; source.value = ''; load(); }
    function recent(days) { to.value = props.today; from.value = shiftIso(props.today, 1 - days); reset(); }
    async function load() {
      const seq = ++request;
      clearCell(); moreDates.value = false; data.value = null; error.value = ''; loading.value = false;
      if (!from.value || !to.value || from.value > to.value) { error.value = L('请选择有效的起止日期。','Choose a valid date range.'); return; }
      if (Date.parse(to.value) - Date.parse(from.value) > 365 * 86400000) { error.value = L('最多查看 366 天。','Choose up to 366 days.'); return; }
      loading.value = true;
      try {
        const q = new URLSearchParams({ from: from.value, to: to.value, gap: gap.value, project: project.value, source: source.value });
        const result = await api('GET', '/api/activity?' + q);
        if (seq !== request) return;
        choices.value = result.availableProjects; sourceOptions.value = result.availableSources;
        if ((project.value && !choices.value.some((p) => p.id === project.value)) ||
          (source.value && !sourceOptions.value.some((s) => s.id === source.value))) return reset();
        data.value = result;
      } catch (e) { if (seq === request) error.value = e.message; }
      finally { if (seq === request) loading.value = false; }
    }
    watch(() => [props.active, props.today, props.config], ([active, today]) => {
      if (active && today) { checkCoverage(); if (!from.value) recent(7); else load(); }
    }, { immediate: true });
    function scope(block) {
      return { projectId: block.projectId, startAt: block.startAt, endAt: block.endAt, source: source.value, hour: cell.value?.hour };
    }
    async function toggleBlock(block) {
      const seq = ++detailRequest;
      if (opened.value === block.id) { opened.value = ''; return; }
      opened.value = block.id; detailError.value = ''; details.value = []; reading.value = true; detailLimit.value = 40;
      try {
        const events = await dayEvents(block.date);
        if (seq === detailRequest) details.value = events.filter((e) => inScope(e, scope(block)));
      } catch (e) { if (seq === detailRequest) detailError.value = e.message; }
      finally { if (seq === detailRequest) reading.value = false; }
    }
    async function explore(row, hour) {
      clearCell();
      cell.value = { key: row.key, hour, label: cellTitle(row, hour) };
      if (blocks.value.length) toggleBlock(blocks.value[0]);
      await nextTick(); blocksPanel.value?.scrollIntoView({ block: 'start' });
    }
    return { L, from, to, project, source, gap, data, loading, error, showCollect, collecting, checkCoverage, unwritten, moreDates, libraryWarning, weekly, cell, blocksPanel, limit, opened,
      details, detailLimit, detailError, reading, choices, sourceOptions, hours, rows, heat, cellTitle, blocks,
      clearCell, reset, recent, load, toggleBlock, explore, minutes, clock, projectName, sourceName,
      write: (block) => emit('open-date', block.date, scope(block)),
      toggleProject(id) { project.value = project.value === id ? '' : id; load(); },
      toggleSource(id) { source.value = source.value === id ? '' : id; load(); },
    };
  },
  template: `
  <section class="activity-page">
    <header class="activity-heading">
      <div><p class="eyebrow">ACTIVITY</p><h1>{{ L('活动分布', 'Activity distribution') }}</h1>
        <p>{{ L('看看哪天在忙什么。点选有颜色的时段，找回当时的记录，补进日记。', 'Choose a colored hour to revisit the original records and write your journal.') }}</p>
      </div>
      <div class="activity-actions">
        <button v-for="n in [7,30]" :key="n" class="btn small" :disabled="collecting" @click="recent(n)">{{ L('近 ', 'Last ') + n + L(' 天',' days') }}</button>
        <button class="btn small" @click="load(); checkCoverage()" :disabled="loading || collecting">{{ L('刷新','Refresh') }}</button>
        <button class="btn small primary" :aria-expanded="showCollect" @click="showCollect=!showCollect" :disabled="loading || collecting || !!error">{{ L('补采记录','Collect history') }}</button>
      </div>
    </header>
    <fieldset class="activity-filters" :disabled="collecting">
      <label>{{ L('开始日期','From') }}<input type="date" v-model="from" @change="reset"></label>
      <label>{{ L('结束日期','To') }}<input type="date" v-model="to" @change="reset"></label>
      <label>{{ L('项目 / 分组','Project / group') }}<select v-model="project" @change="load"><option value="">{{ L('全部项目','All projects') }}</option><option v-for="p in choices" :key="p.id" :value="p.id">{{ projectName(p) }}</option></select></label>
      <label>{{ L('来源','Source') }}<select v-model="source" @change="load"><option value="">{{ L('全部来源','All sources') }}</option><option v-for="s in sourceOptions" :key="s.id" :value="s.id">{{ sourceName(s.id) }}</option></select></label>
      <label>{{ L('分段间隔','Group within') }}<select v-model="gap" @change="load"><option v-for="n in [30,60,90,120]" :key="n" :value="n">{{ n }} {{ L('分钟','min') }}</option></select></label>
      <button v-if="project || source" class="btn small quiet" @click="reset">{{ L('清除筛选','Clear filters') }}</button>
    </fieldset>
    <activity-collect v-if="showCollect && !error" :active="active" :today="today" :from="from" :to="to" :counts="data?.dateCounts || {}"
      @busy="collecting=$event" @close="showCollect=false" @done="load"></activity-collect>
    <p v-if="error" class="activity-notice" role="alert">{{ error }}</p>
    <p v-if="loading" class="fine" role="status">{{ L('正在读取本机记录…','Loading local records…') }}</p>
    <div class="activity-empty" v-else-if="data && !data.totals.eventCount">
      <h2>{{ project || source ? L('没有匹配的记录','No matching records') : L('这段时间还没有采集记录','No records for this period') }}</h2>
      <p>{{ L('这里只统计已经保存在本机的活动。没有记录的日期，也可能只是还没有采集。','Only stored activities are counted. Dates with no data may not have been collected yet.') }}</p>
      <button v-if="project || source" class="btn" @click="reset">{{ L('查看全部来源和项目','Show all sources and projects') }}</button>
      <button v-else-if="!showCollect" class="btn" @click="showCollect=true">{{ L('选择日期补采','Choose days to collect') }}</button>
    </div>
    <template v-else-if="data">
      <div class="activity-summary">
        <article><strong>{{ data.totals.activeDays }}</strong><span>{{ L('有记录的日期','Days recorded') }}</span></article>
        <article><strong>{{ data.totals.projectCount }}</strong><span>{{ L('项目 / 分组','Projects / groups') }}</span></article>
        <article><strong>{{ data.totals.eventCount }}</strong><span>{{ L('活动记录','Events') }}</span></article>
        <article><strong>{{ data.totals.sessionCount }} / {{ data.totals.promptCount }}</strong><span>{{ L('AI 会话 / 提问','AI chats / prompts') }}</span></article>
        <article><strong>{{ minutes(data.totals.coveredMinutes) }}</strong><span>{{ L('记录跨度（非工时）','Span, not hours worked') }}</span></article>
      </div>
      <section v-if="unwritten.length" class="activity-catchup">
        <div><strong>{{ L('待补写','Catch up') }} · {{ unwritten.length }} {{ L('天','days') }}</strong>
          <small>{{ L('有活动，日记库里还没找到当天正文。点击日期挑选素材。','Activity without a dated entry. Choose a date to start writing.') }}</small>
        </div>
        <div class="activity-actions">
          <button v-for="item in unwritten.slice(0,moreDates ? unwritten.length : 5)" :key="item.date" class="btn small" :title="item.date" @click="$emit('open-date', item.date)">
            {{ item.date.slice(5) }} · {{ item.eventCount }} {{ L('条','events') }} ↗
          </button>
          <button v-if="unwritten.length>5" class="btn small quiet" @click="moreDates=!moreDates">{{ moreDates ? L('收起','Less') : L('展开全部','Show all') }}</button>
        </div>
      </section>
      <p v-if="libraryWarning" class="fine">{{ L('日记库未完整读取，待补写日期可能不准确。','The library scan was incomplete. Missing dates may be inaccurate.') }}</p>
      <div class="activity-panel heat-panel">
        <header><div><h2>{{ L('活跃时段','Activity by hour') }}</h2>
          <p>{{ data.timeZone }} · {{ L('按日记归属日统计。颜色越深，记录越多。灰色表示没有记录。', 'Grouped by journal day. Darker cells have more records. Gray means no data.') }}</p></div>
          <div class="seg"><button :class="{on:!weekly}" @click="weekly=false; clearCell()">{{ L('按日期','By date') }}</button><button :class="{on:weekly}" @click="weekly=true; clearCell()">{{ L('按星期','By weekday') }}</button></div>
        </header>
        <div class="heatmap-wrap">
          <div class="heatmap-hours"><span></span><span v-for="h in hours" :key="h">{{ String(h).padStart(2,'0') }}</span></div>
          <div class="heatmap-row" v-for="row in rows" :key="row.key">
            <time :title="row.title">{{ row.label }}</time>
            <button v-for="h in hours" :key="h" class="heat-cell" :class="heat(row.bins[h])" :disabled="!row.bins[h]"
              :aria-pressed="cell?.key===row.key && cell?.hour===h" :title="cellTitle(row,h)" :aria-label="cellTitle(row,h)" @click="explore(row,h)"></button>
          </div>
        </div>
        <details class="activity-method"><summary>{{ L('如何统计','How we count') }}</summary>
          {{ L('同一来源、标识和归属日只计一次。AI 会话按会话标识去重，提问按用户消息数计算。相同项目在同一天相邻记录超过所选间隔就分段；不同项目重叠的时间只算一次。单条记录不推算时长。','Each source, ID and journal day counts once. Chats use distinct session IDs; prompts count user messages. A gap above the threshold starts a new block per project and day. Overlaps count once; isolated records add no time.') }}
        </details>
      </div>
      <div class="activity-columns">
        <section class="activity-panel">
          <header><h2>{{ L('项目分布','Projects') }}</h2></header>
          <div class="activity-table-row head"><span>{{ L('项目 / 来源','Project / sources') }}</span><span>{{ L('记录','Events') }}</span><span>{{ L('天数','Days') }}</span><span>{{ L('跨度','Span') }}</span></div>
          <button class="activity-table-row" v-for="p in data.projects" :key="p.id" @click="toggleProject(p.id)" :aria-pressed="project===p.id">
            <span><strong>{{ projectName(p) }}</strong><small>{{ p.sources.map(s => sourceName(s.id)).join(' · ') }}</small></span>
            <span>{{ p.eventCount }}</span><span>{{ p.activeDays }}</span><span>{{ minutes(p.coveredMinutes) }}</span>
          </button>
        </section>
        <section class="activity-panel">
          <header><h2>{{ L('来源分布','Sources') }}</h2></header>
          <div class="source-list"><button v-for="s in data.sources" :key="s.id" @click="toggleSource(s.id)" :aria-pressed="source===s.id">
            <span>{{ sourceName(s.id) }}</span><strong>{{ s.count }}</strong><small>{{ s.projectCount }} {{ L('个分组','groups') }}</small>
          </button></div>
        </section>
      </div>
      <section class="activity-panel blocks-panel" ref="blocksPanel">
        <header><div><h2>{{ cell ? cell.label : L('活动时间线','Activity timeline') }}</h2>
          <p>{{ L('展开活动段查看摘录，选择素材补写当天日记。','Expand a block to view excerpts and choose material for your journal.') }}</p></div>
          <button class="btn small" v-if="cell" @click="clearCell">{{ L('查看全部时段','Show all times') }}</button>
        </header>
        <div class="block-list">
          <div v-for="b in blocks.slice(0, limit)" :key="b.id">
            <button class="activity-block" :class="{selected: opened===b.id}" :aria-expanded="opened===b.id" @click="toggleBlock(b)">
              <span class="block-date">{{ b.date }}</span>
              <span class="block-main"><strong>{{ projectName(b) }}</strong>
                <small>{{ clock(b.startAt,data.timeZone) }}<template v-if="b.startAt !== b.endAt">–{{ clock(b.endAt,data.timeZone) }}</template> · {{ b.eventCount }} {{ L('条记录','records') }}</small>
                <em v-if="!cell">{{ b.preview }}</em>
              </span>
              <span class="block-sources">{{ b.sourceTypes.map(sourceName).join(' · ') }} {{ opened===b.id ? '⌃' : '⌄' }}</span>
            </button>
            <div class="activity-detail" v-if="opened===b.id">
              <p v-if="reading" class="fine">{{ L('正在读取…','Loading…') }}</p>
              <p v-else-if="detailError" role="alert">{{ detailError }}</p>
              <template v-else>
                <ul><li v-for="e in details.slice(0,detailLimit)" :key="e.id">
                  <time>{{ e.time }}</time><span class="activity-source-tag">{{ sourceName(e.sourceType) }}</span><span>{{ e.excerpt || '—' }}</span>
                </li></ul>
                <button v-if="details.length>detailLimit" class="btn small quiet" @click="detailLimit+=40">{{ L('更多记录','More records') }}</button>
                <div class="activity-actions">
                  <button class="btn small primary" @click="write(b)">{{ L('挑选素材写日记','Write from these records') }}</button>
                  <button class="btn small" @click="$emit('timeline',b.date)">{{ L('查看当天时间板','Open day board') }}</button>
                  <small>{{ L('打开已有日记，没有时新建。','Opens the existing entry or creates one.') }}</small>
                </div>
              </template>
            </div>
          </div>
          <button v-if="blocks.length>limit" class="btn small" @click="limit+=20">{{ L('显示更多时段','More blocks') }}</button>
        </div>
      </section>
    </template>
  </section>`,
};
