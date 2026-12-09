import { Controller, Get } from '@nestjs/common';
import type { HubHealthReport } from '@tempestas/domain';
import { DataSource } from 'typeorm';

@Controller('health')
export class HealthController {
  constructor(private readonly dataSource: DataSource) {}

  // Always 200, even degraded, so the deploy's smoke check can show why.
  @Get()
  async check(): Promise<HubHealthReport> {
    const isDatabaseReachable = await this.isDatabaseReachable();
    return {
      status: isDatabaseReachable ? 'ok' : 'degraded',
      isDatabaseReachable,
    };
  }

  private async isDatabaseReachable(): Promise<boolean> {
    try {
      await this.dataSource.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }
}
