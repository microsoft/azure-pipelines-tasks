import * as path from "path";
import * as assert from "assert";
import * as ttm from "azure-pipelines-task-lib/mock-test";
import * as tl from "azure-pipelines-task-lib/task";
import * as shared from "./TestShared";
import ConsistentHashing = require("consistent-hashing");

describe("ContainerBuildV0 Suite", function () {
    this.timeout(30000);

    if (!tl.osType().match(/^Win/)) {
        return;
    }

    before(async () => {
        process.env[shared.TestEnvVars.operatingSystem] = tl.osType().match(/^Win/) ? shared.OperatingSystems.Windows : shared.OperatingSystems.Other;
        
    });

    beforeEach(async () => {
        delete process.env[shared.TestEnvVars.runningOn];
        delete process.env[shared.TestEnvVars.dockerRegistryServiceConnection];
        delete process.env[shared.TestEnvVars.repository];
        delete process.env[shared.TestEnvVars.dockerFile];
        delete process.env[shared.TestEnvVars.buildContext];
        delete process.env[shared.TestEnvVars.tags];
        delete process.env[shared.TestEnvVars.buildctlOutput];
    });

    after(async function () {
        delete process.env['SYSTEM_TEAMFOUNDATIONCOLLECTIONURI'];
        delete process.env['BUILD_SOURCEVERSION'];
        delete process.env['RELEASE_RELEASEID'];
        delete process.env['BUILD_REPOSITORY_URI'];
        delete process.env['BUILD_SOURCEBRANCHNAME'];
        delete process.env['BUILD_DEFINITIONNAME'];
        delete process.env['BUILD_BUILDNUMBER'];
        delete process.env['BUILD_BUILDURI'];
        delete process.env['SYSTEM_TEAMPROJECT'];
        delete process.env['BUILD_REPOSITORY_NAME'];
        delete process.env['RELEASE_DEFINITIONNAME'];
        delete process.env['RELEASE_RELEASEWEBURL'];
        delete process.env['RUNNING_ON'];
    });

    // Docker build tests begin
    it('Runs successfully for docker build', (done: Mocha.Done) => {
        let tp = path.join(__dirname, 'TestSetup.js');
        process.env[shared.TestEnvVars.repository] = "testuser/testrepo";
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        tr.runAsync()
            .then(() => {
                assert(tr.invokedToolCount == 1, 'should have invoked tool one time. actual: ' + tr.invokedToolCount);
                assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
                assert(tr.succeeded, 'task should have succeeded');
                assert(tr.stdout.indexOf(`[command]docker build -f ${shared.formatPath("a/w/Dockerfile")} -t testuser/testrepo:11 ${shared.formatPath("a/w")}`) != -1, "docker build should run with expected arguments");
                console.log(tr.stderr);
                done();
            });
    });

    it('Runs successfully for docker build with tags', (done: Mocha.Done) => {
        let tp = path.join(__dirname, 'TestSetup.js');
        process.env[shared.TestEnvVars.repository] = "testuser/testrepo";
        process.env[shared.TestEnvVars.tags] = "tag1";
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        tr.runAsync()
            .then(() => {
                assert(tr.invokedToolCount == 1, 'should have invoked tool one time. actual: ' + tr.invokedToolCount);
                assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
                assert(tr.succeeded, 'task should have succeeded');
                assert(tr.stdout.indexOf(`[command]docker build -f ${shared.formatPath("a/w/Dockerfile")} -t testuser/testrepo:tag1 ${shared.formatPath("a/w")}`) != -1, "docker build should run with expected arguments");
                console.log(tr.stderr);
                done();
            });
    });

    it('Runs successfully for docker build and push', (done: Mocha.Done) => {
        let tp = path.join(__dirname, 'TestSetup.js');
        process.env[shared.TestEnvVars.dockerRegistryServiceConnection] = "dockerhubendpoint";
        process.env[shared.TestEnvVars.repository] = "testuser/testrepo";
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        tr.runAsync()
            .then(() => {
                assert(tr.invokedToolCount == 2, 'should have invoked tool one time. actual: ' + tr.invokedToolCount);
                assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
                assert(tr.succeeded, 'task should have succeeded');
                assert(tr.stdout.indexOf(`[command]docker build -f ${shared.formatPath("a/w/Dockerfile")} -t testuser/testrepo:11 ${shared.formatPath("a/w")}`) != -1, "docker build should run with expected arguments");
                assert(tr.stdout.indexOf(`[command]docker push testuser/testrepo:11`) != -1, "docker push should run with expected arguments");
                console.log(tr.stderr);
                done();
            });
    });
    it('Runs successfully for docker build and push with tags', (done: Mocha.Done) => {
        let tp = path.join(__dirname, 'TestSetup.js');
        process.env[shared.TestEnvVars.dockerRegistryServiceConnection] = "dockerhubendpoint";
        process.env[shared.TestEnvVars.repository] = "testuser/testrepo";
        process.env[shared.TestEnvVars.tags] = "tag1";
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        tr.runAsync()
            .then(() => {
                assert(tr.invokedToolCount == 2, 'should have invoked tool two times. actual: ' + tr.invokedToolCount);
                assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
                assert(tr.succeeded, 'task should have succeeded');
                assert(tr.stdout.indexOf(`[command]docker build -f ${shared.formatPath("a/w/Dockerfile")} -t testuser/testrepo:tag1 ${shared.formatPath("a/w")}`) != -1, "docker build should run with expected arguments");
                assert(tr.stdout.indexOf(`[command]docker push testuser/testrepo:tag1`) != -1, "docker push should run with expected arguments");
                console.log(tr.stderr);
                done();
            });
    });

    it('Runs successfully for docker build and push with mutiple tags', (done: Mocha.Done) => {
        let tp = path.join(__dirname, 'TestSetup.js');
        process.env[shared.TestEnvVars.dockerRegistryServiceConnection] = "dockerhubendpoint";
        process.env[shared.TestEnvVars.repository] = "testuser/testrepo";
        process.env[shared.TestEnvVars.tags] = "tag1\ntag2";
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        tr.runAsync()
            .then(() => {
                assert(tr.invokedToolCount == 3, 'should have invoked tool three times. actual: ' + tr.invokedToolCount);
                assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
                assert(tr.succeeded, 'task should have succeeded');
                assert(tr.stdout.indexOf(`[command]docker build -f ${shared.formatPath("a/w/Dockerfile")} -t testuser/testrepo:tag1 -t testuser/testrepo:tag2 ${shared.formatPath("a/w")}`) != -1, "docker build should run with expected arguments");
                assert(tr.stdout.indexOf(`[command]docker push testuser/testrepo:tag1`) != -1, "docker push should run with expected arguments");
                assert(tr.stdout.indexOf(`[command]docker push testuser/testrepo:tag2`) != -1, "docker push should run with expected arguments");
                console.log(tr.stderr);
                done();
            });
    });

    it('Runs successfully for docker build when registry other than Docker hub is used', (done: Mocha.Done) => {
        let tp = path.join(__dirname, 'TestSetup.js');
        process.env[shared.TestEnvVars.dockerRegistryServiceConnection] = "acrendpoint";
        process.env[shared.TestEnvVars.repository] = "testrepo";
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        tr.runAsync()
            .then(() => {
                assert(tr.invokedToolCount == 2, 'should have invoked tool twice. actual: ' + tr.invokedToolCount);
                assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
                assert(tr.succeeded, 'task should have succeeded');
                assert(tr.stdout.indexOf(`[command]docker build -f ${shared.formatPath("a/w/Dockerfile")} -t testacr.azurecr.io/testrepo:11 ${shared.formatPath("a/w")}`) != -1, "docker build should run with expected arguments");
                assert(tr.stdout.indexOf(`[command]docker push testacr.azurecr.io/testrepo:11`) != -1, "docker push should run with expected arguments");
                console.log(tr.stderr);
                done();
            });
    });

    it('Runs successfully for docker build when registry type is ACR and registry URL contains uppercase characters', (done: Mocha.Done) => {
        let tp = path.join(__dirname, 'TestSetup.js');
        process.env[shared.TestEnvVars.dockerRegistryServiceConnection] = "acrendpoint2";
        process.env[shared.TestEnvVars.repository] = "testrepo";
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        tr.runAsync()
            .then(() => {
                assert(tr.invokedToolCount == 2, 'should have invoked tool twice. actual: ' + tr.invokedToolCount);
                assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
                assert(tr.succeeded, 'task should have succeeded');
                assert(tr.stdout.indexOf(`[command]docker build -f ${shared.formatPath("a/w/Dockerfile")} -t testacr2.azurecr.io/testrepo:11 ${shared.formatPath("a/w")}`) != -1, "docker build should run with expected arguments");
                assert(tr.stdout.indexOf(`[command]docker push testacr2.azurecr.io/testrepo:11`) != -1, "docker push should run with expected arguments");
                console.log(tr.stderr);
                done();
            });
    });

    it('Docker build should honour Dockerfile and buildcontext input', (done: Mocha.Done) => {
        let tp = path.join(__dirname, 'TestSetup.js');
        process.env[shared.TestEnvVars.repository] = "testuser/testrepo";
        process.env[shared.TestEnvVars.dockerFile] = shared.formatPath("a/w/meta/Dockerfile");
        process.env[shared.TestEnvVars.buildContext] = shared.formatPath("a/w/context");
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        tr.runAsync()
            .then(() => {
                assert(tr.invokedToolCount == 1, 'should have invoked tool one time. actual: ' + tr.invokedToolCount);
                assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
                assert(tr.succeeded, 'task should have succeeded');
                assert(tr.stdout.indexOf(`[command]docker build -f ${shared.formatPath("a/w/meta/Dockerfile")} -t testuser/testrepo:11 ${shared.formatPath("a/w/context")}`) != -1, "docker build should run with expected arguments");
                console.log(tr.stderr);
                done();
            });
    });

    //buildctl
    it('Buildctl should honour Dockerfile and buildcontext input', (done: Mocha.Done) => {
        let tp = path.join(__dirname, 'TestSetup.js');
        process.env['RUNNING_ON'] = 'KUBERNETES';
        process.env[shared.TestEnvVars.repository] = "testuser/testrepo";
        process.env[shared.TestEnvVars.dockerFile] = shared.formatPath("a/w/meta/Dockerfile");
        process.env[shared.TestEnvVars.buildContext] = shared.formatPath("a/w/context");
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        tr.runAsync()
            .then(() => {
                assert(tr.invokedToolCount == 1, 'should have invoked tool one time. actual: ' + tr.invokedToolCount);
                assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
                assert(tr.succeeded, 'task should have succeeded');
                assert(tr.stdout.indexOf(`[command]buildctl build --frontend=dockerfile.v0 --local=context=${shared.formatPath("a/w/context")} --local=dockerfile=${shared.formatPath("a/w/meta/")}`) != -1, "buildctl build should run with expected arguments");
                console.log(tr.stderr);
                done();
            });
    });

    it('Buildctl should perform build as well as push if dockerregistryserviceconnect is present', (done: Mocha.Done) => {
        let tp = path.join(__dirname, 'TestSetup.js');
        process.env['RUNNING_ON'] = 'KUBERNETES';
        process.env[shared.TestEnvVars.dockerRegistryServiceConnection] = "dockerhubendpoint";
        process.env[shared.TestEnvVars.repository] = "testuser/testrepo";
        process.env[shared.TestEnvVars.dockerFile] = shared.formatPath("a/w/meta/Dockerfile");
        process.env[shared.TestEnvVars.buildContext] = shared.formatPath("a/w/context");
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        tr.runAsync()
            .then(() => {
                assert(tr.invokedToolCount == 1, 'should have invoked tool one time. actual: ' + tr.invokedToolCount);
                assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
                assert(tr.succeeded, 'task should have succeeded');
                assert(tr.stdout.indexOf(`[command]buildctl build --frontend=dockerfile.v0 --local=context=${shared.formatPath("a/w/context")} --local=dockerfile=${shared.formatPath("a/w/meta/")} --exporter=image --exporter-opt=name=testuser/testrepo:11 --exporter-opt=push=true`) != -1, "buildctl build should run with expected arguments");
                console.log(tr.stderr);
                done();
            });
    });

    it('Runs successfully for buildctl build and push with multiple tags', (done: Mocha.Done) => {
        let tp = path.join(__dirname, 'TestSetup.js');
        process.env['RUNNING_ON'] = 'KUBERNETES';
        process.env[shared.TestEnvVars.dockerRegistryServiceConnection] = "dockerhubendpoint";
        process.env[shared.TestEnvVars.repository] = "testuser/testrepo";
        process.env[shared.TestEnvVars.tags] = "tag1\ntag2";
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        tr.runAsync()
            .then(() => {
                assert(tr.invokedToolCount == 1, 'should have invoked tool one time. actual: ' + tr.invokedToolCount);
                assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
                assert(tr.succeeded, 'task should have succeeded');
                //assert(tr.stdout.indexOf(`[command]docker build -f ${shared.formatPath("a/w/Dockerfile")} -t testuser/testrepo:tag1 ${shared.formatPath("a/w")}`) != -1, "docker build should run with expected arguments");
                assert(tr.stdout.indexOf(`[command]buildctl build --frontend=dockerfile.v0 --local=context=${shared.formatPath("a/w/**")} --local=dockerfile=${shared.formatPath("a/w/**/")} --exporter=image --exporter-opt=name=testuser/testrepo:tag1,testuser/testrepo:tag2 --exporter-opt=push=true`) != -1, "buildctl build should run with expected arguments");
                console.log(tr.stderr);
                done();
            });
    });

    it('Runs successfully for buildctl build when registry other than Docker hub is used', (done: Mocha.Done) => {
        let tp = path.join(__dirname, 'TestSetup.js');
        process.env['RUNNING_ON'] = 'KUBERNETES';
        process.env[shared.TestEnvVars.dockerRegistryServiceConnection] = "acrendpoint";
        process.env[shared.TestEnvVars.repository] = "testrepo";
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        tr.runAsync()
            .then(() => {
                assert(tr.invokedToolCount == 1, 'should have invoked tool once. actual: ' + tr.invokedToolCount);
                assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
                assert(tr.succeeded, 'task should have succeeded');
                assert(tr.stdout.indexOf(`[command]buildctl build --frontend=dockerfile.v0 --local=context=${shared.formatPath("a/w/**")} --local=dockerfile=${shared.formatPath("a/w/**/")} --exporter=image --exporter-opt=name=testacr.azurecr.io/testrepo:11 --exporter-opt=push=true`) != -1, "buildctl build should run with expected arguments");
                console.log(tr.stderr);
                done();
            });
    });
    // buildctl output logging-command neutralization tests
    // The agent parses only the first "##vso[" marker of a line as a logging command.
    function getDispatchedInjectedCommands(output: string): string[] {
        return output.split(/\r?\n/).filter(line => {
            const markerIndex = line.indexOf("##vso[");
            return markerIndex != -1 && shared.BuildctlLoggingCommandOutput.injectedCommands.some(
                command => line.startsWith(command, markerIndex + "##vso[".length));
        });
    }

    function assertBuildctlOutputNeutralized(tr: ttm.MockTestRunner) {
        const dispatched = getDispatchedInjectedCommands(tr.stdout);
        assert(dispatched.length == 0, 'buildctl output should not issue logging commands. actual: ' + dispatched.join(' | '));
        shared.BuildctlLoggingCommandOutput.injectedCommands.forEach(command => {
            assert(tr.stdout.indexOf("##_vso[" + command) != -1, 'buildctl output should still be displayed with the neutralized marker: ' + command);
        });
    }

    it('Buildctl build should neutralize logging commands in build output', (done: Mocha.Done) => {
        let tp = path.join(__dirname, 'TestSetup.js');
        process.env['RUNNING_ON'] = 'KUBERNETES';
        process.env[shared.TestEnvVars.repository] = "testuser/testrepo";
        process.env[shared.TestEnvVars.dockerFile] = shared.formatPath("a/w/meta/Dockerfile");
        process.env[shared.TestEnvVars.buildContext] = shared.formatPath("a/w/context");
        process.env[shared.TestEnvVars.buildctlOutput] = shared.BuildctlOutputModes.loggingCommands;
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        tr.runAsync()
            .then(() => {
                assert(tr.succeeded, 'task should have succeeded');
                assertBuildctlOutputNeutralized(tr);
                done();
            })
            .catch(done);
    });

    it('Buildctl build and push should neutralize logging commands in build output', (done: Mocha.Done) => {
        let tp = path.join(__dirname, 'TestSetup.js');
        process.env['RUNNING_ON'] = 'KUBERNETES';
        process.env[shared.TestEnvVars.dockerRegistryServiceConnection] = "dockerhubendpoint";
        process.env[shared.TestEnvVars.repository] = "testuser/testrepo";
        process.env[shared.TestEnvVars.dockerFile] = shared.formatPath("a/w/meta/Dockerfile");
        process.env[shared.TestEnvVars.buildContext] = shared.formatPath("a/w/context");
        process.env[shared.TestEnvVars.buildctlOutput] = shared.BuildctlOutputModes.loggingCommands;
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        tr.runAsync()
            .then(() => {
                assert(tr.succeeded, 'task should have succeeded');
                assertBuildctlOutputNeutralized(tr);
                done();
            })
            .catch(done);
    });

    it('Buildctl build failure should fail the task and neutralize logging commands in build output', (done: Mocha.Done) => {
        let tp = path.join(__dirname, 'TestSetup.js');
        process.env['RUNNING_ON'] = 'KUBERNETES';
        process.env[shared.TestEnvVars.repository] = "testuser/testrepo";
        process.env[shared.TestEnvVars.dockerFile] = shared.formatPath("a/w/meta/Dockerfile");
        process.env[shared.TestEnvVars.buildContext] = shared.formatPath("a/w/context");
        process.env[shared.TestEnvVars.buildctlOutput] = shared.BuildctlOutputModes.loggingCommandsAndFailure;
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        tr.runAsync()
            .then(() => {
                assert(tr.failed, 'task should have failed');
                assertBuildctlOutputNeutralized(tr);
                done();
            })
            .catch(done);
    });

    // Connection cleanup tests - verify connection.close() is called after docker build/push
    it('Docker build and push should close connection and cleanup Docker credentials', (done: Mocha.Done) => {
        let tp = path.join(__dirname, 'TestSetup.js');
        delete process.env['RUNNING_ON'];
        process.env[shared.TestEnvVars.dockerRegistryServiceConnection] = "dockerhubendpoint";
        process.env[shared.TestEnvVars.repository] = "testuser/testrepo";
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        tr.runAsync()
            .then(() => {
                assert(tr.succeeded, 'task should have succeeded');
                assert(tr.stdout.indexOf("LoggingOutFromRegistry") != -1, "connection.close() should trigger logout from registry");
                assert(tr.stdout.indexOf("set DOCKER_CONFIG=") != -1, "connection.close() should unset DOCKER_CONFIG environment variable");
                console.log(tr.stderr);
                done();
            });
    });

    it('Docker build and push should close connection and cleanup credentials when using ACR', (done: Mocha.Done) => {
        let tp = path.join(__dirname, 'TestSetup.js');
        delete process.env['RUNNING_ON'];
        process.env[shared.TestEnvVars.dockerRegistryServiceConnection] = "acrendpoint";
        process.env[shared.TestEnvVars.repository] = "testrepo";
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        tr.runAsync()
            .then(() => {
                assert(tr.succeeded, 'task should have succeeded');
                assert(tr.stdout.indexOf("LoggingOutFromRegistry") != -1, "connection.close() should trigger logout from ACR registry");
                assert(tr.stdout.indexOf("set DOCKER_CONFIG=") != -1, "connection.close() should unset DOCKER_CONFIG environment variable for ACR");
                console.log(tr.stderr);
                done();
            });
    });

    it('Buildctl build and push should close connection and cleanup Docker credentials', (done: Mocha.Done) => {
        let tp = path.join(__dirname, 'TestSetup.js');
        process.env['RUNNING_ON'] = 'KUBERNETES';
        process.env[shared.TestEnvVars.dockerRegistryServiceConnection] = "dockerhubendpoint";
        process.env[shared.TestEnvVars.repository] = "testuser/testrepo";
        process.env[shared.TestEnvVars.dockerFile] = shared.formatPath("a/w/meta/Dockerfile");
        process.env[shared.TestEnvVars.buildContext] = shared.formatPath("a/w/context");
        let tr: ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        tr.runAsync()
            .then(() => {
                assert(tr.succeeded, 'task should have succeeded');
                assert(tr.stdout.indexOf("LoggingOutFromRegistry") != -1, "connection.close() should trigger logout from registry for buildctl");
                assert(tr.stdout.indexOf("set DOCKER_CONFIG=") != -1, "connection.close() should unset DOCKER_CONFIG environment variable for buildctl");
                console.log(tr.stderr);
                done();
            });
    });

    it('Consistent hash must be computed correctly', (done) => {
        var ring = new ConsistentHashing([]);
        ring.addNode("buildkitd-0");
        ring.addNode("buildkitd-1");
        ring.addNode("buildkitd-2");
        var chosenbuildkitpod = ring.getNode("testrepoF:\a\w\meta\Dockerfile");

        // can return different pod for different key
        assert(chosenbuildkitpod, "buildkitd-2");
        var chosenbuildkitpod1 = ring.getNode("testuser\testrepoF:\a\w\meta\Dockerfile");

        assert(chosenbuildkitpod1, "buildkitd-0");

        // must return same pod if same key given
        var chosenbuildkitpod3 = ring.getNode("testrepoF:\a\w\meta\Dockerfile");
        assert(chosenbuildkitpod3, "buildkitd-2");
        done();
    });

});
