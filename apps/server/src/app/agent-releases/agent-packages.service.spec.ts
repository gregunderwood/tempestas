import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AgentApp, type NodeCapabilities } from '@tempestas/domain';
import {
  AgentPackagesService,
  readAgentVersions,
} from './agent-packages.service';
import type { RunningAgent } from './agent-releases.service';

const CAPABILITIES: NodeCapabilities = {
  contractVersion: 1,
  contractMinor: 6,
  sensors: [],
  hasRtc: true,
};

const MIRROR_INDEX = `Package: tempestas-server
Version: 0.1.0
Architecture: arm64

Package: tempestas-agent
Version: 1.5.10
Architecture: all
Description: the agent
 continued on a second line: Version: 9.9.9

Package: tempestas-agent
Version: 1.6.3~dev+abc1234
Architecture: all

Package: tempestas-agent
Version: 1.6.3
Architecture: all
`;

function runningAgent(overrides: Partial<RunningAgent> = {}): RunningAgent {
  return {
    agentName: AgentApp.Linux,
    agentVersion: '1.5.10',
    capabilities: CAPABILITIES,
    ...overrides,
  };
}

async function readMirror(
  answers: Record<string, string | null>,
): Promise<AgentPackagesService> {
  const agentPackages = new AgentPackagesService(
    new ConfigService({
      AGENT_PACKAGE_INDEXES: Object.keys(answers).join(','),
    }),
  );
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const index = answers[url.replace(/Packages$/, '')];
      return index === null || index === undefined
        ? new Response('', { status: 404 })
        : new Response(index);
    }),
  );
  try {
    await agentPackages.refresh();
  } finally {
    vi.unstubAllGlobals();
  }
  return agentPackages;
}

describe('readAgentVersions', () => {
  it("reads only the agent's versions, in the agent's own form", () => {
    expect(
      readAgentVersions(MIRROR_INDEX).map((offered) => offered.version),
    ).toEqual(['1.5.10', '1.6.3-dev+abc1234', '1.6.3']);
  });
});

describe('AgentPackagesService', () => {
  it('offers the newest version, a release before a bench build of the same numbers', async () => {
    const agentPackages = await readMirror({
      'http://127.0.0.1:8642/release/': MIRROR_INDEX,
    });

    expect(agentPackages.findAvailableUpdate(runningAgent())).toBe('1.6.3');
  });

  it('offers nothing to an agent already on the newest version', async () => {
    const agentPackages = await readMirror({
      'http://127.0.0.1:8642/release/': MIRROR_INDEX,
    });

    expect(
      agentPackages.findAvailableUpdate(
        runningAgent({ agentVersion: '1.6.3' }),
      ),
    ).toBeNull();
  });

  it('offers nothing to the MicroPython agent, which has no apt', async () => {
    const agentPackages = await readMirror({
      'http://127.0.0.1:8642/release/': MIRROR_INDEX,
    });

    expect(
      agentPackages.findAvailableUpdate(
        runningAgent({ agentName: AgentApp.MicroPython }),
      ),
    ).toBeNull();
  });

  it('joins the bench folder to the release folder, and reads on while one cannot be read', async () => {
    const agentPackages = await readMirror({
      'http://127.0.0.1:8642/release/':
        'Package: tempestas-agent\nVersion: 1.5.10\n',
      'http://127.0.0.1:8642/bench/': null,
      'http://127.0.0.1:8642/extra/':
        'Package: tempestas-agent\nVersion: 1.6.4~dev+def5678\n',
    });

    expect(agentPackages.isOffered('1.6.4-dev+def5678')).toBe(true);
    expect(agentPackages.describeProblem()).toBeNull();
  });

  it('names the problem when no index can be read', async () => {
    const agentPackages = await readMirror({
      'http://127.0.0.1:8642/release/': null,
    });

    expect(agentPackages.describeProblem()).toBe(
      'http://127.0.0.1:8642/release/Packages answered 404.',
    );
    expect(agentPackages.findAvailableUpdate(runningAgent())).toBeNull();
  });

  it('warns about a lasting problem once, not on every refresh', async () => {
    const agentPackages = await readMirror({
      'http://127.0.0.1:8642/release/': null,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 404 })),
    );

    await agentPackages.refresh();
    vi.unstubAllGlobals();

    expect(Logger.prototype.warn).toHaveBeenCalledTimes(1);
  });
});
