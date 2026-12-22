'use strict';

const MAX_FILES = 5;
const MAX_CHANGED_LINES = 200;

function isAllowedPath(file) {
    const name = file.filename;
    return (file.status === 'added' || file.status === 'modified') &&
        (/^README\.md$/i.test(name) ||
            /^docs\/.+\.md$/i.test(name) ||
            /^Tasks\/[^/]+\/Tests\/.+$/i.test(name));
}

function classifyPullRequest({ files, changedFiles, additions, deletions, draft, authorType, authorLogin }) {
    const reasons = [];

    if (draft) reasons.push('PR is a draft');
    if (authorType === 'Bot' || (authorLogin || '').endsWith('[bot]')) {
        reasons.push('PR is bot-authored');
    }
    if (!Array.isArray(files) || files.length === 0 || files.length !== changedFiles) {
        reasons.push('changed-file list is empty or incomplete');
    } else {
        if (files.length > MAX_FILES) reasons.push(`changes more than ${MAX_FILES} files`);
        if (files.some((file) => !isAllowedPath(file))) {
            reasons.push('changes files outside the documentation/test allowlist or deletes/renames files');
        }
    }

    const changedLines = additions + deletions;
    if (!Number.isInteger(additions) || !Number.isInteger(deletions) || changedLines > MAX_CHANGED_LINES) {
        reasons.push(`changes more than ${MAX_CHANGED_LINES} lines or has incomplete size data`);
    }

    return {
        candidate: reasons.length === 0,
        changedLines,
        reasons
    };
}

module.exports = { classifyPullRequest };
