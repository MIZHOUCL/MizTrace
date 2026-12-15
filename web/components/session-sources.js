import { lang } from '../lib/i18n.js';
const { computed } = window.Vue;

export const SessionSources = {
  name: 'SessionSources',
  props: { providers: Array, modelValue: Array },
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    const L = (zh, en) => lang.value === 'en' ? en : zh;
    const found = computed(() => (props.providers ?? []).filter(p => p.found));
    const selected = computed(() => found.value.filter(p => !props.modelValue.includes(p.id)).length);
    function update(ids, enabled) {
      const disabled = new Set(props.modelValue);
      for (const id of ids) enabled ? disabled.delete(id) : disabled.add(id);
      emit('update:modelValue', [...disabled]);
    }
    return { L, found, selected, update };
  },
  template: `<fieldset class="session-sources" v-if="found.length">
      <legend>{{ L('AI 会话来源', 'AI session sources') }} · {{ selected }} / {{ found.length }}</legend>
      <p class="fine">{{ L('勾选后读取该工具的本地提问与操作记录。取消勾选会停止采集，已有记录仍保留。', 'Read local prompts and actions from selected tools. Turning a source off stops new collection and keeps existing records.') }}</p>
      <div class="session-choices">
        <label v-for="p in found" :key="p.id"><input type="checkbox" :checked="!modelValue.includes(p.id)" @change="update([p.id], $event.target.checked)">
          <span>{{ p.name }}<small v-if="p.generic">{{ L('通用格式', 'Generic') }}</small></span></label>
      </div>
      <p class="fine" v-if="found.some(p => p.id === 'openclaw')">{{ L('OpenClaw 可能包含聊天消息，请按需开启。','OpenClaw may include chat messages.') }}</p>
      <button type="button" class="btn quiet small" :disabled="!selected" @click="update(found.map(p => p.id), false)">{{ L('取消勾选以上工具', 'Deselect these tools') }}</button>
    </fieldset>`,
};
