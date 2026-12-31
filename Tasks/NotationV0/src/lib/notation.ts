import * as taskLib from 'azure-pipelines-task-lib/task';
import { IExecOptions, IExecSyncOptions, IExecSyncResult } from 'azure-pipelines-task-lib/toolrunner';
import { NOTATION } from './constants';

const externalOutput: IExecSyncOptions['externalOutput'] = { source: 'childProcess' };

export function execNotation(args: string[], options: IExecOptions = {}): Promise<number> {
    return taskLib.tool(NOTATION).arg(args).exec({ ...options, externalOutput });
}

export function execNotationSync(args: string[], options: IExecSyncOptions = {}): IExecSyncResult {
    return taskLib.tool(NOTATION).arg(args).execSync({ ...options, externalOutput });
}
