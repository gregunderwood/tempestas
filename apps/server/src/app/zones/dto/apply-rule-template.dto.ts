import { IsString } from 'class-validator';
import type {
  ApplyRuleTemplatePayload,
  RuleTemplateId,
} from '@tempestas/domain';

// Any string passes here, so an unknown template is refused by the service with its own ApiErrorCode.
export class ApplyRuleTemplateDto implements ApplyRuleTemplatePayload {
  @IsString()
  template!: RuleTemplateId;
}
