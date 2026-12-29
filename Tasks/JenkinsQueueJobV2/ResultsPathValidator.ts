import path = require('path');

export function isResultsPathInside(root: string, destination: string): boolean {
    const relative = path.relative(root, destination);
    return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}
