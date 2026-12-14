import { classify, classifyTabs, groupTabsFreelyWithAI } from './classifier'
import type { FreeGroupResult } from './classifier'
import { GROUP_DEFINITIONS, STORAGE_KEYS, DEFAULT_SETTINGS } from '../shared/constants'
import { getMessage } from '../shared/i18n'
import { AIClient } from '../shared/ai-client'
import { saveClosedTabsSnapshot } from './undo'
import type { GroupCategory, GroupedTabs, TabInfo, ExtensionSettings, ChromeTabGroupColor } from '../shared/types'

// --- Cache state ---
const CACHE_DEBOUNCE_MS = 300
const TAB_RETRY_ATTEMPTS = 3
const TAB_RETRY_DELAY_MS = 200
const UNGROUPED_AI_GROUP_NAME = 'New Tabs'
/** Per-window preview cache. Key: windowId */
const previewCacheMap = new Map<number, GroupedTabs[]>()
/** Which windows have AI-generated groups (for cache restore behavior). */
const cacheIsAIGroupedMap = new Map<number, boolean>()

// --- Smart group title state ---
// Maps Chrome groupId → stored display title (used to enforce persistent titles)
const groupTitleMap = new Map<number, string>()
// Tracks groups currently being updated by us to prevent infinite loops
const updatingGroups = new Set<number>()
// Per-window: whether group titles are hidden in Chrome tab bar
const titlesHiddenMap = new Map<number, boolean>()

const SESSION_TITLE_STATE_KEY = 'tabsweep_group_title_state'
let titleStateLoaded = false

/**
 * Hydrate groupTitleMap and titlesHiddenMap from chrome.storage.session
 * so hidden group titles can still be restored after MV3 Service Worker sleep/restart.
 */
async function ensureTitleStateLoaded(): Promise<void> {
  if (titleStateLoaded) return
  titleStateLoaded = true
  try {
    const session = chrome?.storage?.session
    if (!session) return
    const data = await session.get(SESSION_TITLE_STATE_KEY)
    const saved = data[SESSION_TITLE_STATE_KEY] as
      | { titles?: Record<string, string>; hidden?: Record<string, boolean> }
      | undefined
    if (saved?.titles) {
      for (const [k, v] of Object.entries(saved.titles)) {
        const id = Number(k)
        if (Number.isInteger(id) && typeof v === 'string' && !groupTitleMap.has(id)) {
          groupTitleMap.set(id, v)
        }
      }
    }
    if (saved?.hidden) {
      for (const [k, v] of Object.entries(saved.hidden)) {
        const id = Number(k)
        if (Number.isInteger(id) && typeof v === 'boolean' && !titlesHiddenMap.has(id)) {
          titlesHiddenMap.set(id, v)
        }
      }
    }
  } catch {
    // storage.session unavailable
  }
}

async function persistTitleState(): Promise<void> {
  try {
    const session = chrome?.storage?.session
    if (!session) return
    const titles: Record<string, string> = {}
    for (const [k, v] of groupTitleMap) titles[String(k)] = v
    const hidden: Record<string, boolean> = {}
    for (const [k, v] of titlesHiddenMap) hidden[String(k)] = v
    await session.set({ [SESSION_TITLE_STATE_KEY]: { titles, hidden } })
  } catch {
    // ignore
  }
}

async function retryTabOperation<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < TAB_RETRY_ATTEMPTS; attempt++) {
    try {
      return await fn()
    } catch (err) {
      const isRetryable =
        err instanceof Error && err.message.includes('Tabs cannot be edited right now')
      if (!isRetryable || attempt === TAB_RETRY_ATTEMPTS - 1) throw err
      await new Promise((r) => setTimeout(r, TAB_RETRY_DELAY_MS * (attempt + 1)))
    }
  }
  throw new Error('retryTabOperation: unreachable')
}

async function getSettings(): Promise<ExtensionSettings> {
  const data = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS)
  const saved = (data[STORAGE_KEYS.SETTINGS] ?? {}) as Partial<ExtensionSettings>
  return { ...DEFAULT_SETTINGS, ...saved }
}

function isAIEnabled(ai: ExtensionSettings['ai']): boolean {
  if (!ai?.enabled) return false
  if (ai.provider === 'custom') {
    return !!ai.endpoint
  }
  return !!ai.apiKey
}

function tabsFromChrome(
  chromeTabs: chrome.tabs.Tab[],
  tabIds: number[],
): TabInfo[] {
  return chromeTabs
    .filter((t) => t.id !== undefined && tabIds.includes(t.id))
    .map((t) => ({
      id: t.id!,
      url: t.url || '',
      title: t.title || '',
      favIconUrl: t.favIconUrl,
      windowId: t.windowId,
      index: t.index,
      active: t.active,
      pinned: t.pinned,
    }))
}

function chromeTabToTabInfo(tab: chrome.tabs.Tab): TabInfo | null {
  if (tab.id === undefined) return null
  return {
    id: tab.id,
    url: tab.url || '',
    title: tab.title || '',
    favIconUrl: tab.favIconUrl,
    windowId: tab.windowId,
    index: tab.index,
    active: tab.active,
    pinned: tab.pinned,
  }
}

function isUngroupedBucket(g: GroupedTabs): boolean {
  return g.groupId === undefined && !g.groupName && g.category === 'other'
}

function firstTabIndex(g: GroupedTabs): number {
  if (g.tabs.length === 0) return Number.MAX_SAFE_INTEGER
  return Math.min(...g.tabs.map((t) => t.index))
}

function sortGroups(groups: GroupedTabs[]): GroupedTabs[] {
  const hasRealChromeGroups = groups.some((g) => g.groupId !== undefined)
  return groups.sort((a, b) => {
    const aUngrouped = isUngroupedBucket(a)
    const bUngrouped = isUngroupedBucket(b)
    if (aUngrouped !== bUngrouped) return aUngrouped ? 1 : -1

    if (hasRealChromeGroups) {
      // Match the exact left-to-right order of the browser tab bar
      return firstTabIndex(a) - firstTabIndex(b)
    }

    const aOther = a.category === 'other'
    const bOther = b.category === 'other'
    if (aOther !== bOther) return aOther ? 1 : -1
    return b.tabs.length - a.tabs.length
  })
}

function freeGroupsToGroupedTabs(
  freeGroups: FreeGroupResult[],
  chromeTabs: chrome.tabs.Tab[],
): GroupedTabs[] {
  return freeGroups
    .map((g) => ({
      category: 'other' as GroupCategory,
      tabs: tabsFromChrome(chromeTabs, g.tabIds),
      groupName: g.name,
      groupColor: g.color,
    }))
    .filter((g) => g.tabs.length > 0)
}

function ruleGroupsToGroupedTabs(
  groups: Map<GroupCategory, number[]>,
  chromeTabs: chrome.tabs.Tab[],
): GroupedTabs[] {
  const result: GroupedTabs[] = []
  for (const [category, tabIds] of groups) {
    const categoryTabs = tabsFromChrome(chromeTabs, tabIds)
    if (categoryTabs.length > 0) {
      result.push({ category, tabs: categoryTabs })
    }
  }
  return result
}

// --- Cache management ---

export function invalidatePreviewCache(windowId?: number): void {
  if (windowId !== undefined) {
    previewCacheMap.delete(windowId)
    cacheIsAIGroupedMap.delete(windowId)
  } else {
    previewCacheMap.clear()
    cacheIsAIGroupedMap.clear()
  }
}

export function cacheAddTab(tab: chrome.tabs.Tab): void {
  const windowId = tab.windowId
  let previewCache = previewCacheMap.get(windowId)
  if (!previewCache) return

  const tabInfo = chromeTabToTabInfo(tab)
  if (!tabInfo) return

  const cacheIsAIGrouped = cacheIsAIGroupedMap.get(windowId) ?? false
  if (cacheIsAIGrouped) {
    // When AI-grouped, keep new tabs in the plain ungrouped bucket (no forced Chrome group)
    const ungrouped = previewCache.find((g) => g.groupId === undefined && !g.groupName)
    if (ungrouped) {
      ungrouped.tabs.push(tabInfo)
    } else {
      previewCache.push({
        category: 'other' as GroupCategory,
        tabs: [tabInfo],
      })
    }
    return
  }

  const result = classify(tab.url, tab.title)
  const category = result.category

  const group = previewCache.find((g) => g.category === category && !g.groupName)
  if (group) {
    group.tabs.push(tabInfo)
  } else {
    previewCache.push({ category, tabs: [tabInfo] })
  }
  sortGroups(previewCache)
}

export function cacheRemoveTab(tabId: number): void {
  for (const [windowId, previewCache] of previewCacheMap) {
    let found = false
    for (let i = previewCache.length - 1; i >= 0; i--) {
      const group = previewCache[i]
      const before = group.tabs.length
      group.tabs = group.tabs.filter((t) => t.id !== tabId)
      if (group.tabs.length !== before) found = true
      if (group.tabs.length === 0) {
        previewCache.splice(i, 1)
      }
    }
    if (previewCache.length === 0) {
      previewCacheMap.delete(windowId)
    }
    if (found) break
  }
}

export function cacheUpdateTab(tab: chrome.tabs.Tab): void {
  const windowId = tab.windowId
  const previewCache = previewCacheMap.get(windowId)
  if (!previewCache || tab.id === undefined) return

  const cacheIsAIGrouped = cacheIsAIGroupedMap.get(windowId) ?? false
  if (cacheIsAIGrouped) {
    // When AI-grouped, update tab metadata in-place without re-classifying.
    // This preserves the AI group assignment.
    const tabInfo = chromeTabToTabInfo(tab)
    if (!tabInfo) return

    for (const group of previewCache) {
      const idx = group.tabs.findIndex((t) => t.id === tab.id)
      if (idx !== -1) {
        group.tabs[idx] = tabInfo
        return
      }
    }
    // Tab not found in any group — treat as new tab
    cacheAddTab(tab)
    return
  }

  cacheRemoveTab(tab.id)

  const tabInfo = chromeTabToTabInfo(tab)
  if (!tabInfo) return

  const result = classify(tab.url, tab.title)
  const category = result.category

  const group = previewCache.find((g) => g.category === category && !g.groupName)
  if (group) {
    group.tabs.push(tabInfo)
  } else {
    previewCache.push({ category, tabs: [tabInfo] })
  }
  sortGroups(previewCache)
}

const RESTRICTED_URL_PREFIXES = ['chrome://', 'chrome-extension://', 'about:', 'edge://']

function isRestrictedUrl(url: string | undefined): boolean {
  if (!url) return true
  return RESTRICTED_URL_PREFIXES.some((p) => url.startsWith(p))
}

  // Rebuild preview cache cleanly from Chrome tab groups

async function rebuildCache(windowId: number): Promise<void> {
  const tabs = await chrome.tabs.query({ windowId })

  // Always prefer live Chrome tab groups as the single source of truth
  const fromChrome = await buildGroupsFromChrome(tabs)
  if (fromChrome) {
    previewCacheMap.set(windowId, sortGroups(fromChrome))
    cacheIsAIGroupedMap.set(windowId, fromChrome.some((g) => !!g.groupName))
  } else {
    previewCacheMap.set(windowId, sortGroups(ruleGroupsToGroupedTabs(classifyTabs(tabs), tabs)))
    cacheIsAIGroupedMap.set(windowId, false)
  }
}

const rebuildTimeoutsByWindow = new Map<number, ReturnType<typeof setTimeout>>()
export function debouncedCacheRebuild(windowId: number): void {
  const existing = rebuildTimeoutsByWindow.get(windowId)
  if (existing) clearTimeout(existing)
  rebuildTimeoutsByWindow.set(
    windowId,
    setTimeout(() => {
      rebuildTimeoutsByWindow.delete(windowId)
      rebuildCache(windowId)
    }, CACHE_DEBOUNCE_MS),
  )
}

// --- Restore groups from Chrome tab groups ---

/**
 * Read the actual Chrome tab group state and build GroupedTabs[] from it.
 * Returns null if no tabs are currently grouped in Chrome.
 */
async function buildGroupsFromChrome(tabs: chrome.tabs.Tab[]): Promise<GroupedTabs[] | null> {
  await ensureTitleStateLoaded()
  const groupedTabs = tabs.filter((t) => t.groupId !== undefined && t.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE)
  if (groupedTabs.length === 0) return null

  // Collect unique group IDs
  const groupIds = [...new Set(groupedTabs.map((t) => t.groupId))]

  // Query Chrome for group metadata (title, color)
  const chromeGroups = new Map<number, chrome.tabGroups.TabGroup>()
  for (const gid of groupIds) {
    try {
      const group = await chrome.tabGroups.get(gid)
      chromeGroups.set(gid, group)
    } catch {
      // Group may have been removed
    }
  }

  if (chromeGroups.size === 0) return null

  // Build GroupedTabs from Chrome state
  const result: GroupedTabs[] = []
  for (const [gid, chromeGroup] of chromeGroups) {
    const memberTabs = tabs.filter((t) => t.groupId === gid)
    const tabInfos = memberTabs
      .map((t) => chromeTabToTabInfo(t))
      .filter((t): t is TabInfo => t !== null)

    if (tabInfos.length === 0) continue

    result.push({
      category: 'other' as GroupCategory,
      tabs: tabInfos,
      groupId: gid,
      groupName: chromeGroup.title || groupTitleMap.get(gid) || undefined,
      groupColor: (chromeGroup.color as ChromeTabGroupColor) || 'grey',
      collapsed: chromeGroup.collapsed,
    })
  }

  // Add ungrouped tabs as a separate group
  const ungroupedTabs = tabs.filter(
    (t) => t.groupId === undefined || t.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE,
  )
  const ungroupedInfos = ungroupedTabs
    .map((t) => chromeTabToTabInfo(t))
    .filter((t): t is TabInfo => t !== null)
  if (ungroupedInfos.length > 0) {
    result.push({
      category: 'other' as GroupCategory,
      tabs: ungroupedInfos,
    })
  }

  return result
}

// --- Public API ---

/**
 * Get all tabs in the given window, classify them, and return a preview.
 * Returns cached result when available. Pass forceRefresh=true to rebuild
 * (uses AI if enabled, otherwise rule engine).
 *
 * When cache is empty (e.g. service worker restarted), first checks if Chrome
 * already has tab groups and restores from those — this preserves AI grouping
 * results across service worker restarts.
 */
export async function getGroupsPreview(windowId: number, forceRefresh = false): Promise<GroupedTabs[]> {
  const tabs = await chrome.tabs.query({ windowId })

  if (!forceRefresh) {
    // Always sync live Chrome tab groups so names, counts, and memberships never go stale
    const fromChrome = await buildGroupsFromChrome(tabs)
    if (fromChrome) {
      const sorted = sortGroups(fromChrome)
      previewCacheMap.set(windowId, sorted)
      cacheIsAIGroupedMap.set(windowId, fromChrome.some((g) => !!g.groupName))
      return sorted
    }
    const cached = previewCacheMap.get(windowId)
    if (cached && !(cacheIsAIGroupedMap.get(windowId) ?? false)) return cached
  }

  const settings = await getSettings()

  let result: GroupedTabs[]

  if (forceRefresh && isAIEnabled(settings.ai)) {
    try {
      const client = new AIClient(settings.ai)
      const usable = tabs.filter((t) => !t.pinned && t.id !== undefined)
      const groups = await client.fastGroupTabs(
        usable.map((t) => ({ id: t.id!, title: t.title || '', url: t.url || '' })),
        settings.policies,
      )
      result = freeGroupsToGroupedTabs(groups, tabs)
      cacheIsAIGroupedMap.set(windowId, true)
    } catch (err) {
      console.warn('[TabSweep] AI fast grouping failed, falling back to rules:', err)
      result = ruleGroupsToGroupedTabs(classifyTabs(tabs), tabs)
      cacheIsAIGroupedMap.set(windowId, false)
    }
  } else {
    const fromChrome = await buildGroupsFromChrome(tabs)
    if (fromChrome) {
      result = fromChrome
      cacheIsAIGroupedMap.set(windowId, fromChrome.some((g) => !!g.groupName))
    } else {
      result = ruleGroupsToGroupedTabs(classifyTabs(tabs), tabs)
      cacheIsAIGroupedMap.set(windowId, false)
    }
  }

  const sorted = sortGroups(result)
  previewCacheMap.set(windowId, sorted)
  return sorted
}

/**
 * Group all tabs in the given window using Chrome Tab Groups API.
 */
export async function groupAllTabs(windowId: number): Promise<void> {
  const tabs = await chrome.tabs.query({ windowId, windowType: 'normal' })
  const unpinnedTabs = tabs.filter((t) => !t.pinned && t.id !== undefined)

  const settings = await getSettings()

  await ungroupAllTabs(windowId)

  const hideTitles = titlesHiddenMap.get(windowId) ?? false

  if (isAIEnabled(settings.ai)) {
    try {
      const client = new AIClient(settings.ai)
      const groups = await client.fastGroupTabs(
        unpinnedTabs.map((t) => ({ id: t.id!, title: t.title || '', url: t.url || '' })),
        settings.policies,
      )
      for (const group of groups) {
        if (group.tabIds.length === 0) continue
        const groupId = await retryTabOperation(() =>
          chrome.tabs.group({
            tabIds: group.tabIds as [number, ...number[]],
            createProperties: { windowId },
          }),
        )
        groupTitleMap.set(groupId, group.name)
        await retryTabOperation(() =>
          chrome.tabGroups.update(groupId, {
            title: hideTitles ? '' : group.name,
            color: group.color,
          }),
        )
      }
      previewCacheMap.set(windowId, sortGroups(freeGroupsToGroupedTabs(groups, tabs)))
      cacheIsAIGroupedMap.set(windowId, true)
      return
    } catch (err) {
      console.warn('[TabSweep] AI fast grouping failed, falling back to rules:', err)
      // Fall through to rule engine
    }
  }

  const groups = classifyTabs(unpinnedTabs)
  for (const [category, tabIds] of groups) {
    if (tabIds.length === 0) continue

    const def = GROUP_DEFINITIONS[category]
    const title = getMessage(def.labelKey)
    const shouldCollapse = category === 'other'
    const groupId = await retryTabOperation(() =>
      chrome.tabs.group({
        tabIds: tabIds as [number, ...number[]],
        createProperties: { windowId },
      }),
    )
    groupTitleMap.set(groupId, title)

    updatingGroups.add(groupId)
    await retryTabOperation(() =>
      chrome.tabGroups.update(groupId, {
        title: hideTitles ? '' : title,
        color: def.color,
        collapsed: shouldCollapse,
      }),
    )
    updatingGroups.delete(groupId)
  }
  previewCacheMap.set(windowId, sortGroups(ruleGroupsToGroupedTabs(groups, tabs)))
  cacheIsAIGroupedMap.set(windowId, false)
}

/**
 * Classify ungrouped new tabs (plus any legacy "New Tabs" group tabs) into existing AI groups.
 * Uses AI to decide which group each tab belongs to, then moves them.
 */
export async function classifyNewTabs(windowId: number): Promise<void> {
  const settings = await getSettings()
  if (!isAIEnabled(settings.ai)) {
    throw new Error('AI is not configured')
  }

  const allTabs = await chrome.tabs.query({ windowId })
  const allGroups = await chrome.tabGroups.query({ windowId })

  // Support both native ungrouped tabs and any legacy "New Tabs" Chrome group
  const legacyNewTabsGroup = allGroups.find(
    (g) => g.title === UNGROUPED_AI_GROUP_NAME || groupTitleMap.get(g.id) === UNGROUPED_AI_GROUP_NAME,
  )

  const newTabs = allTabs.filter((t) => {
    if (t.id === undefined || t.pinned || isRestrictedUrl(t.url)) return false
    const isUngrouped = t.groupId === undefined || t.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE
    const isInLegacyGroup = legacyNewTabsGroup !== undefined && t.groupId === legacyNewTabsGroup.id
    return isUngrouped || isInLegacyGroup
  })
  if (newTabs.length === 0) return

  // Build existing group name → groupId mapping (exclude legacy "New Tabs")
  const groupNameToId = new Map<string, number>()
  for (const g of allGroups) {
    if (legacyNewTabsGroup && g.id === legacyNewTabsGroup.id) continue
    const name = groupTitleMap.get(g.id) || g.title
    if (name) groupNameToId.set(name, g.id)
  }

  const existingGroupNames = [...groupNameToId.keys()]
  const client = new AIClient(settings.ai)
  const hideTitles = titlesHiddenMap.get(windowId) ?? false

  // If no other groups exist yet, use fastGroupTabs directly on the new tabs
  if (existingGroupNames.length === 0) {
    const groups = await client.fastGroupTabs(
      newTabs.map((t) => ({ id: t.id!, title: t.title || '', url: t.url || '' })),
      settings.policies,
    )
    for (const group of groups) {
      if (group.tabIds.length === 0) continue
      const groupId = await retryTabOperation(() =>
        chrome.tabs.group({
          tabIds: group.tabIds as [number, ...number[]],
          createProperties: { windowId },
        }),
      )
      groupTitleMap.set(groupId, group.name)
      updatingGroups.add(groupId)
      try {
        await retryTabOperation(() =>
          chrome.tabGroups.update(groupId, {
            title: hideTitles ? '' : group.name,
            color: group.color,
          }),
        )
      } finally {
        updatingGroups.delete(groupId)
      }
    }
    invalidatePreviewCache(windowId)
    await getGroupsPreview(windowId)
    return
  }

  const classifications = await client.classifyNewTabsIntoGroups(
    newTabs.map((t) => ({ url: t.url || '', title: t.title || '' })),
    existingGroupNames,
    settings.policies,
  )

  for (const item of classifications) {
    const tab = newTabs[item.index]
    if (!tab?.id) continue

    if (item.group !== 'NEW' && groupNameToId.has(item.group)) {
      const targetGroupId = groupNameToId.get(item.group)!
      await retryTabOperation(() =>
        chrome.tabs.group({ tabIds: [tab.id!], groupId: targetGroupId }),
      )
    } else {
      const name = item.newGroupName || 'Other'
      const color = (item.newGroupColor as ChromeTabGroupColor) || 'grey'
      // Check if we already created this new group in this batch
      if (groupNameToId.has(name)) {
        const targetGroupId = groupNameToId.get(name)!
        await retryTabOperation(() =>
          chrome.tabs.group({ tabIds: [tab.id!], groupId: targetGroupId }),
        )
      } else {
        const groupId = await retryTabOperation(() =>
          chrome.tabs.group({
            tabIds: [tab.id!],
            createProperties: { windowId },
          }),
        )
        groupTitleMap.set(groupId, name)
        updatingGroups.add(groupId)
        try {
          await retryTabOperation(() =>
            chrome.tabGroups.update(groupId, {
              title: hideTitles ? '' : name,
              color,
            }),
          )
        } finally {
          updatingGroups.delete(groupId)
        }
        groupNameToId.set(name, groupId)
      }
    }
  }

  // Rebuild preview cache
  invalidatePreviewCache(windowId)
  await getGroupsPreview(windowId)
}

/**
 * Close all tabs in a group by their IDs and remove them from cache.
 */
export async function closeGroupTabs(tabIds: number[]): Promise<void> {
  if (tabIds.length === 0) return
  const tabsToClose = (
    await Promise.all(
      tabIds.map(async (id) => {
        try {
          return await chrome.tabs.get(id)
        } catch {
          return null
        }
      }),
    )
  ).filter((t): t is chrome.tabs.Tab => !!t)
  if (tabsToClose.length > 0) {
    await saveClosedTabsSnapshot(tabsToClose)
  }
  await chrome.tabs.remove(tabIds)
  for (const id of tabIds) {
    cacheRemoveTab(id)
  }
}

/**
 * Set collapsed state on all Chrome tab groups in the given window.
 */
async function setAllGroupsCollapsed(windowId: number, collapsed: boolean): Promise<void> {
  const tabs = await chrome.tabs.query({ windowId })
  const groupIds = [
    ...new Set(
      tabs
        .filter((t) => t.groupId !== undefined && t.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE)
        .map((t) => t.groupId),
    ),
  ]
  for (const groupId of groupIds) {
    updatingGroups.add(groupId)
    try {
      await retryTabOperation(() =>
        chrome.tabGroups.update(groupId, { collapsed }),
      )
    } catch (err) {
      console.error(`[TabSweep] Failed to update group ${groupId} collapsed=${collapsed}:`, err)
    } finally {
      updatingGroups.delete(groupId)
    }
  }
}

export async function expandAllGroups(windowId: number): Promise<void> {
  await setAllGroupsCollapsed(windowId, false)
}

export async function collapseAllGroups(windowId: number): Promise<void> {
  await setAllGroupsCollapsed(windowId, true)
}

/**
 * Focus a single tab group in the browser tab bar: expand the target group
 * and collapse all other groups in the same window.
 */
export async function focusTabGroup(tabIds: number[], groupId?: number): Promise<void> {
  let targetGroupId: number | undefined
  let windowId: number | undefined

  // Verify passed groupId is still live in Chrome; otherwise resolve from member tabs
  if (groupId !== undefined && groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) {
    try {
      const g = await chrome.tabGroups.get(groupId)
      targetGroupId = g.id
      windowId = g.windowId
    } catch {
      // Stale groupId; fall back to resolving from tabIds below
    }
  }

  if (targetGroupId === undefined) {
    for (const id of tabIds) {
      try {
        const tab = await chrome.tabs.get(id)
        if (tab.groupId !== undefined && tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) {
          targetGroupId = tab.groupId
          windowId = tab.windowId
          break
        }
      } catch {
        // tab may be closed
      }
    }
  }

  if (targetGroupId === undefined || windowId === undefined) {
    return
  }

  // Ensure an active tab belongs to the focused group so Chromium allows collapsing other groups
  const tabs = await chrome.tabs.query({ windowId })
  const activeTab = tabs.find((t) => t.active)
  if (!activeTab || activeTab.groupId !== targetGroupId) {
    const firstInGroup = tabs.find((t) => t.groupId === targetGroupId && t.id !== undefined)
    if (firstInGroup?.id !== undefined) {
      try {
        await chrome.tabs.update(firstInGroup.id, { active: true })
      } catch {
        // ignore
      }
    }
  }

  const allGroups = await chrome.tabGroups.query({ windowId })
  for (const g of allGroups) {
    const shouldCollapse = g.id !== targetGroupId
    updatingGroups.add(g.id)
    try {
      await retryTabOperation(() =>
        chrome.tabGroups.update(g.id, { collapsed: shouldCollapse }),
      )
    } catch (err) {
      console.error(`[TabSweep] Failed to update collapse state for group ${g.id}:`, err)
    } finally {
      updatingGroups.delete(g.id)
    }
  }

  // Move the focused group to the rightmost end of the tab bar (next to the '+' button)
  try {
    await retryTabOperation(() =>
      chrome.tabGroups.move(targetGroupId!, { index: -1 }),
    )
    await retryTabOperation(() =>
      chrome.tabGroups.update(targetGroupId!, { collapsed: false }),
    )
  } catch (err) {
    console.warn(`[TabSweep] Failed to move focused group ${targetGroupId} to rightmost:`, err)
  }
}

export function areGroupTitlesHidden(windowId: number): boolean {
  return titlesHiddenMap.get(windowId) ?? false
}

/**
 * Toggle group title visibility in the Chrome tab bar.
 * When hidden, group labels shrink to minimal colored dots.
 * Returns the new hidden state.
 */
export async function toggleGroupTitles(windowId: number): Promise<boolean> {
  await ensureTitleStateLoaded()
  const isHidden = titlesHiddenMap.get(windowId) ?? false
  const tabs = await chrome.tabs.query({ windowId })
  const groupIds = [
    ...new Set(
      tabs
        .filter((t) => t.groupId !== undefined && t.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE)
        .map((t) => t.groupId),
    ),
  ]

  for (const groupId of groupIds) {
    if (isHidden) {
      const savedTitle = groupTitleMap.get(groupId)
      if (!savedTitle) continue
      updatingGroups.add(groupId)
      try {
        await retryTabOperation(() =>
          chrome.tabGroups.update(groupId, { title: savedTitle }),
        )
      } catch (err) {
        console.error(`[TabSweep] Failed to restore title for group ${groupId}:`, err)
      } finally {
        updatingGroups.delete(groupId)
      }
    } else {
      if (!groupTitleMap.has(groupId)) {
        try {
          const g = await chrome.tabGroups.get(groupId)
          if (g.title) groupTitleMap.set(groupId, g.title)
        } catch {
          // Group may have been removed
        }
      }
      updatingGroups.add(groupId)
      try {
        await retryTabOperation(() =>
          chrome.tabGroups.update(groupId, { title: '' }),
        )
      } catch (err) {
        console.error(`[TabSweep] Failed to hide title for group ${groupId}:`, err)
      } finally {
        updatingGroups.delete(groupId)
      }
    }
  }

  const newState = !isHidden
  titlesHiddenMap.set(windowId, newState)
  await persistTitleState()
  return newState
}

/**
 * Ungroup all tabs in the given window.
 */
export async function ungroupAllTabs(windowId: number): Promise<void> {
  const tabs = await chrome.tabs.query({ windowId })
  const groupedTabs = tabs.filter((t) => t.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE)

  for (const tab of groupedTabs) {
    if (tab.id) {
      await retryTabOperation(() => chrome.tabs.ungroup(tab.id!))
    }
  }
}

/**
 * Handle Chrome tab group update events for title hiding state.
 */
export async function handleTabGroupUpdated(group: chrome.tabGroups.TabGroup): Promise<void> {
  if (updatingGroups.has(group.id)) return
  await ensureTitleStateLoaded()

  const hidden = titlesHiddenMap.get(group.windowId) ?? false
  if (hidden) {
    if (group.title) {
      groupTitleMap.set(group.id, group.title)
      await persistTitleState()
      updatingGroups.add(group.id)
      try {
        await chrome.tabGroups.update(group.id, { title: '' })
      } catch {
        // Group may have been removed
      } finally {
        updatingGroups.delete(group.id)
      }
    }
    return
  }

  if (group.title) {
    groupTitleMap.set(group.id, group.title)
    await persistTitleState()
  }
}

/**
 * Clean up stored title mapping when a group is removed.
 */
export function handleTabGroupRemoved(groupId: number): void {
  groupTitleMap.delete(groupId)
  updatingGroups.delete(groupId)
  persistTitleState().catch(() => {})
}
