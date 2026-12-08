import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UpdatesThrough, type AgentApp } from '@tempestas/domain';
import type { UpdateOrder } from '../hardware/hardware.service';
import {
  readReleasesAddress,
  type ReleasesAddress,
} from '../nodes/node-update-rules';
import { AgentPackagesService } from './agent-packages.service';
import {
  AgentReleasesService,
  type RunningAgent,
} from './agent-releases.service';

const AGENT_RELEASES_URL_SETTING = 'AGENT_RELEASES_URL';

/** Where a node's agent versions come from, and how it is told to install one. */
export interface AgentUpdateSource {
  /** Why nothing can be sent through this source right now, or null. */
  describeProblem(): string | null;
  findAvailableUpdate(agent: RunningAgent): string | null;
  isOffered(app: string, version: string): boolean;
  /** Null when that version is not offered. */
  buildOrder(id: string, app: AgentApp, version: string): UpdateOrder | null;
}

export interface UpdatableNode extends RunningAgent {
  updatesThrough: UpdatesThrough | null;
}

class BundleUpdateSource implements AgentUpdateSource {
  constructor(
    private readonly agentReleases: AgentReleasesService,
    private readonly releasesAddress: ReleasesAddress,
  ) {}

  describeProblem(): string | null {
    return 'problem' in this.releasesAddress
      ? this.releasesAddress.problem
      : null;
  }

  findAvailableUpdate(agent: RunningAgent): string | null {
    return this.agentReleases.findAvailableUpdate(agent);
  }

  isOffered(app: string, version: string): boolean {
    return this.agentReleases.findBundle(app, version) !== undefined;
  }

  buildOrder(id: string, app: AgentApp, version: string): UpdateOrder | null {
    const bundle = this.agentReleases.findBundle(app, version);
    if (!bundle || !('url' in this.releasesAddress)) return null;
    return {
      id,
      app,
      version,
      manifestUrl: this.releasesAddress.url + bundle.release.manifestPath,
      manifestSha256: bundle.release.manifestSha256,
    };
  }
}

class AptUpdateSource implements AgentUpdateSource {
  constructor(private readonly agentPackages: AgentPackagesService) {}

  describeProblem(): string | null {
    return this.agentPackages.describeProblem();
  }

  findAvailableUpdate(agent: RunningAgent): string | null {
    return this.agentPackages.findAvailableUpdate(agent);
  }

  isOffered(_app: string, version: string): boolean {
    return this.agentPackages.isOffered(version);
  }

  buildOrder(id: string, app: AgentApp, version: string): UpdateOrder | null {
    if (!this.agentPackages.isOffered(version)) return null;
    return { id, app, version, through: UpdatesThrough.Apt };
  }
}

@Injectable()
export class AgentUpdateSourcesService implements OnModuleInit {
  private readonly logger = new Logger(AgentUpdateSourcesService.name);
  private readonly bundles: BundleUpdateSource;
  private readonly packages: AptUpdateSource;

  constructor(
    agentReleases: AgentReleasesService,
    agentPackages: AgentPackagesService,
    config: ConfigService,
  ) {
    this.bundles = new BundleUpdateSource(
      agentReleases,
      readReleasesAddress(config.get<string>(AGENT_RELEASES_URL_SETTING, '')),
    );
    this.packages = new AptUpdateSource(agentPackages);
  }

  onModuleInit(): void {
    const bundleProblem = this.bundles.describeProblem();
    if (bundleProblem) {
      this.logger.warn(
        `Nodes cannot be updated from bundles: ${bundleProblem}`,
      );
    }
  }

  forNode(node: UpdatableNode): AgentUpdateSource {
    return node.updatesThrough === UpdatesThrough.Apt
      ? this.packages
      : this.bundles;
  }
}
