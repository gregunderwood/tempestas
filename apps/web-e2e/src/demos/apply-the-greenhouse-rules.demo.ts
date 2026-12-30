import {
  findApplyTemplateButton,
  findDialogButton,
  findRuleChanges,
  findTemplateChoice,
  findTemplatePreview,
  findZoneCardOnceDialogCloses,
  findZoneRule,
} from '../support/zone-templates';
import { demo } from '../support/demo';
import { caption, click, emphasis, scene, waitFor } from 'ptah/walkthrough';

const ZONE_NAME = 'Greenhouse';
const GREENHOUSE_CO2 = 'Greenhouse CO₂';

demo({
  name: 'apply-the-greenhouse-rules',
  title: 'Applying the greenhouse rules',
  startAt: '/zones',
  scenes: [
    scene(
      'Check the greenhouse rules',
      'A reviewed template shows what it sets before anything changes.',
      [
        caption(
          'The greenhouse drives nothing yet. Its rules come from a reviewed template.',
        ),
        click(findApplyTemplateButton(ZONE_NAME)),
        click(findTemplateChoice(GREENHOUSE_CO2)),
        caption(
          'By day the burner adds CO₂ up to its band; by night it is the frost heater, whatever the CO₂.',
        ),
        emphasis(findTemplatePreview),
        caption(
          'If its sensors go quiet it holds its last state, and the banner says so: either way could harm the crop.',
        ),
      ],
    ),
    scene('Apply them', 'Confirming saves the rules and logs the change.', [
      click(findDialogButton(`Apply ${GREENHOUSE_CO2}`)),
      waitFor(findZoneCardOnceDialogCloses(ZONE_NAME), ZONE_NAME),
      waitFor(findRuleChanges(ZONE_NAME), `${GREENHOUSE_CO2} applied`),
      caption('The greenhouse now runs its CO₂ generator from these rules.'),
      emphasis(findZoneRule(ZONE_NAME, 'CO₂ generator')),
      caption('The log keeps which template, from where and when.'),
      emphasis(findRuleChanges(ZONE_NAME)),
    ]),
  ],
});
