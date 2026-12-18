import tmrm = require('azure-pipelines-task-lib/mock-run');
import path = require('path');

const taskPath = path.join(__dirname, '..', 'javatoolinstaller.js');
const tr: tmrm.TaskMockRunner = new tmrm.TaskMockRunner(taskPath);

tr.setInput('versionSpec', '21');
tr.setInput('jdkSourceOption', 'LocalDirectory');
tr.setInput('jdkFile', '/tmp/OpenJDK21U-jdk_aarch64_mac.pkg');
tr.setInput('jdkArchitectureOption', 'arm64');
tr.setInput('jdkDestinationDirectory', 'DestinationDirectory');
tr.setInput('cleanDestinationDirectory', 'false');

process.env['AGENT_TOOLSDIRECTORY'] = '/tool';
process.env['AGENT_VERSION'] = '2.194.0';
delete process.env['JAVA_HOME_21_ARM64'];
delete process.env['JAVA_HOME_21_AARCH64'];
delete process.env['JAVA_HOME_21_aarch64'];
process.env['JAVA_HOME_21_arm64'] = '/Library/Java/JavaVirtualMachines/temurin-21.jdk/Contents/Home';

const mos = require('os');
const mosClone = Object.assign({}, mos);
mosClone.platform = function () {
    return 'darwin';
};
tr.registerMock('os', mosClone);

const mfs = require('fs');
const mfsClone = Object.assign({}, mfs);
mfsClone.existsSync = function () {
    return true;
};
mfsClone.readdirSync = function () {
    return ['temurin-21.jdk'];
};
tr.registerMock('fs', mfsClone);

tr.registerMock('./AzureStorageArtifacts/AzureStorageArtifactDownloader', {
    AzureStorageArtifactDownloader: function () {
        return {};
    }
});

tr.registerMock('./taskutils', {
    sudo: function () {
        return {
            line: function () {
                return this;
            },
            exec: async function () {
                return 0;
            }
        };
    }
});

const mtl = require('azure-pipelines-tool-lib/tool');
const mtlClone = Object.assign({}, mtl);
mtlClone.findLocalToolVersions = function () {
    return [];
};
mtlClone.evaluateVersions = function () {
    return undefined;
};
mtlClone.prependPath = function () {
    return {};
};
tr.registerMock('azure-pipelines-tool-lib/tool', mtlClone);

tr.run();
