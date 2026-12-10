// Child process for the external-output filtering tests. Each argument is one step, run in order:
// "out:<text>" and "err:<text>" write text, "outln:<text>" and "errln:<text>" also write a newline,
// and "pause" waits briefly so that the next write is likely to reach the parent as a separate chunk.
(async () => {
    for (const step of process.argv.slice(2)) {
        const separator = step.indexOf(':');
        const kind = separator < 0 ? step : step.substring(0, separator);
        const text = separator < 0 ? '' : step.substring(separator + 1);
        switch (kind) {
            case 'out':
                process.stdout.write(text);
                break;
            case 'outln':
                process.stdout.write(text + '\n');
                break;
            case 'err':
                process.stderr.write(text);
                break;
            case 'errln':
                process.stderr.write(text + '\n');
                break;
            case 'pause':
                await new Promise(resolve => setTimeout(resolve, 50));
                break;
        }
    }
})();
