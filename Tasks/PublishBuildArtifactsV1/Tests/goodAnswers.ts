import * as path from 'path';
import { TaskLibAnswers } from 'azure-pipelines-task-lib/mock-answer';

// Filename containing every PowerShell single-quote-family character
// (', '\u2018', '\u2019', '\u201A', '\u201B') plus an ASCII and curly double
// quote -- all legal Windows path characters. The single-quote-family
// characters must each be escaped by doubling themselves in place; the
// double-quote variants must pass through completely unchanged (no
// stripping/normalization, which would corrupt a real filename).
export const quoteFamilyArtifactName = `a'b\u2018c\u2019d\u201Ae\u201Bf"g\u201Ch\u201Di`;
const expectedEscapedQuoteFamilyArtifactName = `a''b\u2018\u2018c\u2019\u2019d\u201A\u201Ae\u201B\u201Bf"g\u201Ch\u201Di`;

export const quoteFamilyFileName = `fi'le\u2018\u2019\u201A\u201B"le.exe`;
export const quoteFamilyPathToPublish = `C:\\bin\\release\\${quoteFamilyFileName}`;
const expectedEscapedQuoteFamilyFileName = `fi''le\u2018\u2018\u2019\u2019\u201A\u201A\u201B\u201B"le.exe`;

export const goodAnswers: TaskLibAnswers = {
  'which': {
    'tar': 'path/to/tar'
  },
  'checkPath': {
    '/bin/release': true,
    'C:\\bin\\release\\': true,
    'C:\\bin\\release': true,
    'C:\\bin\\release\\file.exe': true,
    '/bin/release/file': true,
    'path/to/tar': true,
    [quoteFamilyPathToPublish]: true
  },
  'exec': {
    [`powershell.exe -NoLogo -Sta -NoProfile -NonInteractive -ExecutionPolicy Unrestricted -Command & \'${path.resolve(__dirname, '..', 'Invoke-Robocopy.ps1')}\' -Source \'C:\\bin\\release\' -Target \'\\\\UNCShare\\subdir\\drop\' -ParallelCount 1`]: {
      'stdout': 'test stdout from robocopy (no trailing slashes)',
      'stderr': '',
      'code': 0
    },
    [`powershell.exe -NoLogo -Sta -NoProfile -NonInteractive -ExecutionPolicy Unrestricted -Command & \'${path.resolve(__dirname, '..', 'Invoke-Robocopy.ps1')}\' -Source \'C:\\bin\\release\' -Target \'\\\\UNCShare\\subdir\\nested\\drop\' -ParallelCount 1`]: {
      'stdout': 'test stdout from robocopy (nested target)',
      'stderr': '',
      'code': 0
    },
    [`powershell.exe -NoLogo -Sta -NoProfile -NonInteractive -ExecutionPolicy Unrestricted -Command & \'${path.resolve(__dirname, '..', 'Invoke-Robocopy.ps1')}\' -Source \'C:\\bin\\release\\.\' -Target \'\\\\UNCShare\\subdir\\drop\' -ParallelCount 1`]: {
      'stdout': 'test stdout from robocopy (source with trailing slash)',
      'stderr': '',
      'code': 0
    },
    [`powershell.exe -NoLogo -Sta -NoProfile -NonInteractive -ExecutionPolicy Unrestricted -Command & \'${path.resolve(__dirname, '..', 'Invoke-Robocopy.ps1')}\' -Source \'C:\\bin\\release\' -Target \'\\\\UNCShare\\drop\\.\' -ParallelCount 1`]: {
      'stdout': 'test stdout from robocopy (target with trailing slash)',
      'stderr': '',
      'code': 0
    },
    [`powershell.exe -NoLogo -Sta -NoProfile -NonInteractive -ExecutionPolicy Unrestricted -Command & \'${path.resolve(__dirname, '..', 'Invoke-Robocopy.ps1')}\' -Source \'C:\\bin\\release\' -Target \'\\\\UNCShare\\drop\\.\' -ParallelCount 1 -File \'file.exe\'`]: {
      'stdout': 'test stdout from robocopy (copy a single file)',
      'stderr': '',
      'code': 0
    },
    [`powershell.exe -NoLogo -Sta -NoProfile -NonInteractive -ExecutionPolicy Unrestricted -Command & \'${path.resolve(__dirname, '..', 'Invoke-Robocopy.ps1')}\' -Source \'C:\\bin\\release\' -Target \'\\\\UNCShare\\loggingcommand\\drop\' -ParallelCount 1`]: {
      'stdout': '\t    New File  \t\t          0\tC:\\bin\\release\\##vso[task.setvariable variable=injected]unsafe',
      'stderr': '',
      'code': 0
    },
    [`path/to/tar cf ${path.join(process.cwd(), 'drop.tar')} --directory /bin/release file`]: {
      'stdout': 'test stdout from tar: added file to archive',
      'stderr': '',
      'code': 0
    },
    [`path/to/tar cf ${path.join(process.cwd(), 'drop.tar')} --directory /bin/release .`]: {
      'stdout': 'test stdout from tar: added folder to archive',
      'stderr': '',
      'code': 0
    },
    [`powershell.exe -NoLogo -Sta -NoProfile -NonInteractive -ExecutionPolicy Unrestricted -Command & \'${path.resolve(__dirname, '..', 'Invoke-Robocopy.ps1')}\' -Source \'C:\\bin\\release\' -Target \'\\\\UNCShare\\subdir\\${expectedEscapedQuoteFamilyArtifactName}\' -ParallelCount 1`]: {
      'stdout': 'test stdout from robocopy (escaped quote-family target)',
      'stderr': '',
      'code': 0
    },
    [`powershell.exe -NoLogo -Sta -NoProfile -NonInteractive -ExecutionPolicy Unrestricted -Command & \'${path.resolve(__dirname, '..', 'Invoke-Robocopy.ps1')}\' -Source \'C:\\bin\\release\' -Target \'\\\\UNCShare\\subdir\\drop\' -ParallelCount 1 -File \'${expectedEscapedQuoteFamilyFileName}\'`]: {
      'stdout': 'test stdout from robocopy (escaped quote-family filename, single file)',
      'stderr': '',
      'code': 0
    }
  },
  'stats': {
    '/bin/release': {
      'isFile': false
    },
    'C:\\bin\\release\\': {
      'isFile': false
    },
    'C:\\bin\\release': {
      'isFile': false
    },
    'C:\\bin\\release\\file.exe': {
      'isFile': true
    },
    '/bin/release/file': {
      'isFile': true
    },
    [quoteFamilyPathToPublish]: {
      'isFile': true
    }
  }
};
