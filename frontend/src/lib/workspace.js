export const WORKSPACE_KEY = 'atoms-demo-workspace-v1'
export const VERSION_LIMIT = 10

export function createWorkspaceStore(storage = localStorage) {
  return {
    load() {
      try {
        const value = JSON.parse(storage.getItem(WORKSPACE_KEY) || 'null')
        if (!Array.isArray(value?.versions)) return { versions: [], activeId: null, criteria: [] }
        const versions = value.versions.filter(v => v && typeof v.id === 'string' && typeof v.html === 'string').slice(0, VERSION_LIMIT)
        return { versions, activeId: versions.some(v => v.id === value.activeId) ? value.activeId : versions[0]?.id || null, criteria: Array.isArray(value.criteria) ? value.criteria : [] }
      } catch { return { versions: [], activeId: null, criteria: [] } }
    },
    save(workspace) {
      storage.setItem(WORKSPACE_KEY, JSON.stringify({ ...workspace, versions: workspace.versions.slice(0, VERSION_LIMIT) }))
    },
    appendVersion(workspace, version) {
      const versions = [version, ...workspace.versions.filter(item => item.id !== version.id)].slice(0, VERSION_LIMIT)
      return { ...workspace, versions, activeId: version.id }
    },
    restoreVersion(workspace, versionId, newId) {
      const source = workspace.versions.find(item => item.id === versionId)
      if (!source) return workspace
      const restored = { ...source, id: newId, title: `${source.title} · 恢复`, createdAt: new Date().toISOString() }
      return this.appendVersion(workspace, restored)
    },
  }
}
