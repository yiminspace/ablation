// Offline Playwright verification for GUI optimizations: selectors, run matrix, labels, deep links, lazy run loading, and LLM fallback UX.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const web = path.resolve(__dirname, '../src/ablation_workbench/web');

const slimExperiment = {
  id: 'exp_opt',
  title: 'TASK-101 · 提示词与场景优化',
  revision: 3,
  created_at: '2026-12-04T06:00:00Z',
  updated_at: '2026-12-04T06:30:00Z',
  labels: {ticket: 'TASK-101', pr: '42'},
  baseline: {hash: 'fixture'},
  source: {kind: 'request'},
  reviews: [],
  slim: true,
  candidates: [
    {id: 'baseline', label: 'Baseline'},
    {id: 'cand_v1', label: 'v1 放宽条件', rationale: 'Relax condition for fixture scenario'},
    {id: 'cand_v2', label: 'v2 收窄范围', rationale: 'Narrow scope'},
  ],
  scenarios: [
    {id: 'original', label: '原始场景'},
    {id: 'scen_alt', label: '扩展场景'},
  ],
  runs: [
    {id: 'run_1', batch_id: 'b1', candidate: 'baseline', scenario: 'original', repeat: 1, status: 'completed', passed: false, checks: [{kind: 'text', passed: false, expected: 'ok', actual: 'fail'}], created_at: '2026-12-04T06:10:00Z', elapsed_ms: 820, slim: true, model: 'gpt-test', tokens: 100, tool_calls: []},
    {id: 'run_2', batch_id: 'b1', candidate: 'cand_v2', scenario: 'original', repeat: 1, status: 'completed', passed: true, checks: [{kind: 'text', passed: true}], created_at: '2026-12-04T06:11:00Z', elapsed_ms: 750, slim: true, model: 'gpt-test', tokens: 110, tool_calls: []},
    {id: 'run_3', batch_id: 'b2', candidate: 'cand_v2', scenario: 'scen_alt', repeat: 1, status: 'completed', passed: true, checks: [{kind: 'text', passed: true}], created_at: '2026-12-04T06:12:00Z', elapsed_ms: 690, slim: true, model: 'gpt-test', tokens: 95, tool_calls: []},
  ],
};

const fullRuns = {
  run_1: {...slimExperiment.runs[0], slim: false, request: {model: 'gpt-test', instructions: 'Base prompt', input: 'Fixture input'}, response: {model: 'gpt-test', output: [{type: 'message', role: 'assistant', content: [{type: 'output_text', text: 'Failed on fixture input'}]}]}},
  run_2: {...slimExperiment.runs[1], slim: false, request: {model: 'gpt-test', instructions: 'v2 prompt', input: 'Fixture input'}, response: {model: 'gpt-test', output: [{type: 'message', role: 'assistant', content: [{type: 'output_text', text: 'Passed cleanly'}]}]}},
  run_3: {...slimExperiment.runs[2], slim: false, request: {model: 'gpt-test', instructions: 'v2 prompt', input: 'Alternate input'}, response: {model: 'gpt-test', output: [{type: 'message', role: 'assistant', content: [{type: 'output_text', text: 'Handled alternate'}]}]}},
};

const otherExperiment = {
  id: 'exp_other',
  title: 'TASK-102 · 回归对照',
  revision: 1,
  created_at: '2026-12-03T08:00:00Z',
  labels: {ticket: 'TASK-102'},
  run_count: 2,
  passed_run_count: 2,
  failed_run_count: 0,
};

let browser, server;
let lazyRunFetches = [];
let translationStreamCalls = 0;
let llmConfigured = false;

(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const route = url.pathname.replace(/^\/ablation/, '');
    const json = value => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); };

    if (route === '/api/experiments') {
      return json({
        experiments: [
          {id: slimExperiment.id, title: slimExperiment.title, revision: slimExperiment.revision, created_at: slimExperiment.created_at, labels: slimExperiment.labels, run_count: 3, passed_run_count: 2, failed_run_count: 1},
          otherExperiment,
        ],
      });
    }
    if (route === '/api/experiments/exp_opt') return json(slimExperiment);
    const runMatch = /^\/api\/experiments\/exp_opt\/runs\/(.+)$/.exec(route);
    if (runMatch) {
      lazyRunFetches.push(runMatch[1]);
      return json(fullRuns[runMatch[1]]);
    }
    if (route === '/api/experiments/exp_opt/diff') {
      const cand = url.searchParams.get('candidate') || 'cand_v2';
      const scen = url.searchParams.get('scenario') || 'original';
      return json({
        rows: [{old_line: 1, new_line: 1, before: 'Old rule', after: `New rule (${cand} / ${scen})`, kind: 'replace'}],
        artifact: url.searchParams.get('artifact') || 'changes',
        base_label: 'Baseline',
        candidate_label: cand,
        notes: [],
      });
    }
    if (route === '/api/experiments/exp_opt/translation') {
      return json({id: 'tr_1', rows: [{id: 'row_0', before: 'Old rule', after: 'New rule'}], translations: [], drafts: [], tasks: [], busy: false});
    }
    if (route === '/api/experiments/exp_opt/translation/stream') {
      translationStreamCalls++;
      res.setHeader('Content-Type', 'text/event-stream');
      res.end('data: {"type":"complete","session":{"id":"tr_1","rows":[{"id":"row_0","before":"Old rule","after":"New rule"}],"translations":[{"id":"row_0","before":"旧规则","after":"新规则"}],"drafts":[],"tasks":[],"busy":false}}\n\n');
      return;
    }
    if (route === '/api/config') {
      return json({profiles: {}, agent: {configured: false}, llm: {configured: llmConfigured, default_available: !llmConfigured}, workspace: '/tmp/ws'});
    }
    if (route === '/api/config/inherit-llm' && req.method === 'POST') {
      llmConfigured = true;
      return json({profiles: {}, agent: {configured: false}, llm: {configured: true, model: 'translator-1', default_available: false}, workspace: '/tmp/ws'});
    }
    if (route === '/api/jobs') return json({jobs: []});
    if (route === '/api/update') return json({current: '0.11.0', status: 'up_to_date'});
    if (route === '/api/version') return json({version: '0.11.0'});
    const target = path.resolve(web, route === '/' ? 'index.html' : route.slice(1));
    if (!target.startsWith(web + path.sep) || !fs.existsSync(target)) { res.writeHead(404); return res.end(); }
    res.setHeader('Content-Type', ({'.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html'})[path.extname(target)] || 'text/plain');
    res.end(fs.readFileSync(target));
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/ablation/`;
  browser = await chromium.launch({headless: true});
  const page = await browser.newPage();
  const errors = [];
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));

  // 1. Open with ?tab=runs deep link -> verify matrix + lazy run loading
  await page.goto(`${base}?experiment=exp_opt&tab=runs`);
  await page.locator('#run-matrix .run-matrix-grid').waitFor();
  assert.equal(await page.locator('#runs-view').isVisible(), true);
  assert.equal(await page.locator('#experiment-labels .label-pill').count(), 2);
  assert.equal(await page.locator('#run-matrix .matrix-cell').count(), 3);

  // Click a matrix cell -> drawer opens and lazy-fetches /runs/run_1
  await page.locator('#run-matrix .matrix-cell.error').click();
  await page.locator('#run-drawer[open]').waitFor();
  await page.waitForFunction(() => document.querySelector('#run-drawer-messages')?.textContent?.includes('Failed on fixture input') || document.querySelector('#run-drawer-checks')?.textContent?.includes('未通过'));
  assert(lazyRunFetches.includes('run_1'), 'Expected lazy fetch for run_1');
  await page.keyboard.press('Escape');

  // 2. Switch to diff tab -> verify inline candidate/scenario selectors & calm unconfigured LLM notice
  await page.locator('.page-tab[data-tab="diff"]').click();
  await page.locator('#diff-version-select').waitFor();
  await page.locator('#diff-scenario-select').waitFor();
  await page.locator('[data-action="inherit-llm"]').waitFor();
  assert.equal(translationStreamCalls, 0, 'Should not auto-fire translation when llm is unconfigured');

  // Switch candidate & scenario via inline selectors
  await page.locator('#diff-version-select').selectOption('cand_v1');
  await page.locator('#diff-file .diff-row').getByText('cand_v1').first().waitFor();
  await page.locator('#diff-scenario-select').selectOption('scen_alt');
  await page.locator('#diff-file .diff-row').getByText('scen_alt').first().waitFor();

  // Click inherit-llm -> copies config and triggers translation
  await page.locator('[data-action="inherit-llm"]').click();
  await page.locator('#diff-file').getByText('新规则').waitFor();
  assert.equal(translationStreamCalls, 1);

  // 3. Open sidebar -> verify label pills and label filtering
  await page.getByRole('button', {name: '展开会话历史', exact: true}).click();
  await page.locator('#session-label-filters [data-label-filter="ticket=TASK-101"]').waitFor();
  assert.equal(await page.locator('#session-list .session-entry').count(), 2);
  await page.locator('#session-label-filters [data-label-filter="ticket=TASK-101"]').click();
  assert.equal(await page.locator('#session-list .session-entry').count(), 1);

  assert.deepEqual(errors, []);
  console.log('browser_optimizations OK');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  await browser?.close();
  server?.close();
});
