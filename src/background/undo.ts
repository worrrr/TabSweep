import { STORAGE_KEYS } from '../shared/constants'
import type { ChromeTabGroupColor, ClosedTabSnapshot, LastClosedBatch } from '../shared/types'

/**
 * Snapshot tabs right before closing them so the user can restore them later
 * even after closing the popup or restarting the browser.
 */
export async function saveClosedTabsSnapshot(tabs: chrome.tabs.Tab[]): Promise<void> {
  const groupCache = new Map<number, { title?: string; color?: ChromeTabGroupColor }>()
  const snapshots: ClosedTabSnapshot[] = []

  for (const tab of tabs) {
    const url = tab.url || tab.pendingUrl || ''
    if (!url) continue

    let groupName: string | undefined
    let groupColor: ChromeTabGroupColor | undefined

    if (tab.groupId !== undefined && tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) {
      let cached = groupCache.get(tab.groupId)
      if (!cached) {
        try {
          const g = await chrome.tabGroups.get(tab.groupId)
          cached = { title: g.title || undefined, color: g.color as ChromeTabGroupColor }
        } catch {
          cached = {}
        }
        groupCache.set(tab.groupId, cached)
      }
      groupName = cached.title
      groupColor = cached.color
    }

    snapshots.push({
      url,
      title: tab.title || url,
      pinned: !!tab.pinned,
      windowId: tab.windowId,
      ...(groupName ? { groupName } : {}),
      ...(groupColor ? { groupColor } : {}),
    })
  }

  if (snapshots.length === 0) return

  const batch: LastClosedBatch = {
    timestamp: Date.now(),
    tabs: snapshots,
  }
  await chrome.storage.local.set({ [STORAGE_KEYS.LAST_CLOSED_BATCH]: batch })
}

export async function getLastClosedBatch(): Promise<LastClosedBatch | null> {
  const data = await chrome.storage.local.get(STORAGE_KEYS.LAST_CLOSED_BATCH)
  const batch = data[STORAGE_KEYS.LAST_CLOSED_BATCH] as LastClosedBatch | undefined
  if (!batch || !Array.isArray(batch.tabs) || batch.tabs.length === 0) {
    return null
  }
  return batch
}

export async function clearLastClosedBatch(): Promise<void> {
  await chrome.storage.local.remove(STORAGE_KEYS.LAST_CLOSED_BATCH)
}

/**
 * Restore all tabs from the last closed batch, recreating or rejoining their
 * original tab groups whenever possible.
 */
export async function undoLastClose(): Promise<{ restored: number }> {
  const batch = await getLastClosedBatch()
  if (!batch || batch.tabs.length === 0) {
    return { restored: 0 }
  }

  const fallbackWin = await chrome.windows
    .getLastFocused({ windowTypes: ['normal'] })
    .catch(() => null)
  const fallbackWinId = fallbackWin?.id

  const validWinCache = new Map<number, number | undefined>()
  async function resolveTargetWindow(originalWinId: number): Promise<number | undefined> {
    if (validWinCache.has(originalWinId)) return validWinCache.get(originalWinId)
    try {
      const win = await chrome.windows.get(originalWinId)
      if (win?.id !== undefined) {
        validWinCache.set(originalWinId, win.id)
        return win.id
      }
    } catch {
      // Original window was closed; fall back to current normal window
    }
    validWinCache.set(originalWinId, fallbackWinId)
    return fallbackWinId
  }

  // Track restored tabs that belonged to a named group, keyed by `${windowId}::${groupName}`
  const groupedToRestore = new Map<
    string,
    { windowId: number; name: string; color: ChromeTabGroupColor; tabIds: number[] }
  >()

  let restored = 0
  for (const item of batch.tabs) {
    try {
      const targetWinId = await resolveTargetWindow(item.windowId)
      const created = await chrome.tabs.create({
        ...(targetWinId !== undefined ? { windowId: targetWinId } : {}),
        url: item.url,
        pinned: item.pinned,
        active: false,
      })
      if (created.id !== undefined) {
        restored += 1
        if (item.groupName && !item.pinned && created.windowId !== undefined) {
          const key = `${created.windowId}::${item.groupName.trim().toLowerCase()}`
          const bucket = groupedToRestore.get(key)
          if (bucket) {
            bucket.tabIds.push(created.id)
          } else {
            groupedToRestore.set(key, {
              windowId: created.windowId,
              name: item.groupName.trim(),
              color: item.groupColor || 'grey',
              tabIds: [created.id],
            })
          }
        }
      }
    } catch (err) {
      console.warn('[TabSweep] Failed to restore tab:', item.url, err)
    }
  }

  // Re-attach restored tabs to their original groups (reuse existing same-name group if present)
  for (const bucket of groupedToRestore.values()) {
    if (bucket.tabIds.length === 0) continue
    try {
      const existingGroups = await chrome.tabGroups.query({ windowId: bucket.windowId })
      const existing = existingGroups.find(
        (eg) => (eg.title || '').trim().toLowerCase() === bucket.name.toLowerCase(),
      )
      if (existing) {
        await chrome.tabs.group({
          tabIds: bucket.tabIds as [number, ...number[]],
          groupId: existing.id,
        })
      } else {
        const groupId = await chrome.tabs.group({
          tabIds: bucket.tabIds as [number, ...number[]],
          createProperties: { windowId: bucket.windowId },
        })
        await chrome.tabGroups.update(groupId, { title: bucket.name, color: bucket.color })
      }
    } catch (err) {
      console.warn('[TabSweep] Failed to restore tab group:', bucket.name, err)
    }
  }

  await clearLastClosedBatch()
  return { restored }
}
