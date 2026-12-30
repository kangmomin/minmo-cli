import { normalizePath } from '@minmo/api-client'
import { isDirectSession } from '@minmo/core'

import { aliasOfIssue } from '../../app/host'
import { useReposStore } from '../../store/repos'
import { useSetupStore } from '../../store/setup'

const direct = (scope: string) => isDirectSession(scope.slice(scope.lastIndexOf('#') + 1))

export function relatedFileScopes(scope: string, root: string): string[] {
  if (!direct(scope)) return [scope]
  const host = aliasOfIssue(scope)
  const prefix = scope.slice(0, scope.lastIndexOf('#') + 1)
  const platform = /^[a-z]:[\\/]/i.test(root) ? 'win32' : 'linux'
  const path = normalizePath(root, platform)
  const { open } = useSetupStore.getState()
  const ids = new Set([scope, ...Object.keys(open), ...Object.keys(useReposStore.getState().sessionNames)])
  return [...ids].filter((id) => {
    if (scope === id) return true
    if (!direct(id) || aliasOfIssue(id) !== host) return false
    const state = open[id]
    // Why: 이 창에서 열지 않은 원본도 다른 창에서 편집하고 있을 수 있다.
    return state?.phase === 'ready' ? normalizePath(state.path, platform) === path : id.startsWith(prefix)
  })
}
