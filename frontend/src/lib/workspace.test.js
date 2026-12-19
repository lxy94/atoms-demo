import { describe, expect, it } from 'vitest'
import { conversationEntries, createWorkspaceStore, WORKSPACE_KEY } from './workspace.js'

function memoryStorage(seed = null) {
  const map = new Map(seed ? [[WORKSPACE_KEY, JSON.stringify(seed)]] : [])
  return { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value) }
}

describe('browser workspace store', () => {
  it('starts empty and persists versions across reloads', () => {
    const storage = memoryStorage(), store = createWorkspaceStore(storage)
    expect(store.load()).toEqual({ versions: [], activeId: null, criteria: [] })
    store.save({ versions: [{ id: 'v1', html: '<h1>hi</h1>' }], activeId: 'v1', criteria: ['works'] })
    expect(createWorkspaceStore(storage).load().activeId).toBe('v1')
  })
  it('keeps at most 10 versions and restores old versions as a new entry', () => {
    const store = createWorkspaceStore(memoryStorage())
    let workspace = { versions: Array.from({ length: 10 }, (_, i) => ({ id: `v${i}`, title: `v${i}`, html: '<p>x</p>' })), activeId: 'v0' }
    workspace = store.appendVersion(workspace, { id: 'new', title: 'new', html: '<p>new</p>' })
    expect(workspace.versions).toHaveLength(10)
    expect(workspace.versions.some(v => v.id === 'v9')).toBe(false)
    const restored = store.restoreVersion(workspace, 'v4', 'restored')
    expect(restored.activeId).toBe('restored')
    expect(restored.versions[0].id).toBe('restored')
    expect(restored.versions[0].html).toBe('<p>x</p>')
  })
  it('recovers cleanly from corrupt saved JSON', () => {
    const storage = { getItem: () => '{broken' }
    expect(createWorkspaceStore(storage).load().versions).toEqual([])
  })
  it('restores submitted prompts alongside historical versions and hides their duplicate after save', () => {
    const storage = memoryStorage()
    const request = { id: 'request', conversation: 'session', prompt: '增加统计', submission: true, createdAt: '2026-12-19T09:00:00Z' }
    const other = { ...request, id: 'other', conversation: 'other-session' }
    const older = { id: 'old', prompt: '建立任务板', createdAt: '2026-12-19T08:00:00Z' }
    createWorkspaceStore(storage).saveSubmissions([request, other])
    const submissions = createWorkspaceStore(storage).loadSubmissions()
    expect(conversationEntries([older], submissions, 'session')).toEqual([older, request])
    const saved = { id: 'new', requestKey: 'request', prompt: request.prompt, reply: '已加入统计', createdAt: '2026-12-19T09:01:00Z' }
    expect(conversationEntries([saved, older], submissions, 'session')).toEqual([older, saved])
  })
})
