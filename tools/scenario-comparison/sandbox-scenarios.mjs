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

export function findUnknownScenarios(plan, knownScenarioNames) {
  return plan.evidence
    .filter((item) => item.kind === 'scenario-comparison')
    .flatMap((item) =>
      item.details.scenarios
        .filter((scenarioName) => !knownScenarioNames.includes(scenarioName))
        .map(
          (scenarioName) =>
            `${item.id}: tools/sandbox/scenarios has no scenario "${scenarioName}"`,
        ),
    );
}
