import assert = require('assert');
import path = require('path');
import { isResultsPathInside } from '../ResultsPathValidator';

describe('Jenkins results path validation', () => {
    const root = path.resolve('results');

    it('allows the results directory and nested job directories', () => {
        assert.strictEqual(isResultsPathInside(root, root), true);
        assert.strictEqual(isResultsPathInside(root, path.join(root, 'folder', 'job')), true);
    });

    it('rejects directories outside the results directory, including shared prefixes', () => {
        assert.strictEqual(isResultsPathInside(root, path.dirname(root)), false);
        assert.strictEqual(isResultsPathInside(root, root + '-archive'), false);
    });
});
