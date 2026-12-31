import * as fs from "fs";
import * as path from "path";
import * as tl from "azure-pipelines-task-lib/task";

export function getPypircPath(): string {
    const tempPath = path.join(tl.getVariable("Agent.TempDirectory"), "twineAuthenticate");
    tl.mkdirP(tempPath);
    return path.join(fs.mkdtempSync(tempPath + path.sep), ".pypirc");
}
