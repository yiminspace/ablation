# Changelog

<!-- version list -->

## v0.12.0 (2026-12-05)

### Bug Fixes

- Preserve baseline response in slim payload and reload open run drawer
  ([#32](https://github.com/yiminspace/ablation/pull/32),
  [`ede14ad`](https://github.com/yiminspace/ablation/commit/ede14ad3b1e0e27cdffe9657a0a0361a9681e896))

### Features

- Optimize storage deduplication, slim API, CLI views and GUI workflow
  ([#32](https://github.com/yiminspace/ablation/pull/32),
  [`ede14ad`](https://github.com/yiminspace/ablation/commit/ede14ad3b1e0e27cdffe9657a0a0361a9681e896))


## v0.11.0 (2026-12-04)

### Features

- Support experiment labels, subpath mounting, summary API and run deep links
  ([#31](https://github.com/yiminspace/ablation/pull/31),
  [`0a71a6e`](https://github.com/yiminspace/ablation/commit/0a71a6e003b25c3589841d5c36f66ecaa3c2032c))


## v0.10.6 (2026-12-02)

### Bug Fixes

- 修复翻译缓存中的歧义差异 ([#30](https://github.com/yiminspace/ablation/pull/30),
  [`e681d1c`](https://github.com/yiminspace/ablation/commit/e681d1c60b974c3a9e9246c107a6f09dd94cab39))


## v0.10.5 (2026-11-30)

### Bug Fixes

- Clarify unchanged translation diffs ([#29](https://github.com/yiminspace/ablation/pull/29),
  [`7d4e3ca`](https://github.com/yiminspace/ablation/commit/7d4e3cac9db97a90eb6ae8e15dc11f9739e28e9f))

- 修复翻译差异提示和两侧译文混用 ([#29](https://github.com/yiminspace/ablation/pull/29),
  [`7d4e3ca`](https://github.com/yiminspace/ablation/commit/7d4e3cac9db97a90eb6ae8e15dc11f9739e28e9f))

### Chores

- Add uv lockfile ([#29](https://github.com/yiminspace/ablation/pull/29),
  [`7d4e3ca`](https://github.com/yiminspace/ablation/commit/7d4e3cac9db97a90eb6ae8e15dc11f9739e28e9f))

- Add uv lockfile ([#27](https://github.com/yiminspace/ablation/pull/27),
  [`e1038dd`](https://github.com/yiminspace/ablation/commit/e1038ddf24ed1396349eddf4e1e983a469330f8a))


## v0.10.4 (2026-11-26)

### Bug Fixes

- Preserve changes in Chinese diff translations
  ([#28](https://github.com/yiminspace/ablation/pull/28),
  [`7ef9350`](https://github.com/yiminspace/ablation/commit/7ef93503e37e85d2c8f0e651df823edce78466d9))


## v0.10.3 (2026-11-24)

### Bug Fixes

- Retry untranslated English prose ([#26](https://github.com/yiminspace/ablation/pull/26),
  [`f628d31`](https://github.com/yiminspace/ablation/commit/f628d318c80de0a6c2f67e4a1f515ee66e5ab902))


## v0.10.2 (2026-11-23)

### Bug Fixes

- 加快实验页加载和刷新 ([#25](https://github.com/yiminspace/ablation/pull/25),
  [`3aac960`](https://github.com/yiminspace/ablation/commit/3aac960d2da130016cb34c15a1160c2fdde8ba8c))

- 配置到达后启用 Agent 派发控件 ([#25](https://github.com/yiminspace/ablation/pull/25),
  [`3aac960`](https://github.com/yiminspace/ablation/commit/3aac960d2da130016cb34c15a1160c2fdde8ba8c))


## v0.10.1 (2026-11-17)

### Bug Fixes

- Remove fixed JSON size limits ([#24](https://github.com/yiminspace/ablation/pull/24),
  [`8497265`](https://github.com/yiminspace/ablation/commit/8497265e4b5d4e2cac3bfa6ea9def72efcac586c))


## v0.10.0 (2026-11-17)

### Bug Fixes

- Avoid automatic retries of observed translation jobs
  ([#23](https://github.com/yiminspace/ablation/pull/23),
  [`8779ef1`](https://github.com/yiminspace/ablation/commit/8779ef15d3113c785ec6c0f0b7cb7913d9209845))

### Features

- Automatically translate active prompt diffs
  ([#23](https://github.com/yiminspace/ablation/pull/23),
  [`8779ef1`](https://github.com/yiminspace/ablation/commit/8779ef15d3113c785ec6c0f0b7cb7913d9209845))

- 激活页面时自动翻译提示词 Diff ([#23](https://github.com/yiminspace/ablation/pull/23),
  [`8779ef1`](https://github.com/yiminspace/ablation/commit/8779ef15d3113c785ec6c0f0b7cb7913d9209845))


## Unreleased

### Bug Fixes

- Remove the fixed 32 MiB JSON limit from experiment storage, imports, uploads, and model responses so accumulated replay evidence can keep growing.

### Features

- Automatically translate and reveal the active prompt diff, including new versions; defer background tabs and reuse saved translations.

## v0.9.0 (2026-11-16)

### Features

- Add editable and translatable multi-file prompt diffs
  ([#22](https://github.com/yiminspace/ablation/pull/22),
  [`84b55a9`](https://github.com/yiminspace/ablation/commit/84b55a92bf36bd0ba053a1208f40b19f6a98c1f1))


## v0.8.0 (2026-11-14)

### Features

- 翻译提示词改动 ([#21](https://github.com/yiminspace/ablation/pull/21),
  [`97c7489`](https://github.com/yiminspace/ablation/commit/97c7489e48ab6d6afb735cff823ace568eafe1aa))


## v0.7.0 (2026-11-13)

### Bug Fixes

- Preserve translation column alignment on narrow layouts
  ([#20](https://github.com/yiminspace/ablation/pull/20),
  [`6866cc7`](https://github.com/yiminspace/ablation/commit/6866cc7468b99855f8434c5876b652fc15859463))

### Chores

- **deps**: Upgrade Voyage to 0.19.0 ([#18](https://github.com/yiminspace/ablation/pull/18),
  [`55da68c`](https://github.com/yiminspace/ablation/commit/55da68cc6f58b7d3e2fa0a2d3ea1d5e63b0d027a))

### Documentation

- Refresh release installation instructions
  ([`d751e43`](https://github.com/yiminspace/ablation/commit/d751e43aa8eb891a13bb2ffe87aeb33fd2432aab))

### Features

- Add streaming Chinese translations to prompt diffs
  ([#20](https://github.com/yiminspace/ablation/pull/20),
  [`6866cc7`](https://github.com/yiminspace/ablation/commit/6866cc7468b99855f8434c5876b652fc15859463))

- 为提示词改动增加流式中文翻译列 ([#20](https://github.com/yiminspace/ablation/pull/20),
  [`6866cc7`](https://github.com/yiminspace/ablation/commit/6866cc7468b99855f8434c5876b652fc15859463))


## v0.6.0 (2026-11-02)

### Features

- 支持显式回放续接与独立上下文记录 ([#17](https://github.com/yiminspace/ablation/pull/17),
  [`25d5221`](https://github.com/yiminspace/ablation/commit/25d522176310dcdeadfc9cb964e822c43e6ed9b7))


## v0.5.0 (2026-11-02)

### Features

- 支持可复制的 diff 行定位链接 ([#16](https://github.com/yiminspace/ablation/pull/16),
  [`4c60e26`](https://github.com/yiminspace/ablation/commit/4c60e26f98c2982a26d888aff23f75b0c625be63))


## Unreleased

- Add explicit, evidence-linked tool continuation through CLI and HTTP without changing candidate diffs. Preserve each round's assertions, context provenance and log association.
- Mark the continuation tab with its linked continuation count, and show continuation paths and runtime context separately in the GUI, and guide agents to diagnose failed assertions before editing prompts or repeating experiments.


## Unreleased

### Features

- Diff 行号支持 URL 定位、Shift 多行选择与复制行链接，固定候选版本并在重新打开时高亮定位。

## v0.4.0 (2026-11-02)

### Features

- 支持悬停切换回放与滚轮联动阅读 ([#15](https://github.com/yiminspace/ablation/pull/15),
  [`11a9d03`](https://github.com/yiminspace/ablation/commit/11a9d0315ae804f6bba4ad6bf233bb1b962c587f))


## v0.3.2 (2026-10-30)

### Bug Fixes

- 固定回放书签位置并保持悬停背景不透明 ([#14](https://github.com/yiminspace/ablation/pull/14),
  [`4b6c727`](https://github.com/yiminspace/ablation/commit/4b6c727127cdc4e633e4320bef39846d21465da6))


## v0.3.1 (2026-10-29)

### Bug Fixes

- 固定 GUI 默认端口并使用 /ablation 路径 ([#13](https://github.com/yiminspace/ablation/pull/13),
  [`5259162`](https://github.com/yiminspace/ablation/commit/525916204ec73f0d7bfc25952867cbd9b595ba54))


## v0.3.0 (2026-10-28)

### Features

- 改进实验版本展示与回放书签审阅 ([#12](https://github.com/yiminspace/ablation/pull/12),
  [`87ce6dc`](https://github.com/yiminspace/ablation/commit/87ce6dc0e3ce22acda360f2efb8a83c661a977d2))


## v0.2.1 (2026-10-28)

### Bug Fixes

- 补齐更新推送与升级刷新提示 ([#11](https://github.com/yiminspace/ablation/pull/11),
  [`c1b3dac`](https://github.com/yiminspace/ablation/commit/c1b3dac550418deaf8887665999638f382e3f778))


## [Unreleased]

- Automatically follow the latest candidate in the changes view, while keeping historical review links explicit.
- Show replay failure reasons with expected and actual values, and link assertions to model output.
- Switch replays through index bookmarks attached to stacked pages; bookmarks move with their pages while reading positions are retained.
- Notify open pages of new releases through SSE without polling version metadata.
- Read cached version information without waiting for PyPI; keep the last known release when offline.
- Prompt open pages to refresh after a service upgrade while preserving comment drafts.

## v0.2.0 (2026-10-28)

### Bug Fixes

- Preserve legacy review anchors with fixed baseline
  ([#2](https://github.com/yiminspace/ablation/pull/2),
  [`3b76cd0`](https://github.com/yiminspace/ablation/commit/3b76cd09a53277fb384136ac88bc51e38b20326f))

- Resolve exact external logs for replay evidence
  ([#1](https://github.com/yiminspace/ablation/pull/1),
  [`149fccf`](https://github.com/yiminspace/ablation/commit/149fccfa5d4444ee16771bd2c64f8134e12bc2be))

- 保留旧版评论并校验导入分组和长 diff ([#3](https://github.com/yiminspace/ablation/pull/3),
  [`dcdf8c9`](https://github.com/yiminspace/ablation/commit/dcdf8c969f96186e17ce96a617f6bb42927a8dea))

- 等待外部日志入库后自动关联测试记录 ([#5](https://github.com/yiminspace/ablation/pull/5),
  [`d76308e`](https://github.com/yiminspace/ablation/commit/d76308e431d61a8e8dba81fdbaa2a12466856e80))

### Documentation

- Require replay log association before handoff
  ([#8](https://github.com/yiminspace/ablation/pull/8),
  [`1f839ba`](https://github.com/yiminspace/ablation/commit/1f839ba70a61fbd190a3612778897fdcdc80ede2))

- 对齐 ablation 中英文 skill 指引 ([#6](https://github.com/yiminspace/ablation/pull/6),
  [`a771914`](https://github.com/yiminspace/ablation/commit/a771914a49c1ec3cc62b03e73df2033cf0b1e8ba))

- 补齐中文版 skill 元数据和对应结构 ([#7](https://github.com/yiminspace/ablation/pull/7),
  [`31bf4d9`](https://github.com/yiminspace/ablation/commit/31bf4d9ed9cc7bd5859cf2df9e3afe29a007182f))

### Features

- Add complete replay history and detail drawers
  ([#9](https://github.com/yiminspace/ablation/pull/9),
  [`c6b849e`](https://github.com/yiminspace/ablation/commit/c6b849e5ab28bc62c0836d4dcedeb4ee00d1535a))

- Simplify original request reviews and source links
  ([#2](https://github.com/yiminspace/ablation/pull/2),
  [`3b76cd0`](https://github.com/yiminspace/ablation/commit/3b76cd09a53277fb384136ac88bc51e38b20326f))

- Simplify request review and link rationale to source
  ([#2](https://github.com/yiminspace/ablation/pull/2),
  [`3b76cd0`](https://github.com/yiminspace/ablation/commit/3b76cd09a53277fb384136ac88bc51e38b20326f))

- 在实验标题下实时展示测试日志 ([#4](https://github.com/yiminspace/ablation/pull/4),
  [`8905d67`](https://github.com/yiminspace/ablation/commit/8905d67e8ace99f023985c15605e3ea30e3e1b31))

- 对齐 Quarry 的自动发布与版本更新流程 ([#10](https://github.com/yiminspace/ablation/pull/10),
  [`52949cd`](https://github.com/yiminspace/ablation/commit/52949cd16c67051e1adb57a20066eaed6b5042a6))

- 按需求分组审阅提示词改动并保留原文 diff ([#3](https://github.com/yiminspace/ablation/pull/3),
  [`dcdf8c9`](https://github.com/yiminspace/ablation/commit/dcdf8c969f96186e17ce96a617f6bb42927a8dea))


## Unreleased

- Align releases and update discovery with Quarry: automatically version main commits, publish validated tagged packages to PyPI, and show periodic GUI update notifications with explicit upgrade commands and release notes.

- Group related prompt edits by requirement, with rationale, expected effects and GitHub source links; keep original line diffs and comment anchors available in both views.

- Show only candidate prompt changes in the default diff, with decoded text, line and word differences, collapsed context, without duplicate summaries or replay status; show modification rationale directly below the diff. Keep input history and scenario changes in the full request evidence.

- Add optional platform-neutral replay tracing headers, response ID/link extraction, and independently authenticated log lookups.
- Save external evidence with each run and display log links in the GUI without treating association failure as model failure.


## 0.1.0 — development preview

Initial open-source preview, distributed through GitHub Releases. This preview did not publish to PyPI or enable registry updates.

- Import request files, JSON logs, and HTTP captures into portable experiments, with configurable source endpoints and field mappings.
- Preserve source evidence, normalization notes, candidates, synthetic scenarios, model outputs, and assertion results.
- Review prompt, input, request, response, and check differences in a local GitHub-style interface.
- Focus the initial view on prompt changes and rationale, with detailed evidence and comparison settings available on demand.
- Submit anchored comments, copy a portable handoff, or dispatch a configured local agent.
- Keep explanations in the current review and retain candidate history for requested changes.
- Preserve historical failure counts and let follow-up questions reference previously reviewed responses after another replay.
- Reject credential-bearing request patches and source URL queries, and validate imported experiment bundles before saving.
- Record oversized replay results as execution errors and terminate remaining Agent child processes on cancellation.
- Provide cached update discovery, explicit package-manager upgrades, and offline release notes.

Replays call a configured model endpoint. Returned tool calls are recorded but never executed. Agent execution is tested with local stubs; no real-model behavior or desktop-chat wakeup is claimed.
