'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const workflow = fs.readFileSync(path.join(__dirname, 'pr-risk-classifier.md'), 'utf8').replace(/\r\n/g, '\n');
const scriptMarker = '        script: |\n';
const scriptStart = workflow.indexOf(scriptMarker);
assert.notEqual(scriptStart, -1, 'workflow should have a pre-activation script');
const scriptLines = workflow.slice(scriptStart + scriptMarker.length).split(/\r?\n/);
const script = [];
for (const line of scriptLines) {
    if (line.startsWith('          ')) {
        script.push(line.slice(10));
    } else if (line === '') {
        script.push('');
    } else {
        break;
    }
}

const source = script.join('\n');
const classifierStart = source.indexOf('const MAX_FILES = 5;');
const classifierEnd = source.indexOf('\nconst pr = context.payload.pull_request;', classifierStart);
assert.ok(classifierStart >= 0 && classifierEnd > classifierStart, 'workflow should contain the tested classifier');
const classifyPullRequest = new Function(
    `${source.slice(classifierStart, classifierEnd)}\nreturn classifyPullRequest;`
)();

function classify(overrides = {}) {
    return classifyPullRequest({
        files: [{ filename: 'docs/usage.md', status: 'modified' }],
        changedFiles: 1,
        additions: 20,
        deletions: 10,
        draft: false,
        authorType: 'User',
        authorLogin: 'contributor',
        ...overrides
    });
}

test('allows small documentation-only PRs in shadow mode', () => {
    assert.deepEqual(classify(), { candidate: true, changedLines: 30, reasons: [] });
});

test('allows small task-test-only PRs', () => {
    assert.equal(classify({
        files: [{ filename: 'Tasks/SomeTask/Tests/L0.test.ts', status: 'modified' }]
    }).candidate, true);
});

test('rejects source, workflow, and task metadata changes', () => {
    for (const filename of ['Tasks/SomeTask/task.json', 'Tasks/SomeTask/handler.ts', '.github/workflows/test.yml']) {
        assert.equal(classify({ files: [{ filename, status: 'modified' }] }).candidate, false, filename);
    }
});

test('rejects oversized or many-file changes', () => {
    assert.equal(classify({ additions: 150, deletions: 51 }).candidate, false);
    assert.equal(classify({
        files: Array.from({ length: 6 }, (_, i) => ({ filename: `docs/${i}.md`, status: 'modified' })),
        changedFiles: 6
    }).candidate, false);
});

test('rejects drafts, bot authors, deletions, renames, unknown statuses, and incomplete file lists', () => {
    assert.equal(classify({ draft: true }).candidate, false);
    assert.equal(classify({ authorType: 'Bot', authorLogin: 'dependabot[bot]' }).candidate, false);
    assert.equal(classify({ files: [{ filename: 'docs/usage.md', status: 'removed' }] }).candidate, false);
    assert.equal(classify({ files: [{ filename: 'docs/usage.md', status: 'renamed' }] }).candidate, false);
    assert.equal(classify({ files: [{ filename: 'docs/usage.md', status: 'unknown' }] }).candidate, false);
    assert.equal(classify({ changedFiles: 2 }).candidate, false);
});
