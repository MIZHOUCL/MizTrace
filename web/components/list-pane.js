const { ref, computed, inject } = window.Vue;

export const ListPane = {
  props: { name: String, heading: String, expandLabel: String, collapseLabel: String },
  setup(props) {
    const { collapsedLists, save } = inject('listPreferences');
    const previous = collapsedLists[props.name];
    const collapsed = ref(previous ?? (props.name === 'journal' && localStorage.getItem('mt_journal_list_collapsed') === '1'));
    const label = computed(() => collapsed.value ? props.expandLabel : props.collapseLabel);
    function toggle() {
      collapsed.value = !collapsed.value;
      save(props.name, collapsed.value);
    }
    return { collapsed, label, toggle };
  },
  template: `
    <aside class="list-pane" :class="{'list-collapsed':collapsed}" :aria-label="heading">
      <div class="list-heading">
        <strong>{{ heading }}</strong>
        <button type="button" class="list-toggle" :aria-expanded="!collapsed" :aria-controls="name + '-list'"
          :aria-label="label" :title="label" @click="toggle">
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
            <path d="M10 3.5 5.5 8l4.5 4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
      </div>
      <slot v-if="collapsed" name="collapsed"></slot>
      <div v-show="!collapsed" :id="name + '-list'" class="list-body"><slot></slot></div>
    </aside>`,
};
