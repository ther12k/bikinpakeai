// Unambiguous per-project storage keys (PR #7, Astra Check A).
//
// Legacy keys were `<base>-<project name>`, which is ambiguous because
// bases overlap: `branch-snapshots` for project "demo" and `branch` for
// project "snapshots-demo" both produced `branch-snapshots-demo`, and
// the global `environment-vars` key equalled `environment` for a project
// named "vars". Two projects could silently share (and overwrite) state.
//
// Canonical keys length-prefix the project segment:
//   p:<project length>:<project>:<base>
// The length makes the split exact for any project name (spaces, dashes,
// colons, unicode), and the `p:` prefix can never collide with a global
// key or a legacy `<base>-<project>` key (no base starts with `p:`).
// Legacy keys are still read as a fallback and migrated on load — see
// migrateStoredProject in project-snapshot.ts and useStored in model.ts.

export const STORAGE_PREFIX = 'studio-v1:'

export const pendingSyncKey = (name: string) =>
  `${STORAGE_PREFIX}store-pending:${name}`

/** Project whose sync journal a stored setter advances. Globals use the active project. */
export function storedWriteProject(key: string, storage: Pick<Storage, 'getItem'>): string | null {
  const parsed = parseProjectKey(key)
  if (parsed) return parsed.project
  try {
    const name: unknown = JSON.parse(storage.getItem(`${STORAGE_PREFIX}active-project`) ?? 'null')
    return typeof name === 'string' && name ? name : null
  } catch {
    return null
  }
}

/** Canonical (unprefixed) storage key for one project's `base` entry. */
export function projectKey(base: string, project: string): string {
  return `p:${project.length}:${project}:${base}`
}

export type ParsedProjectKey = { project: string; base: string }

/** Parse a canonical project key; null for global/legacy/foreign keys. */
export function parseProjectKey(key: string): ParsedProjectKey | null {
  const match = /^p:(\d+):/.exec(key)
  if (!match) return null
  const length = Number(match[1])
  const start = match[0].length
  const project = key.slice(start, start + length)
  if (project.length !== length || length === 0) return null
  if (key[start + length] !== ':') return null
  const base = key.slice(start + length + 1)
  if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(base)) return null
  // Reject non-canonical spellings (e.g. leading zeros in the length) so
  // one (base, project) pair has exactly one key.
  if (projectKey(base, project) !== key) return null
  return { project, base }
}

/** Pre-PR#7 key spelling, kept only for read-compat/migration. */
export function legacyProjectKey(base: string, project: string): string {
  return `${base}-${project}`
}

/**
 * Workspace-global keys. A legacy project key that equals one of these
 * (only `environment` for project "vars" -> `environment-vars`) belongs
 * to the global entry: it must never be read as, migrated into, or
 * pruned as that project's state.
 */
export const GLOBAL_STORAGE_KEYS = [
  'projects',
  'active-project',
  'project-templates',
  'preferences',
  'coding-agent',
  'tech-stack',
  'environment-vars',
  'treatment-notes',
] as const

export const isGlobalStorageKey = (key: string): boolean =>
  (GLOBAL_STORAGE_KEYS as readonly string[]).includes(key)

/**
 * The legacy spelling to fall back to for a canonical key, or null when
 * the key is not canonical or its legacy spelling is a global key.
 */
export function legacyFallbackKey(key: string): string | null {
  const parsed = parseProjectKey(key)
  if (!parsed) return null
  const legacy = legacyProjectKey(parsed.base, parsed.project)
  return isGlobalStorageKey(legacy) ? null : legacy
}

/**
 * Deletion marker (tombstone) for one project's `base` entry (Dot P2-02).
 * A complete import that omits optional state must not let that state
 * resurrect from a legacy entry retained for another colliding claimant,
 * so applyProjectSnapshot records the deletion here instead of deleting
 * the shared legacy entry. The `tombstone-` base is not a whitelisted
 * state base, so markers are never exported; a present canonical entry
 * always wins over a marker (the user re-created the value).
 */
export function tombstoneKey(base: string, project: string): string {
  return projectKey(`tombstone-${base}`, project)
}

/** Tombstone key guarding a canonical project key, or null. */
export function tombstoneKeyFor(key: string): string | null {
  const parsed = parseProjectKey(key)
  if (!parsed || parsed.base.startsWith('tombstone-')) return null
  return tombstoneKey(parsed.base, parsed.project)
}
