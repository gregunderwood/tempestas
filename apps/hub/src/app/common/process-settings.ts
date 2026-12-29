export const ENVIRONMENT_FILES = ['apps/hub/.env', '.env'];

export const EXIT_SUCCESS = 0;
export const EXIT_FAILURE = 1;
export const EXIT_UNKNOWN_COMMAND = 2;
// The same status the server's `show` uses, so one deploy script reads both.
export const EXIT_MIGRATIONS_PENDING = 3;
// As the server's: the package's install reads it to say why revert-applied cannot undo a run.
export const EXIT_MIGRATIONS_APPLIED_BUT_NOT_RECORDED = 5;
