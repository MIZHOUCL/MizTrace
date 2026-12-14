import { api } from '../lib/api.js';
import { ListPane } from './list-pane.js';
import { L } from '../lib/activity.js';
import { lang } from '../lib/i18n.js';

const { ref, computed, watch, onBeforeUnmount } = window.Vue;
export const WorkExperience = {
  components: { ListPane },
  props: { items: Array, selected: Object },
  emits: ['back'],
  setup(props) {
    const reviewed = computed(() => props.items.filter((i) => i.reviewed));
    const projects = computed(() => new Map(reviewed.value.map((i) => [i.projectId, i.projectName])));
    const project = ref(props.selected?.reviewed ? props.selected.projectId : reviewed.value[0]?.projectId);
    const choices = computed(() => reviewed.value.filter((i) => i.projectId === project.value));
    const ids = ref([props.selected?.reviewed ? props.selected.id : choices.value[0]?.id].filter(Boolean));
    const alias = ref(''), preview = ref(''), error = ref(''), message = ref(''), busy = ref(false);
    const request = computed(() => ({ alias: alias.value, en: lang.value === 'en', items: choices.value.filter((i) => ids.value.includes(i.id))
      .map(({ id, version }) => ({ id, version })) }));
    watch(project, () => { ids.value = []; alias.value = ''; });
    let task = 0, timer;
    async function readPreview(mode) {
      const seq = ++task;
      busy.value = true; error.value = ''; message.value = '';
      try {
        const { markdown } = await api('POST', '/api/work-items/experience', request.value);
        if (seq !== task) return;
        preview.value = markdown;
        if (mode === 'copy') {
          await navigator.clipboard.writeText(markdown);
          message.value = L('已复制项目经历', 'Copied');
        } else if (mode === 'download') {
          const link = document.createElement('a');
          link.href = URL.createObjectURL(new Blob([markdown + '\n'], { type: 'text/markdown;charset=utf-8' }));
          link.download = 'MizTrace-experience.md'; link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 1500);
        }
      } catch (e) {
        if (seq === task) { error.value = e.message; if (e.status) preview.value = ''; }
      } finally { if (seq === task) busy.value = false; }
    }
    watch(request, () => {
      task++; clearTimeout(timer); preview.value = ''; error.value = ''; message.value = ''; busy.value = false;
      if (request.value.items.length) timer = setTimeout(() => readPreview(), 160);
    }, { immediate: true });
    onBeforeUnmount(() => { task++; clearTimeout(timer); });
    return { L, projects, project, choices, ids, alias, preview, error, message, busy, readPreview };
  },
  template: `
    <div v-if="projects.size" class="work-grid">
      <list-pane class="work-rail" name="experience" :heading="L('选择已核实的事项','Select verified work')"
        :expand-label="L('展开已核实事项列表','Expand verified work list')" :collapse-label="L('收起已核实事项列表','Collapse verified work list')">
        <select v-model="project" :aria-label="L('经历所属项目','Project')"><option v-for="[id,name] in projects" :value="id" :key="id">{{ name }}</option></select>
        <label v-for="item in choices" :key="item.id" class="work-tick">
          <input type="checkbox" v-model="ids" :value="item.id"><span>{{ item.title }} <small>v{{ item.version }}</small></span>
        </label>
      </list-pane>
      <section class="work-detail experience">
        <h2>{{ L('简历 · 项目经历','Résumé · Project experience') }}</h2>
        <p>{{ L('只采用你核实过的个人贡献、结果和记录月份。项目名可用别名，原始对话、内部标题和验证笔记不写入。','Uses verified contributions, outcomes and months only. Internal titles, conversations and verification notes stay private.') }}</p>
        <label>{{ L('对外项目名称','Public project name') }}<input v-model="alias" maxlength="100" :placeholder="L('如：制造业订单管理系统','e.g. Order management system')"></label>
        <pre v-if="preview">{{ preview }}</pre>
        <p v-else-if="!ids.length">{{ L('先勾选要写进简历的事项。','Select work to include in your résumé.') }}</p>
        <p v-if="error" class="activity-notice" role="alert">{{ error }}</p>
        <div class="activity-actions"><button class="btn primary" :disabled="busy || !preview" @click="readPreview('copy')">{{ L('复制经历','Copy') }}</button>
          <button class="btn" :disabled="busy || !preview" @click="readPreview('download')">{{ L('下载 Markdown','Download Markdown') }}</button><small role="status">{{ message }}</small></div>
      </section>
    </div>
    <div v-else class="activity-empty"><h2>{{ L('先核实一件工作的结果','Verify a work item first') }}</h2><p>{{ L('在事项里写下你的贡献、结果和验证方式，点「核实并保存」，就能在这里挑选。','Add your contribution, outcome and verification, then choose Verify & save.') }}</p><button class="btn" @click="$emit('back')">{{ L('回到工作事项','Back to work items') }}</button></div>`,
};
