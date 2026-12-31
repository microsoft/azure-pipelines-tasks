import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ttm from 'azure-pipelines-task-lib/mock-test';
import { TestEnvVars } from './TestConstants';

export class TestHelpers {
    private static _tempDirs: string[] = [];

    static createTempDir(prefix: string = 'npm-auth-tmpdir-'): string {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
        this._tempDirs.push(tmpDir);
        return tmpDir;
    }

    static createTempNpmrc(content: string = '', prefix: string = 'npm-auth-test-'): string {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
        this._tempDirs.push(tmpDir);
        const npmrcPath = path.join(tmpDir, '.npmrc');
        fs.writeFileSync(npmrcPath, content, 'utf8');
        return npmrcPath;
    }

    static beforeEach(): void {
        Object.values(TestEnvVars).forEach(v => delete process.env[v]);
        delete process.env['SYSTEM_ACCESSTOKEN'];
        delete process.env['AGENT_BUILDDIRECTORY'];
        delete process.env['AGENT_TEMPDIRECTORY'];
        delete process.env['SYSTEM_JOBID'];
        delete process.env['SYSTEM_JOBATTEMPT'];
        delete process.env['SYSTEM_DEBUG'];
        delete process.env['SAVE_NPMRC_PATH'];
        delete process.env['NPM_AUTHENTICATE_TEMP_DIRECTORY'];
        delete process.env['NPM_CONFIG_USERCONFIG'];
        delete process.env['npm_config_userconfig'];
        delete process.env['VSTS_TASKVARIABLE_NPM_AUTHENTICATE_FILE_IDENTITY'];
        delete process.env['EXISTING_ENDPOINTS'];
    }

    static afterEach(): void {
        Object.values(TestEnvVars).forEach(v => delete process.env[v]);
        delete process.env['SYSTEM_ACCESSTOKEN'];
        delete process.env['AGENT_BUILDDIRECTORY'];
        delete process.env['AGENT_TEMPDIRECTORY'];
        delete process.env['SYSTEM_JOBID'];
        delete process.env['SYSTEM_JOBATTEMPT'];
        delete process.env['SYSTEM_DEBUG'];
        delete process.env['SAVE_NPMRC_PATH'];
        delete process.env['NPM_AUTHENTICATE_TEMP_DIRECTORY'];
        delete process.env['NPM_CONFIG_USERCONFIG'];
        delete process.env['npm_config_userconfig'];
        delete process.env['VSTS_TASKVARIABLE_NPM_AUTHENTICATE_FILE_IDENTITY'];
        delete process.env['EXISTING_ENDPOINTS'];
        for (const dir of this._tempDirs) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
        this._tempDirs = [];
    }

    static assertSuccess(tr: ttm.MockTestRunner, message?: string): void {
        assert(tr.succeeded, message || `Task should have succeeded.\nStdout: ${tr.stdout}\nStderr: ${tr.stderr}`);
    }

    static assertFailure(tr: ttm.MockTestRunner, message?: string): void {
        assert(tr.failed, message || `Task should have failed.\nStdout: ${tr.stdout}\nStderr: ${tr.stderr}`);
    }

    static assertOutputContains(tr: ttm.MockTestRunner, expected: string, message?: string): void {
        assert(tr.stdout.includes(expected),
            message || `Output should contain "${expected}".\nGot: ${tr.stdout}`);
    }

    static assertOutputNotContains(tr: ttm.MockTestRunner, unexpected: string, message?: string): void {
        assert(!tr.stdout.includes(unexpected),
            message || `Output should NOT contain "${unexpected}".\nGot: ${tr.stdout}`);
    }

    static assertWarningIssue(tr: ttm.MockTestRunner, expectedSubstring: string, message?: string): void {
        const found = tr.warningIssues.some(w => w.includes(expectedSubstring));
        assert(found,
            message || `Expected a warning containing "${expectedSubstring}".\nWarnings: ${JSON.stringify(tr.warningIssues)}`);
    }

    static getAppendedAuth(npmrcPath: string): string[] {
        if (!fs.existsSync(npmrcPath)) {
            return [];
        }
        return fs.readFileSync(npmrcPath, 'utf8')
            .split('\n')
            .map(l => l.trim())
            .filter(l => l.includes('_authToken=') || l.includes('_password=') || l.includes('always-auth='));
    }

    static assertNpmrcContains(npmrcPath: string, expected: string, message?: string): void {
        const content = fs.readFileSync(npmrcPath, 'utf8');
        assert(content.includes(expected),
            message || `Expected .npmrc to contain "${expected}".\nActual content:\n${content}`);
    }

    static assertNpmrcNotContains(npmrcPath: string, unexpected: string, message?: string): void {
        const content = fs.readFileSync(npmrcPath, 'utf8');
        assert(!content.includes(unexpected),
            message || `Expected .npmrc NOT to contain "${unexpected}".\nActual content:\n${content}`);
    }

    static async runTestWithEnv(
        envVars: { [key: string]: string },
        setupScript: string = 'TestSetup.js'
    ): Promise<ttm.MockTestRunner> {
        const tp = path.join(__dirname, setupScript);
        const tr = new ttm.MockTestRunner(tp);
        for (const [key, value] of Object.entries(envVars)) {
            process.env[key] = value;
        }
        await tr.runAsync();
        return tr;
    }
}
