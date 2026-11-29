import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import {
  CO2_ENRICHMENT_MAX_DAYS,
  type Co2EnrichmentQuery,
} from '@tempestas/domain';

export class Co2EnrichmentQueryDto implements Co2EnrichmentQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(CO2_ENRICHMENT_MAX_DAYS)
  days?: number;
}
