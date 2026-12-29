const { run } = require('./ci-util');
const { resolve } = require('node:path');
const { readFileSync } = require('node:fs');
const { existsSync } = require('fs');

const cwd = process.cwd();
const packageLocks = run(`git --no-pager diff --name-only origin/master`).split('\n').filter(x => x.endsWith('package-lock.json')).map(x => resolve(cwd, x));
const expectedRegistry = 'https://pkgs.dev.azure.com/artifacts-public/AzurePipelines/_packaging/tasks/npm/registry/';
const expectedRegistryUrl = new URL(expectedRegistry);
const incorrectPackageLocks = [];

function isNonTasksUrl(value) {
    let url;
    try {
        url = new URL(value);
    } catch {
        return false;
    }

    if (url.protocol === 'file:') {
        return false;
    }

    return url.protocol !== expectedRegistryUrl.protocol
        || url.host !== expectedRegistryUrl.host
        || url.username !== ''
        || url.password !== ''
        || !url.pathname.startsWith(expectedRegistryUrl.pathname);
}

for (const packageLock of packageLocks) {
    if (!existsSync(packageLock)) {
        continue;
    }

    const lockfile = JSON.parse(readFileSync(packageLock, 'utf8'));
    const resolvedUrls = Object.values(lockfile.packages || {})
        .map(packageInfo => packageInfo.resolved)
        .filter(resolved => typeof resolved === 'string');
    const incorrectUrls = [...new Set(resolvedUrls.filter(isNonTasksUrl))];
    if (incorrectUrls.length > 0) {
        incorrectPackageLocks.push({ packageLock, incorrectUrls });
    }
}

if (incorrectPackageLocks.length !== 0) {
    console.error('The following package-lock.json files contain packages not resolved from the tasks registry:');
    for (const { packageLock, incorrectUrls } of incorrectPackageLocks) {
        console.error(`- ${packageLock}\n  ${incorrectUrls.join('\n  ')}`);
    }
    console.error(`\nPlease ensure all registry packages are resolved from:\n${expectedRegistry}`);
    process.exit(1);
}
