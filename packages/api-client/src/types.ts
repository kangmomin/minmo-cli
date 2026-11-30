// Integration Contract v2.7 "타입" 블록 그대로. 필드 추가만 허용(Breaking 없음).
export type SettingsValues = {
  branchTemplate: string
  etcBranchName: string
  worktreePath: string
  mainClonePath: string
  postCreateScript: string
  /** v2.6: 줄바꿈 구분 sparse-checkout 디렉터리, "" = 전체 체크아웃 */
  sparsePaths: string
  /** v2.7: Linux/macOS(sh) 생성 후 스크립트. postCreateScript 는 Windows(PowerShell) 용 */
  postCreateScriptPosix: string
  /** v2.8: 새 worktree 에 무시된 파일을 가져올 때 뺄 폴더·파일 이름(줄바꿈 구분). "off" = 가져오지 않음 */
  ignoredCopyExclude: string
}
export type SettingsField = keyof SettingsValues
// 전역은 null 없음
export type SettingsRecord = { [K in keyof SettingsValues]: SettingsValues[K] | null } & { updatedAt: string | null }
// 전역 PUT 은 5개 필드가 string 필수, sparsePaths·postCreateScriptPosix·ignoredCopyExclude 는 생략·null 이면 저장값 유지(없으면 기본값)
export type SettingsInput = { [K in keyof SettingsValues]?: string | null }
export type SettingsSource = 'global' | 'org' | 'project'
export type Effective = { values: SettingsValues; sources: Record<keyof SettingsValues, SettingsSource> }
export type Me = { id: string; githubLogin: string; avatarUrl: string | null }
export type Notes = { body: string; updatedAt: string | null }
export type NotesInput = { body: string; baseUpdatedAt?: string | null }
/** v2.7: 보일 저장소. repos null = 전체 표시, 원소는 소문자 "owner/repo" 또는 "owner/*" */
export type VisibleRepos = { repos: string[] | null; updatedAt: string | null }
export type VisibleReposInput = { repos: string[] | null; baseUpdatedAt?: string | null }
/** v2.7: 원격 CLI 1회용 로그인 코드(10분) */
export type CliCode = { code: string; expiresAt: string }
export type CliExchange = { session: string }
export type SessionKind = 'desktop' | 'cli'
export type SessionInfo = { id: string; kind: SessionKind; label: string | null; createdAt: string; lastUsedAt: string | null; current: boolean }
export type Sessions = { sessions: SessionInfo[] }
export type ErrorCode =
  | 'unauthorized'
  | 'not_found'
  | 'method_not_allowed'
  | 'internal'
  | 'payload_too_large'
  | 'invalid_json'
  | 'invalid_path_param'
  | 'github_oauth_not_configured'
  | 'access_denied'
  | 'device_code_expired'
  | 'login_failed'
  | 'forbidden_origin'
  | 'github_unavailable'
  | 'global_requires_all_fields'
  | 'invalid_template'
  | 'invalid_path_template'
  | 'script_too_large'
  | 'invalid_sparse_paths'
  | 'invalid_ignored_copy_exclude'
  | 'invalid_visible_repos'
  | 'invalid_cli_code'
  | 'invalid_issue_key'
  | 'body_too_large'
  | 'invalid_base_updated_at'
  | 'conflict'
export type ApiErrorCode = ErrorCode | 'network_error' | 'server_error' | 'http_error'

export type SettingsScope =
  | { kind: 'global' }
  | { kind: 'org'; owner: string }
  | { kind: 'project'; owner: string; repo: string }

/** 기기 코드 로그인 시작(E1). 사용자가 verificationUri 에서 userCode 를 입력해 승인한다. expiresIn·interval 은 초 */
export type DeviceLoginStart = { deviceId: string; userCode: string; verificationUri: string; expiresIn: number; interval: number }
/** 승인 확인(E2). pending 이면 interval 초 뒤에 다시 확인한다 */
export type DeviceLoginPoll = { status: 'pending'; interval: number } | { status: 'ok'; session: string }
export type GithubToken = { accessToken: string }
export type Health = { status: 'ok' }
/** me/getGithubToken/logout 전용: 로그인 확정 전 후보 세션 검증(CT-35) */
export type TokenOverride = { token?: string }

/**
 * PC 사이 동기화(GET·PUT /me/sync) — 서버의 메모와 설정 중 이름을 정하는 값. updatedAtMs 로 어느 쪽이 더 새로운지 가린다.
 * 작업 폴더 경로·생성 후 스크립트는 이 경로로 오가지 않는다(서버가 내보내지도 받지도 않는다).
 */
export type SyncSetting = { scope: SettingsSource; owner: string; repo: string; branchTemplate: string | null; etcBranchName: string | null; sparsePaths: string | null; updatedAtMs: number }
export type SyncNote = { owner: string; repo: string; key: string; body: string; updatedAtMs: number }
/** nowMs: 내보낸 서버의 지금 시각(두 PC 의 시계 차이를 재는 데 쓴다) */
export type SyncDoc = { nowMs?: number; settings: SyncSetting[]; notes: SyncNote[] }
/** 넣은 수와 넣지 않은 수(더 새롭지 않거나 규칙에 맞지 않는 것) */
export type SyncResult = { settings: number; notes: number; skipped: number }
/** POST /settings/device/adopt — 이 PC 의 값으로 옮긴 단계(global·org·project 행) 수 */
export type DeviceAdoptResult = { copied: number }
