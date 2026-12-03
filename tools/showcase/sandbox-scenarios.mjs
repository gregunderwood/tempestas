import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const SANDBOX_SCENARIOS_DIR = fileURLToPath(
  new URL('../sandbox/scenarios', import.meta.url),
);
const SCENARIO_FILE_SUFFIX = '.toml';

export function listKnownScenarioNames(scenariosDir = SANDBOX_SCENARIOS_DIR) {
  return readdirSync(scenariosDir)
    .filter((fileName) => fileName.endsWith(SCENARIO_FILE_SUFFIX))
    .map((fileName) => fileName.slice(0, -SCENARIO_FILE_SUFFIX.length))
    .sort();
}
