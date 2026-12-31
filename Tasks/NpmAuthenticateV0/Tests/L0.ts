// NpmAuthenticateV0 L0 test suite entrypoint
// Imports all grouped test files so mocha discovers them via a single target

import './L0.Authentication';
import './L0.InputValidation';
import './L0.Telemetry';
import './L0.Cleanup';
import './L0.EndpointCredential';
import './L0.ErrorPaths';
#if WIF
import './L0.TempUserConfig';
import './L0.WIF';
#endif

// Unit tests (pure logic, no task runner)
import './Unit';
