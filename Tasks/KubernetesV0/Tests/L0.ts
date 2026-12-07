import * as path from 'path';
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as ttm from 'azure-pipelines-task-lib/mock-test';
import tl = require('azure-pipelines-task-lib');
import * as shared from './TestShared';
import * as tr from 'azure-pipelines-task-lib/toolrunner';
import * as Q from 'q';
import { Writable } from 'stream';
import ClusterConnection from '../src/clusterconnection';

describe('Kubernetes Suite', function() {
    this.timeout(30000);
    before(() => {
        process.env[shared.TestEnvVars.operatingSystem] = tl.getPlatform() === tl.Platform.Windows ? shared.OperatingSystems.Windows : shared.OperatingSystems.Other;
        process.env["AGENT_TEMPDIRECTORY"] = process.cwd();
    });
    beforeEach(() => {
        process.env[shared.isKubectlPresentOnMachine] = "true";
        process.env[shared.endpointAuthorizationType] = "Kubeconfig";
        delete process.env[shared.TestEnvVars.command];
        delete process.env[shared.TestEnvVars.containerType];
        delete process.env[shared.TestEnvVars.versionOrLocation];
        delete process.env[shared.TestEnvVars.specifyLocation];
        delete process.env[shared.TestEnvVars.versionSpec];
        delete process.env[shared.TestEnvVars.checkLatest];
        delete process.env[shared.TestEnvVars.namespace];
        delete process.env[shared.TestEnvVars.arguments];
        delete process.env[shared.TestEnvVars.useConfigurationFile];
        delete process.env[shared.TestEnvVars.secretType];
        delete process.env[shared.TestEnvVars.secretArguments];
        delete process.env[shared.TestEnvVars.secretName];
        delete process.env[shared.TestEnvVars.forceUpdate];
        delete process.env[shared.TestEnvVars.configMapName];
        delete process.env[shared.TestEnvVars.forceUpdateConfigMap];
        delete process.env[shared.TestEnvVars.useConfigMapFile];
        delete process.env[shared.TestEnvVars.configMapFile];
        delete process.env[shared.TestEnvVars.configMapArguments];
        delete process.env[shared.TestEnvVars.outputFormat];
        delete process.env[shared.TestEnvVars.kubectlOutput];
    });
    after(function () {
    });

    it('Run successfully when the authorization type of the endpoint is service account', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        process.env[shared.TestEnvVars.command] = shared.Commands.get;
        process.env[shared.TestEnvVars.arguments] = "pods";    
        process.env[shared.TestEnvVars.versionOrLocation] = "location";
        process.env[shared.TestEnvVars.specifyLocation] = shared.formatPath("newUserDir/kubectl.exe");
        process.env[shared.isKubectlPresentOnMachine] = "false";
        process.env[shared.endpointAuthorizationType] = "ServiceAccount";
        await tr.runAsync();
        
        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.invokedToolCount == 1, 'should have invoked tool one times. actual: ' + tr.invokedToolCount);
        assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
        assert(tr.stdout.indexOf(`Set kubectlPath to ${shared.formatPath("newUserDir/kubectl.exe")} and added permissions`) != -1, "Kubectl path should be set to the correct location");
        assert(tr.stdout.indexOf(`[command]${shared.formatPath("newUserDir/kubectl.exe")} --kubeconfig ${shared.formatPath("newUserDir/config")} get pods`) != -1, "kubectl get should run");
        console.log(tr.stderr);
    });

    it('Run successfully when the user provides a specific location for kubectl', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        process.env[shared.TestEnvVars.command] = shared.Commands.get;
        process.env[shared.TestEnvVars.arguments] = "pods";    
        process.env[shared.TestEnvVars.versionOrLocation] = "location";
        process.env[shared.TestEnvVars.specifyLocation] = shared.formatPath("newUserDir/kubectl.exe");
        process.env[shared.isKubectlPresentOnMachine] = "false";
        await tr.runAsync();

        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.invokedToolCount == 1, 'should have invoked tool one times. actual: ' + tr.invokedToolCount);
        assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
        assert(tr.stdout.indexOf(`Set kubectlPath to ${shared.formatPath("newUserDir/kubectl.exe")} and added permissions`) != -1, "Kubectl path should be set to the correct location");
        assert(tr.stdout.indexOf(`[command]${shared.formatPath("newUserDir/kubectl.exe")} --kubeconfig ${shared.formatPath("newUserDir/config")} get pods`) != -1, "kubectl get should run");
        console.log(tr.stderr);
    });

    it('Run successfully when the user provides a specific location for kubectl even when chmod fails', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        process.env[shared.TestEnvVars.command] = shared.Commands.get;
        process.env[shared.TestEnvVars.arguments] = "pods";    
        process.env[shared.TestEnvVars.versionOrLocation] = "location";
        process.env[shared.TestEnvVars.specifyLocation] = shared.formatPath("newUserDir/kubectl.exe");
        process.env[shared.isKubectlPresentOnMachine] = "false";
        process.env["chmodShouldThrowError"] = "true";
        await tr.runAsync();

        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.invokedToolCount == 1, 'should have invoked tool one times. actual: ' + tr.invokedToolCount);
        assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
        assert(tr.stdout.indexOf(`Could not chmod ${process.env[shared.TestEnvVars.specifyLocation]}`) != -1, "chmod should have failed");
        assert(tr.stdout.indexOf(`[command]${shared.formatPath("newUserDir/kubectl.exe")} --kubeconfig ${shared.formatPath("newUserDir/config")} get pods`) != -1, "kubectl get should run");
        console.log(tr.stderr);
    });
 

    it('Run successfully when the user provides the version for kubectl with checkLatest as false and version that dosent have a v prefix', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        process.env[shared.TestEnvVars.command] = shared.Commands.get;
        process.env[shared.TestEnvVars.arguments] = "pods";    
        process.env[shared.TestEnvVars.versionOrLocation] = "version";
        process.env[shared.TestEnvVars.versionSpec] = "1.7.0";
        process.env[shared.isKubectlPresentOnMachine] = "false";
        await tr.runAsync();

        assert(tr.invokedToolCount == 1, 'should have invoked tool one times. actual: ' + tr.invokedToolCount);
        assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.stdout.indexOf(`Got kubectl version v1.7.0`) != -1, "Got the specific version of kubectl");
        assert(tr.stdout.indexOf(`Downloaded kubectl version v1.7.0`) != -1, "Downloaded correct version of kubectl");
        assert(tr.stdout.indexOf(`[command]${shared.formatPath("newUserDir/kubectl.exe")} --kubeconfig ${shared.formatPath("newUserDir/config")} get pods`) != -1, "kubectl get should run");
        console.log(tr.stderr);
    });

    it('Run successfully when the user provides the version for kubectl with checkLatest as true', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        process.env[shared.TestEnvVars.command] = shared.Commands.get;
        process.env[shared.TestEnvVars.arguments] = "pods";    
        process.env[shared.TestEnvVars.versionOrLocation] = "version";
        process.env[shared.TestEnvVars.versionSpec] = "1.5.0";
        process.env[shared.TestEnvVars.checkLatest] = "true";
        process.env[shared.isKubectlPresentOnMachine] = "false";
        await tr.runAsync();

        assert(tr.invokedToolCount == 1, 'should have invoked tool one times. actual: ' + tr.invokedToolCount);
        assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.stdout.indexOf(`Get stable kubectl version`) != -1, "Stable version of kubectl is downloaded");
        assert(tr.stdout.indexOf(`Got kubectl version v1.6.6`) != -1, "Got the latest version of kubectl");
        assert(tr.stdout.indexOf(`Downloaded kubectl version v1.6.6`) != -1, "Downloaded correct version of kubectl");
        assert(tr.stdout.indexOf(`[command]${shared.formatPath("newUserDir/kubectl.exe")} --kubeconfig ${shared.formatPath("newUserDir/config")} get pods`) != -1, "kubectl get should run");
        console.log(tr.stderr);
    });

    it('Run successfully when the user provides the version 1.7 for kubectl with checkLatest as false', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        process.env[shared.TestEnvVars.command] = shared.Commands.get;
        process.env[shared.TestEnvVars.arguments] = "pods";    
        process.env[shared.TestEnvVars.versionOrLocation] = "version";
        process.env[shared.TestEnvVars.versionSpec] = "1.7";
        process.env[shared.isKubectlPresentOnMachine] = "false";
        await tr.runAsync();

        assert(tr.invokedToolCount == 1, 'should have invoked tool one times. actual: ' + tr.invokedToolCount);
        assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.stdout.indexOf(`Get stable kubectl version`) != -1, "Stable version of kubectl is downloaded");
        assert(tr.stdout.indexOf(`Got kubectl version v1.6.6`) != -1, "Got the latest version of kubectl");
        assert(tr.stdout.indexOf(`Downloaded kubectl version v1.6.6`) != -1, "Downloaded correct version of kubectl");
        assert(tr.stdout.indexOf(`[command]${shared.formatPath("newUserDir/kubectl.exe")} --kubeconfig ${shared.formatPath("newUserDir/config")} get pods`) != -1, "kubectl get should run");
        console.log(tr.stderr);
    });

    it('Run fails when the user provides a wrong location for kubectl', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        process.env[shared.TestEnvVars.command] = shared.Commands.get;
        process.env[shared.TestEnvVars.arguments] = "pods";    
        process.env[shared.TestEnvVars.versionOrLocation] = "location";
        process.env[shared.TestEnvVars.specifyLocation] = shared.formatPath("wrongDir/kubectl.exe");
        process.env[shared.isKubectlPresentOnMachine] = "false";
        await tr.runAsync();
        
        assert(tr.failed, 'task should have failed');
        assert(tr.invokedToolCount == 0, 'should have invoked tool 0 times. actual: ' + tr.invokedToolCount);
        assert(tr.stderr.length > 0 || tr.errorIssues.length, 'should have written to stderr');
        assert(tr.stdout.indexOf(`Not found ${shared.formatPath("wrongDir/kubectl.exe")}`) != -1, "kubectl get should not run");
        console.log(tr.stderr);
    });

    it('Runs successfully for kubectl apply using configuration file', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        process.env[shared.TestEnvVars.command] = shared.Commands.apply;
        process.env[shared.TestEnvVars.useConfigurationFile] = "true";    
        await tr.runAsync();

        assert(tr.invokedToolCount == 1, 'should have invoked tool one times. actual: ' + tr.invokedToolCount);
        assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} apply -f ${shared.formatPath("dir/deployment.yaml")}`) != -1, "kubectl apply should run");
        console.log(tr.stderr);
    });

    it('Runs successfully for kubectl expose with configuration file and arguments', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        process.env[shared.TestEnvVars.command] = shared.Commands.expose;
        process.env[shared.TestEnvVars.useConfigurationFile] = "true";
        process.env[shared.TestEnvVars.arguments] = "--port=80 --target-port=8000";
        await tr.runAsync();

        assert(tr.invokedToolCount == 1, 'should have invoked tool one times. actual: ' + tr.invokedToolCount);
        assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} expose -f ${shared.formatPath("dir/deployment.yaml")} --port=80 --target-port=8000`) != -1, "kubectl expose should run");
        console.log(tr.stderr);
    });

    it('Runs successfully for kubectl get', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        process.env[shared.TestEnvVars.command] = shared.Commands.get;
        process.env[shared.TestEnvVars.arguments] = "pods";
        await tr.runAsync();

        assert(tr.invokedToolCount == 1, 'should have invoked tool one times. actual: ' + tr.invokedToolCount);
        assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} get pods`) != -1, "kubectl get should run");
        console.log(tr.stderr);
    });

    it('Runs successfully for kubectl get in a particular namespace', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        process.env[shared.TestEnvVars.command] = shared.Commands.get;
        process.env[shared.TestEnvVars.arguments] = "pods";
        process.env[shared.TestEnvVars.namespace] = "kube-system";
        await tr.runAsync();

        assert(tr.invokedToolCount == 1, 'should have invoked tool one times. actual: ' + tr.invokedToolCount);
        assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} get -n kube-system pods`) != -1, "kubectl get should run");
        console.log(tr.stderr);
    });

    it('Runs successfully for kubectl docker-registry secrets using Container Registry with forceUpdate', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        process.env[shared.TestEnvVars.command] = shared.Commands.get;
        process.env[shared.TestEnvVars.arguments] = "pods";
        process.env[shared.TestEnvVars.containerType] = shared.ContainerTypes.ContainerRegistry;
        process.env[shared.TestEnvVars.secretName] = "my-secret";
        await tr.runAsync();

        assert(tr.invokedToolCount == 2, 'should have invoked tool one times. actual: ' + tr.invokedToolCount);
        assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.stdout.indexOf(`DeleteSecret my-secret`) != -1, "kubectl delete should run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} create secret docker-registry my-secret --docker-server=https://index.docker.io/v1/ --docker-username=test --docker-password=regpassword --docker-email=test@microsoft.com`) != -1, "kubectl create should run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} get pods`) != -1, "kubectl get should run");
        console.log(tr.stderr);
    });

    it('Runs successfully for kubectl docker-registry secrets using Container Registry without forceUpdate', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        process.env[shared.TestEnvVars.command] = shared.Commands.get;
        process.env[shared.TestEnvVars.arguments] = "pods";
        process.env[shared.TestEnvVars.containerType] = shared.ContainerTypes.ContainerRegistry;
        process.env[shared.TestEnvVars.secretName] = "my-secret";
        process.env[shared.TestEnvVars.forceUpdate] = "false";
        await tr.runAsync();

        assert(tr.invokedToolCount == 2, 'should have invoked tool one times. actual: ' + tr.invokedToolCount);
        assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.stdout.indexOf(`DeleteSecret my-secret`) == -1, "kubectl delete should not run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} create secret docker-registry my-secret --docker-server=https://index.docker.io/v1/ --docker-username=test --docker-password=regpassword --docker-email=test@microsoft.com`) != -1, "kubectl create should run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} get pods`) != -1, "kubectl get should run");
        console.log(tr.stderr);
    });

    it('Runs successfully for kubectl docker-registry secrets using AzureContainerRegistry Registry with forceUpdate', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        process.env[shared.TestEnvVars.command] = shared.Commands.get;
        process.env[shared.TestEnvVars.arguments] = "pods";
        process.env[shared.TestEnvVars.containerType] = shared.ContainerTypes.AzureContainerRegistry;
        process.env[shared.TestEnvVars.secretName] = "my-secret";
        await tr.runAsync();

        assert(tr.invokedToolCount == 2, 'should have invoked tool one times. actual: ' + tr.invokedToolCount);
        assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.stdout.indexOf(`DeleteSecret my-secret`) != -1, "kubectl delete should run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} create secret docker-registry my-secret --docker-server=ajgtestacr1.azurecr.io --docker-username=spId --docker-password=spKey --docker-email=ServicePrincipal@AzureRM`) != -1, "kubectl create should run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} get pods`) != -1, "kubectl get should run");
        console.log(tr.stderr);
    });

     it('Runs successfully for kubectl docker-registry secrets using AzureContainerRegistry without forceUpdate', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        process.env[shared.TestEnvVars.command] = shared.Commands.get;
        process.env[shared.TestEnvVars.arguments] = "pods";
        process.env[shared.TestEnvVars.containerType] = shared.ContainerTypes.AzureContainerRegistry;
        process.env[shared.TestEnvVars.secretName] = "my-secret";
        process.env[shared.TestEnvVars.forceUpdate] = "false";
        await tr.runAsync();

        assert(tr.invokedToolCount == 2, 'should have invoked tool one times. actual: ' + tr.invokedToolCount);
        assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.stdout.indexOf(`DeleteSecret my-secret`) == -1, "kubectl delete should not run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} create secret docker-registry my-secret --docker-server=ajgtestacr1.azurecr.io --docker-username=spId --docker-password=spKey --docker-email=ServicePrincipal@AzureRM`) != -1, "kubectl create should run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} get pods`) != -1, "kubectl get should run");
        console.log(tr.stderr);
    });

    it('Runs successfully for kubectl generic secrets with forceUpdate', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        process.env[shared.TestEnvVars.command] = shared.Commands.get;
        process.env[shared.TestEnvVars.arguments] = "pods";
        process.env[shared.TestEnvVars.secretType] = "generic";
        process.env[shared.TestEnvVars.secretArguments] = "--from-literal=key1=value1 --from-literal=key2=value2";
        process.env[shared.TestEnvVars.secretName] = "my-secret";
        await tr.runAsync();

        assert(tr.invokedToolCount == 2, 'should have invoked tool one times. actual: ' + tr.invokedToolCount);
        assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.stdout.indexOf(`DeleteSecret my-secret`) != -1, "kubectl delete should run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} create secret generic my-secret --from-literal=key1=value1 --from-literal=key2=value2`) != -1, "kubectl create should run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} get pods`) != -1, "kubectl get should run");
        console.log(tr.stderr);
    });

    it('Runs successfully for kubectl generic secrets without forceUpdate', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        process.env[shared.TestEnvVars.command] = shared.Commands.get;
        process.env[shared.TestEnvVars.arguments] = "pods";
        process.env[shared.TestEnvVars.secretType] = "generic";
        process.env[shared.TestEnvVars.secretArguments] = "--from-literal=key1=value1 --from-literal=key2=value2";
        process.env[shared.TestEnvVars.secretName] = "my-secret";
        process.env[shared.TestEnvVars.forceUpdate] = "false";
        await tr.runAsync();

        assert(tr.invokedToolCount == 2, 'should have invoked tool one times. actual: ' + tr.invokedToolCount);
        assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.stdout.indexOf(`DeleteSecret my-secret`) == -1, "kubectl delete should not run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} create secret generic my-secret --from-literal=key1=value1 --from-literal=key2=value2`) != -1, "kubectl create should run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} get pods`) != -1, "kubectl get should run");
        console.log(tr.stderr);
    });
 
    it('Runs successfully for kubectl create configMap from file with forceUpdate', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        process.env[shared.TestEnvVars.command] = shared.Commands.get;
        process.env[shared.TestEnvVars.arguments] = "pods";
        process.env[shared.TestEnvVars.configMapName] = "myConfigMap";
        process.env[shared.TestEnvVars.useConfigMapFile] = "true";
        process.env[shared.TestEnvVars.forceUpdateConfigMap] = "true";
        await tr.runAsync();

        assert(tr.invokedToolCount == 2, 'should have invoked tool one times. actual: ' + tr.invokedToolCount);
        assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.stdout.indexOf(`GetConfigMap myConfigMap`) == -1, "kubectl get should not run");
        assert(tr.stdout.indexOf(`DeleteConfigMap myConfigMap`) != -1, "kubectl delete should run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} create configmap myConfigMap --from-file=configmap.properties=${shared.formatPath("configMapDir/configmap.properties")}`) != -1, "kubectl create should run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} get pods`) != -1, "kubectl get should run");
        console.log(tr.stderr);
    });

    it('Runs successfully for kubectl create configMap from directory without forceUpdate', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        process.env[shared.TestEnvVars.command] = shared.Commands.get;
        process.env[shared.TestEnvVars.arguments] = "pods";
        process.env[shared.TestEnvVars.configMapName] = "myConfigMap";
        process.env[shared.TestEnvVars.useConfigMapFile] = "true";
        process.env[shared.TestEnvVars.configMapFile] =  shared.formatPath("kubernetes/configMapDir");
        await tr.runAsync();

        assert(tr.invokedToolCount == 2, 'should have invoked tool one times. actual: ' + tr.invokedToolCount);
        assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.stdout.indexOf(`GetConfigMap myConfigMap`) != -1, "kubectl get should run");
        assert(tr.stdout.indexOf(`DeleteConfigMap myConfigMap`) == -1, "kubectl delete should not run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} create configmap myConfigMap --from-file=${shared.formatPath("kubernetes/configMapDir")}`) != -1, "kubectl create should run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} get pods`) != -1, "kubectl get should run");
        console.log(tr.stderr);
    }); 

    it('Runs successfully for kubectl create configMap using literal values with forceUpdate', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        process.env[shared.TestEnvVars.command] = shared.Commands.get;
        process.env[shared.TestEnvVars.arguments] = "pods";
        process.env[shared.TestEnvVars.configMapName] = "myConfigMap";
        process.env[shared.TestEnvVars.configMapArguments] = "--from-literal=key1=value1 --from-literal=key2=value2";
        process.env[shared.TestEnvVars.forceUpdateConfigMap] = "true";
        await tr.runAsync();

        assert(tr.invokedToolCount == 2, 'should have invoked tool one times. actual: ' + tr.invokedToolCount);
        assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.stdout.indexOf(`GetConfigMap myConfigMap`) == -1, "kubectl get should not run");
        assert(tr.stdout.indexOf(`DeleteConfigMap myConfigMap`) != -1, "kubectl delete should run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} create configmap myConfigMap --from-literal=key1=value1 --from-literal=key2=value2`) != -1, "kubectl create should run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} get pods`) != -1, "kubectl get should run");
        console.log(tr.stderr);
    });

    it('Runs successfully for kubectl kubectl create configMap using literal values without forceUpdate', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        process.env[shared.TestEnvVars.command] = shared.Commands.get;
        process.env[shared.TestEnvVars.arguments] = "pods";
        process.env[shared.TestEnvVars.configMapName] = "myConfigMap";
        process.env[shared.TestEnvVars.configMapArguments] = "--from-literal=key1=value1 --from-literal=key2=value2";
        await tr.runAsync();

        assert(tr.invokedToolCount == 2, 'should have invoked tool one times. actual: ' + tr.invokedToolCount);
        assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.stdout.indexOf(`GetConfigMap myConfigMap`) != -1, "kubectl get should run");
        assert(tr.stdout.indexOf(`DeleteConfigMap myConfigMap`) == -1, "kubectl delete should not run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} create configmap myConfigMap --from-literal=key1=value1 --from-literal=key2=value2`) != -1, "kubectl create should run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} get pods`) != -1, "kubectl get should run");
        console.log(tr.stderr);
    });

    it('Runs successfully for kubectl get and print the output in a particular format', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        process.env[shared.TestEnvVars.command] = shared.Commands.get;
        process.env[shared.TestEnvVars.arguments] = "secrets my-secret";
        process.env[shared.TestEnvVars.outputFormat] = 'yaml';
        process.env[shared.TestEnvVars.kubectlOutput] = "secretsOutputVariable";
        await tr.runAsync();
        
        assert(tr.invokedToolCount == 1, 'should have invoked tool one times. actual: ' + tr.invokedToolCount);
        assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} get secrets my-secret -o yaml`) != -1, "kubectl get should run");
        console.log(tr.stderr);
    }); 


    it('Runs successfully for checking whether secrets, configmaps and kubectl commands are run in a consecutive manner', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        process.env[shared.TestEnvVars.command] = shared.Commands.get;
        process.env[shared.TestEnvVars.arguments] = "pods";
        process.env[shared.TestEnvVars.secretType] = "generic";
        process.env[shared.TestEnvVars.secretArguments] = "--from-literal=key1=value1 --from-literal=key2=value2";
        process.env[shared.TestEnvVars.secretName] = "my-secret";
        process.env[shared.TestEnvVars.configMapName] = "myConfigMap";
        process.env[shared.TestEnvVars.configMapArguments] = "--from-literal=key1=value1 --from-literal=key2=value2";
        process.env[shared.TestEnvVars.forceUpdateConfigMap] = "true";
        await tr.runAsync();

        assert(tr.invokedToolCount == 3, 'should have invoked tool one times. actual: ' + tr.invokedToolCount);
        assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.stdout.indexOf(`DeleteSecret my-secret`) != -1, "kubectl delete should run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} create secret generic my-secret --from-literal=key1=value1 --from-literal=key2=value2`) != -1, "kubectl create should run");
        assert(tr.stdout.indexOf(`DeleteConfigMap myConfigMap`) != -1, "kubectl delete should run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} create configmap myConfigMap --from-literal=key1=value1 --from-literal=key2=value2`) != -1, "kubectl create should run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} get pods`) != -1, "kubectl get should run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} create secret generic my-secret --from-literal=key1=value1 --from-literal=key2=value2`) < tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} create configmap myConfigMap --from-literal=key1=value1 --from-literal=key2=value2`), "kubectl create secrets should run before create configMap");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} create configmap myConfigMap --from-literal=key1=value1 --from-literal=key2=value2`) < tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} get pods`), "kubectl create configMap should run before get");
        console.log(tr.stderr);
    });

    it('Runs fails if create config command fails even if create secret is successful', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        process.env[shared.TestEnvVars.command] = shared.Commands.get;
        process.env[shared.TestEnvVars.arguments] = "pods";
        process.env[shared.TestEnvVars.secretType] = "generic";
        process.env[shared.TestEnvVars.secretArguments] = "--from-literal=key1=value1 --from-literal=key2=value2";
        process.env[shared.TestEnvVars.secretName] = "my-secret";
        process.env[shared.TestEnvVars.configMapName] = "someConfigMap";
        process.env[shared.TestEnvVars.configMapArguments] = "--from-literal=key1=value1 --from-literal=key2=value2";
        await tr.runAsync();

        assert(tr.invokedToolCount == 2, 'should have invoked tool one times. actual: ' + tr.invokedToolCount);
        assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
        assert(tr.failed, 'task should have failed');
        assert(tr.stdout.indexOf(`GetConfigMap someConfigMap`) != -1, "kubectl get should run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} create secret generic my-secret --from-literal=key1=value1 --from-literal=key2=value2`) != -1, "kubectl create should run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} create configmap someConfigMap --from-literal=key1=value1 --from-literal=key2=value2`) != -1, "kubectl create should run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} get pods`) == -1, "kubectl get should not run");
        console.log(tr.stderr);
    });

    it('Runs successfully when forceUpdateConfigMap is false and configMap exists', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        process.env[shared.TestEnvVars.command] = shared.Commands.get;
        process.env[shared.TestEnvVars.arguments] = "pods";
        process.env[shared.TestEnvVars.configMapName] = "existingConfigMap";
        process.env[shared.TestEnvVars.configMapArguments] = "--from-literal=key1=value1 --from-literal=key2=value2";
        await tr.runAsync();

        assert(tr.invokedToolCount == 1, 'should have invoked tool one times. actual: ' + tr.invokedToolCount);
        assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.stdout.indexOf(`GetConfigMap existingConfigMap`) != -1, "kubectl get should run");
        assert(tr.stdout.indexOf(`DeleteConfigMap existingConfigMap`) == -1, "kubectl delete should not run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} create configmap existingConfigMap --from-literal=key1=value1 --from-literal=key2=value2`) == -1, "kubectl create should not run");
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} get pods`) != -1, "kubectl get should run");
        console.log(tr.stderr);
    });
    
    it('Run successfully using the specified kubectl version when kubectl is present on machine and version is specified ', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');	
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);	
        process.env[shared.TestEnvVars.command] = shared.Commands.get;	
        process.env[shared.TestEnvVars.arguments] = "pods";    	
        process.env[shared.TestEnvVars.versionSpec] = "1.10.1";	
        await tr.runAsync();
        
        assert(tr.succeeded, 'task should have succeeded');	
        assert(tr.invokedToolCount == 1, 'should have invoked tool one times. actual: ' + tr.invokedToolCount);	
        assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');	
        assert(tr.stdout.indexOf(`[command]${shared.formatPath("newUserDir/kubectl.exe")} --kubeconfig ${shared.formatPath("newUserDir/config")} get pods`) != -1, "kubectl get should run");	
        console.log(tr.stderr);	
    });

    it('Json and yaml output format should not added for commands that dont support it', async () => {
        let tp = path.join(__dirname, 'TestSetup.js');
        let tr : ttm.MockTestRunner = new ttm.MockTestRunner(tp);
        process.env[shared.TestEnvVars.command] = shared.Commands.logs;
        process.env[shared.TestEnvVars.arguments] = "nginx";    
        await tr.runAsync();

        assert(tr.succeeded, 'task should have succeeded');
        assert(tr.invokedToolCount == 1, 'should have invoked tool one times. actual: ' + tr.invokedToolCount);
        assert(tr.stderr.length == 0 || tr.errorIssues.length, 'should not have written to stderr');
        assert(tr.stdout.indexOf(`[command]kubectl --kubeconfig ${shared.formatPath("newUserDir/config")} logs nginx`) != -1, "kubectl logs should run");
        console.log(tr.stderr);
    });

    describe('kubectl output handling', function () {
        // Mirrors the agent: only the first logging-command marker on a line is parsed as a command.
        function variablesSetBy(output: string): string[] {
            const variables: string[] = [];
            for (const line of output.split(/\r\n|\r|\n/)) {
                const start = line.indexOf('##vso[');
                const end = start < 0 ? -1 : line.indexOf(']', start);
                if (end < 0) {
                    continue;
                }
                const header = line.substring(start + '##vso['.length, end);
                const space = header.indexOf(' ');
                if (space < 0 || header.substring(0, space).toLowerCase() !== 'task.setvariable') {
                    continue;
                }
                header.substring(space + 1).split(';').forEach(property => {
                    const [key, value] = property.split('=');
                    if (key && key.toLowerCase() === 'variable' && value) {
                        variables.push(value);
                    }
                });
            }
            return variables;
        }

        function syntheticVariablesSetBy(runner: ttm.MockTestRunner): string[] {
            return variablesSetBy(runner.stdout + '\n' + runner.stderr).filter(name => name.startsWith(shared.SyntheticMarkerPrefix));
        }

        function displayedAsText(id: string): string {
            return shared.syntheticMarker(id).replace(/##vso\[/g, '##_vso[');
        }

        async function runTask(): Promise<ttm.MockTestRunner> {
            const runner = new ttm.MockTestRunner(path.join(__dirname, 'TestSetup.js'));
            await runner.runAsync();
            return runner;
        }

        it('displays logging commands in kubectl logs output as text', async () => {
            process.env[shared.TestEnvVars.command] = shared.Commands.logs;
            process.env[shared.TestEnvVars.arguments] = 'injected-pod';
            const runner = await runTask();

            assert(runner.succeeded, 'task should have succeeded');
            assert(runner.invokedToolCount == 1, 'should have invoked tool one time. actual: ' + runner.invokedToolCount);
            assert(syntheticVariablesSetBy(runner).length == 0, 'kubectl output must not set pipeline variables');
            assert(runner.stdout.indexOf(displayedAsText('LOG')) != -1, 'a marker at the start of a line must be displayed as text');
            assert(runner.stdout.indexOf(displayedAsText('MIDLINE')) != -1, 'a marker inside a line must be displayed as text');
            assert(runner.stdout.indexOf('ordinary pod log line 1') != -1 && runner.stdout.indexOf('ordinary pod log line 2') != -1, 'ordinary log lines must be preserved');
        });

        it('displays logging commands in a kubectl get event row as text', async () => {
            process.env[shared.TestEnvVars.command] = shared.Commands.get;
            process.env[shared.TestEnvVars.arguments] = 'event injected-event';
            const runner = await runTask();

            assert(runner.succeeded, 'task should have succeeded');
            assert(syntheticVariablesSetBy(runner).length == 0, 'kubectl output must not set pipeline variables');
            assert(runner.stdout.indexOf(`deploy note ${displayedAsText('EVENT')}`) != -1, 'the event row must be displayed with its marker as text');
        });

        it('displays logging commands from a failing kubectl command as text, including the error replay', async () => {
            process.env[shared.TestEnvVars.command] = shared.Commands.get;
            process.env[shared.TestEnvVars.arguments] = 'pod injected-missing';
            const runner = await runTask();

            assert(runner.failed, 'task should have failed');
            assert(syntheticVariablesSetBy(runner).length == 0, 'kubectl output must not set pipeline variables');
            assert(runner.errorIssues.some(issue => issue.indexOf(displayedAsText('ERROR')) != -1), 'the replayed error must display the marker as text');
        });

        it('keeps the raw kubectl output in the kubectlOutput variable while displaying it as text', async () => {
            process.env[shared.TestEnvVars.command] = shared.Commands.get;
            process.env[shared.TestEnvVars.arguments] = 'pod injected-output';
            process.env[shared.TestEnvVars.kubectlOutput] = shared.KubectlOutputVariable;
            const runner = await runTask();

            assert(runner.succeeded, 'task should have succeeded');
            assert(syntheticVariablesSetBy(runner).length == 0, 'kubectl output must not set pipeline variables');
            assert(runner.stdout.indexOf(displayedAsText('OUTPUT')) != -1, 'displayed output must show the marker as text');
            const prefix = `##vso[task.setvariable variable=${shared.KubectlOutputVariable};`;
            const published = runner.stdout.split(/\r?\n/).filter(line => line.startsWith(prefix));
            assert(published.length == 1, 'the output variable should be published once. actual: ' + published.length);
            const value = published[0].substring(published[0].indexOf(']') + 1)
                .replace(/%0D/g, '\r')
                .replace(/%0A/g, '\n')
                .replace(/%AZP25/g, '%');
            assert(value === shared.KubectlOutputWithMarker, 'the output variable must keep the raw kubectl output');
        });

        it('displays logging commands in secret creation output as text and keeps silent calls silent', async () => {
            process.env[shared.TestEnvVars.command] = '';
            process.env[shared.TestEnvVars.secretName] = 'injected-secret';
            process.env[shared.TestEnvVars.secretType] = 'generic';
            process.env[shared.TestEnvVars.secretArguments] = '--from-literal=key1=value1';
            const runner = await runTask();

            assert(runner.succeeded, 'task should have succeeded');
            assert(runner.invokedToolCount == 1, 'only the secret creation should be displayed. actual: ' + runner.invokedToolCount);
            assert(syntheticVariablesSetBy(runner).length == 0, 'kubectl output must not set pipeline variables');
            assert(runner.stdout.indexOf(displayedAsText('SECRET')) != -1, 'secret creation output must display the marker as text');
            assert(runner.stdout.indexOf(shared.SyntheticMarkerPrefix + 'SILENT') == -1, 'silent kubectl output must not be displayed');
        });

        it('displays logging commands in configmap output as text, including a failed silent lookup', async () => {
            process.env[shared.TestEnvVars.command] = '';
            process.env[shared.TestEnvVars.configMapName] = 'injected-configmap';
            process.env[shared.TestEnvVars.configMapArguments] = '--from-literal=key1=value1';
            const runner = await runTask();

            assert(runner.succeeded, 'task should have succeeded');
            assert(syntheticVariablesSetBy(runner).length == 0, 'kubectl output must not set pipeline variables');
            assert(runner.errorIssues.some(issue => issue.indexOf(displayedAsText('LOOKUP')) != -1), 'the replayed lookup error must display the marker as text');
            assert(runner.stdout.indexOf(displayedAsText('CONFIGMAP')) != -1, 'configmap creation output must display the marker as text');
        });
    });
});

describe('kubectl external-output filtering', function () {
    this.timeout(10000);
    const marker = '##vso[task.setvariable variable=kubectlTest]value';
    const filteredMarker = '##_vso[task.setvariable variable=kubectlTest]value';
    const outputFixture = path.join(__dirname, 'OutputFixture.js');
    let taskLog: string;
    let previousTempDirectory: string | undefined;
    let tempDirectory: string;

    class RecordingToolRunner extends tr.ToolRunner {
        public execOptions: tr.IExecOptions;
        public exec(options?: tr.IExecOptions): Q.Promise<number> {
            this.execOptions = options;
            return Q.resolve(0);
        }
    }

    function capture(write: (text: string) => void): Writable {
        return new Writable({
            write(chunk, encoding, callback) {
                write(chunk.toString());
                callback();
            }
        });
    }

    // ClusterConnection creates its working folder under the agent temp directory.
    before(() => {
        previousTempDirectory = process.env['AGENT_TEMPDIRECTORY'];
        tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'kubernetesv0-'));
        process.env['AGENT_TEMPDIRECTORY'] = tempDirectory;
    });

    after(() => {
        fs.rmSync(tempDirectory, { recursive: true, force: true });
        if (previousTempDirectory === undefined) {
            delete process.env['AGENT_TEMPDIRECTORY'];
        } else {
            process.env['AGENT_TEMPDIRECTORY'] = previousTempDirectory;
        }
    });

    beforeEach(() => {
        taskLog = '';
        tl.setStdStream(capture(text => taskLog += text));
    });

    afterEach(() => {
        tl.setStdStream(process.stdout);
    });

    it('filters external output when no execution options are supplied', async () => {
        const runner = new RecordingToolRunner(process.execPath);
        await new ClusterConnection().execCommand(runner);
        assert.deepStrictEqual(runner.execOptions.externalOutput, { source: 'childProcess' });
    });

    it('preserves execution options and custom streams without mutating the caller options', async () => {
        const connection = new ClusterConnection();
        const runner = new RecordingToolRunner(process.execPath);
        const options: tr.IExecOptions = {
            cwd: process.cwd(),
            env: { KUBECTL_TEST_ENVIRONMENT: 'value' },
            failOnStdErr: true,
            ignoreReturnCode: true,
            outStream: capture(() => {}),
            errStream: capture(() => {})
        };
        await connection.execCommand(runner, options);
        assert.deepStrictEqual(runner.execOptions, { ...options, externalOutput: { source: 'childProcess' } });
        assert.strictEqual(options.externalOutput, undefined);
    });

    it('leaves silent execution options unchanged', async () => {
        const runner = new RecordingToolRunner(process.execPath);
        const options: tr.IExecOptions = { silent: true, failOnStdErr: false, ignoreReturnCode: true };
        await new ClusterConnection().execCommand(runner, options);
        assert.strictEqual(runner.execOptions, options);
        assert.strictEqual(options.externalOutput, undefined);
    });

    it('filters displayed stdout while keeping raw stdout events', async () => {
        let display = '';
        let raw = '';
        const runner = new tr.ToolRunner(process.execPath);
        runner.arg(outputFixture);
        runner.arg(['outln:plain text', 'out:' + marker.substring(0, 3), 'pause', 'outln:' + marker.substring(3)]);
        runner.on('stdout', data => raw += data.toString());
        await new ClusterConnection().execCommand(runner, { outStream: capture(text => display += text) });
        const outputLines = display.split(/\r?\n/).filter(line => !line.startsWith('[command]'));
        assert(raw.includes(marker), 'programmatic stdout must remain unchanged');
        assert(outputLines.includes('plain text'), 'ordinary output must be preserved');
        assert(!display.includes(marker), 'displayed stdout must be filtered');
        assert(outputLines.filter(line => line.includes(filteredMarker)).length == 1, 'the stdout marker must be displayed as text');
    });

    it('filters displayed stderr and the command line', async () => {
        let display = '';
        const runner = new tr.ToolRunner(process.execPath);
        runner.arg(outputFixture).arg('errln:' + marker);
        await new ClusterConnection().execCommand(runner, { outStream: capture(text => display += text) });
        const lines = display.split(/\r?\n/);
        const commandLine = lines.find(line => line.startsWith('[command]'));
        assert(commandLine && commandLine.includes(filteredMarker), 'the command line must be displayed with the marker as text');
        assert(!display.includes(marker), 'the command line and stderr must be filtered');
        assert(lines.filter(line => !line.startsWith('[command]') && line.includes(filteredMarker)).length == 1, 'the stderr marker must be displayed as text');
    });

    [false, true].forEach(silent => {
        it(`filters failure replay (silent=${silent})`, async () => {
            let display = '';
            const runner = new tr.ToolRunner(process.execPath);
            runner.arg(outputFixture).arg('errln:' + marker);
            await assert.rejects(async () => {
                await new ClusterConnection().execCommand(runner, {
                    silent,
                    failOnStdErr: true,
                    outStream: capture(text => display += text),
                    errStream: capture(text => display += text)
                });
            }, /STDERR/);
            assert(taskLog.includes('##vso[task.issue'), 'stderr replay must remain a task-owned error');
            assert(!taskLog.includes(marker), 'failure replay must be filtered');
            assert(taskLog.includes(filteredMarker));
            if (silent) {
                assert(display.length === 0, 'silent execution must remain silent');
            } else {
                assert(!display.includes(marker));
                assert(display.split(/\r?\n/).some(line => !line.startsWith('[command]') && line.includes(filteredMarker)), 'replayed stderr must be displayed as text');
            }
        });
    });
});

// The kubectl version is embedded in the download URL, which azure-pipelines-tool-lib writes to the task log.
// These tests run the real utilities module (only the network edges are stubbed) and verify that a version
// carrying URL delimiters or logging-command markers is rejected before any download is attempted.
import * as utils from '../src/utilities';
import * as toolLib from 'azure-pipelines-tool-lib/tool';
import kubectlutility = require('azure-pipelines-tasks-kubernetes-common/kubectlutility');

describe('kubectl version validation', function () {
    this.timeout(10000);

    // Test titles and assertion messages use the labels, never the values, so that the test runner does not
    // write a logging-command marker to the CI log.
    const invalidVersions: { label: string, value: string }[] = [
        { label: 'a download path followed by a logging command', value: '1.31.0/bin/linux/amd64/kubectl##vso[task.setvariable variable=BASH_ENV]payload' },
        { label: 'a version followed by a logging command', value: '1.31.0##vso[task.setvariable variable=BASH_ENV]payload' },
        { label: 'a v-prefixed version followed by a logging command', value: 'v1.31.0##vso[task.setvariable variable=BASH_ENV]payload' },
        { label: 'a version followed by a line break and a logging command', value: '1.31.0\n##vso[task.setvariable variable=BASH_ENV]payload' },
        { label: 'a URL fragment', value: '1.31.0#fragment' },
        { label: 'a URL query', value: '1.31.0?query=1' },
        { label: 'a path traversal', value: '1.31.0/../../evil' },
        { label: 'a backslash', value: '1.31.0\\evil' },
        { label: 'percent-encoded URL delimiters', value: '1.31.0%23%23vso%5Btask.setvariable' },
        { label: 'an unexpanded macro', value: '$(KUBE_VERSION)' },
        { label: 'a word', value: 'latest' },
        { label: 'a version range', value: '1.x.0' },
        { label: 'a version without a patch number', value: '1.31' }
    ];

    const emptyVersions: { label: string, value: string }[] = [
        { label: 'an empty string', value: '' },
        { label: 'undefined', value: undefined },
        { label: 'null', value: null }
    ];

    const invalidStableVersions: { label: string, value: string }[] = [
        { label: 'a logging command', value: 'v1.99.0##vso[task.setvariable variable=BASH_ENV]payload' },
        { label: 'an HTML page', value: '<html><body>Sign in</body></html>' }
    ];

    const originalWarning = tl.warning;
    const originalGetStableKubectlVersion = kubectlutility.getStableKubectlVersion;
    const originalDownloadTool = toolLib.downloadTool;
    let warnings: string[];

    before(() => {
        tl.setResourcePath(path.join(__dirname, '..', 'task.json'));
    });

    beforeEach(() => {
        warnings = [];
        (tl as any).warning = (message: string) => { warnings.push(message); };
    });

    afterEach(() => {
        (tl as any).warning = originalWarning;
        (kubectlutility as any).getStableKubectlVersion = originalGetStableKubectlVersion;
        (toolLib as any).downloadTool = originalDownloadTool;
    });

    it('normalizes valid versions to a v-prefixed semantic version', () => {
        assert.strictEqual(utils.validateKubectlVersion('1.31.0'), 'v1.31.0');
        assert.strictEqual(utils.validateKubectlVersion('v1.31.0'), 'v1.31.0');
        assert.strictEqual(utils.validateKubectlVersion('1.31.0-rc.1'), 'v1.31.0-rc.1');
        assert.strictEqual(utils.validateKubectlVersion('v1.33.0-alpha.1.123'), 'v1.33.0-alpha.1.123');
    });

    it('normalizes surrounding whitespace, a leading = and build metadata the way semver.clean does', () => {
        assert.strictEqual(utils.validateKubectlVersion(' 1.31.0 '), 'v1.31.0');
        assert.strictEqual(utils.validateKubectlVersion('=v1.31.0'), 'v1.31.0');
        assert.strictEqual(utils.validateKubectlVersion('1.31.0+build.5'), 'v1.31.0');
    });

    [...invalidVersions, ...emptyVersions].forEach(({ label, value }) => {
        it(`rejects ${label}`, () => {
            assert.throws(() => utils.validateKubectlVersion(value), /not valid/);
        });
    });

    it('does not echo any rejected value in the error message', () => {
        for (const { label, value } of invalidVersions) {
            assert.throws(
                () => utils.validateKubectlVersion(value),
                (err: Error) => err.message === tl.loc('InvalidKubectlVersion'),
                `should not echo ${label}`);
        }
    });

    it('getKubectlVersion returns the validated version for an explicit versionSpec', async () => {
        assert.strictEqual(await utils.getKubectlVersion('1.31.0', false), 'v1.31.0');
        assert.strictEqual(await utils.getKubectlVersion('v1.31.0', false), 'v1.31.0');
    });

    it('getKubectlVersion rejects an invalid versionSpec', async () => {
        for (const { label, value } of invalidVersions) {
            await assert.rejects(utils.getKubectlVersion(value, false), /not valid/, `should reject ${label}`);
        }
    });

    it('getKubectlVersion ignores versionSpec when checkLatest is true', async () => {
        (kubectlutility as any).getStableKubectlVersion = async () => 'v1.99.0';
        assert.strictEqual(await utils.getKubectlVersion('not-a-version', true), 'v1.99.0');
    });

    it('getKubectlVersion keeps the backward compatible 1.7 behavior', async () => {
        (kubectlutility as any).getStableKubectlVersion = async () => 'v1.99.0';
        assert.strictEqual(await utils.getKubectlVersion('1.7', false), 'v1.99.0');
        assert.strictEqual(warnings.length, 1, 'the 1.7 compatibility warning must still be emitted');
    });

    it('defines a dedicated message for a stable version that cannot be used', () => {
        const stableMessage = tl.loc('InvalidStableKubectlVersion');
        assert.notStrictEqual(stableMessage, tl.loc('InvalidKubectlVersion'));
        assert(/stable\.txt/.test(stableMessage), 'the message must explain that stable.txt is the problem');
    });

    [
        { scenario: 'checkLatest', versionSpec: '1.31.0', checkLatest: true },
        { scenario: 'the 1.7 compatibility spec', versionSpec: '1.7', checkLatest: false }
    ].forEach(({ scenario, versionSpec, checkLatest }) => {
        invalidStableVersions.forEach(({ label, value }) => {
            it(`getKubectlVersion rejects a stable version containing ${label} for ${scenario}`, async () => {
                (kubectlutility as any).getStableKubectlVersion = async () => value;
                await assert.rejects(utils.getKubectlVersion(versionSpec, checkLatest), { message: tl.loc('InvalidStableKubectlVersion') });
            });
        });
    });

    it('downloadKubectl validates the version before calling the download library', async () => {
        const requestedUrls: string[] = [];
        (toolLib as any).downloadTool = async (url: string) => { requestedUrls.push(url); throw new Error('stubbed download'); };

        await assert.rejects(
            utils.downloadKubectl('1.31.0##vso[task.setvariable variable=BASH_ENV]payload', 'kubectl'),
            (err: Error) => err.message === tl.loc('InvalidKubectlVersion'),
            'an invalid version must be rejected before the download library is called');
        assert.strictEqual(requestedUrls.length, 0, 'the download library must not be called for an invalid version');

        await assert.rejects(utils.downloadKubectl('1.31.0', 'kubectl'));
        assert.strictEqual(requestedUrls.length, 1);
        assert(requestedUrls[0].indexOf('/release/v1.31.0/bin/') !== -1, 'the validated version must be used to build the download URL');
        assert(requestedUrls[0].indexOf('##vso[') === -1, 'the download URL must not contain a logging-command marker');
    });
});