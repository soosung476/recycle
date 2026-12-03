export const meta = {
  name: 'dev',
  description: '애자일 2-트랙 경량 개발 파이프라인: 개발 → 적대적 검수 → 수정(기본 최대 2회, 최대 3회까지 조정 가능). 매 단계 새 1회용 세션으로 실행하며, blocker·major만 차단하고 minor·nit은 권고로 남긴다.',
  whenToUse: '검증 가능한 수락 기준(AC)이 정리된 기능 구현·핵심 로직 변경·복잡한 버그 수정 시 리드가 호출한다. args로 { title, goal, requirements, acceptance_criteria, out_of_scope, base_ref?, verify_commands?, max_fix? } 객체 또는 요구사항·AC(AC-1: ...)가 담긴 문자열을 넘긴다. 탐색·간단 수정(Track 1)에는 호출하지 않는다.',
  phases: [
    { title: '개발', detail: 'developer · 구현 및 테스트·린트 실행' },
    { title: '검수', detail: 'reviewer · 편집 도구 차단 · 적대적 검수' },
    { title: '수정', detail: 'fixer · blocker/major 해결 및 회귀 테스트' },
  ],
}

// ---------------------------------------------------------------- 팀 설정 (필요 시 이 블록만 수정)
const MAX_FIX_LIMIT = 3
const CONFIG = {
  maxFix: 2,                       // 수정 최대 횟수 (0~3, args.max_fix로 작업별 조정 가능)
  devModel: 'claude-opus-5-5',     // null = 실행자 기본 모델 상속 (예: 'claude-sonnet-4-6', 'claude-opus-5-5')
  devEffort: 'medium',             // null = 기본값 상속 (예: 'high')
  reviewModel: 'claude-opus-5-5',  // 검수자만 상위 모델 지정 가능
  reviewEffort: 'high',            // 예: 'high' 또는 'xhigh'
}

// ---------------------------------------------------------------- 입력 정규화 및 AC 추출
const clampMaxFix = (val, fallback) => {
  const n = Number(val)
  if (!Number.isInteger(n)) return fallback
  return Math.max(0, Math.min(MAX_FIX_LIMIT, n))
}

const DEFAULT_MAX_FIX = clampMaxFix(CONFIG.maxFix, 2)

const stripBullet = (s) => String(s || '').replace(/^\s*(?:[-*+]\s+)?(?:\d+[.)]\s+)?/, '').trim()

const toList = (val) => {
  if (Array.isArray(val)) return val.map(stripBullet).filter(Boolean)
  if (typeof val === 'string') return val.split('\n').map(stripBullet).filter(Boolean)
  return []
}

const normAcId = (raw) => {
  const m = String(raw || '').trim().toUpperCase().match(/^AC[-_\s]?(\d+)$/)
  return m ? `AC-${Number(m[1])}` : String(raw || '').trim().toUpperCase()
}

const normFindingId = (raw) => String(raw || '').trim().toUpperCase()

const normalizeNumberedItems = (items, prefix) => {
  const re = new RegExp(`^[*_\`]*${prefix}[-_\\s]?(\\d+)[*_\`]*\\s*[:：]\\s*(.*)$`, 'i')
  const parsed = items
    .map((item) => {
      const m = item.match(re)
      return m ? { num: Number(m[1]), body: m[2].trim(), explicit: true } : { num: null, body: item.trim(), explicit: false }
    })
    .filter((p) => p.body.length > 0)

  const used = new Set()
  const duplicateIds = []
  for (const p of parsed) {
    if (p.explicit) {
      if (used.has(p.num)) duplicateIds.push(`${prefix}-${p.num}`)
      used.add(p.num)
    }
  }

  let nextNum = 1
  const lines = []
  const ids = []
  const byId = new Map()
  for (const p of parsed) {
    let num = p.num
    if (!p.explicit) {
      while (used.has(nextNum)) nextNum++
      num = nextNum
      used.add(num)
    }
    const id = `${prefix}-${num}`
    ids.push(id)
    lines.push(`${id}: ${p.body}`)
    if (!byId.has(id)) byId.set(id, p.body)
  }

  return { lines, ids: [...new Set(ids)], byId, duplicateIds: [...new Set(duplicateIds)] }
}

const extractAcsFromText = (text) => {
  const found = []
  const byId = new Map()
  const duplicateIds = []
  const seen = new Set()
  const lineRe = /^\s*(?:[-*+]\s+)?(?:\d+[.)]\s+)?[*_`]*AC[-_\s]?(\d+)[*_`]*\s*[:：]\s*(.+?)\s*$/gim
  let m
  while ((m = lineRe.exec(text)) !== null) {
    const id = `AC-${Number(m[1])}`
    const body = m[2].trim()
    if (!body) continue
    if (seen.has(id)) duplicateIds.push(id)
    else {
      seen.add(id)
      found.push(id)
      byId.set(id, body)
    }
  }
  return { ids: found, byId, duplicateIds: [...new Set(duplicateIds)] }
}

const appendExtraSections = (baseText, verifyCommands, notes) => {
  const extra = []
  if (verifyCommands.length) extra.push('', '## 추가 검증 명령', ...verifyCommands.map((c) => `- \`${c}\``))
  if (notes) extra.push('', '## 참고', notes)
  return extra.length ? `${baseText}\n${extra.join('\n')}` : baseText
}

const normalizeInput = (input) => {
  if (typeof input === 'string') {
    const text = input.trim()
    const firstLine = (text.split('\n').find((l) => l.trim()) || '개발 작업').replace(/^#+\s*/, '').slice(0, 80)
    const { ids, byId, duplicateIds } = extractAcsFromText(text)
    return {
      title: firstLine,
      goal: '',
      requirements: [],
      outOfScope: [],
      rawSpecMode: true,
      specText: text,
      expectedAcIds: ids,
      acDescById: byId,
      duplicateIds,
      baseRef: '',
      verifyCommands: [],
      maxFix: DEFAULT_MAX_FIX,
    }
  }
  if (!input || typeof input !== 'object') {
    return {
      title: '',
      goal: '',
      requirements: [],
      outOfScope: [],
      rawSpecMode: false,
      specText: '',
      expectedAcIds: [],
      acDescById: new Map(),
      duplicateIds: [],
      baseRef: '',
      verifyCommands: [],
      maxFix: DEFAULT_MAX_FIX,
    }
  }

  const maxFix = clampMaxFix(input.max_fix ?? input.maxFix, DEFAULT_MAX_FIX)
  const baseRef = String(input.base_ref || input.baseRef || '').trim()
  const verifyCommands = toList(input.verify_commands || input.verifyCommands)
  const notes = String(input.notes || input.context || '').trim()
  const title = String(input.title || input.name || '').trim() || '개발 작업'

  if (typeof input.spec === 'string' && input.spec.trim()) {
    const rawSpec = input.spec.trim()
    const { ids, byId, duplicateIds } = extractAcsFromText(rawSpec)
    const specText = appendExtraSections(rawSpec, verifyCommands, notes)
    return {
      title,
      goal: '',
      requirements: [],
      outOfScope: [],
      rawSpecMode: true,
      specText,
      expectedAcIds: ids,
      acDescById: byId,
      duplicateIds,
      baseRef,
      verifyCommands,
      maxFix,
    }
  }

  const goal = String(input.goal || input.purpose || '').trim()
  const reqNorm = normalizeNumberedItems(toList(input.requirements), 'R')
  const acNorm = normalizeNumberedItems(toList(input.acceptance_criteria || input.acs), 'AC')
  const outOfScope = toList(input.out_of_scope || input.outOfScope)

  const parts = [`# ${title}`]
  if (goal) parts.push('', '## 목적', goal)
  if (reqNorm.lines.length) parts.push('', '## 요구사항', ...reqNorm.lines.map((r) => `- ${r}`))
  if (acNorm.lines.length) parts.push('', '## 수락 기준 (AC)', ...acNorm.lines.map((a) => `- ${a}`))
  if (outOfScope.length) parts.push('', '## 범위 밖', ...outOfScope.map((o) => `- ${o}`))

  const specText = appendExtraSections(parts.join('\n'), verifyCommands, notes)
  return {
    title,
    goal,
    requirements: reqNorm.lines,
    outOfScope,
    rawSpecMode: false,
    specText: acNorm.ids.length ? specText : '',
    expectedAcIds: acNorm.ids,
    acDescById: acNorm.byId,
    duplicateIds: [...reqNorm.duplicateIds, ...acNorm.duplicateIds],
    baseRef,
    verifyCommands,
    maxFix,
  }
}

const INPUT = normalizeInput(args)
if (INPUT.duplicateIds.length) {
  return {
    status: 'ERROR',
    error: `스펙에 중복된 항목 ID가 있습니다: ${INPUT.duplicateIds.join(', ')} — 중복 ID를 정리한 뒤 다시 호출하세요.`,
  }
}
if (!INPUT.specText || INPUT.expectedAcIds.length === 0) {
  return {
    status: 'ERROR',
    error: 'args에 검증 가능한 수락 기준(AC)이 1개 이상 필요합니다. 예: Workflow({name: "dev", args: { title: "...", goal: "...", requirements: ["..."], acceptance_criteria: ["..."], out_of_scope: ["..."] }}) 또는 문자열 스펙에 "- AC-1: ..." 형식으로 AC를 포함하세요.',
  }
}

const MAX_FIX = INPUT.maxFix
const MAX_REVIEW = MAX_FIX + 1
const EXPECTED_AC_SET = new Set(INPUT.expectedAcIds)

// ---------------------------------------------------------------- 구조화 출력 스키마
const DEV_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['DONE', 'BLOCKED'] },
    summary: { type: 'string', description: '무엇을 어떻게 구현했는지 3줄 이내' },
    changed_files: { type: 'array', items: { type: 'string' }, description: '추가·수정·삭제한 파일 경로 목록' },
    ac_proofs: {
      type: 'array',
      description: '각 AC의 충족 방법과 증명(테스트 이름·실행 명령과 결과)',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'AC-1 등' },
          status: { type: 'string', enum: ['MET', 'NOT_MET'] },
          proof: { type: 'string' },
        },
        required: ['id', 'status', 'proof'],
      },
    },
    checks_run: {
      type: 'array',
      description: '직접 실행한 테스트·린트·타입체크·빌드 명령과 결과',
      items: {
        type: 'object',
        properties: {
          command: { type: 'string' },
          result: { type: 'string', enum: ['PASS', 'FAIL'] },
          summary: { type: 'string' },
        },
        required: ['command', 'result', 'summary'],
      },
    },
    assumptions: { type: 'array', items: { type: 'string' }, description: '모호한 부분에 대해 택한 가정' },
    notes_for_reviewer: { type: 'string', description: '검수자가 알아야 할 사항(기존 레거시 오류 등)' },
    project_md_update_needed: { type: 'string', description: '.claude/PROJECT.md 갱신 권장 사항 (없으면 빈 문자열)' },
    blocked_reason: { type: 'string', description: 'BLOCKED일 때만: 진행 불가 사유와 사용자에게 물어볼 질문' },
  },
  required: ['status', 'summary', 'changed_files', 'ac_proofs', 'checks_run', 'assumptions', 'notes_for_reviewer', 'project_md_update_needed'],
}

const REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['PASS', 'FAIL'] },
    checks_passed: {
      type: 'boolean',
      description: '직접 실행한 프로젝트 공식 검증(테스트·린트·타입체크·빌드)이 오류 없이 모두 통과했는가 (기존 레거시 오류라도 실패가 있으면 false)',
    },
    preexisting_failures_only: {
      type: 'boolean',
      description:
        'checks_passed가 false일 때만 true 가능: 이번 변경 파일·관련 테스트·빌드가 모두 통과했고, 남은 실패가 이번 변경과 명백히 무관한 기존 레거시 오류뿐임이 직접 확인되었는가 (불확실하거나 신규 실패가 하나라도 있으면 반드시 false)',
    },
    preexisting_failures: {
      type: 'array',
      items: { type: 'string' },
      description:
        'preexisting_failures_only가 true일 때: 이번 변경과 무관함이 확인된 기존 레거시 실패 목록(파일/명령·오류 요약·무관 근거). 없으면 빈 배열',
    },
    checks_summary: { type: 'string', description: '직접 실행한 검증 명령과 결과 요약' },
    ac_results: {
      type: 'array',
      description: '스펙의 모든 수락 기준(AC) 각각에 대한 직접 검증 판정 (하나도 빠뜨리지 말 것)',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'AC-1 등 스펙에 정의된 ID 그대로' },
          status: { type: 'string', enum: ['MET', 'NOT_MET'] },
          evidence: { type: 'string', description: '직접 실행·관찰한 근거' },
        },
        required: ['id', 'status', 'evidence'],
      },
    },
    findings: {
      type: 'array',
      description: '이번 라운드에서 발견한 지적 전부 (minor·nit 포함, 차단 여부는 severity로 구분)',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'R<라운드>-<번호>' },
          severity: { type: 'string', enum: ['blocker', 'major', 'minor', 'nit'] },
          title: { type: 'string' },
          location: { type: 'string', description: 'path:line' },
          problem: { type: 'string' },
          evidence: { type: 'string' },
          expected: { type: 'string' },
        },
        required: ['id', 'severity', 'title', 'location', 'problem', 'evidence', 'expected'],
      },
    },
    previous_findings: {
      type: 'array',
      description:
        '라운드 2 이상: 이전 라운드 미해결 blocker·major 지적의 RESOLVED/UNRESOLVED 판정과, 이전에 해결된 차단 지적 중 회귀가 확인된 항목의 REGRESSED 판정 기입 (정상 유지 중인 해결 항목과 이전 minor·nit은 넣지 말 것, 라운드 1은 빈 배열)',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          status: { type: 'string', enum: ['RESOLVED', 'UNRESOLVED', 'REGRESSED'] },
          evidence: { type: 'string' },
        },
        required: ['id', 'status', 'evidence'],
      },
    },
    summary: { type: 'string', description: '판정 근거 3줄 이내' },
  },
  required: [
    'verdict',
    'checks_passed',
    'preexisting_failures_only',
    'preexisting_failures',
    'checks_summary',
    'ac_results',
    'findings',
    'previous_findings',
    'summary',
  ],
}

const FIX_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: '무엇을 어떻게 고쳤는지 3줄 이내' },
    changed_files: { type: 'array', items: { type: 'string' } },
    addressed: {
      type: 'array',
      description: '해결한 지적·NOT_MET 항목별 조치와 근거',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          action: { type: 'string' },
          evidence: { type: 'string', description: '파일:줄 · 추가한 회귀 테스트 · 실행 결과' },
        },
        required: ['id', 'action', 'evidence'],
      },
    },
    disputed: {
      type: 'array',
      description: '지적이 사실과 다르다고 판단한 경우의 재현 가능한 반박 근거',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          reason: { type: 'string' },
        },
        required: ['id', 'reason'],
      },
    },
    checks_run: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          command: { type: 'string' },
          result: { type: 'string', enum: ['PASS', 'FAIL'] },
          summary: { type: 'string' },
        },
        required: ['command', 'result', 'summary'],
      },
    },
    project_md_update_needed: { type: 'string', description: '.claude/PROJECT.md 갱신 권장 사항 (없으면 빈 문자열)' },
  },
  required: ['summary', 'changed_files', 'addressed', 'disputed', 'checks_run', 'project_md_update_needed'],
}

// ---------------------------------------------------------------- 프롬프트 헬퍼
const optModel = (model, effort) => ({
  ...(model ? { model } : {}),
  ...(effort ? { effort } : {}),
})

const formatChecks = (checks) =>
  (checks || []).length
    ? checks.map((c) => `- [${c.result}] \`${c.command}\` — ${c.summary}`).join('\n')
    : '- (기록 없음)'

const formatFindings = (findings) =>
  findings.length
    ? findings
        .map(
          (f) =>
            `### ${f.id} [${f.severity}] ${f.title}\n` +
            `- 위치: ${f.location}\n` +
            `- 문제: ${f.problem}\n` +
            `- 근거: ${f.evidence}\n` +
            `- 기대: ${f.expected}` +
            (f.latestEvidence
              ? `\n- 직전 검수(라운드 ${f.latestRound}) 판정 [${f.latestStatus}]: ${f.latestEvidence}`
              : '')
        )
        .join('\n\n')
    : '- 없음'

const formatResolvedFindings = (findings) =>
  findings
    .map(
      (f) =>
        `- **${f.id}** [${f.severity}] ${f.title} (${f.location}) — ${f.problem}` +
        (f.resolvedRound ? ` (라운드 ${f.resolvedRound}에서 RESOLVED)` : '')
    )
    .join('\n')

const formatAcResults = (acResults) =>
  (acResults || []).length
    ? acResults.map((a) => `- ${a.id}: ${a.status} — ${a.evidence}`).join('\n')
    : '- (없음)'

const baseDiffHint = INPUT.baseRef
  ? `- 기준 대비 diff 확인: 먼저 \`git merge-base ${INPUT.baseRef} HEAD\`로 분기 기준 커밋(<BASE>)을 구한 뒤, \`git diff <BASE>\`와 \`git status\`로 미커밋 변경 포함 전체 변경을 열람하라 (단순 \`git diff ${INPUT.baseRef}\`는 ${INPUT.baseRef}의 무관한 최신 커밋이 섞이므로 금지).`
  : '- 변경 확인: `git status`와 `git diff`(필요 시 `git diff HEAD`)로 미추적 신규 파일 포함 전체 변경을 열람하라.'

const buildDevPrompt = () =>
  [
    '아래 스펙을 구현하라.',
    `- 판정 대상 AC 목록: ${INPUT.expectedAcIds.join(', ')}`,
    '',
    INPUT.specText,
    '',
    '에이전트 정의(.claude/agents/developer.md)와 .claude/PROJECT.md의 규약을 따르고, 끝나면 구조화 출력으로 반환하라.',
  ].join('\n')

const buildReviewPrompt = (r, lastWriterLabel, lastWriterBlock, openBlockingList, resolvedBlockingList, note) =>
  [
    `검수 라운드 ${r}/${MAX_REVIEW}.` +
      (r === MAX_REVIEW ? ' 최종 라운드다 — FAIL이면 워크플로는 FAILED로 종료된다.' : ''),
    baseDiffHint,
    `- 반드시 빠짐없이 판정할 AC 목록: ${INPUT.expectedAcIds.join(', ')}`,
    `- 이번 라운드 지적 ID 형식: R${r}-<번호>`,
    '',
    '## 원문 스펙',
    INPUT.specText,
    '',
    `## 직전 단계(${lastWriterLabel}) 보고 (직접 재검증할 것 — 그대로 믿지 말 것)`,
    lastWriterBlock,
    ...(openBlockingList.length
      ? [
          '',
          '## 이전 라운드 미해결 차단 지적 (blocker · major만 — 모두 previous_findings에 RESOLVED 또는 UNRESOLVED로 판정할 것. 이전 minor·nit은 previous_findings에 넣지 말 것)',
          formatFindings(openBlockingList),
        ]
      : []),
    ...(resolvedBlockingList.length
      ? [
          '',
          '## 이전 라운드에서 해결된 차단 지적 (회귀 참고용 — 후속 수정으로 회귀가 확인된 항목만 previous_findings에 REGRESSED로 보고하고, 정상 유지 중이면 기입하지 말 것)',
          formatResolvedFindings(resolvedBlockingList),
        ]
      : []),
    ...(note ? ['', '## 오케스트레이터 메모', note] : []),
    '',
    '에이전트 정의(.claude/agents/reviewer.md)의 규칙대로 적대적으로 검수하고 구조화 출력으로 반환하라. 파일은 수정하지 않는다.',
  ].join('\n')

const buildFixPrompt = (k, reviewRes, openBlockingList, note) => {
  const notMet = (reviewRes.ac_results || [])
    .map((a) => ({ ...a, id: normAcId(a.id) }))
    .filter((a) => EXPECTED_AC_SET.has(a.id) && a.status !== 'MET')
  const advisories = (reviewRes.findings || []).filter((f) => f.severity === 'minor' || f.severity === 'nit')
  const checksLabel = reviewRes.checks_passed
    ? 'PASS'
    : reviewRes.preexisting_failures_only
      ? '기존 레거시 실패만 존재(변경 범위 통과)'
      : 'FAIL'
  return [
    `수정 ${k}/${MAX_FIX}회차. 직전 검수(라운드 ${k})의 모든 차단 원인을 근본적으로 해결하라.` +
      (k === MAX_FIX ? ' 마지막 수정 기회다 — 다음 검수가 FAIL이면 워크플로는 실패로 종료된다.' : ''),
    '',
    '## 원문 스펙',
    INPUT.specText,
    '',
    `## 검수 ${k} 요약`,
    `- 검증 결과(${checksLabel}): ${reviewRes.checks_summary}`,
    `- 총평: ${reviewRes.summary}`,
    ...(notMet.length ? ['', '## 미충족 수락 기준 (NOT_MET)', formatAcResults(notMet)] : []),
    '',
    '## 반드시 해결해야 할 차단 지적 (blocker · major 및 미해결 이전 지적)',
    formatFindings(openBlockingList),
    ...(advisories.length
      ? [
          '',
          '## 비차단 참고 권고 (minor · nit — 비용이 작을 때만 선택 반영)',
          formatFindings(advisories),
        ]
      : []),
    ...(note ? ['', '## 오케스트레이터 메모', note] : []),
    '',
    '에이전트 정의(.claude/agents/fixer.md)의 절차를 따르고, 수정 후 모든 검증 명령을 재실행한 뒤 구조화 출력으로 반환하라.',
  ].join('\n')
}

// ---------------------------------------------------------------- 판정 평가
const evaluateReview = (rv, openBlocking, everBlocking, round) => {
  const rawFindings = Array.isArray(rv.findings) ? rv.findings : []
  const usedRoundIds = new Set()
  const findings = rawFindings.map((f, idx) => {
    const reportedId = normFindingId(f && f.id)
    // 이전 라운드 차단 지적(미해결·해결 포함)의 ID를 재사용하면 기존 지적을 덮어써 수정 목록에서 사라지므로 현재 라운드 ID로 재발급
    const baseId = reportedId && !everBlocking.has(reportedId) ? reportedId : `R${round}-${idx + 1}`
    let uniqueId = baseId
    let suffix = 2
    while (usedRoundIds.has(uniqueId) || everBlocking.has(uniqueId)) {
      uniqueId = `${baseId}-${suffix++}`
    }
    usedRoundIds.add(uniqueId)
    return { ...f, id: uniqueId, ...(reportedId && reportedId !== uniqueId ? { reported_id: reportedId } : {}) }
  })
  const blocking = findings.filter((f) => f.severity === 'blocker' || f.severity === 'major')
  const advisory = findings.filter((f) => f.severity === 'minor' || f.severity === 'nit')

  const rawAcResults = Array.isArray(rv.ac_results) ? rv.ac_results : []
  const acResults = rawAcResults.map((a) => ({ ...a, id: normAcId(a.id) }))
  const acSeen = new Set()
  const dupAcIds = []
  const unknownAcIds = []
  for (const a of acResults) {
    if (acSeen.has(a.id)) dupAcIds.push(a.id)
    acSeen.add(a.id)
    if (!EXPECTED_AC_SET.has(a.id)) unknownAcIds.push(a.id)
  }
  const missingAcIds = INPUT.expectedAcIds.filter((id) => !acSeen.has(id))
  const notMet = acResults.filter((a) => EXPECTED_AC_SET.has(a.id) && a.status !== 'MET')

  // 이전 라운드의 blocker·major였던 항목만 판정 대상으로 인정 (이전 minor·nit은 차단 지적으로 승격되지 않음)
  const rawPrevList = Array.isArray(rv.previous_findings) ? rv.previous_findings : []
  const prevSeen = new Set()
  const dupPrevIds = []
  const prevMap = new Map()
  for (const raw of rawPrevList) {
    if (!raw || !raw.id) continue
    const id = normFindingId(raw.id)
    if (!id) continue
    const eligible = openBlocking.has(id) || (everBlocking.has(id) && raw.status === 'REGRESSED')
    if (!eligible) continue
    const item = { ...raw, id }
    if (prevSeen.has(id)) {
      dupPrevIds.push(id)
      // 중복 보고 시 보수적으로 미해결/회귀 상태를 우선 유지
      const cur = prevMap.get(id)
      if (cur && cur.status === 'RESOLVED' && item.status !== 'RESOLVED') {
        prevMap.set(id, item)
      }
    } else {
      prevSeen.add(id)
      prevMap.set(id, item)
    }
  }
  const prevList = [...prevMap.values()]
  const missingPrev = [...openBlocking.keys()].filter((id) => !prevMap.has(id))
  const unresolvedPrev = prevList.filter((p) => p.status !== 'RESOLVED')

  const preexistingFailures = Array.isArray(rv.preexisting_failures)
    ? rv.preexisting_failures.map((s) => String(s || '').trim()).filter(Boolean)
    : []
  const checksAcceptable =
    rv.checks_passed === true || (rv.preexisting_failures_only === true && preexistingFailures.length > 0)
  const missingPreexistingEvidence =
    rv.checks_passed !== true && rv.preexisting_failures_only === true && preexistingFailures.length === 0

  const conditionsHold =
    checksAcceptable &&
    acResults.length > 0 &&
    missingAcIds.length === 0 &&
    dupAcIds.length === 0 &&
    unknownAcIds.length === 0 &&
    notMet.length === 0 &&
    blocking.length === 0 &&
    unresolvedPrev.length === 0 &&
    missingPrev.length === 0 &&
    dupPrevIds.length === 0

  const onlyReviewOmission =
    (checksAcceptable || missingPreexistingEvidence) &&
    blocking.length === 0 &&
    notMet.length === 0 &&
    unresolvedPrev.length === 0 &&
    (missingPreexistingEvidence ||
      missingAcIds.length > 0 ||
      dupAcIds.length > 0 ||
      unknownAcIds.length > 0 ||
      missingPrev.length > 0 ||
      dupPrevIds.length > 0)

  return {
    findings,
    blocking,
    advisory,
    acResults,
    notMet,
    missingAcIds,
    dupAcIds: [...new Set(dupAcIds)],
    unknownAcIds: [...new Set(unknownAcIds)],
    prevList,
    missingPrev,
    dupPrevIds: [...new Set(dupPrevIds)],
    unresolvedPrev,
    preexistingFailures,
    checksAcceptable,
    missingPreexistingEvidence,
    conditionsHold,
    onlyReviewOmission,
    pass: rv.verdict === 'PASS' && conditionsHold,
    overruledPass: rv.verdict === 'PASS' && !conditionsHold,
    ungroundedFail: rv.verdict === 'FAIL' && conditionsHold,
  }
}

const formatOmissionDetail = (ev) =>
  [
    ...(ev.missingPreexistingEvidence ? ['기존 레거시 실패 근거(preexisting_failures) 누락'] : []),
    ...(ev.missingAcIds.length ? [`누락 AC: ${ev.missingAcIds.join(', ')}`] : []),
    ...(ev.dupAcIds.length ? [`중복 AC: ${ev.dupAcIds.join(', ')}`] : []),
    ...(ev.unknownAcIds.length ? [`미등록 AC: ${ev.unknownAcIds.join(', ')}`] : []),
    ...(ev.missingPrev.length ? [`누락 이전 지적: ${ev.missingPrev.join(', ')}`] : []),
    ...(ev.dupPrevIds.length ? [`중복 이전 지적: ${ev.dupPrevIds.join(', ')}`] : []),
  ].join(' / ')

// ---------------------------------------------------------------- PR 요약 생성
const escapeCell = (s) => String(s || '').replace(/\|/g, '\\|').replace(/\n/g, ' ')

const buildPrSummary = ({
  status,
  summary,
  workSummaries,
  changedFiles,
  acResults,
  checksSummary,
  preexistingFailures,
  advisories,
  remaining,
  projectMdUpdates,
  reviews,
  reviewRetries,
  fixes,
}) => {
  const reviewLabel = reviewRetries ? `검수 ${reviews}회(재확인 ${reviewRetries}회 포함)` : `검수 ${reviews}회`
  const lines = [
    `## ${INPUT.title}`,
    '',
    `- **워크플로 결과**: \`${status}\` (${reviewLabel} · 수정 ${fixes}회)`,
    ...(summary ? [`- **최종 요약**: ${summary}`] : []),
    ...(checksSummary ? [`- **검증**: ${checksSummary}`] : []),
  ]

  // 스펙 요약 (PR 본문만 보고도 요구사항·AC 원문·범위 밖을 파악할 수 있도록 포함)
  if (INPUT.rawSpecMode) {
    lines.push('', '### 스펙 원문', INPUT.specText)
  } else {
    const specLines = []
    if (INPUT.goal) specLines.push(`- **목적**: ${INPUT.goal}`)
    if (INPUT.requirements.length) {
      specLines.push('- **요구사항**:', ...INPUT.requirements.map((r) => `  - ${r}`))
    }
    if (INPUT.outOfScope.length) {
      specLines.push('- **범위 밖**:', ...INPUT.outOfScope.map((o) => `  - ${o}`))
    }
    if (specLines.length) lines.push('', '### 스펙 요약', ...specLines)
  }

  if (workSummaries.length) {
    lines.push('', '### 작업 경과', ...workSummaries.map((w) => `- ${w}`))
  }
  if (changedFiles.length) {
    lines.push('', '### 변경 파일', ...changedFiles.map((f) => `- \`${f}\``))
  }

  // AC 표: 스펙의 AC 원문(기준)까지 함께 표기
  const resultById = new Map(acResults.map((a) => [a.id, a]))
  lines.push('', '### 수락 기준(AC) 검증', '| AC | 기준 | 결과 | 근거 |', '|---|---|---|---|')
  for (const id of INPUT.expectedAcIds) {
    const desc = INPUT.acDescById.get(id) || '-'
    const r = resultById.get(id)
    lines.push(`| ${id} | ${escapeCell(desc)} | ${r ? r.status : '미검증'} | ${escapeCell(r ? r.evidence : '-')} |`)
  }

  if (preexistingFailures.length) {
    lines.push(
      '',
      '### 제외된 기존 레거시 검증 실패 (이번 변경과 무관 확인됨)',
      ...preexistingFailures.map((f) => `- ${f}`)
    )
  }
  if (remaining.length) {
    lines.push('', '### 남은 차단 지적', ...remaining.map((r) => `- ${r}`))
  }
  if (advisories.length) {
    lines.push('', '### 참고 권고사항 (minor / nit — 비차단)', ...advisories.map((a) => `- ${a}`))
  }
  if (projectMdUpdates.length) {
    lines.push('', '### `.claude/PROJECT.md` 갱신 권장', ...projectMdUpdates.map((u) => `- ${u}`))
  }
  return lines.join('\n')
}

// ---------------------------------------------------------------- 실행 루프
const trail = []
const workSummaries = []
const changedFilesSet = new Set()
const projectMdUpdates = []
const openBlocking = new Map() // 현재 미해결 blocker·major 지적 (id -> finding)
const everBlocking = new Map() // 이전 라운드에서 blocker·major였던 모든 지적 (회귀 추적용, minor 제외)
let lastReview = null
let lastReviewStale = false

const addChangedFiles = (files) => {
  for (const f of files || []) {
    if (f && typeof f === 'string') changedFilesSet.add(f.trim())
  }
}

const addProjectMdNote = (noteText) => {
  const clean = String(noteText || '').trim()
  if (clean && clean !== '없음' && !projectMdUpdates.includes(clean)) projectMdUpdates.push(clean)
}

const call = async (prompt, opts) => {
  try {
    const data = await agent(prompt, opts)
    if (!data) {
      log(`${opts.label}: 에이전트가 빈 결과를 반환함`)
      return { ok: false, error: '결과 없이 종료됨' }
    }
    return { ok: true, data }
  } catch (e) {
    const error = e && e.message ? e.message : String(e)
    log(`${opts.label}: 에이전트 오류 — ${error}`)
    return { ok: false, error }
  }
}

const finish = (status, extra = {}) => {
  const reviewEntries = trail.filter((t) => t.stage === 'review')
  const reviews = reviewEntries.length
  const reviewRetries = reviewEntries.filter((t) => (t.attempt || 1) > 1).length
  const fixes = trail.filter((t) => t.stage === 'fix').length
  const changedFiles = [...changedFilesSet]
  const usableReview = lastReview && !lastReviewStale ? lastReview : null
  const acResults = (usableReview && Array.isArray(usableReview.ac_results))
    ? usableReview.ac_results
        .map((a) => ({ ...a, id: normAcId(a.id) }))
        .filter((a) => EXPECTED_AC_SET.has(a.id))
    : []
  const preexistingFailures =
    usableReview &&
    usableReview.checks_passed !== true &&
    usableReview.preexisting_failures_only === true &&
    Array.isArray(usableReview.preexisting_failures)
      ? usableReview.preexisting_failures.map((s) => String(s || '').trim()).filter(Boolean)
      : []
  const checksSummary = lastReviewStale
    ? '수정 단계가 시작된 뒤 재검수를 마치지 못해 최신 검증 결과가 없음'
    : (usableReview && usableReview.checks_summary) || ''
  const advisories = extra.advisories || []
  const remaining = extra.remaining || []
  const summary = extra.summary || (usableReview && usableReview.summary) || ''

  return {
    title: INPUT.title,
    status,
    reviews,
    ...(reviewRetries ? { review_retries: reviewRetries } : {}),
    fixes_used: fixes,
    summary,
    work_summaries: workSummaries,
    changed_files: changedFiles,
    ac_results: acResults,
    ...(preexistingFailures.length ? { preexisting_failures: preexistingFailures } : {}),
    advisories,
    ...(remaining.length ? { remaining } : {}),
    ...(projectMdUpdates.length ? { project_md_updates: projectMdUpdates } : {}),
    ...(extra.reason ? { reason: extra.reason } : {}),
    trail,
    pr_summary: buildPrSummary({
      status,
      summary,
      workSummaries,
      changedFiles,
      acResults,
      checksSummary,
      preexistingFailures,
      advisories,
      remaining,
      projectMdUpdates,
      reviews,
      reviewRetries,
      fixes,
    }),
  }
}

phase('개발')
log(`${INPUT.title}: 개발 시작 (AC ${INPUT.expectedAcIds.length}개)`)
const devCall = await call(buildDevPrompt(), {
  agentType: 'developer',
  ...optModel(CONFIG.devModel, CONFIG.devEffort),
  label: `개발 · ${INPUT.title}`,
  phase: '개발',
  schema: DEV_SCHEMA,
})
if (!devCall.ok) return finish('ABORTED', { reason: `개발 에이전트 실행 실패: ${devCall.error}` })
const dev = devCall.data

addChangedFiles(dev.changed_files)
addProjectMdNote(dev.project_md_update_needed)
workSummaries.push(`[개발] ${dev.summary}`)
trail.push({
  stage: 'dev',
  status: dev.status,
  changed_files: (dev.changed_files || []).length,
  checks: (dev.checks_run || []).map((c) => `${c.command}:${c.result}`),
  summary: dev.summary,
})
if (dev.status === 'BLOCKED') {
  return finish('BLOCKED', { reason: dev.blocked_reason || dev.summary, summary: dev.summary })
}

let lastWriterLabel = '개발'
let lastWriterBlock = [
  `- 요약: ${dev.summary}`,
  `- 변경 파일: ${(dev.changed_files || []).join(', ') || '(없음)'}`,
  '- AC 자체 증명:',
  ...((dev.ac_proofs || []).length
    ? dev.ac_proofs.map((a) => `  - ${a.id} (${a.status}): ${a.proof}`)
    : ['  - (없음)']),
  '- 실행한 검증:',
  formatChecks(dev.checks_run),
  ...((dev.assumptions || []).length ? ['- 가정:', ...dev.assumptions.map((x) => `  - ${x}`)] : []),
  ...(dev.notes_for_reviewer ? [`- 검수자 메모: ${dev.notes_for_reviewer}`] : []),
].join('\n')

let note = (dev.checks_run || []).some((c) => c.result !== 'PASS')
  ? '개발 단계의 자체 검증 중 실패 항목이 보고되었다. 직접 검증을 실행해 원인을 확인하라.'
  : ''

for (let r = 1; r <= MAX_REVIEW; r++) {
  phase('검수')
  const openListBefore = [...openBlocking.values()]
  const resolvedListBefore = [...everBlocking.values()].filter((f) => !openBlocking.has(f.id))
  const rvCall = await call(buildReviewPrompt(r, lastWriterLabel, lastWriterBlock, openListBefore, resolvedListBefore, note), {
    agentType: 'reviewer',
    ...optModel(CONFIG.reviewModel, CONFIG.reviewEffort),
    label: `검수 ${r}/${MAX_REVIEW} · ${INPUT.title}`,
    phase: '검수',
    schema: REVIEW_SCHEMA,
  })
  if (!rvCall.ok) return finish('ABORTED', { reason: `검수 ${r} 에이전트 실행 실패: ${rvCall.error}` })
  let rv = rvCall.data
  lastReview = rv
  lastReviewStale = false

  let ev = evaluateReview(rv, openBlocking, everBlocking, r)
  let retriedThisRound = false

  // 근거 없는 FAIL 또는 코드 결함 없이 검수 판정 항목만 누락·중복된 경우: 수정 기회를 날리지 않고 검수만 1회 재요청
  if (ev.ungroundedFail || ev.onlyReviewOmission) {
    retriedThisRound = true
    const firstOmitDetail = formatOmissionDetail(ev)
    trail.push({
      stage: 'review',
      round: r,
      attempt: 1,
      retried: true,
      verdict: rv.verdict,
      checks_passed: rv.checks_passed,
      ...(rv.preexisting_failures_only ? { preexisting_failures_only: true } : {}),
      ...(ev.ungroundedFail ? { ungrounded: true } : { omission: firstOmitDetail }),
      summary: rv.summary,
    })

    const clarifyParts = []
    if (ev.ungroundedFail) {
      clarifyParts.push(
        '직전 검수가 FAIL을 반환했으나 차단 근거(검증 실패 · NOT_MET AC · blocker/major 지적 · 이전 차단 지적 미해결)가 없었다. ' +
          '실제 차단 결함이 있다면 blocker/major 지적·NOT_MET·checks_passed=false(preexisting_failures_only=false)로 명시하고, 없다면 minor/nit은 참고로만 남기고 PASS로 판정하라.'
      )
    }
    if (ev.missingPreexistingEvidence) {
      clarifyParts.push(
        'preexisting_failures_only=true로 보고했으나 preexisting_failures 근거 목록이 비어 있다. ' +
          '무관한 기존 레거시 실패의 위치·내용·무관 근거를 preexisting_failures에 구체적으로 기입하거나, 확인되지 않았다면 preexisting_failures_only=false로 판정하라.'
      )
    }
    if (ev.missingAcIds.length) clarifyParts.push(`누락된 AC를 빠짐없이 판정하라: ${ev.missingAcIds.join(', ')}`)
    if (ev.dupAcIds.length) clarifyParts.push(`중복된 AC 판정을 제거하라: ${ev.dupAcIds.join(', ')}`)
    if (ev.unknownAcIds.length) clarifyParts.push(`스펙에 없는 AC ID를 제거하라: ${ev.unknownAcIds.join(', ')}`)
    if (ev.missingPrev.length) clarifyParts.push(`누락된 이전 차단 지적을 previous_findings에 판정하라: ${ev.missingPrev.join(', ')}`)
    if (ev.dupPrevIds.length) clarifyParts.push(`previous_findings의 중복 ID를 하나로 정리하라: ${ev.dupPrevIds.join(', ')}`)

    const retryNote = [note, ...clarifyParts].filter(Boolean).join('\n')
    log(`${INPUT.title}: 검수 ${r} 형식/근거 보완을 위해 1회 재검수 (${ev.ungroundedFail ? '근거 없는 FAIL' : '판정 항목 누락/중복'})`)
    const retryCall = await call(buildReviewPrompt(r, lastWriterLabel, lastWriterBlock, openListBefore, resolvedListBefore, retryNote), {
      agentType: 'reviewer',
      ...optModel(CONFIG.reviewModel, CONFIG.reviewEffort),
      label: `검수 ${r}/${MAX_REVIEW} (재확인) · ${INPUT.title}`,
      phase: '검수',
      schema: REVIEW_SCHEMA,
    })
    if (!retryCall.ok) return finish('ABORTED', { reason: `검수 ${r} 재확인 에이전트 실행 실패: ${retryCall.error}` })
    rv = retryCall.data
    lastReview = rv
    lastReviewStale = false
    ev = evaluateReview(rv, openBlocking, everBlocking, r)

    // 재확인에서도 검수자 측 모순·누락만 반복되면 수정자 기회를 낭비하지 않고 일관되게 ABORTED 중단
    if (ev.ungroundedFail || ev.onlyReviewOmission) {
      const omitDetail = formatOmissionDetail(ev)
      trail.push({
        stage: 'review',
        round: r,
        attempt: 2,
        verdict: 'FAIL',
        checks_passed: rv.checks_passed,
        ...(rv.preexisting_failures_only ? { preexisting_failures_only: true } : {}),
        ...(ev.ungroundedFail ? { ungrounded: true } : { omission: omitDetail }),
        summary: rv.summary,
      })
      return finish('ABORTED', {
        reason: ev.ungroundedFail
          ? `검수 ${r}이 재확인 후에도 객관적 차단 근거 없이 FAIL을 반환함 (수정 기회를 낭비하지 않고 중단)`
          : `검수 ${r}이 재확인 후에도 판정 항목을 누락·오류 보고함 (${omitDetail} — 수정자가 해결할 수 없는 검수 오류이므로 중단)`,
        summary: rv.summary,
      })
    }
  }

  const acMetCount = INPUT.expectedAcIds.length - ev.missingAcIds.length - new Set(ev.notMet.map((a) => a.id)).size
  trail.push({
    stage: 'review',
    round: r,
    ...(retriedThisRound ? { attempt: 2 } : {}),
    verdict: ev.pass ? 'PASS' : 'FAIL',
    checks_passed: rv.checks_passed,
    ...(!rv.checks_passed && ev.checksAcceptable ? { preexisting_failures_only: true } : {}),
    ac: `${Math.max(0, acMetCount)}/${INPUT.expectedAcIds.length}`,
    missing_ac: ev.missingAcIds.length,
    blocking: ev.blocking.length,
    advisories: ev.advisory.length,
    unresolved_prev: ev.unresolvedPrev.length + ev.missingPrev.length + ev.dupPrevIds.length,
    summary: rv.summary,
    ...(ev.overruledPass ? { overruled: '검수자 PASS가 판정 조건(AC 누락·차단 지적 등)과 모순되어 FAIL 처리' } : {}),
  })
  const checkLogLabel = rv.checks_passed ? 'PASS' : ev.checksAcceptable ? '기존 레거시 실패 제외 PASS' : 'FAIL'
  log(
    `${INPUT.title}: 검수 ${r} ${ev.pass ? 'PASS' : 'FAIL'} ` +
      `(검증 ${checkLogLabel}, AC ${Math.max(0, acMetCount)}/${INPUT.expectedAcIds.length}, ` +
      `누락 AC ${ev.missingAcIds.length}, 차단 지적 ${ev.blocking.length}, 권고 ${ev.advisory.length})`
  )

  const advisoryStrings = ev.advisory.map((f) => `${f.id} [${f.severity}] ${f.title} (${f.location}) — ${f.problem}`)

  if (ev.pass) {
    const finalSummary =
      workSummaries.length > 1
        ? `${workSummaries[workSummaries.length - 1]} · 검수 ${r} PASS (${rv.summary})`
        : `${dev.summary} · 검수 ${r} PASS (${rv.summary})`
    return finish('PASSED', { summary: finalSummary, advisories: advisoryStrings })
  }

  // 다음 라운드용 열린 차단 지적 갱신 (everBlocking에 있는 차단 지적만 반영, minor는 승격하지 않음)
  for (const p of ev.prevList) {
    if (p.status === 'RESOLVED') {
      openBlocking.delete(p.id)
      const orig = everBlocking.get(p.id)
      if (orig) {
        everBlocking.set(p.id, {
          ...orig,
          resolvedRound: r,
          resolvedEvidence: p.evidence || orig.resolvedEvidence || '',
        })
      }
    } else if (openBlocking.has(p.id)) {
      const cur = openBlocking.get(p.id)
      openBlocking.set(p.id, {
        ...cur,
        latestStatus: p.status,
        latestRound: r,
        latestEvidence: p.evidence || cur.latestEvidence || cur.evidence,
      })
    } else if (everBlocking.has(p.id)) {
      const orig = everBlocking.get(p.id)
      openBlocking.set(p.id, {
        ...orig,
        latestStatus: p.status,
        latestRound: r,
        latestEvidence: p.evidence || orig.evidence,
      })
    }
  }
  for (const f of ev.blocking) {
    openBlocking.set(f.id, f)
    everBlocking.set(f.id, f)
  }

  const mismatchReasons = []
  if (!ev.checksAcceptable) {
    mismatchReasons.push(
      ev.missingPreexistingEvidence
        ? '기존 레거시 실패만 존재한다고 보고했으나 preexisting_failures 근거 목록이 비어 있음'
        : '검증 실패'
    )
  }
  if (ev.missingAcIds.length) mismatchReasons.push(`판정 누락 AC: ${ev.missingAcIds.join(', ')}`)
  if (ev.dupAcIds.length) mismatchReasons.push(`중복 AC 판정: ${ev.dupAcIds.join(', ')}`)
  if (ev.unknownAcIds.length) mismatchReasons.push(`스펙에 없는 AC: ${ev.unknownAcIds.join(', ')}`)
  if (ev.notMet.length) mismatchReasons.push(`미충족 AC: ${ev.notMet.map((a) => a.id).join(', ')}`)
  if (ev.blocking.length) mismatchReasons.push(`차단 지적 ${ev.blocking.length}건`)
  if (ev.unresolvedPrev.length + ev.missingPrev.length + ev.dupPrevIds.length > 0) {
    mismatchReasons.push(`이전 차단 지적 미해결·누락·중복 ${ev.unresolvedPrev.length + ev.missingPrev.length + ev.dupPrevIds.length}건`)
  }

  note = ev.overruledPass
    ? `검수 ${r}는 PASS를 냈으나 판정 조건과 모순(${mismatchReasons.join(' / ')})되어 오케스트레이터가 FAIL로 처리했다.`
    : ''

  if (r === MAX_REVIEW) {
    const remaining = [
      ...[...openBlocking.values()].map(
        (f) =>
          `${f.id} [${f.severity}] ${f.title} (${f.location}) — ${f.problem}` +
          (f.latestEvidence ? ` [라운드 ${f.latestRound} ${f.latestStatus}: ${f.latestEvidence}]` : '')
      ),
      ...ev.notMet.map((a) => `${a.id} [NOT_MET] ${a.evidence}`),
      ...ev.missingAcIds.map((id) => `${id} [판정 누락] 검수 ${r}에서 검증되지 않음`),
      ...(ev.checksAcceptable ? [] : [`검증 실패: ${rv.checks_summary}`]),
    ]
    return finish('FAILED', { summary: rv.summary, advisories: advisoryStrings, remaining })
  }

  phase('수정')
  // 수정자가 파일을 일부 고친 뒤 중단될 수 있으므로, 호출 전에 직전 검수 결과를 '오래됨'으로 표시
  lastReviewStale = true
  const fxCall = await call(buildFixPrompt(r, rv, [...openBlocking.values()], note), {
    agentType: 'fixer',
    ...optModel(CONFIG.devModel, CONFIG.devEffort),
    label: `수정 ${r}/${MAX_FIX} · ${INPUT.title}`,
    phase: '수정',
    schema: FIX_SCHEMA,
  })
  if (!fxCall.ok) return finish('ABORTED', { reason: `수정 ${r} 에이전트 실행 실패: ${fxCall.error}` })
  const fx = fxCall.data

  addChangedFiles(fx.changed_files)
  addProjectMdNote(fx.project_md_update_needed)
  workSummaries.push(`[수정 ${r}] ${fx.summary}`)
  trail.push({
    stage: 'fix',
    round: r,
    changed_files: (fx.changed_files || []).length,
    addressed: (fx.addressed || []).length,
    disputed: (fx.disputed || []).map((d) => d.id),
    checks: (fx.checks_run || []).map((c) => `${c.command}:${c.result}`),
    summary: fx.summary,
  })

  lastWriterLabel = `수정 ${r}`
  lastWriterBlock = [
    `- 요약: ${fx.summary}`,
    `- 변경 파일: ${(fx.changed_files || []).join(', ') || '(없음)'}`,
    '- 지적별 조치:',
    ...((fx.addressed || []).length
      ? fx.addressed.map((a) => `  - ${a.id}: ${a.action} (근거: ${a.evidence})`)
      : ['  - (없음)']),
    ...((fx.disputed || []).length
      ? ['- 이의 제기 (직접 근거 검증 필요):', ...fx.disputed.map((d) => `  - ${d.id}: ${d.reason}`)]
      : []),
    '- 실행한 검증:',
    formatChecks(fx.checks_run),
  ].join('\n')

  note = (fx.checks_run || []).some((c) => c.result !== 'PASS')
    ? `수정 ${r}의 자체 검증 중 실패 항목이 보고되었다. 직접 검증을 실행해 확인하라.`
    : ''
}

return finish('ABORTED', { reason: '오케스트레이터 루프가 예기치 않게 종료됨' })
