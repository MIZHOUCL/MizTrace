import { api } from '../lib/api.js';
import { shiftIso, sourcesSentence } from '../lib/format.js';
import { L } from '../lib/activity.js';

const { computed, ref, watch, onBeforeUnmount } = window.Vue;
export const ActivityCollect = {
  props: { from: String, to: String, today: String, active: Boolean, counts: Object },
  emits: ['close', 'done', 'busy'],
  setup(props, { emit }) {
    const chosen = ref(new Set()), current = ref(''), results = ref([]), stopping = ref(false);
    const dates = computed(() => {
      const days = [];
      if (!props.from || !props.to) return days;
      const end = props.to < props.today ? props.to : props.today;
      for (let d = end; d >= props.from && days.length < 366; d = shiftIso(d, -1)) days.push(d);
      return days;
    });
    watch(() => [props.from, props.to], () => { chosen.value.clear(); results.value = []; });
    watch(() => props.active, (v) => { if (!v && current.value) stopping.value = true; });
    onBeforeUnmount(() => { stopping.value = true; });
    async function run() {
      if (current.value || chosen.value.size === 0 || chosen.value.size > 7) return;
      results.value = []; stopping.value = false;
      emit('busy', true);
      try {
        for (const date of dates.value.filter((day) => chosen.value.has(day))) {
          if (stopping.value) break;
          current.value = date;
          try {
            const day = await api('POST', '/api/activity/collect', { date });
            results.value.push({ date, message: sourcesSentence(day.sources) || L('已检查本机来源。','Checked local sources.') });
            chosen.value.delete(date);
          } catch (e) { results.value.push({ date, error: e.message }); }
        }
      } finally {
        current.value = ''; emit('busy', false); emit('done');
      }
    }
    function pickEmpty() { chosen.value = new Set(dates.value.filter((date) => !props.counts[date]).slice(0, 7)); }
    return { L, dates, chosen, current, stopping, results, run, pickEmpty };
  },
  template: `
  <section class="activity-panel collect-days">
    <header><div><h2>{{ L('补采本机记录','Collect local history') }}</h2>
      <p>{{ L('每次最多选 7 天。只读取已配置的本机来源，跳过远程 SVN，不调用 AI。已丢失的历史可能无法找回。', 'Select up to 7 days. Uses configured local sources, without AI or remote SVN. Missing history may not be recoverable.') }}</p>
    </div><button class="btn quiet small" :disabled="!!current" @click="$emit('close')">{{ L('收起','Close') }}</button></header>
    <div class="collect-options">
      <label v-for="day in dates" :key="day">
        <input type="checkbox" v-model="chosen" :value="day" :disabled="!!current || (chosen.size >= 7 && !chosen.has(day))">
        <span>{{ day }}</span><small>{{ counts[day] ? counts[day] + L(' 条',' records') : L('无记录','No data') }}</small>
      </label>
    </div>
    <div class="activity-actions" v-if="current" role="status">
      <span>{{ L('正在采集 ','Collecting ') }}{{ current }} · {{ L('已完成 ','Finished ') }}{{ results.length }}</span>
      <button class="btn small" @click="stopping=true" :disabled="stopping">{{ stopping ? L('即将停止…','Stopping…') : L('完成当天后停止','Stop after this day') }}</button>
    </div>
    <div class="activity-actions" v-else>
      <button class="btn small primary" @click="run" :disabled="!chosen.size">{{ L('开始补采','Collect') }} ({{ chosen.size }}/7)</button>
      <button class="btn small quiet" @click="pickEmpty">{{ L('勾选最近的空白日','Select latest empty days') }}</button>
      <button v-if="chosen.size" class="btn small quiet" @click="chosen.clear()">{{ L('清空选择','Clear') }}</button>
    </div>
    <p class="fine" v-for="result in results" :key="result.date" :class="{ 'activity-notice': result.error }">
      {{ result.date }} · {{ result.error || result.message }}
    </p>
  </section>`,
};
