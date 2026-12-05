/* The UI renders durable experiments; model output and source data are always text. */
(() => {
  'use strict';
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const json = value => typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  const id = () => globalThis.crypto?.randomUUID?.() || `review-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const artifacts = {changes:'changes.txt','prompt-files':'prompt-files.json',prompt:'prompt.txt', input:'scenario-input.json', request:'request.json', response:'response.json', checks:'checks.json', source:'source.json'};
  const artifactLabels = {changes:'提示词改动','prompt-files':'完整源码 Diff',prompt:'提示词',input:'测试输入',request:'完整请求',response:'输出结果',checks:'判断标准',source:'原始数据'};
  const STORE = 'ablation.workbench.drafts.v1';
  const state = {experiment:null, experiments:[], config:{}, jobs:[], update:null, base:'baseline', candidate:'baseline', followLatest:true, scenario:'original', artifact:'changes', layout:'split', grouping:'requirements', snapshotReview:null, tab:'diff', diff:null, diffKey:'', groups:[], replyDrafts:{}, replyOpen:null, editor:null, modal:null, groupId:null, busy:false, requestSequence:0, diffSequence:0, lastJobs:'', deferred:false, whatsNew:false, expanded:false, focusBeforeModal:null, toastTimer:null};
  let pollRunning = false;
  let drawerRunId=null, drawerView='messages', drawerReturnBatch=null;
  const drawerMemory=new Map();
  const drawerMemoryKey=() => `${state.experiment?.id}|${drawerRunId}`;
  let drawerTargetTool;
  let drawerBatchKey=null,drawerAnimations=[];

  function readStorage(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } }
  function persist() {
    try { localStorage.setItem(STORE, JSON.stringify({groups:state.groups, replyDrafts:state.replyDrafts, editor:state.editor, layout:state.layout, grouping:state.grouping})); }
    catch { $('#draft-storage-status').textContent = '浏览器存储不可用；请在关闭前提交或复制草稿'; }
    updateDraftCount();
  }
  const saved = readStorage(STORE);
  if (saved && Array.isArray(saved.groups)) state.groups = saved.groups.filter(g => g && typeof g.id === 'string' && typeof g.experiment === 'string' && Array.isArray(g.comments));
  if (saved?.replyDrafts && typeof saved.replyDrafts === 'object') state.replyDrafts=saved.replyDrafts;
  if (saved?.editor?.anchor && typeof saved.editor.text === 'string') state.editor = saved.editor;
  state.layout = 'split';
  if(['requirements','original'].includes(saved?.grouping))state.grouping=saved.grouping;
  let sessionQuery = '', activeLabelFilter = '', lastListAt = 0, listRequest = null;
  let updateEvents=null, loadedVersion=null, updateRequest=0;
  const runCache = new Map();
  const loadingRuns = new Set();
  const basePrefix = location.pathname.startsWith('/_m/ablation') ? '/_m/ablation' : '';

  async function api(path, body, method = body === undefined ? 'GET' : 'POST') {
    const options = {method, headers:{Accept:'application/json'}};
    if (body !== undefined) { options.headers['Content-Type']='application/json'; options.headers['X-Ablation-Client']='local'; options.body=JSON.stringify(body); }
    const response = await (basePrefix ? fetch(basePrefix + '/ablation' + path, options) : fetch('/ablation' + path, options));
    let value;
    try { value = await response.json(); } catch { throw new Error(`服务返回了无法读取的内容（HTTP ${response.status}）`); }
    if (!response.ok) throw new Error(value.error?.message || value.error || `请求失败（HTTP ${response.status}）`);
    return value;
  }
  const translation = window.AblationTranslation({
    api,
    onChange: updateTranslation,
    isActive: () => !document.hidden && document.hasFocus() && state.tab==='diff',
    llmConfigured: () => state.config.llm === undefined ? true : Boolean(state.config.llm.configured),
    defaultLlmAvailable: () => Boolean(state.config.llm?.default_available),
  });
  function updateTranslation(event) {
    if(!state.diff)return;
    if(!event?.progress){renderDiff();return;}
    for(const id of event.ids) {
      const index=Number(id.replace('row_',''));
      const cell=$(`#diff-file .diff-row[data-row-index="${index}"]>.diff-translation`);
      if(cell)cell.outerHTML=translation.cellMarkup(index,false);
    }
    const toolbar=$('#diff-file .translation-tools');
    if(toolbar)toolbar.outerHTML=translation.toolbar();
  }
  const endpoint = suffix => `/api/experiments/${encodeURIComponent(state.experiment.id)}${suffix || ''}`;
  const formatTime = value => { if (!value) return ''; const d = new Date(value); return Number.isNaN(d.valueOf()) ? String(value) : d.toLocaleString(undefined, {month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}); };
  const label = (collection, value) => (collection || []).find(item => item.id === value)?.label || value;
  const objectMessage = value => typeof value === 'string' ? value : value?.message || (value ? json(value) : '');
  const currentScenario = () => state.experiment?.scenarios?.find(s => s.id === state.scenario);
  const latestCandidateId = () => state.experiment?.candidates?.at(-1)?.id || 'baseline';
  const candidateVersion = candidate => { const index=state.experiment?.candidates?.findIndex(item=>item.id===candidate);return candidate==='baseline'?'原始版':index>0?`v${index}`:'历史版'; };
  const matchesContext = a => a.experiment === state.experiment?.id && a.candidate === state.candidate && a.scenario === state.scenario && (a.base === state.base || Boolean(a.parent_review) || (a === state.editor?.anchor && Boolean(state.groups.find(g => g.id === state.editor.groupId)?.parent_review)));
  const currentGroups = () => state.groups.filter(g => g.experiment === state.experiment?.id);
  const activeStatus = status => ['queued','pending','running','starting','cancelling'].includes(status);
  const experimentJobs = () => state.jobs.filter(j => [j.experiment_id,j.experiment,j.experimentId].includes(state.experiment?.id));
  const profiles = () => Array.isArray(state.config.profiles) ? state.config.profiles.map(p => typeof p === 'string' ? p : p.name).filter(Boolean) : Object.keys(state.config.profiles || {});
  const agentConfigured = () => Boolean(state.config.agent?.backend || state.config.agent_configured || state.config.agent_backend || state.config.agent?.configured);
  const profileOptions = () => '<option value="">默认连接</option>' + profiles().map(p => `<option value="${esc(p)}">${esc(p)}</option>`).join('');
  function toast(message) { clearTimeout(state.toastTimer); $('#toast').textContent=message; $('#toast').hidden=false; state.toastTimer=setTimeout(() => $('#toast').hidden=true, 6500); }
  function globalStatus(message) { $('#global-status').textContent=message || ''; $('#global-status').hidden=!message; }
  function errorInModal(error) { const el=$('#form-error'); if(el) {el.textContent=objectMessage(error);el.hidden=false;} else toast(objectMessage(error)); }
  function updateDraftCount() { const count=currentGroups().reduce((n,g) => n+g.comments.length, 0);$('#draft-count').textContent=count;$('#draft-count').hidden=count===0; }
  function setOptions(select, items, selected) {
    const markup = items.map(item => `<option value="${esc(item.id)}">${esc(item.label || item.id)}${item.withdrawn || item.status === 'withdrawn' ? '（已撤回）' : ''}</option>`).join('');
    if (select.innerHTML !== markup) select.innerHTML=markup;
    select.value=selected;
  }
  function editing() { return Boolean(document.activeElement?.matches('textarea,input,select')) || Boolean($('#modal').open); }

  let lineAnchor=null, lineFocus=null, pendingLineScroll=false;
  function readLineAnchor() {
    const match=/^#diff-(changes|prompt|input|request|response|checks|source)-([LR])([1-9]\d*)(?:-\2([1-9]\d*))?$/.exec(location.hash);
    if(!match)return null;
    const start=Number(match[3]),end=Number(match[4] || match[3]);
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end))return null;
    return {artifact:match[1],side:match[2],start:Math.min(start,end),end:Math.max(start,end)};
  }
  function clearLineAnchor() {
    lineAnchor=null;lineFocus=null;pendingLineScroll=false;
    if(location.hash.startsWith('#diff-')){const url=new URL(location.href);url.hash='';history.replaceState({},'',url);}
  }
  function restoreLineAnchor() {
    lineAnchor=readLineAnchor();lineFocus=null;pendingLineScroll=Boolean(lineAnchor);
    if(lineAnchor){state.artifact=lineAnchor.artifact;state.expanded=true;lineFocus={side:lineAnchor.side,line:lineAnchor.start};}
  }
  function lineSelected(side,line) {
    return lineAnchor?.artifact===state.artifact&&lineAnchor.side===side&&line>=lineAnchor.start&&line<=lineAnchor.end;
  }
  function lineURL(side,start,end=start) {
    const url=new URL(location.href);
    url.searchParams.set('experiment',state.experiment.id);url.searchParams.set('candidate',state.candidate);url.searchParams.set('scenario',state.scenario);
    url.hash=`diff-${state.artifact}-${side}${start}${end===start?'':`-${side}${end}`}`;
    return url;
  }
  function lineLink(side,line) {
    return line==null?'<span class="line-number"></span>':`<a class="line-number" href="${esc(lineURL(side,line).href)}" data-line-side="${side}" data-line="${line}" title="定位此行；Shift 点击选择多行" aria-label="${side==='L'?'旧版':'新版'}第 ${line} 行">${line}</a>`;
  }
  function selectDiffLine(side,line,extend) {
    const pivot=extend&&lineFocus?.side===side?lineFocus.line:line;
    if(!extend||lineFocus?.side!==side)lineFocus={side,line};
    lineAnchor={artifact:state.artifact,side,start:Math.min(pivot,line),end:Math.max(pivot,line)};
    state.followLatest=false;
    history.pushState({},'',lineURL(side,lineAnchor.start,lineAnchor.end));
    renderDiff();
    $(`#diff-file [data-line-side="${side}"][data-line="${line}"]`)?.focus({preventScroll:true});
  }
  function paintLineAnchor() {
    $$('#diff-file [data-line-side]').forEach(link=>link.closest('.diff-cell').classList.toggle('line-selected',lineSelected(link.dataset.lineSide,Number(link.dataset.line))));
    const copy=$('[data-action="copy-line-link"]');if(copy)copy.hidden=!lineAnchor;
    if(pendingLineScroll){pendingLineScroll=false;$('#diff-file .line-selected')?.scrollIntoView({block:'center'});}
  }

  function updateCandidateURL(push=false) {
    const url=new URL(location.href);url.searchParams.set('experiment',state.experiment.id);
    if(state.followLatest&&!state.snapshotReview)url.searchParams.delete('candidate');else url.searchParams.set('candidate',state.candidate);
    if(state.scenario==='original')url.searchParams.delete('scenario');else url.searchParams.set('scenario',state.scenario);
    if(push)url.searchParams.delete('run');
    if(url.href!==location.href)history[push?'pushState':'replaceState']({},'',url);
  }
  function currentPromptFiles() {
    return state.experiment?.candidates?.find(item=>item.id===state.candidate)?.prompt_files || [];
  }
  function defaultPromptArtifact() {
    return currentPromptFiles().length?'prompt-files':'changes';
  }
  function viewCandidateVersion(candidate,{preserveScenario=false}={}) {
    if(!state.experiment?.candidates?.some(item=>item.id===candidate))return;
    clearLineAnchor();
    if(state.candidate!==candidate){stashEditor();state.editor=null;persist();}
    const scenario=preserveScenario&&state.experiment.scenarios?.some(item=>item.id===state.scenario)?state.scenario:state.experiment.runs?.findLast(run=>run.candidate===candidate)?.scenario || 'original';
    state.snapshotReview=null;state.followLatest=candidate===latestCandidateId();state.base='baseline';state.candidate=candidate;
    state.artifact=defaultPromptArtifact();state.scenario=scenario;state.tab='diff';state.expanded=false;
    updateCandidateURL(true);
  }
  function showLatestCandidate() {
    const latest=latestCandidateId(),artifact=state.artifact,sameCandidate=state.candidate===latest;
    viewCandidateVersion(latest,{preserveScenario:true});
    if(sameCandidate)state.artifact=artifact;
  }
  function syncLatestCandidate() {
    if(!state.followLatest||state.snapshotReview)return;
    const latest=latestCandidateId();
    if(state.candidate!==latest) {
      stashEditor();state.editor=null;persist();state.candidate=latest;state.base='baseline';if(['changes','prompt-files'].includes(state.artifact))state.artifact=defaultPromptArtifact();state.expanded=false;state.diff=null;state.diffKey='';state.diffSequence++;
    }
    updateCandidateURL();
  }
  function candidateContext() {
    const latest=state.candidate===latestCandidateId(),review=Boolean(state.snapshotReview);
    const status=review?'审阅时版本':latest?(state.followLatest?'最新版本 · 自动更新':'最新版本'):'正在查看历史版本';
    return `<div class="candidate-context${latest&&!review?'':' historical'}"><span class="vg-state badge neu">${esc(status)}</span><strong>${esc(candidateVersion(state.candidate))} · ${esc(label(state.experiment.candidates,state.candidate))}</strong>${!state.followLatest||review?'<button class="text-btn" data-action="latest-candidate">返回最新版</button>':''}</div>`;
  }

  function refreshList() {
    if(!listRequest) {
      listRequest=api('/api/experiments').then(result=>{
        state.experiments=result.experiments || [];
        lastListAt=Date.now();
        renderSessions();
        return state.experiments;
      }).finally(()=>{listRequest=null;});
    }
    return listRequest;
  }
  function setHistoryOpen(open) {
    document.body.classList.toggle('history-open',open);
    const button=$('[data-action="toggle-history"]');
    button.setAttribute('aria-expanded',String(open));
    button.setAttribute('aria-label',open?'收起会话历史':'展开会话历史');
    button.title=open?'收起会话历史':'展开会话历史';
  }
  function formatLabels(labels) {
    if (!labels || typeof labels !== 'object') return [];
    const priority = ['ticket', 'pr', 'case_id', 'branch'];
    return Object.entries(labels)
      .filter(([, v]) => v !== '' && v != null)
      .sort(([a], [b]) => {
        const ia = priority.indexOf(a), ib = priority.indexOf(b);
        return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.localeCompare(b);
      });
  }
  function renderLabelPills(labels, limit = 4) {
    const entries = formatLabels(labels);
    if (!entries.length) return '';
    return entries.slice(0, limit).map(([k, v]) => `<span class="label-pill" title="${esc(`${k}=${v}`)}">${esc(k === 'ticket' || k === 'pr' ? v : `${k}=${v}`)}</span>`).join('');
  }
  function renderSessions() {
    if(!lastListAt)return;
    const query=sessionQuery.trim().toLocaleLowerCase();
    const labelCounts = new Map();
    for (const e of state.experiments) {
      for (const [k, v] of formatLabels(e.labels)) {
        const pair = `${k}=${v}`;
        labelCounts.set(pair, (labelCounts.get(pair) || 0) + 1);
      }
    }
    const filterHost = $('#session-label-filters');
    if (filterHost) {
      const topLabels = [...labelCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8);
      filterHost.hidden = !topLabels.length;
      if (topLabels.length) {
        filterHost.innerHTML = (activeLabelFilter ? `<button class="label-filter-chip clear" data-label-filter="">清除筛选</button>` : '') +
          topLabels.map(([pair, count]) => {
            const [, val] = pair.split('=');
            const active = activeLabelFilter === pair;
            return `<button class="label-filter-chip${active ? ' on' : ''}" data-label-filter="${esc(pair)}" aria-pressed="${active}" title="${esc(pair)}">${esc(val || pair)} <span>${count}</span></button>`;
          }).join('');
      }
    }
    const sessions=state.experiments.filter(e=>{
      if (activeLabelFilter) {
        const idx = activeLabelFilter.indexOf('=');
        const fk = activeLabelFilter.slice(0, idx), fv = activeLabelFilter.slice(idx + 1);
        if ((e.labels || {})[fk] !== fv) return false;
      }
      if (!query) return true;
      const labelText = Object.entries(e.labels || {}).map(([k, v]) => `${k}=${v} ${v}`).join(' ');
      return `${e.title || ''} ${e.id} ${labelText}`.toLocaleLowerCase().includes(query);
    });
    $('#session-count').textContent=state.experiments.length;
    const markup=sessions.length?`<ul class="session-list">${sessions.map(e=>{
      const selected=e.id===state.experiment?.id;
      const count=selected?state.experiment.runs.length:e.run_count || 0;
      const passed=e.passed_run_count || 0, failed=e.failed_run_count || 0;
      const pills = renderLabelPills(e.labels, 2);
      const runStat = count ? `${count} 次回放${passed || failed ? ` · ${passed}✓${failed ? ` ${failed}✗` : ''}` : ''}` : '0 次回放';
      return `<li><button class="vg-row session-entry${selected?' on':''}" data-select-experiment="${esc(e.id)}" ${selected?'aria-current="page"':''}><strong>${esc(e.title || '未命名会话')}</strong>${pills ? `<span class="session-entry-labels">${pills}</span>` : ''}<code>${esc(e.id)}</code><span class="session-entry-meta"><span>${esc(formatTime(e.created_at))}</span><span>${esc(runStat)}</span></span></button></li>`;
    }).join('')}</ul>`:`<p class="muted-empty">${query || activeLabelFilter?'没有匹配的会话。':'暂无会话。导入请求或日志开始实验。'}</p>`;
    const list=$('#session-list'),focused=document.activeElement?.dataset.selectExperiment;
    if(list.innerHTML!==markup){list.innerHTML=markup;if(focused)$$('[data-select-experiment]',list).find(el=>el.dataset.selectExperiment===focused)?.focus({preventScroll:true});}
  }
  function runCacheKey(expId, run, fallbackRevision) {
    return `${expId}|${run.id}|${run.recorded_revision ?? run.completed_at ?? fallbackRevision}`;
  }
  function hydrateCachedRuns(experiment) {
    if (!experiment?.runs) return experiment;
    experiment.runs = experiment.runs.map(run => {
      if (!run.slim) return run;
      const cached = runCache.get(runCacheKey(experiment.id, run, experiment.revision));
      return cached || run;
    });
    return experiment;
  }
  async function ensureRunLoaded(runId) {
    const exp = state.experiment;
    if (!exp) return;
    const idx = exp.runs.findIndex(r => r.id === runId);
    if (idx === -1) return;
    const run = exp.runs[idx];
    const toLoad = [];
    const queueIfNeeded = item => {
      if (!item?.slim) return;
      const key = runCacheKey(exp.id, item, exp.revision);
      if (runCache.has(key) || loadingRuns.has(key)) return;
      loadingRuns.add(key);
      toLoad.push({id: item.id, key});
    };
    queueIfNeeded(run);
    if (run.parent_run_id) {
      queueIfNeeded(exp.runs.find(r => r.id === run.parent_run_id));
    }
    if (!toLoad.length) return;
    try {
      const loaded = await Promise.all(toLoad.map(entry => api(`/api/experiments/${encodeURIComponent(exp.id)}/runs/${encodeURIComponent(entry.id)}`).then(full => ({entry, full}))));
      if (state.experiment?.id !== exp.id) return;
      for (const {entry, full} of loaded) {
        runCache.set(entry.key, full);
        runCache.set(runCacheKey(exp.id, full, state.experiment.revision), full);
        const pos = state.experiment.runs.findIndex(r => r.id === full.id);
        if (pos !== -1) state.experiment.runs[pos] = full;
      }
      if (drawerRunId === runId && $('#run-drawer').open) renderRunDrawer();
    } catch (error) {
      toast(objectMessage(error));
    } finally {
      for (const entry of toLoad) loadingRuns.delete(entry.key);
    }
  }
  async function selectExperiment(experimentId, updateURL=true) {
    const sequence=++state.requestSequence;
    globalStatus('');
    try {
      const experiment=hydrateCachedRuns(await api(`/api/experiments/${encodeURIComponent(experimentId)}?slim=1`));
      if (sequence!==state.requestSequence) return;
      const changedSession=state.experiment?.id!==experiment.id;
      if(changedSession)closeRunDrawer();
      state.experiment=experiment;state.snapshotReview=null;
      if(changedSession){state.tab='diff';$('#main').scrollTop=0;}
      const params=new URL(location.href).searchParams;
      const requestedRun=updateURL?null:params.get('run');
      const requestedTab=updateURL?null:params.get('tab');
      const requestedArtifact=updateURL?null:params.get('artifact');
      const targetRun=requestedRun?experiment.runs?.find(r=>r.id===requestedRun):null;
      const requestedCandidate=updateURL?null:(params.get('candidate') || targetRun?.candidate),requestedScenario=updateURL?null:(params.get('scenario') || targetRun?.scenario);
      state.base='baseline';state.candidate=experiment.candidates?.some(c=>c.id===requestedCandidate)?requestedCandidate:experiment.candidates?.at(-1)?.id || 'baseline';state.scenario=experiment.scenarios?.some(s=>s.id===requestedScenario)?requestedScenario:experiment.runs?.findLast(r=>r.candidate===state.candidate)?.scenario || 'original';state.artifact=(requestedArtifact && Object.hasOwn(artifacts, requestedArtifact) && (requestedArtifact !== 'prompt-files' || currentPromptFiles().length))?requestedArtifact:defaultPromptArtifact();state.diff=null;state.diffKey='';state.expanded=false;
      state.followLatest=state.candidate===latestCandidateId()&&!requestedCandidate;
      if(updateURL)clearLineAnchor();else restoreLineAnchor();
      if (updateURL) { const u=new URL(location.href);u.searchParams.set('experiment',experiment.id);u.searchParams.delete('candidate');u.searchParams.delete('scenario');u.searchParams.delete('run');u.searchParams.delete('tab');u.searchParams.delete('artifact');history.pushState({},'',u); }
      $('#empty-state').hidden=true; $('#experiment').hidden=false;
      if(document.body.classList.contains('history-open')&&!state.experiments.some(e=>e.id===experiment.id))refreshList().catch(error=>toast(error.message));
      if(targetRun)state.tab='runs';
      else if(requestedTab && ['diff','discussion','runs'].includes(requestedTab))state.tab=requestedTab;
      renderExperiment();
      if(targetRun){
        const batchGroup=targetRun.batch_id || targetRun.id;
        const batchEl=$$('#run-log-feed [data-batch-group]').find(el=>el.dataset.batchGroup===batchGroup);
        batchEl?.scrollIntoView({block:'nearest'});
        runDetails(targetRun.id,undefined,{focus:false});
      }
      await loadDiff();
    } catch (error) { globalStatus(error.message); if(!state.experiment) $('#empty-state').hidden=false; }
  }
  function renderDiffSelectors() {
    const e = state.experiment;
    const wrap = $('#diff-selectors');
    if (!e || !wrap) return;
    const candidates = (e.candidates || []).filter(c => c.id !== 'baseline');
    const scenarios = e.scenarios || [];
    const showCand = candidates.length > 1;
    const showScen = scenarios.length > 1;
    wrap.hidden = !showCand && !showScen;
    if (wrap.hidden) {
      if (wrap.innerHTML) wrap.innerHTML = '';
      return;
    }
    const parts = [];
    if (showCand) {
      const opts = candidates.map((c, i) => `<option value="${esc(c.id)}"${c.id === state.candidate ? ' selected' : ''}>${esc(`v${i + 1} · ${c.label || c.id}`)}</option>`).join('');
      parts.push(`<label><span>版本</span><select id="diff-version-select" data-diff-select="candidate" aria-label="选择候选版本">${opts}</select></label>`);
    }
    if (showScen) {
      const opts = scenarios.map(s => `<option value="${esc(s.id)}"${s.id === state.scenario ? ' selected' : ''}>${esc(s.label || s.id)}</option>`).join('');
      parts.push(`<label><span>场景</span><select id="diff-scenario-select" data-diff-select="scenario" aria-label="选择场景">${opts}</select></label>`);
    }
    const markup = parts.join('');
    if (wrap.innerHTML !== markup) wrap.innerHTML = markup;
    const cs = $('#diff-version-select'); if (cs) cs.value = state.candidate;
    const ss = $('#diff-scenario-select'); if (ss) ss.value = state.scenario;
  }
  function renderRunMatrix() {
    const host = $('#run-matrix');
    const e = state.experiment;
    if (!host || !e) return;
    const runs = e.runs || [];
    const candidates = e.candidates || [];
    const scenarios = e.scenarios || [];
    const usedCandidates = candidates.filter(c => runs.some(r => r.candidate === c.id));
    const usedScenarios = scenarios.filter(s => runs.some(r => r.scenario === s.id));
    if (!runs.length || (usedCandidates.length <= 1 && usedScenarios.length <= 1)) {
      host.hidden = true;
      host.innerHTML = '';
      return;
    }
    const cells = new Map();
    for (const run of runs) {
      const key = `${run.scenario}|${run.candidate}`;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(run);
    }
    const headerCells = usedCandidates.map(c => {
      const title = c.id === 'baseline' ? '原提示词' : `${candidateVersion(c.id)} · ${c.label || c.id}`;
      return `<div class="matrix-head" role="columnheader" title="${esc(title)}">${esc(title)}</div>`;
    }).join('');
    const bodyRows = usedScenarios.map(s => {
      const sLabel = s.label || s.id;
      const cellsMarkup = usedCandidates.map(c => {
        const items = cells.get(`${s.id}|${c.id}`) || [];
        if (!items.length) return '<div class="matrix-slot matrix-empty" role="gridcell">—</div>';
        let passed = 0, failed = 0, errored = 0, unscored = 0, active = 0;
        for (const r of items) {
          if (activeStatus(r.status)) active++;
          else if (r.error || ['error', 'failed', 'interrupted', 'timed_out'].includes(r.status)) errored++;
          else if (r.passed === true) passed++;
          else if (r.passed === false) failed++;
          else unscored++;
        }
        const total = items.length;
        const firstBad = items.find(r => r.error || ['error', 'failed', 'interrupted', 'timed_out'].includes(r.status) || r.passed === false);
        const target = firstBad || items.at(-1);
        const tone = active ? 'pending' : (errored || failed) ? (passed ? 'warn' : 'error') : passed ? 'success' : 'neu';
        const text = active ? `运行中 ${active}/${total}` : errored ? `${passed}/${total} (${errored}错)` : (passed || failed) ? `${passed}/${total}` : `${total} 未评分`;
        const tip = `通过 ${passed} · 未通过 ${failed} · 错误 ${errored} · 未评分 ${unscored}`;
        return `<div class="matrix-slot" role="gridcell"><button class="matrix-cell ${tone}" data-run-detail="${esc(target.id)}"${firstBad ? ' data-run-initial-view="checks"' : ''} title="${esc(tip)}">${esc(text)}</button></div>`;
      }).join('');
      return `<div class="matrix-row" role="row"><div class="matrix-scenario" role="rowheader" title="${esc(sLabel)}">${esc(sLabel)}</div>${cellsMarkup}</div>`;
    }).join('');
    host.hidden = false;
    host.innerHTML = `<div class="run-matrix-scroll"><div class="run-matrix-grid" role="grid" aria-label="候选与场景通过率矩阵" style="--matrix-cols:${usedCandidates.length}"><div class="matrix-row matrix-header-row" role="row"><div class="matrix-head matrix-corner" role="columnheader">场景 \\ 候选</div>${headerCells}</div>${bodyRows}</div></div>`;
  }
  function renderExperiment() {
    const e=state.experiment; if(!e) return;
    const candidates=e.candidates || [], scenarios=e.scenarios || [];
    syncLatestCandidate();
    state.base='baseline';
    if(!candidates.some(c => c.id===state.candidate)) state.candidate=candidates.at(-1)?.id || state.base;
    if(!scenarios.some(s => s.id===state.scenario)) state.scenario=scenarios[0]?.id || 'original';
    document.title=`${e.title || e.id} · Ablation`;
    $('#experiment-title').textContent=e.title || '未命名实验';
    $('#experiment-title').title=e.title || e.id;
    $('#session-id').textContent=e.id;$('#session-id').title=e.id;
    const labelHost = $('#experiment-labels');
    if (labelHost) labelHost.innerHTML = renderLabelPills(e.labels, 6);
    renderSessions();
    renderDiffSelectors();

    $('#discussion-count').textContent=e.reviews?.length || 0; $('#discussion-count').hidden=!e.reviews?.length; $('#runs-count').textContent=e.runs?.length || 0;$('#runs-count').hidden=!e.runs?.length;
    updateDraftCount(); renderJobs(); renderDiscussion(); renderRuns(); renderRunMatrix(); renderRunLogFeed();
    $$('[data-artifact]').forEach(el=>{el.setAttribute('aria-pressed',String(el.dataset.artifact===state.artifact));if(el.dataset.artifact==='prompt-files')el.hidden=!currentPromptFiles().length;});
    $$('[data-layout]').forEach(el => el.setAttribute('aria-pressed',String(el.dataset.layout===state.layout)));
    switchTab(state.tab);renderRunDrawer();
  }
  function effectSummary() {
    const candidates=[...new Set([state.base,state.candidate])];
    const runs=(state.experiment.runs || []).filter(r=>candidates.includes(r.candidate)&&r.scenario===state.scenario);
    const counts={'通过':0,'未通过':0,'未评分':0,'执行错误':0,'运行中':0,'已取消':0,'已中断':0};
    for(const run of runs) {
      const result=activeStatus(run.status)?'运行中':run.error||['error','failed'].includes(run.status)?'执行错误':['cancelled','canceled'].includes(run.status)?'已取消':run.status!=='completed'?'已中断':run.passed===true?'通过':run.passed===false?'未通过':'未评分';
      counts[result]++;
    }
    let text='尚未运行，修改效果待验证。';
    if(runs.length)text=`当前比较的历史回放 ${runs.length} 次：${Object.entries(counts).filter(([,n])=>n).map(([label,n])=>`${n} ${label}`).join(' · ')}。${candidates.some(candidate=>!runs.some(r=>r.candidate===candidate))?'部分版本尚未回放。':''}`;
    if(runs.some(r=>r.parent_run_id)){
      const chains=globalThis.AblationRunResults.chainSummary(runs);
      text+=` 每轮计数不等于完整结果；${chains.chains} 条回放路径，${chains.passed} 条末轮通过且无待处理工具调用，${chains.needsInspection} 条需检查工具调用。`;
    }
    return `<div class="effect-summary"><span class="effect-dot" aria-hidden="true"></span><span>${esc(text)}</span>${state.artifact==='response'?'':'<button class="text-btn" data-artifact="response">查看输出</button>'}</div>`;
  }
  function runMetrics(run) {
    const info=run.slim ? {model: run.model || '', tokens: Number.isInteger(run.tokens) ? run.tokens : null} : globalThis.AblationMessages.runInfo(run);
    const elapsed=Number.isFinite(run.elapsed_ms)?(run.elapsed_ms>=1000?(run.elapsed_ms/1000).toFixed(1)+' 秒':Math.round(run.elapsed_ms)+' ms'):'';
    return [info.model,elapsed,info.tokens===null?'':info.tokens.toLocaleString()+' tokens'].filter(Boolean);
  }
  function renderRunLogFeed() {
    const feed=$('#run-log-feed'),runs=state.experiment?.runs || [];
    feed.hidden=!runs.length;
    const signature=JSON.stringify([state.experiment.id,runs.map(run=>[run.id,run.status,run.passed,run.checks,run.error,run.external_evidence])]);
    if(feed.dataset.signature===signature)return;
    const batches=new Map();
    runs.forEach(run=>{const key=run.batch_id || run.id;if(!batches.has(key))batches.set(key,[]);batches.get(key).push(run);});
    feed.innerHTML=[...batches.entries()].map(([key,items],index)=>{
      const failures=items.filter(run=>globalThis.AblationRunResults.runFailures(run).length);
      const selected=failures[0] || items.at(-1),scenes=[...new Set(items.map(run=>label(state.experiment.scenarios,run.scenario)))];
      const names=[...new Set(items.map(run=>run.candidate==='baseline'?'原提示词':label(state.experiment.candidates,run.candidate)))];
      const statuses=new Map();items.forEach(run=>{const badge=runBadge(run);statuses.set(badge,(statuses.get(badge) || 0)+1);});
      const badges=[...statuses].map(([badge,count])=>badge.replace('>',`>${count} `)).join('');
      const reasons=new Map();
      failures.forEach(run=>{const reason=globalThis.AblationRunResults.failureSummary(run);if(!reasons.has(reason))reasons.set(reason,[]);reasons.get(reason).push(run);});
      const failureRows=[...reasons].map(([reason,failed])=>`<button class="batch-failure" data-run-detail="${esc(failed[0].id)}" data-run-initial-view="checks"><span>${esc(reason)}</span><span class="batch-failure-count">${failed.length} 次 · 查看原因</span></button>`).join('');
      return `<article class="history-batch" data-batch-group="${esc(key)}" data-run-count="${items.length}"><button class="run-batch-open" data-run-detail="${esc(selected.id)}"${failures.length?' data-run-initial-view="checks"':''} aria-haspopup="dialog" aria-current="${items.some(run=>run.id===drawerRunId)?'true':'false'}"><span class="batch-number">第 ${index+1} 批${items.some(r=>r.parent_run_id)?' · 续接':''}</span><span class="batch-copy"><strong>${esc(scenes.join('、'))}</strong><span>${esc(names.join(' / '))}</span></span><span class="batch-meta"><span class="batch-status">${badges}</span><span>${items.length} 次回放 · ${esc(formatTime(items.at(-1).created_at))}</span></span><span class="run-open-label">查看回放</span></button>${failureRows}</article>`;
    }).reverse().join('');
    feed.dataset.signature=signature;
    feed.dataset.session=state.experiment.id;
  }
  function experimentDetails() {
    const e=state.experiment,source=e.source || {};
    const synthetic=e.synthetic || source.kind==='demo' || source.fidelity==='synthetic';
    openModal('experiment-details','实验详情',`<dl class="config-list"><dt>数据来源</dt><dd>${synthetic?'合成示例':esc(source.kind || '未标注')}<br><span class="muted">${esc(source.ref || '')}</span></dd><dt>来源完整度</dt><dd>${esc(source.fidelity || '未标注')}</dd><dt>实验编号</dt><dd><code>${esc(e.id)}</code></dd><dt>记录版本</dt><dd>r${esc(e.revision)}</dd><dt>创建时间</dt><dd>${esc(formatTime(e.created_at))}</dd><dt>原始请求指纹</dt><dd><code>${esc(e.baseline?.hash || '未提供')}</code></dd></dl>${source.notes?.length?`<details class="preview-details"><summary>来源说明</summary><p class="dialog-explanation">${esc(Array.isArray(source.notes)?source.notes.join(' '):source.notes)}</p></details>`:''}<div class="form-actions"><a class="vg-btn btn" id="export-link" href="${basePrefix}/ablation${endpoint('/export')}" download>导出实验</a><button class="vg-btn btn" data-action="close-modal">关闭</button></div>`);
  }
  function switchTab(tab) {
    state.tab=tab;
    for(const name of ['diff','discussion','runs']) { $(`#${name}-view`).hidden=name!==tab; const button=$(`.page-tab[data-tab="${name}"]`);button.setAttribute('aria-current',name===tab?'page':'false');button.classList.toggle('on',name===tab); }
  }
  async function loadDiff() {
    if(!state.experiment) return;
    const seq=++state.diffSequence;
    const key=[state.experiment.id,state.base,state.candidate,state.scenario,state.artifact].join('|');
    $('#diff-file').setAttribute('aria-busy','true');
    if(state.diffKey!==key) { translation.sync(null); $('#diff-file').innerHTML='<div class="file-empty">正在读取比较…</div>'; }
    try {
      const query=new URLSearchParams({base:state.base,candidate:state.candidate,scenario:state.scenario,artifact:state.artifact});
      let format='readable';
      let diff=await api(endpoint(`/diff?${query}`));
      const saved=state.snapshotReview&&state.experiment.reviews.find(review=>review.id===state.snapshotReview&&review.base===state.base&&review.candidate===state.candidate&&review.scenario===state.scenario);
      if(saved?.snapshot?.diffs?.[state.artifact])diff=saved.snapshot.diffs[state.artifact];
      else if(['changes','prompt'].includes(state.artifact)) {
        const anchors=currentGroups().filter(matchesContext).flatMap(group=>group.comments).filter(anchor=>anchor.artifact===state.artifact);
        if(state.editor&&matchesContext(state.editor.anchor))anchors.push(state.editor.anchor);
        if(anchors.some(anchor=>!diff.rows.some(row=>sameAnchor(anchor,{...row,artifact:state.artifact})))) {
          query.set('format','legacy');
          const legacy=await api(endpoint(`/diff?${query}`));
          if(anchors.some(anchor=>legacy.rows.some(row=>sameAnchor(anchor,{...row,artifact:state.artifact})))){diff=legacy;format='legacy';}
        }
      }
      if(seq!==state.diffSequence) return;
      state.diff=diff;state.diffKey=key;
      translation.sync(['changes','prompt','prompt-files'].includes(state.artifact) ? {
        endpoint:endpoint('/translation'), selection:{base:state.base,candidate:state.candidate,scenario:state.scenario,artifact:state.artifact,format,...(saved?.snapshot?.diffs?.[state.artifact]?{review:saved.id}:{})},
        diff,
      } : null);
      renderDiff();
    } catch(error) { if(seq===state.diffSequence) $('#diff-file').innerHTML=`<div class="file-empty danger-text">${esc(error.message)} <button class="text-btn" data-action="retry-diff">重试</button></div>`; }
    finally { if(seq===state.diffSequence) $('#diff-file').setAttribute('aria-busy','false'); }
  }
  function normalizedRows() {
    return (state.diff?.rows || []).map((row,index) => {
      const oldLine=row.old_line ?? null,newLine=row.new_line ?? null;
      const before=oldLine===null && row.before==null ? null : row.before;
      const after=newLine===null && row.after==null ? null : row.after;
      const same=['same','equal','context','unchanged'].includes(row.kind) || (before===after && oldLine!==null && newLine!==null);
      return {...row,before,after,old_line:oldLine,new_line:newLine,same,index};
    });
  }
  function makeAnchor(row) { return {experiment:state.experiment.id,revision:state.experiment.revision,base:state.base,candidate:state.candidate,scenario:state.scenario,artifact:state.artifact,old_line:row.old_line,new_line:row.new_line,before:row.before,after:row.after}; }
  const sameAnchor = (a,b) => a.artifact===b.artifact && a.old_line===b.old_line && a.new_line===b.new_line && (a.before ?? '')===(b.before ?? '') && (a.after ?? '')===(b.after ?? '');
  const locationText = c => `${artifactLabels[c.artifact] || c.artifact} · ${c.new_line!=null?'改动后第 '+c.new_line+' 行':'改动前第 '+c.old_line+' 行'}`;
  const inlineChanges = window.AblationInlineChanges;

  function rowMarkup(row) {
    const plus=`<button type="button" class="line-plus" data-plus="${row.index}" aria-label="在${esc(row.new_line!=null?'新版第 '+row.new_line+' 行':'旧版第 '+row.old_line+' 行')}添加评论">+</button>`;
    const left=row.before!=null,right=row.after!=null;
    const [beforeHtml,afterHtml]=row.same?[esc(row.before),esc(row.after)]:inlineChanges(row.before,row.after);
    return `<div class="diff-row" data-row-index="${row.index}"><div class="diff-cell ${row.same?'':left?'del':'empty'}">${left&&(!right||row.same)?plus:'<span></span>'}${lineLink('L',row.old_line)}<span class="line-sign">${!row.same&&left?'−':''}</span><code>${beforeHtml}</code></div><div class="diff-cell ${row.same?'same-right':right?'add':'empty'}">${right?plus:'<span></span>'}${lineLink('R',row.new_line)}<span class="line-sign">${!row.same&&right?'+':''}</span><code>${afterHtml}</code></div>${translation.cellMarkup(row.index,row.same)}</div>`;
  }
  function explanationLinks(value) {
    const text=String(value), pattern=/\[([^\]\n]+)\]\((https:\/\/github\.com\/[^)\s]+)\)/g;
    let result='',offset=0;
    for(const match of text.matchAll(pattern)) {
      result+=esc(text.slice(offset,match.index));
      try {
        const url=new URL(match[2]);
        result+=url.hostname==='github.com'&&!url.username&&!url.password&&/^\/[^/]+\/[^/]+\/blob\//.test(url.pathname)?`<a href="${esc(url.href)}" target="_blank" rel="noopener noreferrer">${esc(match[1])}</a>`:esc(match[0]);
      } catch {result+=esc(match[0]);}
      offset=match.index+match[0].length;
    }
    return result+esc(text.slice(offset));
  }
  function rationaleMarkup(row=null) {
    const requirement=row ? (state.diff?.change_groups || []).find(group=>group.row_indices.includes(row.index)) : null;
    if(requirement) return `<div class="thread rationale"><div class="note"><div class="avatar">A</div><div class="bubble"><p><strong>${esc(requirement.title)} · 修改原因：</strong>${esc(requirement.reason)}</p><p><strong>预期效果：</strong>${esc(requirement.effect)}</p><p>${requirement.sources.map(source=>`<a href="${esc(source.url)}" target="_blank" rel="noopener noreferrer">${esc(source.label)} ↗</a>`).join(' · ')}</p></div></div></div>`;
    const explanation=state.artifact==='source' ? (state.experiment.source?.notes || []).join(' ') : state.artifact==='input' || state.artifact==='checks' ? currentScenario()?.description : state.diff?.rationale;
    if(!explanation) return '';
    return `<div class="thread rationale"><div class="note"><div class="avatar">A</div><div class="bubble"><p class="comment-body"><strong>${state.artifact==='input'||state.artifact==='checks'?'场景说明':'修改原因'}：</strong>${explanationLinks(explanation)}</p></div></div></div>`;
  }
  function pendingMarkup(group,comment) {
    return `<div class="thread"><div class="note"><div class="avatar user">你</div><div class="bubble"><div class="comment-head"><strong>你</strong><span class="vg-state badge neu pending">待提交</span><span class="location">${esc(locationText(comment))}</span></div><p class="comment-body">${esc(comment.text)}</p><div class="comment-actions"><button class="text-btn" data-edit-comment="${esc(comment.id)}" data-group="${esc(group.id)}">编辑</button><button class="text-btn" data-delete-comment="${esc(comment.id)}" data-group="${esc(group.id)}">删除</button></div></div></div></div>`;
  }
  function repliesMarkup(review,index=null) {
    return (review.replies || []).filter(reply => index===null ? reply.comment_index==null : reply.comment_index===index).map(reply => `<div class="reply"><span class="reply-meta">${esc(reply.author || 'Agent')} · ${esc(formatTime(reply.created_at))}</span><p>${esc(reply.text)}</p></div>`).join('');
  }
  function savedCommentMarkup(review,comment,index) {
    return `<div class="thread"><div class="note"><div class="avatar user">你</div><div class="bubble"><div class="comment-head"><strong>你</strong><span class="vg-state badge neu">${review.intent==='changes'?'请求修改':'追问'}</span><span class="location">${esc(locationText(comment))}</span></div><p class="comment-body">${esc(comment.text)}</p><div class="comment-actions"><button class="text-btn" data-followup-review="${esc(review.id)}" data-comment-index="${index}">继续追问</button></div></div></div>${repliesMarkup(review,index)}</div>`;
  }
  function editorMarkup() {
    const editor=state.editor;if(!editor)return '';
    return `<div class="thread"><div class="comment-editor"><div class="editor-head"><strong>添加评论</strong><span class="muted">${esc(locationText(editor.anchor))}</span></div><div class="editor-body"><textarea class="vg-input" id="inline-comment" aria-label="行内评论" maxlength="10000" placeholder="写一句意见，或问问为什么这样修改。">${esc(editor.text)}</textarea></div><p id="inline-error" class="editor-error" role="status"></p><div class="editor-footer"><button class="vg-btn btn" data-action="cancel-comment">取消</button><button class="vg-btn btn primary" data-action="add-comment">${editor.commentId?'更新评论':'添加评论'}</button></div></div></div>`;
  }
  function renderPromptFiles(diff) {
    const container=$('#diff-file');
    container.classList.remove('unified');
    const translated=translation.columnVisible();
    container.classList.toggle('with-translation',translated);
    let rowOffset=0;
    const files=diff.files.map(file=>{
      const context=new Set();
      file.rows.forEach((row,index)=>{
        if(row.kind!=='equal')for(let offset=-3;offset<=3;offset++)context.add(index+offset);
      });
      const offset=rowOffset;
      rowOffset+=file.rows.length;
      const rows=file.rows.map((row,index)=>{
        if(!state.expanded&&!context.has(index))return '';
        const rowIndex=offset+index;
        const [before,after]=row.kind==='equal'?[esc(row.before),esc(row.after)]:inlineChanges(row.before,row.after);
        const cell=(side,number,html)=>`<div class="diff-cell ${row.kind==='equal'?'':number==null?'empty':side}"><span></span><span class="line-number">${number??''}</span><span class="line-sign">${row.kind==='equal'||number==null?'':side==='add'?'+':'−'}</span><code>${html}</code></div>`;
        return `<div class="diff-row" data-row-index="${rowIndex}">${cell('del',row.old_line,before)}${cell('add',row.new_line,after)}${translation.cellMarkup(rowIndex,row.kind==='equal')}</div>`;
      }).join('');
      return `<section class="requirement-group"><div class="file-top"><strong class="file-path">${esc(file.path)}</strong></div>${translated&&rows?'<div class="diff-headrow"><span>原始数据</span><span>修改后</span><span class="translation-column-title">中文翻译</span></div>':''}${rows||'<div class="file-empty">此文件没有改动。</div>'}</section>`;
    }).join('');
    container.innerHTML=`${candidateContext()}<div class="file-top"><strong>完整源码 Diff</strong><div class="file-actions">${translation.toolbar()}<button class="text-btn" data-action="expand-diff">${state.expanded?'已展开全文':'展开全文'}</button><button class="vg-btn btn" data-action="edit-prompt-files">编辑提示词</button></div></div>${files}${rationaleMarkup()}`;
    $('#comparison-status').hidden=true;
  }

  function renderDiff() {
    if(!state.diff) return;
    if(state.artifact==='prompt-files'){renderPromptFiles(state.diff);return;}
    const rows=normalizedRows(),diff=state.diff;
    const contextLines=new Set();
    const anchorComments=currentGroups().filter(matchesContext).flatMap(g=>g.comments);
    for(const review of state.experiment.reviews || []) if(review.base===state.base&&review.candidate===state.candidate&&review.scenario===state.scenario) anchorComments.push(...(review.comments || []));
    if(state.editor&&matchesContext(state.editor.anchor))anchorComments.push(state.editor.anchor);
    for(let i=0;i<rows.length;i++)if(!rows[i].same||anchorComments.some(c=>sameAnchor(c,rowWithArtifact(rows[i]))))for(let j=Math.max(0,i-3);j<=Math.min(rows.length-1,i+3);j++)contextLines.add(j);
    if(!contextLines.size)for(let i=0;i<Math.min(rows.length,20);i++)contextLines.add(i);
    const display=(state.expanded||lineAnchor)?rows:rows.filter((_,i)=>contextLines.has(i)).slice(0,translation.columnVisible()?undefined:500);
    function renderRowSet(display, showRationale) {
      let body='',groupOpen=false,rationaleShown=false,lastIndex=-1;
    for(let n=0;n<display.length;n++) {
      const row=display[n];if(showRationale&&row.index>lastIndex+1)body+=`<div class="diff-more"><button class="text-btn" data-action="expand-diff">显示 ${row.index-lastIndex-1} 行上下文</button></div>`;body+=rowMarkup(row);lastIndex=row.index;
      if(!row.same) groupOpen=true;
      if(groupOpen && (n===display.length-1 || display[n+1].same)) { if(showRationale&&(!rationaleShown||(diff.change_groups || []).some(group=>group.row_indices.includes(row.index)))){body+=rationaleMarkup(row);rationaleShown=true;}groupOpen=false; }
      for(const group of currentGroups().filter(matchesContext)) for(const comment of group.comments) if(sameAnchor(comment,rowWithArtifact(row))) body+=pendingMarkup(group,comment);
      for(const review of state.experiment.reviews || []) if(review.base===state.base&&review.candidate===state.candidate&&review.scenario===state.scenario) (review.comments || []).forEach((comment,index) => {if(sameAnchor(comment,rowWithArtifact(row)))body+=savedCommentMarkup(review,comment,index);});
      if(state.editor && matchesContext(state.editor.anchor) && sameAnchor(state.editor.anchor,rowWithArtifact(row))) body+=editorMarkup();
    }
      return {body,lastIndex};
    }
    let {body,lastIndex}=renderRowSet(display, true);
    const requirementGroups=(diff.change_groups || []).filter(group=>group.row_indices.length);
    const grouped=['changes','prompt'].includes(state.artifact)&&state.grouping==='requirements'&&!lineAnchor&&requirementGroups.length;
    if(grouped) {
      const assigned=new Set();
      const owners=new Map();
      rows.forEach(row=>{
        let nearest=null,distance=Infinity;
        requirementGroups.forEach(group=>{
          const current=Math.min(...group.row_indices.map(index=>Math.abs(index-row.index)));
          if(current<distance){distance=current;nearest=group.id;}
        });
        if(distance<=3&&(row.same||distance===0))owners.set(row.index,nearest);
      });
      body=requirementGroups.map(group=>{
        const selected=new Set();
        for(const index of group.row_indices)for(let i=Math.max(0,index-3);i<=Math.min(rows.length-1,index+3);i++)if(owners.get(i)===group.id)selected.add(i);
        for(const comment of anchorComments) {
          const index=rows.findIndex(row=>sameAnchor(comment,rowWithArtifact(row)));
          if(index>=0&&selected.has(index))selected.add(index);
        }
        const subset=rows.filter(row=>selected.has(row.index));
        subset.forEach(row=>assigned.add(row.index));
        const links=group.sources.map(source=>`<a href="${esc(source.url)}" target="_blank" rel="noopener noreferrer">${esc(source.label)} ↗</a>`).join(' · ');
        return `<section class="requirement-group"><div class="requirement-heading"><h3>${esc(group.title)}</h3><span class="muted">${group.row_indices.length} 行变动</span></div><div class="requirement-reason"><p><strong>修改原因：</strong>${esc(group.reason)}</p><p><strong>预期效果：</strong>${esc(group.effect)}</p>${links?`<p class="requirement-sources">${links}</p>`:''}</div>${renderRowSet(subset,false).body}</section>`;
      }).join('');
      const remaining=rows.filter(row=>!assigned.has(row.index)&&(contextLines.has(row.index)||state.expanded));
      if(remaining.some(row=>!row.same)||remaining.some(row=>anchorComments.some(comment=>sameAnchor(comment,rowWithArtifact(row)))))body+=`<section class="requirement-group"><h3>其他改动与评论</h3>${renderRowSet(remaining,false).body}</section>`;
      lastIndex=rows.length-1;
    }
    if(!rows.length) body='<div class="file-empty">没有可显示的内容。响应需要先运行，未评分的结果不会标记为通过。</div>';
    if(lastIndex<rows.length-1) body+=`<div class="diff-more"><button class="text-btn" data-action="expand-diff">显示剩余 ${rows.length-lastIndex-1} 行</button></div>`;
    for(const group of currentGroups().filter(g=>matchesContext(g)&&g.parent_review)) for(const comment of group.comments) if(comment.artifact===state.artifact&&!display.some(row=>sameAnchor(comment,rowWithArtifact(row)))) body+=`<details class="preview-details"><summary>追问引用的历史原文</summary><pre class="context-snippet">${esc('改动前：\n'+(comment.before||'（无内容）')+'\n\n改动后：\n'+(comment.after||'（无内容）'))}</pre></details>${pendingMarkup(group,comment)}`;
    if(state.editor && matchesContext(state.editor.anchor) && state.editor.anchor.artifact===state.artifact && !display.some(row => sameAnchor(state.editor.anchor,rowWithArtifact(row)))) body+=`<div class="notice warning">${state.groups.find(g=>g.id===state.editor.groupId)?.parent_review?'追问已保存的历史评论，将保留当时的内容。':'原内容已变化，请核对新内容后重新添加评论。'}</div>${editorMarkup()}`;
    for(const review of state.experiment.reviews || [])if(review.base===state.base&&review.candidate===state.candidate&&review.scenario===state.scenario)(review.comments || []).forEach((comment,index)=>{if(comment.artifact===state.artifact&&!rows.some(row=>sameAnchor(comment,rowWithArtifact(row))))body+=`<details class="preview-details"><summary>查看旧版原文中的评论</summary><pre class="context-snippet">${esc('修改前：\n'+(comment.before||'')+'\n修改后：\n'+(comment.after||''))}</pre>${savedCommentMarkup(review,comment,index)}<button class="text-btn" data-jump-review="${esc(review.id)}" data-comment-index="${index}">查看位置</button></details>`;});
    const plus=rows.filter(r => !r.same&&r.after!=null).length,minus=rows.filter(r => !r.same&&r.before!=null).length;
    $('#diff-file').classList.toggle('unified',state.layout==='unified');
    $('#diff-file').classList.toggle('with-translation',translation.columnVisible());
    $('#diff-file').innerHTML=`${candidateContext()}<div class="file-top"><div class="file-path"><span aria-hidden="true">▤</span><strong class="artifact-title">${esc(artifactLabels[state.artifact])}</strong></div><div class="file-actions">${translation.toolbar()}${['changes','prompt'].includes(state.artifact)?`<div class="view-grouping" role="group" aria-label="改动组织方式"><button class="text-btn" data-grouping="requirements" aria-pressed="${state.grouping==='requirements'}">按需求变动</button><button class="text-btn" data-grouping="original" aria-pressed="${state.grouping==='original'}">按原文</button></div>`:''}<span class="stat-add">+${plus}</span><span class="stat-del">−${minus}</span>${['changes','prompt'].includes(state.artifact)?'<button class="text-btn" data-artifact="request">完整 JSON</button>':''}<button class="text-btn" data-action="copy-line-link" ${lineAnchor?'':'hidden'}>复制行链接</button><button class="text-btn" data-action="copy-artifact">复制右侧内容</button></div></div><div class="diff-headrow"><span title="${esc(diff.base_label || label(state.experiment.candidates,state.base))}">原始数据 <span class="version-caption">固定</span></span><span title="${esc(diff.candidate_label || label(state.experiment.candidates,state.candidate))}">修改后 <span class="version-caption">${esc(diff.candidate_label || label(state.experiment.candidates,state.candidate))}</span></span>${translation.columnVisible()?'<span class="translation-column-title">中文翻译</span>':''}</div>${body}`;
    paintLineAnchor();
    const notes=(Array.isArray(diff.notes)?diff.notes:diff.notes?[diff.notes]:[]).filter(n=>!/^Scenario:/.test(objectMessage(n)));
    const promptDiff=['changes','prompt'].includes(state.artifact);
    const hasContinuations=state.experiment.runs.some(run=>run.parent_run_id&&[state.base,state.candidate].includes(run.candidate)&&run.scenario===state.scenario);
    let status=promptDiff&&!hasContinuations?'':effectSummary();
    if(state.artifact==='input'||state.artifact==='checks') {
      const scenario=currentScenario();
      status=`<div class="effect-summary"><span class="vg-state badge neu ${scenario?.origin==='synthetic'?'synthetic':''}">${scenario?.origin==='synthetic'?'人工构造':'导入原场景'}</span><span>${esc(scenario?.label || state.scenario)}</span>${rows.length&&rows.every(row=>row.same)?'<span class="muted">与原始内容一致</span>':''}</div>`;
    }
    if(notes.length&&!promptDiff)status+=`<details class="evidence-notes"><summary>查看比较说明</summary>${notes.map(n=>`<p>${esc(objectMessage(n))}</p>`).join('')}</details>`;
    if(state.artifact==='response'&&state.experiment.baseline?.response!=null)status+=`<details class="evidence-notes"><summary>查看历史响应</summary><p class="small muted">导入时记录的响应，不作为本次比较的回放结果。</p><pre class="context-snippet">${esc(json(state.experiment.baseline.response))}</pre></details>`;
    $('#comparison-status').innerHTML=status;
    $('#comparison-status').hidden=!status;
  }
  function rowWithArtifact(row){return{...row,artifact:state.artifact};}
  function runBadge(run) {
    if(run.status==='failed'||run.status==='error'||run.error)return '<span class="vg-state badge error err">执行错误</span>';
    if(activeStatus(run.status))return '<span class="vg-state badge neu">运行中</span>';
    if(run.status==='cancelled'||run.status==='canceled')return '<span class="vg-state badge neu">已取消</span>';
    if(run.status!=='completed')return '<span class="vg-state badge neu">已中断</span>';
    if(run.passed===true)return '<span class="vg-state badge success ok">断言通过</span>';
    if(run.passed===false)return '<span class="vg-state badge error err">断言未通过</span>';
    return '<span class="vg-state badge neu">已返回 · 未评分</span>';
  }
  function renderJobs() {
    const jobs=experimentJobs().filter(j=>activeStatus(j.status));
    $('#active-jobs').innerHTML=jobs.map(job=>`<div class="jobs-bar"><span class="inline-progress" aria-hidden="true"></span><strong>${job.kind==='agent'||job.review_id?'Agent 任务':'回放'}</strong><span>${esc(job.status==='cancelling'?'正在停止…':job.status==='queued'?'等待开始':'正在执行')}</span><span>${esc(job.progress?.message || job.message || '')}</span><div class="button-row"><button class="vg-btn btn" data-cancel-job="${esc(job.id)}" ${job.status==='cancelling'?'disabled':''}>停止</button><button class="text-btn" data-tab="runs">查看记录</button></div></div>`).join('');
  }
  function renderDiscussion() {
    const reviews=state.experiment.reviews || [];
    $('#discussion-view').innerHTML=`<div class="section-head"><h2>评论与解释</h2><button class="vg-btn btn" data-action="review">提交评论</button></div><p class="section-description">评论保留审阅时的内容。回答问题只新增回复，不代表生成了新候选或重新运行。</p>${reviews.length?[...reviews].reverse().map(review=>`<article class="review-card"><div class="review-card-header"><strong>Review ${esc(review.id.slice(0,8))}</strong><span class="vg-state badge neu">${review.intent==='changes'?'请求修改':'追问'}</span><span class="muted">${esc(formatTime(review.created_at))}</span><span class="muted">${esc(label(state.experiment.candidates,review.base))} → ${esc(label(state.experiment.candidates,review.candidate))} · ${esc(label(state.experiment.scenarios,review.scenario))} · r${esc(review.revision)}</span></div><div class="review-card-content">${review.summary?`<p class="comment-body">${esc(review.summary)}</p>`:''}${(review.comments||[]).map((c,index)=>`<div class="discussion-item"><div class="review-location"><code>${esc(locationText(c))}</code><button class="text-btn" data-jump-review="${esc(review.id)}" data-comment-index="${index}">查看位置</button></div><div class="bubble"><div class="comment-head"><strong>你</strong></div><p class="comment-body">${esc(c.text)}</p><div class="comment-actions"><button class="text-btn" data-followup-review="${esc(review.id)}" data-comment-index="${index}">继续追问</button></div></div><details class="preview-details"><summary>审阅时的原文</summary><pre class="context-snippet">${esc('改动前：\n'+(c.before||'（无内容）')+'\n\n改动后：\n'+(c.after||'（无内容）'))}</pre></details>${repliesMarkup(review,index)}</div>`).join('')}${repliesMarkup(review)}</div><div class="review-card-footer"><button class="vg-btn btn" data-copy-review="${esc(review.id)}">复制评论</button><button class="vg-btn btn" data-dispatch-review="${esc(review.id)}" ${agentConfigured()?'':'disabled'}>交给 Agent</button><button class="text-btn" data-reply-review="${esc(review.id)}">追加回复</button></div><form class="thread-reply-form" data-reply-form="${esc(review.id)}" ${state.replyOpen===review.id?'':'hidden'}><textarea class="vg-input" aria-label="回复评论" name="text" required placeholder="补充说明。保存回复不会自动运行 Agent。">${esc(state.replyDrafts[state.experiment.id+'/'+review.id] || '')}</textarea><div class="button-row"><button type="button" class="vg-btn btn" data-reply-review="${esc(review.id)}">取消</button><button type="submit" class="vg-btn btn primary">保存回复</button></div></form></article>`).join(''):'<div class="muted-empty">还没有已提交的 review。点击变更行旁的 ＋，先添加一条评论。</div>'}`;
  }
  function jobStatusLabel(job) { return ({queued:'已排队',pending:'待开始',starting:'启动中',running:'运行中',cancelling:'停止中',cancelled:'已取消',canceled:'已取消',completed:'执行结束',succeeded:'执行结束',failed:'执行失败',error:'执行失败',timed_out:'执行超时',interrupted:'执行中断'})[job.status] || job.status || '状态未知'; }
  function versionHistory() {
    return `<details class="preview-details"><summary>实验版本记录</summary><p class="small muted">每版展示相对原始提示词的累计改动，主“改动”页自动跟随最新版。</p>${(state.experiment.candidates || []).filter(c=>c.id!=='baseline').map(c=>`<div class="notice"><strong>${esc(candidateVersion(c.id))} · ${esc(c.label)}</strong>${c.id===latestCandidateId()?'<span class="vg-state badge neu">最新</span>':''}${c.id===state.candidate?'<span class="vg-state badge neu">正在查看</span>':''}<p>${esc(c.rationale)}</p><button class="text-btn" data-view-candidate="${esc(c.id)}">查看这一版改动</button></div>`).join('')}</details>`;
  }
  function renderRuns() {
    const jobs=[...experimentJobs()].reverse();
    const runs=state.experiment.runs || [],batches=new Set(runs.map(run=>run.batch_id || run.id));
    $('#run-records').innerHTML=`<div class="runs-toolbar"><div class="history-summary"><strong>全部 ${runs.length} 次回放</strong><span class="muted">${batches.size} 个批次</span><span class="runs-mode" title="仅发送模型请求并记录返回，不执行模型返回的工具调用。">模型回放</span></div><div class="button-row"><button class="vg-btn btn quiet" data-action="candidate">新建候选</button><button class="vg-btn btn quiet" data-action="scenario">新建场景</button></div></div>${runs.length?'':'<div class="muted-empty">还没有回放记录。点击右上角“运行比较”开始。</div>'}`;
    $('#run-auxiliary').innerHTML=`${versionHistory()}${jobs.length?`<details class="job-history"><summary>后台任务（${jobs.length}）</summary><p class="small muted">任务进程状态与模型回放结果分别记录。</p>${jobs.map(job=>`<details class="notice"><summary>${esc(job.kind==='agent'||job.review_id?'Agent':'Replay')} · ${esc(jobStatusLabel(job))} · ${esc(formatTime(job.created_at))}</summary><div class="small muted">${esc(job.id)}${job.review_id?' · Review '+esc(job.review_id):''}</div>${job.error?`<p class="run-error">${esc(objectMessage(job.error))}</p>`:''}${job.message?`<p>${esc(job.message)}</p>`:''}${job.output||job.result||job.log_tail?`<pre class="job-log">${esc(json(job.output || job.log_tail || job.result))}</pre>`:''}${activeStatus(job.status)?`<div class="form-actions"><button class="vg-btn btn danger" data-cancel-job="${esc(job.id)}">停止任务</button></div>`:''}</details>`).join('')}</details>`:''}`;
  }
  function ensureGroup(anchor, forceNew=false) {
    let group=!forceNew && state.groups.find(g => g.experiment===anchor.experiment && g.base===anchor.base && g.candidate===anchor.candidate && g.scenario===anchor.scenario && g.revision===anchor.revision && !g.saved && !g.parent_review);
    if(!group) { group={id:id(),experiment:anchor.experiment,revision:anchor.revision,base:anchor.base,candidate:anchor.candidate,scenario:anchor.scenario,intent:'comment',summary:'',comments:[]};state.groups.push(group); }
    return group;
  }
  function openComment(rowIndex) {
    const row=normalizedRows().find(r=>r.index===rowIndex);if(!row)return;
    const anchor=makeAnchor(row);
    if(state.editor&&matchesContext(state.editor.anchor)&&sameAnchor(state.editor.anchor,anchor)){renderDiff();$('#inline-comment')?.focus();return;}
    if(state.editor?.text?.trim() && (!matchesContext(state.editor.anchor) || !sameAnchor(state.editor.anchor,anchor))) { toast('请先对上一条草稿点击“添加评论”；它仍保留在原位置。'); return; }
    const group=ensureGroup(anchor);
    state.editor={anchor,groupId:group.id,text:'',commentId:null}; persist();renderDiff();$('#inline-comment')?.focus();
  }
  function stashEditor() {
    const editor=state.editor;if(!editor?.text?.trim())return;
    const group=state.groups.find(g=>g.id===editor.groupId);if(!group)return;
    const comment={...editor.anchor,id:editor.commentId||id(),text:editor.text};
    const at=group.comments.findIndex(c=>c.id===comment.id);if(at>=0)group.comments[at]=comment;else group.comments.push(comment);
  }
  function addComment() {
    const editor=state.editor;if(!editor)return;
    if(!editor.text.trim()) { $('#inline-error').textContent='写一句评论后再添加。';$('#inline-comment').focus();return; }
    stashEditor();state.editor=null;persist();renderDiff();toast('评论已加入待提交评论。');
  }
  function editComment(groupId,commentId) {
    const group=state.groups.find(g=>g.id===groupId),comment=group?.comments.find(c=>c.id===commentId);if(!comment)return;
    if(state.editor?.text?.trim()&&state.editor.commentId!==commentId){toast('请先完成原位置的草稿，再编辑另一条评论。');return;}
    state.followLatest=false;state.base=group.base;state.candidate=group.candidate;state.scenario=group.scenario;state.artifact=comment.artifact;
    state.editor={anchor:{...comment,experiment:group.experiment,revision:group.revision,base:group.base,candidate:group.candidate,scenario:group.scenario},groupId,text:comment.text,commentId};
    closeModal();renderExperiment();persist();loadDiff().then(()=>$('#inline-comment')?.focus());
  }
  function deleteComment(groupId,commentId) {
    const group=state.groups.find(g=>g.id===groupId);if(!group)return;
    group.comments=group.comments.filter(c=>c.id!==commentId);if(state.editor?.commentId===commentId)state.editor=null;
    persist();renderDiff();if(state.modal==='review')renderReviewModal();
  }
  function openModal(kind,title,content,wide=false) {
    state.modal=kind;state.focusBeforeModal=document.activeElement;
    $('#modal-title').textContent=title;$('#modal-body').innerHTML=content;$('#modal').classList.toggle('wide',wide);
    if(!$('#modal').open)$('#modal').showModal();
  }
  function closeModal() { if(state.busy)return;$('#modal').close();state.modal=null;state.focusBeforeModal?.focus?.(); }
  const formError=()=>'<p id="form-error" class="form-error" role="alert" hidden></p>';
  const formStatus=()=>'<p id="form-status" class="form-status" role="status" aria-live="polite"></p>';
  function setFormBusy(busy) {state.busy=busy;$$('#modal button,#modal input,#modal select,#modal textarea').forEach(el=>{if(busy){el.dataset.wasDisabled=String(el.disabled);el.disabled=true;}else if(el.dataset.wasDisabled!==undefined){el.disabled=el.dataset.wasDisabled==='true';delete el.dataset.wasDisabled;}});}
  function parseArray(text,name) {let value;try{value=JSON.parse(text);}catch{throw new Error(`${name}不是有效的 JSON。`);}if(!Array.isArray(value))throw new Error(`${name}必须是 JSON 数组。`);return value;}
  async function experimentsModal() {
    openModal('experiments','实验','<p class="muted">正在读取工作区…</p>');
    try {await refreshList();if(state.modal!=='experiments')return;$('#modal-body').innerHTML=`<div class="button-row"><button class="vg-btn btn primary" data-action="import">导入数据</button><button class="vg-btn btn" data-action="demo">打开合成示例</button></div>${state.experiments.length?`<ul class="experiment-list">${state.experiments.map(e=>`<li><button data-select-experiment="${esc(e.id)}"><strong>${esc(e.title || e.id)}</strong><span class="small">${esc(e.id)}　${esc(formatTime(e.created_at))}</span></button></li>`).join('')}</ul>`:'<p class="dialog-explanation" style="margin-top:20px">还没有实验。导入请求或日志 JSON，也可以先打开合成示例。</p>'}`;}catch(error){errorInModal(error);}
  }
  function importModal() {
    openModal('import','导入实验数据',`<p class="dialog-explanation">导入模型请求、日志记录或 HTTP 录制 JSON。原始数据和还原后的请求会分别保留。</p><form id="import-form"><label class="field"><span class="field-label">实验名称（可选）</span><input class="vg-input" name="title" placeholder="例如：工具完成状态判断" maxlength="200"></label><div class="form-columns"><label class="field"><span class="field-label">数据格式</span><select class="vg-input" name="kind" id="import-kind"><option value="request">模型请求 JSON</option><option value="log">日志记录 JSON</option><option value="capture">HTTP 录制 JSON</option><option value="bundle">Ablation 实验包</option></select></label><label class="field" id="import-profile-field"><span class="field-label">数据连接（可选）</span><select class="vg-input" name="profile">${profileOptions()}</select><span class="field-help">用于远程取数或读取已配置的字段映射。</span></label></div><label class="field" id="import-url-field"><span class="field-label">JSON 地址 / 记录 ID（与 JSON 内容二选一）</span><input class="vg-input" name="url" placeholder="粘贴 JSON 地址，或连接中配置的记录 ID" autocomplete="off"></label><label class="field"><span class="field-label">选择 JSON 文件</span><input class="vg-input" type="file" id="import-file" accept=".json,application/json"><span class="field-help" id="import-file-status">也可以直接粘贴到下方。</span></label><label class="field"><span class="field-label">JSON 内容</span><textarea class="vg-input code-input" name="data" id="import-json" spellcheck="false" placeholder='{"model": "…", "messages": […]}'></textarea></label><label class="field" id="import-response-field"><span class="field-label">原始响应 JSON（可选）</span><textarea class="vg-input code-input" name="response" spellcheck="false" placeholder="保留历史响应；它不会被标记为一次新回放。"></textarea></label>${formError()}${formStatus()}<div class="form-actions"><button type="button" class="vg-btn btn" data-action="close-modal">取消</button><button type="submit" class="vg-btn btn primary">导入并查看</button></div></form>`);
  }
  function candidateModal() {
    if(!state.experiment)return;
    openModal('candidate','新建提示词候选',`<p class="dialog-explanation">以指定候选为父版本应用 JSON Patch，保留原始请求。完整工具列表不会因为修改一处说明而被替换。</p><form id="candidate-form"><div class="form-columns"><label class="field"><span class="field-label">候选名称</span><input class="vg-input" name="label" required maxlength="150" placeholder="例如：通用完成条件"></label><label class="field"><span class="field-label">父版本</span><select class="vg-input" name="parent">${state.experiment.candidates.map(c=>`<option value="${esc(c.id)}" ${c.id===state.candidate?'selected':''}>${esc(c.label || c.id)}</option>`).join('')}</select></label></div><label class="field"><span class="field-label">修改说明</span><textarea class="vg-input" name="rationale" required maxlength="10000" placeholder="先说明为什么改，再说明大概修改位置和影响范围；可附 GitHub 源码链接。"></textarea><span class="field-help">说明显示在 diff 下方。源码链接可写成 [位置说明](GitHub源码地址)，未确认的位置或影响请注明待确认。</span></label><label class="field"><span class="field-label">JSON Patch</span><textarea class="vg-input code-input" name="patch" required spellcheck="false">[]</textarea><span class="field-help">例如 [{"op":"replace","path":"/tools/0/function/description","value":"新的工具说明"}]。路径以完整请求 为准。</span></label>${formError()}<div class="form-actions"><button type="button" class="vg-btn btn" data-action="close-modal">取消</button><button type="submit" class="vg-btn btn primary">创建候选</button></div></form>`);
  }
  function promptFilesModal() {
    const files=currentPromptFiles(), parent=state.candidate;
    if(!files.length)return;
    const fields=files.map((file,index)=>`<label class="field"><span class="field-label">${esc(file.path)}</span><textarea class="vg-input code-input" name="file-${index}" rows="10" spellcheck="false"></textarea></label>`).join('');
    openModal('prompt-files','编辑候选提示词',`<form id="prompt-files-form" data-parent="${esc(parent)}"><p class="dialog-explanation">保存为新候选。回放仍使用该候选的请求补丁和续接上下文，请在重跑前同步渲染后的指令。</p>${fields}<label class="field"><span class="field-label">候选名称</span><input class="vg-input" name="label" required value="${esc(label(state.experiment.candidates,parent))} · 编辑"></label><label class="field"><span class="field-label">改动说明</span><textarea class="vg-input" name="rationale" required></textarea></label>${formError()}<div class="form-actions"><button type="button" class="vg-btn btn" data-action="close-modal">取消</button><button type="submit" class="vg-btn btn primary">保存新候选</button></div></form>`,true);
    const form=$('#prompt-files-form');
    files.forEach((file,index)=>{form.elements.namedItem(`file-${index}`).value=file.after;});
  }
  function scenarioModal() {
    if(!state.experiment)return;
    openModal('scenario','新建测试场景',`<p class="dialog-explanation">从原始输入构造独立场景。请描述改变的条件及其含义；这里创建的场景会明确标记为“人工构造”。</p><form id="scenario-form"><label class="field"><span class="field-label">场景名称</span><input class="vg-input" name="label" required maxlength="150" placeholder="例如：执行结果未得到确认"></label><label class="field"><span class="field-label">条件与目的</span><textarea class="vg-input" name="description" required placeholder="修改了哪些字段？它们表示什么？这个场景验证什么？"></textarea></label><label class="field"><span class="field-label">输入 JSON Patch</span><textarea name="patch" class="vg-input code-input" spellcheck="false">[]</textarea><span class="field-help">输入从固定的原始请求构造。修改提示词请使用“新建候选”。</span></label><label class="field"><span class="field-label">响应断言</span><textarea name="checks" class="vg-input code-input" spellcheck="false">[]</textarea><span class="field-help">支持 json_equals、text_contains、tool_called、tool_argument_equals。空数组表示未评分；例如 [{"kind":"tool_argument_equals","name":"report_result","pointer":"/status","value":"unknown"}]。</span></label>${formError()}<div class="form-actions"><button type="button" class="vg-btn btn" data-action="close-modal">取消</button><button type="submit" class="vg-btn btn primary">创建场景</button></div></form>`,true);
  }
  function runModal() {
    if(!state.experiment)return;
    const candidates=[...new Set([state.base,state.candidate])];
    openModal('run','运行比较',`<p class="dialog-explanation">向配置的模型接口发送请求，并保存真实响应。模型返回的工具调用不会执行。</p><form id="run-form"><div class="notice"><strong>${esc(candidates.map(c=>label(state.experiment.candidates,c)).join(' 与 '))}</strong><br>场景：${esc(label(state.experiment.scenarios,state.scenario))}<br><span class="muted">同一场景、相同次数，分别运行所选候选。</span></div><div class="form-columns"><label class="field"><span class="field-label">推理连接</span><select class="vg-input" name="profile">${profileOptions()}</select></label><label class="field"><span class="field-label">每个候选的运行次数</span><input class="vg-input" name="repeats" id="run-repeats" type="number" min="1" max="10" value="1" required></label></div><p id="run-estimate" class="small muted">共 ${candidates.length} 次模型请求。重复运行不等于统计上的稳定性证明。</p>${profiles().length?'':'<div class="notice warning">尚未发现推理连接。请先通过 CLI 配置连接地址和凭证的环境变量名称。</div>'}${formError()}<div class="form-actions"><button type="button" class="vg-btn btn" data-action="close-modal">取消</button><button type="submit" class="vg-btn btn primary">开始 replay</button></div></form>`);
  }
  function openReview(groupId=null) {
    if(!state.experiment)return;
    if(state.editor?.text?.trim()) toast('尚未点击“添加评论”的内容仍是草稿，不会提交。');
    let group=state.groups.find(g=>g.id===groupId);
    if(!group)group=currentGroups().find(g=>g.comments.length)||ensureGroup({experiment:state.experiment.id,revision:state.experiment.revision,base:state.base,candidate:state.candidate,scenario:state.scenario});
    state.groupId=group.id;
    openModal('review','提交评论','');renderReviewModal();persist();
  }
  function renderReviewModal() {
    const groups=currentGroups(),group=groups.find(g=>g.id===state.groupId);if(!group)return;
    const e=state.experiment,configured=agentConfigured();
    $('#modal-body').innerHTML=`${groups.length>1?`<label class="field"><span class="field-label">选择待提交的评论</span><select id="review-group" class="vg-input review-group-select">${groups.map(g=>`<option value="${esc(g.id)}" ${g.id===group.id?'selected':''}>${esc(label(e.candidates,g.candidate))} · ${esc(label(e.scenarios,g.scenario))} · ${g.comments.length} 条</option>`).join('')}</select></label>`:''}${group.comments.map(c=>`<div class="pending-item"><div class="small"><span>${esc(locationText(c))}</span><button class="text-btn" data-edit-comment="${esc(c.id)}" data-group="${esc(group.id)}">编辑</button><button class="text-btn" data-delete-comment="${esc(c.id)}" data-group="${esc(group.id)}">删除</button></div><p>${esc(c.text)}</p></div>`).join('')}<details class="review-summary-details" ${!group.comments.length||group.summary?'open':''}><summary>${group.comments.length?'补充总体意见（可选）':'写下你的问题或意见'}</summary><textarea class="vg-input" id="review-summary" maxlength="20000" aria-label="总体意见" placeholder="想进一步了解什么？">${esc(group.summary)}</textarea></details><div class="radio-row review-intent"><label><input class="vg-input" type="radio" name="review-intent" value="comment" ${group.intent==='comment'?'checked':''}>追问解释</label><label><input class="vg-input" type="radio" name="review-intent" value="changes" ${group.intent==='changes'?'checked':''}>请求修改</label></div><p id="intent-description" class="small muted">${group.intent==='changes'?'按评论创建下一版，并运行相关验证。':'只解释原因与依据，不修改或重跑。'}</p><details class="review-context"><summary>评论位置已附带</summary><p>${esc(label(e.candidates,group.base))} → ${esc(label(e.candidates,group.candidate))}<br>${esc(label(e.scenarios,group.scenario))} · 记录 r${esc(group.revision)}</p></details>${formError()}${formStatus()}<div class="form-actions">${configured?'<button class="vg-btn btn" data-action="copy-pending">复制到对话</button><button class="vg-btn btn primary" data-action="dispatch-pending">交给 Agent</button>':'<button class="text-btn configure-agent" data-action="settings">设置自动 Agent</button><button class="vg-btn btn primary" data-action="copy-pending">复制到对话</button>'}</div>`;
  }
  async function savePending(dispatch) {
    if(state.busy)return;
    const group=state.groups.find(g=>g.id===state.groupId);if(!group)return;
    if(!group.comments.length&&!group.summary.trim())return errorInModal(new Error('至少添加一条评论或总体意见。'));
    const expId=group.experiment;
    const body={id:group.id,revision:group.revision,base:group.base,candidate:group.candidate,scenario:group.scenario,intent:group.intent,comments:group.comments.map(c=>({artifact:c.artifact,old_line:c.old_line,new_line:c.new_line,before:c.before,after:c.after,text:c.text})),summary:group.summary};
    if(group.parent_review)body.parent_review=group.parent_review;
    setFormBusy(true);
    let savedReview=null;
    try {
      const review=await api(`/api/experiments/${encodeURIComponent(expId)}/reviews`,body);
      savedReview=review;state.groups=state.groups.filter(g=>g.id!==group.id);if(state.editor?.groupId===group.id)state.editor=null;persist();
      const result=await api(`/api/experiments/${encodeURIComponent(expId)}/reviews/${encodeURIComponent(review.id)}/text`);
      let job=null,error=null;
      if(dispatch) {try{job=await api(`/api/experiments/${encodeURIComponent(expId)}/reviews/${encodeURIComponent(review.id)}/dispatch`,{});}catch(e){error=e;}}
      state.groups=state.groups.filter(g=>g.id!==group.id);if(state.editor?.groupId===group.id)state.editor=null;persist();
      if(dispatch) {
        $('#modal-body').innerHTML=`<div class="notice ${error?'warning':''}">${error?'评论已保存，但 Agent 未确认开始。':'评论已保存，已创建 Agent 任务。'}</div>${error?`<p class="form-error">${esc(error.message)}</p>`:`<p class="small muted">状态：${esc(jobStatusLabel(job))}。执行结果以任务记录和写回内容为准。</p>`}<textarea class="vg-input copy-preview" id="portable-review" readonly aria-label="可复制的 review">${esc(result.text)}</textarea><div class="form-actions"><button class="vg-btn btn" data-action="copy-portable">复制到对话</button><button class="vg-btn btn primary" data-action="close-modal">完成</button></div>`;
      } else {
        let copied=false;try{await navigator.clipboard.writeText(result.text);copied=true;}catch{}
        $('#modal-body').innerHTML=`<div class="notice">${copied?'评论已保存并复制，可以粘贴到对话。':'评论已保存。浏览器未允许自动复制，请选择下方内容复制。'}</div><textarea class="vg-input copy-preview" id="portable-review" readonly aria-label="可复制的 review">${esc(result.text)}</textarea><p class="small muted" style="margin-top:10px">内容包含实验位置、版本、原文和评论。让当前 Agent 按其中的写回命令保存解释或继续实验。</p><div class="form-actions"><button class="vg-btn btn" data-action="copy-portable">再次复制</button><button class="vg-btn btn primary" data-action="close-modal">完成</button></div>`;
        if(!copied){$('#portable-review').focus();$('#portable-review').select();}
      }
      state.modal='review-saved';await refreshSelected();
    } catch(error) {
      if(savedReview){state.modal='review-saved';$('#modal-body').innerHTML=`<div class="notice warning">评论已保存，但交接尚未完成。</div><p class="form-error">${esc(error.message)}</p><div class="form-actions"><button class="vg-btn btn" data-copy-review="${esc(savedReview.id)}">重新复制评论</button><button class="vg-btn btn primary" data-action="close-modal">完成</button></div>`;await refreshSelected();}
      else errorInModal(error);
    }
    finally {setFormBusy(false);}
  }
  async function copyPersistedReview(reviewId) {
    const {text}=await api(endpoint(`/reviews/${encodeURIComponent(reviewId)}/text`));
    try{await navigator.clipboard.writeText(text);toast('已复制评论 及完整位置，可以粘贴到对话。');}
    catch{openModal('copy','复制评论',`<p class="dialog-explanation">浏览器未允许自动复制，请选择下方内容复制。</p><textarea class="vg-input copy-preview" id="portable-review" readonly>${esc(text)}</textarea><div class="form-actions"><button class="vg-btn btn" data-action="copy-portable">复制</button></div>`);$('#portable-review').focus();$('#portable-review').select();}
  }
  function followupReview(reviewId,index) {
    const review=state.experiment.reviews.find(r=>r.id===reviewId),comment=review?.comments?.[index];if(!comment)return;
    if(state.editor?.text?.trim()){toast('请先完成原位置的草稿，再继续追问；草稿仍保留在原位置。');return;}
    const anchor={...comment,experiment:state.experiment.id,revision:review.revision,base:review.base,candidate:review.candidate,scenario:review.scenario};
    const group=ensureGroup(anchor,true);group.parent_review={id:review.id,comment_index:index};group.summary=`继续讨论 Review ${review.id}：\n`;
    const fresh={...anchor,id:id(),text:''};
    state.followLatest=false;state.snapshotReview=review.id;state.base=review.base;state.candidate=review.candidate;state.scenario=review.scenario;state.artifact=comment.artifact;
    state.editor={anchor,groupId:group.id,text:'',commentId:fresh.id};state.tab='diff';persist();renderExperiment();loadDiff().then(()=>{$('#inline-comment')?.focus();toast('继续追问将创建新的评论记录，原讨论和位置会保留。');});
  }
  async function dispatchReview(reviewId,button) {
    if(button){button.disabled=true;button.setAttribute('aria-busy','true');}
    try{const job=await api(endpoint(`/reviews/${encodeURIComponent(reviewId)}/dispatch`),{});toast(`Agent 任务：${jobStatusLabel(job)}。同一 review 不会重复启动。`);await refreshJobs();renderJobs();renderRuns();}
    catch(error){toast(error.message);}finally{if(button){button.removeAttribute('aria-busy');button.disabled=!agentConfigured();}}
  }
  async function refreshConfig() {
    state.config=await api('/api/config');
    const configured=agentConfigured();
    for(const button of $$('[data-dispatch-review]'))button.disabled=!configured||button.getAttribute('aria-busy')==='true';
  }
  async function settingsModal() {
    openModal('settings','设置与版本','<p class="muted">正在读取配置…</p>');
    try {
      await refreshConfig();if(state.modal!=='settings')return;
      const agent=state.config.agent?.backend || state.config.agent_backend;
      $('#modal-body').innerHTML=`<p class="dialog-explanation">连接地址、凭证的环境变量名称及 Agent 通过 CLI 配置。凭证不写入实验，也不在这里显示。</p><dl class="config-list"><dt>工作区</dt><dd><code>${esc(state.config.workspace || '当前工作区')}</code></dd><dt>连接</dt><dd>${profiles().map(p=>`<span class="vg-state badge neu">${esc(p)}</span>`).join(' ') || '尚未配置'}</dd><dt>自动 Agent</dt><dd>${agentConfigured()?esc(agent || '已配置'):'尚未配置；可以复制评论 交接'}</dd></dl><div class="notice"><code>ablation config --help</code><br><span class="muted">查看当前版本支持的连接与 Agent 配置命令。配置后点击“刷新配置”。</span></div><label class="field"><span class="field-label">外观</span><select class="vg-input" id="theme-select"><option value="system" ${!['light','dark'].includes(readStorage('ablation.workbench.theme'))?'selected':''}>跟随系统</option><option value="light" ${readStorage('ablation.workbench.theme')==='light'?'selected':''}>浅色</option><option value="dark" ${readStorage('ablation.workbench.theme')==='dark'?'selected':''}>深色</option></select></label><p class="small muted">自动更新检查可通过 ABLATION_UPDATE_CHECK=0 关闭。更新工具不修改实验历史，也不安装或同步 skills。</p><div class="button-row"><button class="vg-btn btn" data-action="settings">刷新配置</button><button class="vg-btn btn" data-action="updates">版本与 What's New</button></div>${formError()}`;
    }catch(error){errorInModal(error);}
  }
  function updateValues() {
    const u=state.update || {};
    return {current:u.current_version || u.installed_version || u.current || u.version || '未知',latest:u.latest_version || u.latest || '',available:Boolean(u.available || u.update_available || u.status==='available'),message:u.message || u.reason || '',status:u.status || '',command:u.upgrade_command || '',releaseUrl:u.release_url || ''};
  }
  async function refreshUpdateInfo() {
    const request=++updateRequest;
    try {
      const info=await api('/api/update');
      if(request===updateRequest){state.update=info;updateIndicator();}
    } catch {}
  }
  async function checkServerVersion() {
    try {
      const {version}=await api('/api/version');
      if(typeof version!=='string')return;
      if(loadedVersion===null)loadedVersion=version;
      if(version!==loadedVersion){$('#upgrade-version').textContent=version;$('#upgrade-banner').hidden=false;}
    } catch {}
  }
  function startUpdateEvents() {
    if(updateEvents || !window.EventSource)return;
    const source=new EventSource(basePrefix + '/ablation/api/events');
    updateEvents=source;
    source.onopen=()=>{
      if(updateEvents!==source)return;
      checkServerVersion();refreshUpdateInfo();
    };
    source.onmessage=event=>{
      if(updateEvents!==source)return;
      try {if(JSON.parse(event.data).type==='update_available')refreshUpdateInfo();} catch {}
    };
  }
  function stopUpdateEvents() {
    updateEvents?.close();updateEvents=null;
  }
  function updateIndicator() {
    const u=updateValues();$('#update-indicator').hidden=!u.available;$('#update-indicator').textContent=u.available?`更新 ${u.latest || ''}`:'版本信息';
    const seen=readStorage('ablation.workbench.seenVersion');
    if(!u.available && u.current!=='未知' && seen && seen!==u.current){$('#update-indicator').hidden=false;$('#update-indicator').textContent="What's New";state.whatsNew=true;}
    if(!seen && u.current!=='未知')try{localStorage.setItem('ablation.workbench.seenVersion',JSON.stringify(u.current));}catch{}
  }
  async function updatesModal() {
    openModal('updates',"版本与 What's New",'<p class="muted">正在读取版本信息…</p>');
    const results=await Promise.allSettled([api('/api/update'),api('/api/changelog')]);
    if(state.modal!=='updates')return;
    if(results[0].status==='fulfilled')state.update=results[0].value;
    const u=updateValues(),changes=results[1].status==='fulfilled'?results[1].value:null;
    const changelog=typeof changes==='string'?changes:changes?.changelog || changes?.text || changes?.content || '当前安装包未提供更新说明。';
    $('#modal-body').innerHTML=`<dl class="config-list"><dt>当前版本</dt><dd><strong>${esc(u.current)}</strong></dd><dt>可用版本</dt><dd>${esc(u.latest || '尚未确认')}</dd></dl><p class="dialog-explanation">${esc(u.message || (u.available?'有新版可安装。升级前需结束正在运行的实验和 Agent 任务。':(u.status==='up_to_date'||u.status==='checked')?'当前版本已是最新。':'暂未确认有可用更新；本地实验可继续使用。'))}</p>${results[0].status==='rejected'?`<p class="form-error">${esc(results[0].reason.message)}</p>`:''}<h3>What's New</h3><pre class="changelog">${esc(changelog)}</pre>${u.command?`<h3>升级命令</h3><pre>${esc(u.command)}</pre>`:''}${u.releaseUrl?`<p><a href="${esc(u.releaseUrl)}" target="_blank" rel="noopener noreferrer">查看新版发布说明</a></p>`:''}${formError()}${formStatus()}<div class="form-actions"><button class="vg-btn btn" data-action="updates">重新读取</button></div><p class="small muted" style="margin-top:12px">升级完成后需重新启动 GUI。实验与评论保存在工作区。</p>`;
    if(u.current!=='未知')try{localStorage.setItem('ablation.workbench.seenVersion',JSON.stringify(u.current));}catch{}
    state.whatsNew=false;updateIndicator();
  }
  function switchRunView(view) {
    if(!['messages','checks','continuation','raw'].includes(view))return;
    saveDrawerPosition();
    drawerView=view;
    for(const name of ['messages','checks','continuation','raw']) {
      $(`#run-drawer-${name}`).hidden=name!==view;
      $(`#run-drawer-surface .run-drawer-tabs [data-run-view="${name}"]`).setAttribute('aria-selected',String(name===view));
    }
    renderRunDrawer();
    restoreDrawerPosition();
  }
  function saveDrawerPosition() {
    if(!drawerRunId || !$('#run-drawer').open)return;
    const memory=drawerMemory.get(drawerMemoryKey()) || {positions:{}};
    memory.view=drawerView;
    const area=drawerView==='messages'?$('#run-drawer-messages .bf-message-scroll'):$(`#run-drawer-${drawerView}`);
    if(area)memory.positions[drawerView]=area.scrollTop;
    drawerMemory.set(drawerMemoryKey(),memory);
  }
  function restoreDrawerPosition() {
    const view=drawerView,runId=drawerRunId,memory=drawerMemory.get(drawerMemoryKey());
    if(view==='messages' || memory?.positions[view]===undefined)return;
    requestAnimationFrame(()=>{if(runId===drawerRunId&&view===drawerView)$(`#run-drawer-${view}`).scrollTop=memory.positions[view];});
  }
  function setRunPicker(open,focus=false) {
    const picker=$('#run-drawer-picker');
    picker.hidden=!open;
    $('#run-drawer-all').setAttribute('aria-expanded',String(open));
    if(focus)(open?$('[aria-current="true"]',picker):$('#run-drawer-all'))?.focus({preventScroll:true});
  }
  function stopDrawerMotion() {
    drawerAnimations.forEach(animation=>animation.cancel());drawerAnimations=[];
    $$('.run-drawer-outgoing,.run-drawer-backplate',$('#run-drawer')).forEach(sheet=>sheet.remove());
    $$('[data-motion-hidden]',$('#run-drawer')).forEach(label=>label.removeAttribute('data-motion-hidden'));
    $('#run-drawer-surface').style.width='';
  }
  function liveBookmarks() {
    return $$('.run-drawer-spine',$('#run-drawer')).filter(button=>!button.closest('.run-drawer-outgoing,.run-drawer-backplate'));
  }
  function animateRunDrawer() {
    if(matchMedia('(prefers-reduced-motion: reduce)').matches)return;
    const panel=$('#run-drawer-panel'),width=panel.getBoundingClientRect().width;
    drawerAnimations.push(panel.animate([{transform:`translateX(${Math.min(96,width)}px)`},{transform:'translateX(0)'}],{duration:280,easing:'cubic-bezier(.22,.9,.22,1)'}));
  }
  function renderRunStack(batch,run) {
    const stack=$('#run-drawer-stack'),key=`${state.experiment.id}|${run.batch_id || run.id}`;
    if(key!==drawerBatchKey){
      drawerBatchKey=key;stack.replaceChildren();$(':scope > .run-drawer-spine',$('#run-drawer-panel'))?.remove();
    }
    const width=$('#run-drawer').clientWidth;
    const navigationWidth=width>=760?Math.min(360,Math.max(180,batch.length*40+24)):64;
    const panelWidth=Math.min(1040,width-navigationWidth);
    $('#run-drawer').style.setProperty('--run-panel-width',`${panelWidth}px`);
    const statusText=item=>activeStatus(item.status)?'运行中':item.error?'执行错误':item.passed===false?'未通过':item.passed===true?'通过':'未评分';
    for(const [index,item] of batch.entries()){
      const name=item.candidate==='baseline'?'原提示词':label(state.experiment.candidates,item.candidate),context=`${name} · ${label(state.experiment.scenarios,item.scenario)} · 第 ${item.repeat ?? 1} 次 · ${statusText(item)}`;
      let sheet=$$('[data-stack-run]',stack).find(element=>element.dataset.stackRun===item.id);
      if(!sheet){sheet=document.createElement('section');sheet.className='run-drawer-sheet';sheet.dataset.stackRun=item.id;sheet.setAttribute('role','presentation');stack.append(sheet);}
      const selected=item.id===run.id;
      let button=liveBookmarks().find(button=>button.dataset.runDetail===item.id);
      if(!button){button=document.createElement('button');button.className='run-drawer-spine';button.dataset.runDetail=item.id;button.innerHTML=`<span class="spine-number">${index+1}</span><span class="spine-status-dot" aria-hidden="true"></span>`;}
      if(button.parentElement!==sheet)sheet.prepend(button);
      sheet.dataset.visible='true';
      button.id=`run-drawer-bookmark-${item.id}`;button.dataset.bookmarkIndex=index;button.disabled=false;button.title=context;button.setAttribute('aria-label',`回放 ${index+1}：${context}`);button.removeAttribute('role');button.removeAttribute('aria-selected');button.setAttribute('aria-current',selected?'page':'false');button.setAttribute('aria-pressed',String(selected));button.tabIndex=selected?0:-1;
      if(selected)$('#run-drawer-surface').setAttribute('aria-labelledby',button.id);
      $('.spine-status-dot',button).className=`spine-status-dot ${item.passed===false||item.error?'error':item.passed===true?'success':'warning'}`;
    }
    $('#run-drawer-panel').dataset.runId=run.id;
    const all=$('#run-drawer-all');all.textContent=`全部 ${batch.length} 次`;all.hidden=batch.length<2;
    const picker=$('#run-drawer-picker'),markup=batch.map((item,index)=>{
      const name=item.candidate==='baseline'?'原提示词':label(state.experiment.candidates,item.candidate);
      return `<button class="run-picker-item" data-run-detail="${esc(item.id)}" aria-current="${item.id===run.id}" title="${esc(name)}"><span class="run-picker-number">${index+1}</span><span class="run-picker-copy"><strong>${esc(name)}</strong><span>${esc(label(state.experiment.scenarios,item.scenario))} · 第 ${item.repeat ?? 1} 次</span></span>${runBadge(item)}</button>`;
    }).join('');
    if(picker.innerHTML!==markup){const focused=document.activeElement?.closest('.run-picker-item')?.dataset.runDetail;picker.innerHTML=markup;if(focused)$$('[data-run-detail]',picker).find(button=>button.dataset.runDetail===focused)?.focus({preventScroll:true});}
  }
  function renderRunDrawer() {
    if(!$('#run-drawer').open || !drawerRunId)return;
    const run=state.experiment?.runs.find(run=>run.id===drawerRunId);
    if(!run){closeRunDrawer();return;}
    const name=run.candidate==='baseline'?'原提示词':label(state.experiment.candidates,run.candidate);
    const batchKey=run.batch_id || run.id;
    const batch=state.experiment.runs.filter(item=>(item.batch_id || item.id)===batchKey);
    const batchNumber=[...new Set(state.experiment.runs.map(item=>item.batch_id || item.id))].indexOf(batchKey)+1;
    renderRunStack(batch,run);
    $('#run-drawer-title').textContent=name+(run.parent_run_id?' · 续接':'');$('#run-drawer-title').title=name;
    $('#run-drawer-context').textContent=`第 ${batchNumber} 批 · 回放 ${batch.indexOf(run)+1}/${batch.length} · ${label(state.experiment.scenarios,run.scenario)} · 第 ${run.repeat ?? 1} 次 · ${run.id}`;
    $('#run-drawer-context').title=$('#run-drawer-context').textContent;
    $('#run-drawer-meta').innerHTML=`${runBadge(run)}${runMetrics(run).map(value=>`<span>${esc(value)}</span>`).join('')}<time>${esc(formatTime(run.created_at))}</time><div class="run-log-links">${evidenceLinks(run)}</div>${run.error?`<span class="danger-text">${esc(objectMessage(run.error))}</span>`:''}`;
    const reason=globalThis.AblationRunResults.failureSummary(run),failure=$('#run-drawer-failure');
    failure.hidden=!reason;
    failure.innerHTML=reason?`<button class="run-failure-summary" data-run-view="checks"><span>${esc(reason)}</span><span>查看原因</span></button>`:'';
    $('#run-check-count').textContent=(run.checks || []).length;
    const rootId=globalThis.AblationRunResults.ancestry(run,state.experiment.runs)[0].id;
    const continuationCount=state.experiment.runs.filter(item=>(item.root_run_id || item.id)===rootId&&item.parent_run_id).length;
    const continuationBadge=$('#run-continuation-count'),continuationTab=$('.run-drawer-tabs [data-run-view="continuation"]');
    continuationBadge.hidden=continuationCount===0;
    continuationBadge.textContent=continuationCount || '';
    continuationTab.title=continuationCount?`本条回放链包含 ${continuationCount} 次续接`:'本条回放尚无续接';
    continuationTab.setAttribute('aria-label',continuationCount?`续接记录，${continuationCount} 次续接`:'续接记录');
    const signature=JSON.stringify([run.id,run.parent_run_id,run.status,run.completed_at,run.recorded_revision,run.checks,run.error,run.external_evidence,Boolean(run.slim)]);
    const host=$('#run-drawer-messages');
    if(drawerView==='messages' && host.dataset.signature!==signature) {
      globalThis.AblationMessages.clear();host.replaceChildren();
      if (run.slim) {
        host.innerHTML = '<p class="muted-empty">正在加载回放详情…</p>';
      } else {
        globalThis.AblationMessages.mount(host,run,{scrollTop:drawerTargetTool===undefined?drawerMemory.get(drawerMemoryKey())?.positions.messages:undefined,targetTool:drawerTargetTool});
        drawerTargetTool=undefined;
      }
      host.dataset.signature=signature;
    }
    if(drawerView==='checks' && $('#run-drawer-checks').dataset.signature!==signature) {
      $('#run-drawer-checks').innerHTML=`${globalThis.AblationRunResults.renderChecks(run)}<h3>外部证据</h3>${evidenceLinks(run) || '<p class="small muted">未关联外部日志。</p>'}`;
      $('#run-drawer-checks').dataset.signature=signature;
    }
    if(drawerView==='continuation') {
      $('#run-drawer-continuation').innerHTML=globalThis.AblationRunResults.renderContinuation(run,state.experiment.runs);
    }
    if(drawerView==='raw' && $('#run-drawer-raw').dataset.signature!==signature) {
      $('#run-drawer-raw').innerHTML=run.slim ? '<p class="muted-empty">正在加载完整 JSON…</p>' : `<pre class="run-raw-json">${esc(json(run))}</pre>`;
      $('#run-drawer-raw').dataset.signature=signature;
    }
    if (run.slim || (run.parent_run_id && state.experiment.runs.find(r => r.id === run.parent_run_id)?.slim)) {
      ensureRunLoaded(run.id);
    }
  }
  function runDetails(runId,view,{focus=true}={}) {
    if(!state.experiment?.runs.some(run=>run.id===runId))return;
    const changed=drawerRunId!==runId,opening=!$('#run-drawer').open,pickerWasOpen=!$('#run-drawer-picker').hidden;
    if(!changed&&!opening&&!view){
      setRunPicker(false);
      if(focus)(pickerWasOpen?$('#run-drawer-all'):liveBookmarks().find(button=>button.dataset.runDetail===runId))?.focus({preventScroll:true});
      return;
    }
    stopDrawerMotion();
    saveDrawerPosition();
    setRunPicker(false);
    if(changed) {
      globalThis.AblationMessages.clear();$('#run-drawer-messages').replaceChildren();
      delete $('#run-drawer-messages').dataset.signature;
      delete $('#run-drawer-raw').dataset.signature;
    }
    if(!$('#run-drawer').open){const run=state.experiment.runs.find(item=>item.id===runId);drawerReturnBatch=run.batch_id || run.id;}
    drawerRunId=runId;
    if(!$('#run-drawer').open)$('#run-drawer').showModal();
    drawerView=view || drawerMemory.get(drawerMemoryKey())?.view || 'messages';
    for(const name of ['messages','checks','continuation','raw']) {
      $(`#run-drawer-${name}`).hidden=name!==drawerView;
      $(`#run-drawer-surface .run-drawer-tabs [data-run-view="${name}"]`).setAttribute('aria-selected',String(name===drawerView));
    }
    renderRunDrawer();restoreDrawerPosition();
    ensureRunLoaded(runId);
    if(opening)animateRunDrawer();
    if(!opening&&focus)(pickerWasOpen?$('#run-drawer-all'):liveBookmarks().find(button=>button.dataset.runDetail===runId))?.focus({preventScroll:true});
    const run=state.experiment.runs.find(item=>item.id===runId);
    $$('.run-batch-open').forEach(button=>button.setAttribute('aria-current',String(button.closest('[data-batch-group]').dataset.batchGroup===(run.batch_id || run.id))));
  }
  function closeRunDrawer() { if($('#run-drawer').open){saveDrawerPosition();stopDrawerMotion();setRunPicker(false);$('#run-drawer').close();} }
  async function refreshJobs() { const result=await api('/api/jobs');state.jobs=result.jobs || []; }
  async function refreshSelected() {
    if(!state.experiment)return;
    const expId=state.experiment.id;
    const results=await Promise.allSettled([api(`/api/experiments/${encodeURIComponent(expId)}?slim=1`),api('/api/jobs')]);
    if(expId!==state.experiment?.id)return;
    if(results[1].status==='fulfilled')state.jobs=results[1].value.jobs || [];
    if(results[0].status==='fulfilled')state.experiment=hydrateCachedRuns(results[0].value);
    renderExperiment();await loadDiff();
  }
  async function poll() {
    if(pollRunning||document.hidden||state.busy)return;
    if(document.body.classList.contains('history-open')&&Date.now()-lastListAt>10000)refreshList().catch(()=>{});
    pollRunning=true;
    try {
      const experiment=state.experiment,sequence=state.requestSequence;
      const results=await Promise.allSettled([
        api('/api/jobs'),
        experiment?api(`/api/experiments/${encodeURIComponent(experiment.id)}?revision=${encodeURIComponent(experiment.revision)}&slim=1`):Promise.resolve(null)
      ]);
      if(sequence!==state.requestSequence||experiment?.id!==state.experiment?.id)return;
      if(results[0].status==='fulfilled') {
        const jobs=results[0].value.jobs || [],signature=JSON.stringify(jobs);
        if(signature!==state.lastJobs){state.jobs=jobs;state.lastJobs=signature;if(state.experiment){renderJobs();if(!editing())renderRuns();else state.deferred=true;}}
      }
      const latest=results[1].status==='fulfilled'?results[1].value:null;
      if(latest?.id===experiment?.id&&latest?.revision>state.experiment?.revision){state.experiment=hydrateCachedRuns(latest);renderRunMatrix();renderRunLogFeed();if(editing())state.deferred=true;else{renderExperiment();await loadDiff();}}
    } finally {pollRunning=false;}
  }
  async function createDemo(button) {
    if(button)button.disabled=true;
    try{const e=await api('/api/demo',{});closeModal();await selectExperiment(e.id);toast('已创建合成示例；未调用模型，响应页会明确显示未运行。');}
    catch(error){if(state.modal)errorInModal(error);else globalStatus(error.message);}finally{if(button)button.disabled=false;}
  }

  document.addEventListener('click', async event => {
    const line=event.target.closest('[data-line-side]');
    if(line&&!event.metaKey&&!event.ctrlKey&&!event.altKey){event.preventDefault();selectDiffLine(line.dataset.lineSide,Number(line.dataset.line),event.shiftKey);return;}
    const button=event.target.closest('button');if(!button||button.disabled)return;
    const action=button.dataset.action;
    try {
      if(!$('#run-drawer-picker').hidden&&!$('#run-drawer-picker').contains(button)&&action!=='toggle-run-picker'&&!button.dataset.runDetail)setRunPicker(false);
      if(button.dataset.selectExperiment){const wasOpen=document.body.classList.contains('history-open');closeModal();setHistoryOpen(false);await selectExperiment(button.dataset.selectExperiment);if(wasOpen)$('#main').focus({preventScroll:true});return;}
      if(button.hasAttribute('data-label-filter')){activeLabelFilter = activeLabelFilter === button.dataset.labelFilter ? '' : button.dataset.labelFilter; renderSessions(); return;}
      if(button.dataset.viewCandidate){viewCandidateVersion(button.dataset.viewCandidate);renderExperiment();await loadDiff();return;}
      if(button.dataset.tab){if(button.dataset.tab==='diff'){showLatestCandidate();renderExperiment();await loadDiff();}else switchTab(button.dataset.tab);return;}
      if(button.dataset.artifact){clearLineAnchor();state.snapshotReview=null;state.artifact=button.dataset.artifact;state.expanded=false;renderExperiment();await loadDiff();return;}
      if(button.dataset.grouping){state.grouping=button.dataset.grouping;persist();renderDiff();return;}
      if(button.dataset.layout){state.layout=button.dataset.layout;persist();$$('[data-layout]').forEach(el=>el.setAttribute('aria-pressed',String(el===button)));renderDiff();return;}
      if(button.hasAttribute('data-plus')){openComment(Number(button.dataset.plus));return;}
      if(button.dataset.editComment){editComment(button.dataset.group,button.dataset.editComment);return;}
      if(button.dataset.deleteComment){deleteComment(button.dataset.group,button.dataset.deleteComment);return;}
      if(button.dataset.copyReview){await copyPersistedReview(button.dataset.copyReview);return;}
      if(button.dataset.dispatchReview){await dispatchReview(button.dataset.dispatchReview,button);return;}
      if(button.dataset.followupReview){followupReview(button.dataset.followupReview,Number(button.dataset.commentIndex));return;}
      if(button.dataset.jumpReview){const review=state.experiment.reviews.find(r=>r.id===button.dataset.jumpReview),comment=review?.comments?.[Number(button.dataset.commentIndex)];if(review&&comment){state.followLatest=false;state.snapshotReview=review.id;state.base=review.base;state.candidate=review.candidate;state.scenario=review.scenario;state.artifact=comment.artifact;state.tab='diff';renderExperiment();await loadDiff();toast('已打开审阅时的原文与评论位置。');}return;}
      if(button.dataset.replyReview){const form=$$('[data-reply-form]').find(f=>f.dataset.replyForm===button.dataset.replyReview);form.hidden=!form.hidden;state.replyOpen=form.hidden?null:button.dataset.replyReview;if(!form.hidden)$('textarea',form).focus();return;}
      if(button.dataset.cancelJob){button.disabled=true;const job=await api(`/api/jobs/${encodeURIComponent(button.dataset.cancelJob)}/cancel`,{});toast(`停止请求已提交：${jobStatusLabel(job)}。正在进行的网络请求可能需等待返回。`);await refreshJobs();renderJobs();renderRuns();return;}
      if(button.dataset.runDetail){runDetails(button.dataset.runDetail,button.dataset.runInitialView);return;}
      if(button.hasAttribute('data-run-check-output')){
        saveDrawerPosition();drawerTargetTool=button.dataset.checkTool;
        globalThis.AblationMessages.clear();$('#run-drawer-messages').replaceChildren();delete $('#run-drawer-messages').dataset.signature;
        switchRunView('messages');return;
      }
      if(button.dataset.runView){switchRunView(button.dataset.runView);return;}
      switch(action) {
        case 'toggle-run-picker':setRunPicker($('#run-drawer-picker').hidden,true);break;
        case 'latest-candidate':showLatestCandidate();renderExperiment();await loadDiff();break;
        case 'close-run-drawer':closeRunDrawer();break;
        case 'toggle-history': {
          const open=!document.body.classList.contains('history-open');
          setHistoryOpen(open);
          if(open){$('#session-search').focus();if(Date.now()-lastListAt>10000)await refreshList();}
          break;
        }
        case 'refresh-sessions': await refreshList();break;
        case 'experiments': await experimentsModal();break;
        case 'import':importModal();break;
        case 'demo':await createDemo(button);break;
        case 'candidate':candidateModal();break;
        case 'edit-prompt-files':promptFilesModal();break;
        case 'scenario':scenarioModal();break;
        case 'run':runModal();break;
        case 'review':openReview();break;
        case 'settings':await settingsModal();break;
        case 'experiment-details':experimentDetails();break;

        case 'updates':await updatesModal();break;
        case 'inherit-llm': {
          button.disabled = true;
          state.config = await api('/api/config/inherit-llm', {});
          toast('已复用公共工作区翻译模型配置，正在翻译…');
          renderDiff();
          translation.retryAuto();
          break;
        }
        case 'reload-ui':persist();location.reload();break;
        case 'close-modal':closeModal();break;
        case 'retry-diff':await loadDiff();break;
        case 'expand-diff':state.expanded=true;renderDiff();break;
        case 'add-comment':addComment();break;
        case 'cancel-comment':state.editor=null;persist();renderDiff();break;
        case 'copy-pending':await savePending(false);break;
        case 'dispatch-pending':await savePending(true);break;
        case 'copy-portable': {const area=$('#portable-review');try{await navigator.clipboard.writeText(area.value);toast('已复制，可以粘贴到对话。');}catch{area.focus();area.select();toast('请使用系统复制快捷键复制已选内容。');}break;}
        case 'copy-line-link': {try{await navigator.clipboard.writeText(location.href);toast('已复制行链接，可以粘贴到对话。');}catch{openModal('copy','复制行链接',`<textarea id="portable-review" class="vg-input copy-preview" readonly>${esc(location.href)}</textarea><div class="form-actions"><button class="vg-btn btn" data-action="copy-portable">复制</button></div>`);}break;}
        case 'copy-artifact': {try{await navigator.clipboard.writeText(json(state.diff?.after) || '');toast('已复制右侧内容。');}catch{openModal('copy','复制右侧内容',`<textarea id="portable-review" class="vg-input copy-preview" readonly>${esc(json(state.diff?.after) || '')}</textarea><div class="form-actions"><button class="vg-btn btn" data-action="copy-portable">复制</button></div>`);}break;}
        case 'upgrade': {setFormBusy(true);try{const result=await api('/api/upgrade',{});$('#form-status').textContent=objectMessage(result.message || result.output || result.status || result);if(result.success||result.status==='completed')$('#form-status').textContent+='\n请重新启动 GUI，再核对安装版本。';}catch(error){errorInModal(error);}finally{setFormBusy(false);}break;}
      }
    } catch(error) {if(state.modal)errorInModal(error);else toast(error.message);}
  });
  document.addEventListener('input', event => {
    const target=event.target;
    if(target.id==='session-search'){sessionQuery=target.value;renderSessions();}
    const replyForm=target.closest('[data-reply-form]');if(replyForm&&target.matches('textarea')){state.replyDrafts[state.experiment.id+'/'+replyForm.dataset.replyForm]=target.value;persist();}
    if(target.id==='inline-comment'&&state.editor){state.editor.text=target.value;persist();}
    if(target.id==='review-summary'){const group=state.groups.find(g=>g.id===state.groupId);if(group){group.summary=target.value;persist();}}
    if(target.id==='run-repeats')$('#run-estimate').textContent=`共 ${[...new Set([state.base,state.candidate])].length*Math.max(1,Number(target.value)||1)} 次模型请求。重复运行不等于统计上的稳定性证明。`;
  });
  document.addEventListener('change', async event => {
    const target=event.target;

    if(target.id==='review-group'){state.groupId=target.value;renderReviewModal();}
    if(target.name==='review-intent'){const group=state.groups.find(g=>g.id===state.groupId);if(group){group.intent=target.value;persist();$('#intent-description').textContent=group.intent==='changes'?'按评论创建下一版，并运行相关验证。':'只解释原因与依据，不修改或重跑。';}}
    if(target.id==='theme-select'){try{localStorage.setItem('ablation.workbench.theme',JSON.stringify(target.value));}catch{}window.dispatchEvent(new Event('ablation-theme-change'));}
    if(target.id==='import-kind'){const kind=target.value;$('#import-url-field').hidden=kind==='bundle';$('#import-profile-field').hidden=kind==='bundle';$('#import-response-field').hidden=kind!=='request';}
    if(target.id==='import-file'&&target.files[0]){try{const file=target.files[0];if(file.size>32*1024*1024)throw new Error('文件超过 32 MB，请使用 CLI 导入。');const text=await file.text();JSON.parse(text);$('#import-json').value=text;$('#import-file-status').textContent=`已读取 ${file.name}（${Math.ceil(file.size/1024)} KB）`;}catch(error){errorInModal(error);}}
  });
  document.addEventListener('submit', async event => {
    const form=event.target;if(!form.matches('form'))return;event.preventDefault();if(state.busy)return;
    const data=new FormData(form);
    if(form.dataset.replyForm){const textarea=$('textarea',form),button=$('[type=submit]',form);button.disabled=true;try{await api(endpoint(`/reviews/${encodeURIComponent(form.dataset.replyForm)}/replies`),{text:data.get('text'),author:'user'});textarea.value='';delete state.replyDrafts[state.experiment.id+'/'+form.dataset.replyForm];state.replyOpen=null;persist();await refreshSelected();toast('回复已保存；未启动 Agent 或 replay。');}catch(error){toast(error.message);}finally{button.disabled=false;}return;}
    setFormBusy(true);
    try {
      let experiment;
      if(form.id==='import-form') {
        const kind=data.get('kind'),raw=data.get('data').trim(),url=data.get('url')?.trim();
        if(raw&&url&&kind!=='bundle')throw new Error('JSON 地址或记录 ID 与 JSON 内容请只填写一项。');
        if(kind==='bundle'){if(!raw)throw new Error('请选择或粘贴实验包 JSON。');experiment=await api('/api/import-bundle',JSON.parse(raw));}
        else {
          const source={kind};if(raw)source.data=JSON.parse(raw);else if(url)source[/^https?:\/\//i.test(url)?'url':'ref']=url;else throw new Error('请提供 JSON 数据、JSON 地址或记录 ID。');
          if(data.get('profile'))source.profile=data.get('profile');
          if(kind==='request'&&data.get('response')?.trim())source.response=JSON.parse(data.get('response'));
          experiment=await api('/api/import',{source,title:data.get('title')});
        }
        state.busy=false;closeModal();await selectExperiment(experiment.id);toast('数据已导入。左侧为原始请求，右侧为修改后的内容。');
      } else if(form.id==='candidate-form') {
        experiment=await api(endpoint('/candidates'),{label:data.get('label'),parent:data.get('parent'),rationale:data.get('rationale'),patch:parseArray(data.get('patch'),'JSON Patch')});
        state.experiment=experiment;showLatestCandidate();state.busy=false;closeModal();renderExperiment();await loadDiff();toast('候选已保存；尚未运行模型。');
      } else if(form.id==='prompt-files-form') {
        const parent=state.experiment.candidates.find(item=>item.id===form.dataset.parent);
        if(!parent?.prompt_files)throw new Error('找不到源候选。');
        const files=parent.prompt_files.map((file,index)=>{
          const edited=data.get(`file-${index}`);
          return edited===file.after.replace(/\r\n?/g,'\n')?file:{...file,after:edited};
        });
        experiment=await api(endpoint('/candidates'),{label:data.get('label'),parent:parent.id,rationale:data.get('rationale'),patch:[],prompt_files:files});
        state.experiment=experiment;showLatestCandidate();state.busy=false;closeModal();renderExperiment();await loadDiff();toast('已保存并切到最新候选。');
      } else if(form.id==='scenario-form') {
        experiment=await api(endpoint('/scenarios'),{label:data.get('label'),description:data.get('description'),origin:'synthetic',patch:parseArray(data.get('patch'),'输入 JSON Patch'),checks:parseArray(data.get('checks'),'响应断言')});
        state.experiment=experiment;state.scenario=experiment.scenarios.at(-1).id;state.artifact='changes';state.tab='diff';state.busy=false;closeModal();renderExperiment();await loadDiff();toast('人工构造场景已保存；尚未运行模型。');
      } else if(form.id==='run-form') {
        const repeats=Number(data.get('repeats'));if(!Number.isInteger(repeats)||repeats<1||repeats>10)throw new Error('运行次数需为 1 到 10 的整数。');
        const job=await api(endpoint('/run'),{candidates:[...new Set([state.base,state.candidate])],scenarios:[state.scenario],repeats,profile:data.get('profile')});
        state.busy=false;closeModal();await refreshJobs();renderJobs();renderRuns();toast(`Replay 任务已创建：${jobStatusLabel(job)}。`);
      }
    } catch(error){errorInModal(error instanceof SyntaxError?new Error('JSON 格式不正确，请检查内容后重试。'):error);}
    finally{setFormBusy(false);}
  });
  $('#run-drawer').addEventListener('close',()=>{
    if($('#run-drawer').open)return;
    stopDrawerMotion();setRunPicker(false);
    globalThis.AblationMessages.clear();$('#run-drawer-messages').replaceChildren();
    delete $('#run-drawer-messages').dataset.signature;
    drawerRunId=null;
    $$('.run-batch-open').forEach(button=>button.setAttribute('aria-current','false'));
    $$('.run-batch-open').find(button=>button.closest('[data-batch-group]')?.dataset.batchGroup===drawerReturnBatch)?.focus({preventScroll:true});
  });
  $('#run-drawer').addEventListener('cancel',event=>{
    if(!$('#run-drawer-picker').hidden){event.preventDefault();setRunPicker(false,true);return;}
    saveDrawerPosition();
  });
  $('#run-drawer-stack').addEventListener('pointerover',event=>{
    if(event.pointerType==='touch' || !$('#run-drawer-picker').hidden)return;
    const button=event.target.closest('.run-drawer-spine');
    if(!button || button.contains(event.relatedTarget) || button.dataset.runDetail===drawerRunId)return;
    runDetails(button.dataset.runDetail,undefined,{focus:false});
  });
  $('#run-drawer-stack').addEventListener('wheel',event=>{
    if(event.ctrlKey || !event.deltaY)return;
    const area=drawerView==='messages'?$('#run-drawer-messages .bf-message-scroll'):$(`#run-drawer-${drawerView}`);
    if(!area)return;
    event.preventDefault();
    // Notify the Messages view to stop following output while the user reads.
    area.dispatchEvent(new WheelEvent('wheel',{deltaY:event.deltaY,bubbles:true}));
    const unit=event.deltaMode===1?16:event.deltaMode===2?area.clientHeight:1;
    area.scrollBy({top:event.deltaY*unit,behavior:'instant'});
  },{passive:false});
  $('#run-drawer').addEventListener('click',event=>{
    if(event.target!==$('#run-drawer'))return;
    closeRunDrawer();
  });
  $('.run-drawer-tabs').addEventListener('keydown',event=>{
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    const tabs=$$('#run-drawer-surface .run-drawer-tabs [data-run-view]'),current=tabs.indexOf(document.activeElement);
    if(current<0)return;
    event.preventDefault();
    const next=event.key==='Home'?0:event.key==='End'?tabs.length-1:(current+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;
    tabs[next].focus();switchRunView(tabs[next].dataset.runView);
  });
  $('#run-drawer').addEventListener('keydown',event=>{
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    if(!event.target.closest('.run-drawer-spine')||event.target.closest('.run-drawer-outgoing,.run-drawer-backplate'))return;
    const tabs=liveBookmarks().sort((a,b)=>Number(a.dataset.bookmarkIndex)-Number(b.dataset.bookmarkIndex)),current=tabs.indexOf(document.activeElement);
    if(current<0)return;
    event.preventDefault();
    const next=event.key==='Home'?0:event.key==='End'?tabs.length-1:(current+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;
    runDetails(tabs[next].dataset.runDetail);
  });
  $('#run-drawer-picker').addEventListener('keydown',event=>{
    if(!['ArrowUp','ArrowDown','Home','End'].includes(event.key))return;
    const items=$$('[data-run-detail]',$('#run-drawer-picker')),current=items.indexOf(document.activeElement);
    if(current<0)return;
    event.preventDefault();
    const next=event.key==='Home'?0:event.key==='End'?items.length-1:(current+(event.key==='ArrowDown'?1:-1)+items.length)%items.length;
    items[next].focus();
  });
  let drawerResizeFrame;
  window.addEventListener('resize',()=>{
    cancelAnimationFrame(drawerResizeFrame);
    drawerResizeFrame=requestAnimationFrame(()=>{if($('#run-drawer').open){stopDrawerMotion();renderRunDrawer();}});
  });
  window.addEventListener('ablation-image-preview',event=>{
    const src=event.detail?.src;
    if($('#run-drawer').open && typeof src==='string' && /^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(src))openModal('image','截图原图',`<img class="run-image-full" src="${esc(src)}" alt="消息中的完整截图">`,true);
  });
  $('#modal').addEventListener('cancel',event=>{if(state.busy){event.preventDefault();return;}state.modal=null;});
  $('#modal').addEventListener('close',()=>{state.modal=null;if(state.deferred){state.deferred=false;renderExperiment();loadDiff();}});
  document.addEventListener('focusout',()=>setTimeout(()=>{if(state.deferred&&!editing()){state.deferred=false;renderExperiment();loadDiff();}},0));
  $('#diff-selectors')?.addEventListener('change', async event => {
    const select = event.target.closest('select[data-diff-select]');
    if (!select) return;
    if (select.dataset.diffSelect === 'candidate') {
      const next = select.value;
      if (!next || next === state.candidate) return;
      viewCandidateVersion(next, {preserveScenario: true});
      renderExperiment();
      await loadDiff();
    } else if (select.dataset.diffSelect === 'scenario') {
      const next = select.value;
      if (!next || next === state.scenario) return;
      clearLineAnchor();
      state.snapshotReview = null;
      state.scenario = next;
      state.expanded = false;
      updateCandidateURL(true);
      renderExperiment();
      await loadDiff();
    }
  });
  window.addEventListener('hashchange',()=>{restoreLineAnchor();if(state.experiment){switchTab('diff');renderExperiment();loadDiff();}});
  window.addEventListener('popstate',()=>{const exp=new URL(location.href).searchParams.get('experiment');if(exp)selectExperiment(exp,false);});
  window.addEventListener('beforeunload',()=>persist());
  window.addEventListener('pagehide',()=>{persist();stopUpdateEvents();stopDrawerMotion();});
  window.addEventListener('pageshow',event=>{if(event.persisted)startUpdateEvents();});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)poll();});

  async function boot() {
    const requested=new URL(location.href).searchParams.get('experiment');
    const selection=requested?selectExperiment(requested,false):refreshList().then(experiments=>{
      if(experiments.length)return selectExperiment(experiments[0].id);
      $('#empty-state').hidden=false;
    }).catch(error=>{
      $('#empty-state').hidden=false;
      globalStatus(`无法读取工作区：${error.message}`);
    });
    const startup=Promise.allSettled([
      refreshConfig().then(()=>{if(state.diff)renderDiff();}),
      refreshJobs().then(()=>{if(state.experiment){renderJobs();if(!editing())renderRuns();}}),
      refreshUpdateInfo(),
      checkServerVersion()
    ]).then(startUpdateEvents);
    await selection;
    setInterval(poll,2500);
    await startup;
    if(state.whatsNew&&!state.modal)await updatesModal();
  }

function evidenceLinks(run) {
  const items=run.external_evidence || [];
  const link=(url,label)=>{
    try {
      const parsed=new URL(url);
      if (!['http:','https:'].includes(parsed.protocol) || parsed.username || parsed.password) return '';
      return `<a href="${esc(parsed.href)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`;
    } catch { return ''; }
  };
  return items.map(item=>`<div class="small">${item.url?link(item.url,item.platform+' 详情'):esc(item.platform)}${item.batch_url?' · '+link(item.batch_url,'日志列表'):''}<span class="muted"> · ${esc(item.status==='available'?(item.url?'已关联':'已取得记录 ID，缺少详情链接'):item.status==='linked'?'查看入口，记录未核实':'待关联')}</span>${item.error?`<p class="muted">${esc(item.error)}</p>`:''}</div>`).join('');
}

  boot().catch(error=>globalStatus(error.message));
})();
