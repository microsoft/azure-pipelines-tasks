'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyPullRequest } = require('./prRisk.cjs');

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
