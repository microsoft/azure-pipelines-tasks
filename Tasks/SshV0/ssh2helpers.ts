import { IssueSource } from 'azure-pipelines-task-lib/internal';
import * as tl from 'azure-pipelines-task-lib/task';
import * as Q from 'q';
import * as ssh2 from 'ssh2';
import * as SftpClient from 'ssh2-sftp-client';
import { shellQuote } from 'azure-pipelines-tasks-utility-common/shellEscaping';

export class RemoteCommandOptions {
    public failOnStdErr: boolean;
}

interface RemoteOutputHandler {
    write(data: any): void;
    flush(): void;
}

function createRemoteOutputHandler(allowVsoCommands: boolean): RemoteOutputHandler {
    const redirectToStdout = tl.getPipelineFeature("redirectTaskOutputToProcessStdout");
    const charsToBuffer = '##vso['.length - 1;
    let pendingOutput = '';

    const writeOutput = (output: string): void => {
        if (!output) {
            return;
        }

        if (redirectToStdout) {
            process.stdout.write(Buffer.from(output, 'utf8'));
        } else {
            console.log(output);
        }
    };

    return {
        write: (data: any): void => {
            const output = data.toString('utf8');
            if (allowVsoCommands) {
                writeOutput(output);
                return;
            }

            if (!redirectToStdout) {
                writeOutput(escapeVsoCommands(output));
                return;
            }

            const escapedOutput = escapeVsoCommands(pendingOutput + output);
            const outputLength = Math.max(0, escapedOutput.length - charsToBuffer);
            writeOutput(escapedOutput.slice(0, outputLength));
            pendingOutput = escapedOutput.slice(outputLength);
        },
        flush: (): void => {
            writeOutput(pendingOutput);
            pendingOutput = '';
        }
    };
}

/**
 * Inserts user password into stream once it's required
 * @param data text stream data
 * @param stream stream
 * @param password password
 * @param dataBuffer text stream data buffer
 *
 * @returns true, if password has been sent
 */
function handlePasswordInput(data: string, stream: any, password: string, dataBuffer: string): boolean {
    dataBuffer += data.toString();
    if (dataBuffer.substr(-2) === ': ') {
        stream.write(`${password}\n`);
        dataBuffer = '';

        return true;
    }

    return false;
}

/**
 * Handles error
 * @param data
 */
function handleError(data: any): void {
    tl.debugExternalOutput('stderr = ' + data, { source: 'remote' });
    if (data && data.toString().trim() !== '') {
        tl.errorExternalOutput(data.toString('utf8'), { source: 'remote', issueSource: IssueSource.CustomerScript });
    }
}

/**
 * Handles stream closing
 * @param command command
 * @param stdErrWritten if true - there was an error written in stream
 * @param defer defer object
 * @param options remote command options
 * @param code code
 * @param signal signal
 */
function handleStreamClose(command: string, stdErrWritten: boolean, defer: Q.Deferred<string>, options: RemoteCommandOptions, code: any, signal: any): void {
    tl.debugExternalOutput('code = ' + code + ', signal = ' + signal, { source: 'remote' });

    //based on the options decide whether to fail the build or not if data was written to STDERR
    if (stdErrWritten && options.failOnStdErr) {
        defer.reject(tl.loc('RemoteCmdExecutionErr'));
    } else if (code && code !== 0) {
        defer.reject(tl.loc('RemoteCmdNonZeroExitCode', command, code));
    } else {
        //success case - code is undefined or code is 0
        defer.resolve('0');
    }
}

/**
 * Uses sftp to copy a file to remote machine
 * @param {string} absolutePath - Data source for data to copy to the remote server.
 * @param {string} remotePath - Path to the remote file to be created on the server.
 * @param {SftpClient.ConnectOptions} sftpConfig
 * @returns {Promise<string>}
 */
export async function copyScriptToRemoteMachine(absolutePath: string, remotePath: string, sftpConfig: SftpClient.ConnectOptions): Promise<string> {
    const defer = Q.defer<string>();
    const sftpClient = new SftpClient('sftp', {
        error: (err: Error) => tl.debugExternalOutput(`sftpClient: ${err.message}`, { source: 'remote' }),
        end: () => tl.debug('sftpClient: end event raised'),
        close: () => tl.debug('sftpClient: close event raised')
    });

    try {
        await sftpClient.connect(sftpConfig);
        await sftpClient.put(absolutePath, remotePath);
        tl.debug(`Copied script file to remote machine at: ${remotePath}`);
        defer.resolve();
    } catch (err) {
        defer.reject(tl.loc('RemoteCopyFailed', err));
    }

    try {
        sftpClient.on('error', (err) => {
            tl.debugExternalOutput(`sftpClient: Ignoring error diconnecting: ${err}`, { source: 'remote' });
        }); // ignore logout errors - since there could be spontaneous ECONNRESET errors after logout; see: https://github.com/mscdex/node-imap/issues/695
        await sftpClient.end();
    } catch(err) {
        tl.debugExternalOutput(`Failed to close SFTP client: ${err}`, { source: 'remote' });
    }
    return defer.promise;
}

/**
 * Sets up an SSH client connection, when promise is fulfilled, returns the connection object
 * @param sshConfig
 * @returns {Promise<any>}
 */
export function setupSshClientConnection(sshConfig: any): Q.Promise<any> {
    const defer = Q.defer<any>();
    const client = new ssh2.Client();

    client.on('ready', () => {
        defer.resolve(client);
    }).on('error', (err) => {
        defer.reject(err);
    }).on('keyboard-interactive', (name, instructions, instructionsLang, prompts, finish) => { finish([sshConfig.password]); })
    .connect(sshConfig);
    return defer.promise;
}

/**
 * Runs command on remote machine and returns success or failure
 * @param command
 * @param sshClient
 * @param options
 * @returns {Promise<string>}
 */
export function runCommandOnRemoteMachine(
    command: string,
    sshClient: ssh2.Client,
    options: RemoteCommandOptions,
    password: string = '',
    interactiveSession: boolean = false,
    allowVsoCommands: boolean = false
): Q.Promise<string> {
    const defer = Q.defer<string>();
    let stdErrWritten: boolean = false;

    if (!options) {
        tl.debug('Options not passed to runCommandOnRemoteMachine, setting defaults.');
        options = new RemoteCommandOptions();
        options.failOnStdErr = true;
    }

    tl.debug('command = ' + command);
    if (interactiveSession) {
        sshClient.exec(command, { pty: true }, (err, stream) => {
            if (err) {
                defer.reject(tl.loc('RemoteCmdExecutionErr', err));
            }
            let dataBuffer = '';
            let passwordSent = false;
            const outputHandler = createRemoteOutputHandler(allowVsoCommands);
            stream.on('close', (code, signal) => {
                outputHandler.flush();
                handleStreamClose(command, stdErrWritten, defer, options, code, signal);
            }).on('data', (data) => {
                if (data) {
                    outputHandler.write(data);
                    if (!passwordSent) {
                        passwordSent = handlePasswordInput(data, stream, password, dataBuffer);
                        if (passwordSent) {
                            dataBuffer = '';
                        }
                    }
                }
            }).stderr.on('data', (data) => {
                stdErrWritten = true;
                handleError(data);
            });
            stream.on('exit', function (code: any, signal: any) {
                console.log(escapeVsoCommands(`>> exited interactive session with code = ${code}, signal = ${signal}`));
                stream.end();
            });
        });
    } else {
        sshClient.exec(command, (err, stream) => {
            if (err) {
                defer.reject(tl.loc('RemoteCmdExecutionErr', err));
            }
            const outputHandler = createRemoteOutputHandler(allowVsoCommands);
            stream.on('close', (code, signal) => {
                outputHandler.flush();
                handleStreamClose(command, stdErrWritten, defer, options, code, signal);
            }).on('data', (data) => {
                if (data) {
                    outputHandler.write(data);
                }
            }).stderr.on('data', (data) => {
                stdErrWritten = true;
                handleError(data);
            });
        });
    }
    return defer.promise;
}

/**
 * Interface for working with scp2 package API
 *
 * @interface ScpConfig
 */
export interface ScpConfig {
    /** Hostname or IP address of the server. */
    host: string;
    /** Port number of the server. */
    port: number;
    /** Username for authentication. */
    username: string;
    /** Password for password-based user authentication. */
    password?: string;
    /** String that contains a private key for either key-based or hostbased user authentication (OpenSSH format). */
    privateKey?: string;
    /** For an encrypted private key, this is the passphrase used to decrypt it. */
    passphrase?: string;
}

/**
 * This function generates a new file with *_unix extension on the remote host
 * which contains the same file but without Windows CR LF
 * @param {ssh2.Client} sshClientConnection - ssh client instance
 * @param {RemoteCommandOptions} remoteCmdOptions
 * @param {string} remoteInputFilePath - remote path to target file
 * @throws will throw an error if command execution fails on remote host
 * @return {string} - path to the generated file
*/
export async function clearFileFromWindowsCRLF(sshClientConnection: ssh2.Client, remoteCmdOptions: RemoteCommandOptions, remoteInputFilePath: string): Promise<string> {
    const remoteOutputFilePath = `${remoteInputFilePath}._unix`;
    const removeLineEndingsCmd = `tr -d \'\\015\' <${shellQuote(remoteInputFilePath)}> ${shellQuote(remoteOutputFilePath)}`;

    console.log(removeLineEndingsCmd);

    try {
        tl.debug(`Removing Windows CR LF from ${remoteInputFilePath}`);
        await runCommandOnRemoteMachine(removeLineEndingsCmd, sshClientConnection, remoteCmdOptions);
    } catch (error) {
        throw new Error(error);
    }

    tl.debug(`Path to generated file = ${remoteOutputFilePath}`);

    return remoteOutputFilePath;
}

/**
 * Escapes "##vso[" logging-command prefixes in remote machine output so the agent
 * does not interpret them, while keeping the original text visible.
 */
export function escapeVsoCommands(data: string): string {
    return data.replace(/##vso\[/gi, '##_vso[');
}
