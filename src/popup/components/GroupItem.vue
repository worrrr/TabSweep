<script setup lang="ts">
import { ref, computed, watch, onUnmounted } from 'vue'
import { GROUP_DEFINITIONS } from '../../shared/constants'
import { getMessage } from '../../shared/i18n'
import type { GroupedTabs, GroupIndicatorStyle } from '../../shared/types'
import TabItem from './TabItem.vue'

const props = withDefaults(defineProps<{
  group: GroupedTabs
  mode: GroupIndicatorStyle
  expandTrigger: number
  collapseTrigger: number
  isFocused?: boolean
}>(), {
  mode: 'header',
  expandTrigger: 0,
  collapseTrigger: 0,
  isFocused: false,
})

const emit = defineEmits<{
  'close-group': []
  'focus-toggled': []
}>()

const collapsed = ref(true)
const confirmingClose = ref(false)
let confirmTimer: ReturnType<typeof setTimeout> | null = null

function clearConfirmTimer() {
  if (confirmTimer !== null) {
    clearTimeout(confirmTimer)
    confirmTimer = null
  }
}

onUnmounted(clearConfirmTimer)

watch(() => props.expandTrigger, () => { collapsed.value = false })
watch(() => props.collapseTrigger, () => { collapsed.value = true })

const def = computed(() => GROUP_DEFINITIONS[props.group.category])

const displayColor = computed(() => props.group.groupColor || def.value?.color || 'grey')
const displayLabel = computed(() => props.group.groupName || (def.value ? getMessage(def.value.labelKey) : getMessage('groupOther')))

const groupColorVar = computed(() => `var(--group-${displayColor.value})`)
const canFocusGroup = computed(() => props.group.groupId !== undefined || !!props.group.groupName)

const tabPreviewText = computed(() => {
  if (!props.group.tabs || props.group.tabs.length === 0) return ''
  return props.group.tabs
    .slice(0, 2)
    .map((t) => t.title || t.url || getMessage('untitledTab'))
    .join(' · ')
})

async function handleFocusGroup() {
  if (props.isFocused) {
    const windowId = props.group.tabs[0]?.windowId
    await chrome.runtime.sendMessage({
      action: 'EXPAND_ALL_GROUPS',
      payload: { windowId },
    })
  } else {
    const tabIds = props.group.tabs.map((t) => t.id)
    await chrome.runtime.sendMessage({
      action: 'FOCUS_GROUP',
      payload: { tabIds, groupId: props.group.groupId },
    })
  }
  emit('focus-toggled')
}

async function handleCloseGroupClick() {
  if (!confirmingClose.value) {
    confirmingClose.value = true
    clearConfirmTimer()
    confirmTimer = setTimeout(() => {
      confirmingClose.value = false
      confirmTimer = null
    }, 3000)
    return
  }
  clearConfirmTimer()
  confirmingClose.value = false
  const tabIds = props.group.tabs.map((t) => t.id)
  await chrome.runtime.sendMessage({ action: 'CLOSE_GROUP', payload: { tabIds } })
  emit('close-group')
}
</script>

<template>
  <div class="group/item border-b last:border-b-0" style="border-color: var(--border);">
    <!-- Collapsed state -->
    <template v-if="collapsed">
      <div
        class="w-full flex flex-col px-3 py-2 cursor-pointer transition-colors group/row hover:bg-[var(--hover)]"
        @click="collapsed = false"
      >
        <div class="flex items-center gap-2">
          <!-- Subtle glowing color dot -->
          <span
            class="w-2 h-2 rounded-full shrink-0 shadow-sm"
            :style="{ background: groupColorVar, boxShadow: `0 0 5px ${groupColorVar}` }"
          />
          <span class="text-[12px] font-medium flex-1 truncate" style="color: var(--text-primary);">
            {{ displayLabel }}
          </span>
          <span
            class="text-[10px] tabular-nums px-1.5 py-0.2 rounded-full"
            style="color: var(--text-tertiary); background: var(--bg-primary);"
          >
            {{ group.tabs.length }}
          </span>
          <button
            v-if="canFocusGroup && !confirmingClose"
            class="focus-group-btn p-1 rounded-md shrink-0"
            :class="{ 'is-focused': isFocused }"
            :title="isFocused ? getMessage('unfocusGroup') : getMessage('focusGroup')"
            @click.stop="handleFocusGroup"
          >
            <svg class="w-3.5 h-3.5" viewBox="0 0 20 20" fill="none">
              <path d="M3.5 7V5a1.5 1.5 0 011.5-1.5h2M13 3.5h2A1.5 1.5 0 0116.5 5v2M16.5 13v2a1.5 1.5 0 01-1.5 1.5h-2M7 16.5H5A1.5 1.5 0 013.5 15v-2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
              <circle cx="10" cy="10" r="2.2" fill="currentColor" />
            </svg>
          </button>
          <button
            v-if="confirmingClose"
            class="close-group-confirm px-1.5 py-0.5 rounded-md text-[10px] font-medium whitespace-nowrap shrink-0"
            :title="getMessage('closeGroup')"
            @click.stop="handleCloseGroupClick"
          >
            {{ getMessage('confirmCloseGroup') }}
          </button>
          <button
            v-else
            class="close-group-btn p-1 rounded-md shrink-0"
            :title="getMessage('closeGroup')"
            @click.stop="handleCloseGroupClick"
          >
            <svg class="w-3.5 h-3.5" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
              <path d="M3.5 5.5h13M8 5.5V4a1 1 0 011-1h2a1 1 0 011 1v1.5m2.5 0l-.65 9.6a1.5 1.5 0 01-1.5 1.4H7.65a1.5 1.5 0 01-1.5-1.4L5.5 5.5" />
            </svg>
          </button>
          <svg class="w-3 h-3 transition-transform" style="color: var(--text-tertiary);" viewBox="0 0 20 20" fill="currentColor">
            <path fill-rule="evenodd" d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z" clip-rule="evenodd" />
          </svg>
        </div>
        <!-- Group contents preview row -->
        <div v-if="tabPreviewText" class="text-[11px] truncate mt-0.5 pl-4 opacity-75" style="color: var(--text-secondary);">
          {{ tabPreviewText }}
        </div>
      </div>
    </template>

    <!-- Header mode: expanded -->
    <template v-else>
      <div
        class="w-full flex items-center gap-2 px-3 py-2 cursor-pointer group/row hover:bg-[var(--hover)]"
        @click="collapsed = true"
      >
        <span
          class="w-2 h-2 rounded-full shrink-0 shadow-sm"
          :style="{ background: groupColorVar, boxShadow: `0 0 5px ${groupColorVar}` }"
        />
        <span class="text-[12px] font-medium flex-1 truncate" style="color: var(--text-primary);">
          {{ displayLabel }}
        </span>
        <span
          class="text-[10px] tabular-nums px-1.5 py-0.2 rounded-full"
          style="color: var(--text-tertiary); background: var(--bg-primary);"
        >
          {{ group.tabs.length }}
        </span>
        <button
          v-if="canFocusGroup && !confirmingClose"
          class="focus-group-btn p-1 rounded-md shrink-0"
          :class="{ 'is-focused': isFocused }"
          :title="isFocused ? getMessage('unfocusGroup') : getMessage('focusGroup')"
          @click.stop="handleFocusGroup"
        >
          <svg class="w-3.5 h-3.5" viewBox="0 0 20 20" fill="none">
            <path d="M3.5 7V5a1.5 1.5 0 011.5-1.5h2M13 3.5h2A1.5 1.5 0 0116.5 5v2M16.5 13v2a1.5 1.5 0 01-1.5 1.5h-2M7 16.5H5A1.5 1.5 0 013.5 15v-2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
            <circle cx="10" cy="10" r="2.2" fill="currentColor" />
          </svg>
        </button>
        <button
          v-if="confirmingClose"
          class="close-group-confirm px-1.5 py-0.5 rounded-md text-[10px] font-medium whitespace-nowrap shrink-0"
          :title="getMessage('closeGroup')"
          @click.stop="handleCloseGroupClick"
        >
          {{ getMessage('confirmCloseGroup') }}
        </button>
        <button
          v-else
          class="close-group-btn p-1 rounded-md shrink-0"
          :title="getMessage('closeGroup')"
          @click.stop="handleCloseGroupClick"
        >
          <svg class="w-3.5 h-3.5" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <path d="M3.5 5.5h13M8 5.5V4a1 1 0 011-1h2a1 1 0 011 1v1.5m2.5 0l-.65 9.6a1.5 1.5 0 01-1.5 1.4H7.65a1.5 1.5 0 01-1.5-1.4L5.5 5.5" />
          </svg>
        </button>
        <svg class="w-3 h-3 rotate-90" style="color: var(--text-tertiary);" viewBox="0 0 20 20" fill="currentColor">
          <path fill-rule="evenodd" d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z" clip-rule="evenodd" />
        </svg>
      </div>
      <div class="pl-4 pr-1 pb-1.5 space-y-0.5">
        <TabItem v-for="tab in group.tabs" :key="tab.id" :tab="tab" @tab-closed="emit('close-group')" />
      </div>
    </template>
  </div>
</template>

<style scoped>
.focus-group-btn {
  color: var(--text-secondary);
  background: var(--bg-secondary);
  border: 1px solid var(--border);
  transition: color 150ms ease, background-color 150ms ease, border-color 150ms ease;
}

.focus-group-btn:hover,
.focus-group-btn.is-focused {
  color: var(--accent);
  background: var(--accent-soft);
  border-color: color-mix(in srgb, var(--accent) 30%, transparent);
}

.focus-group-btn.is-focused:hover {
  background: color-mix(in srgb, var(--accent) 20%, transparent);
  border-color: color-mix(in srgb, var(--accent) 45%, transparent);
}

.close-group-btn {
  color: var(--text-secondary);
  background: var(--bg-secondary);
  border: 1px solid var(--border);
  transition: color 150ms ease, background-color 150ms ease, border-color 150ms ease;
}

.close-group-btn:hover {
  color: var(--group-red);
  background: var(--danger-soft);
  border-color: color-mix(in srgb, var(--group-red) 30%, transparent);
}

.close-group-confirm {
  color: var(--group-red);
  background: var(--danger-soft);
  border: 1px solid color-mix(in srgb, var(--group-red) 30%, transparent);
}

.close-group-confirm:hover {
  background: color-mix(in srgb, var(--group-red) 20%, transparent);
}
</style>
