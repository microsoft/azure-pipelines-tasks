// NpmAuthenticateV0 Unit test suite entrypoint
// Pure logic tests only (no MockTestRunner / task runtime orchestration)

import './Unit/Unit.npmauthutils';
import './Unit/Unit.npmrcBackupManager';
import './Unit/Unit.npmrcCredential';
#if WIF
import './Unit/Unit.npmTempUserConfig';
#endif
