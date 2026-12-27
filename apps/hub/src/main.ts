import { type INestApplicationContext, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { HUB_SERVED_CONTRACT_RANGE } from '@tempestas/domain';
import { config as loadEnvironmentFile } from 'dotenv';
import { AppModule } from './app/app.module';
import { configureHubApp, HUB_APP_OPTIONS } from './app/hub-app';
import { API_PREFIX } from './app/common/api-prefix';
import { readProcessEnvironment } from './app/common/postgres-connection';
import {
  ENVIRONMENT_FILES,
  EXIT_FAILURE,
  EXIT_SUCCESS,
} from './app/common/process-settings';
import { HUB_CONFIG } from './app/config/config.module';
import type { HubConfig } from './app/config/hub-config';
import { PeopleService } from './app/people/people.service';
import { GrantsService } from './app/sites/grants.service';
import { SiteHealthService } from './app/sites/site-health.service';
import { SitesService } from './app/sites/sites.service';
import { HubSystemService } from './app/system/hub-system.service';
import { runMigrationCommand } from './migrate';

const MIGRATION_COMMAND_PREFIX = 'migrate:';
// Needs no database or settings, so a package build can stamp the range from the built hub alone.
const CONTRACT_RANGE_COMMAND = 'contract-range';

type ShellCommand = (
  application: INestApplicationContext,
  commandArguments: string[],
) => Promise<string>;

interface ShellCommandEntry {
  usage: string;
  minimumArguments: number;
  run: ShellCommand;
}

/** For the owner at a shell, e.g. the first invitations before anyone can sign in to send them. */
const SHELL_COMMANDS = new Map<string, ShellCommandEntry>([
  [
    'invite',
    { usage: 'invite <email>', minimumArguments: 1, run: inviteByEmail },
  ],
  [
    'add-site',
    {
      usage: 'add-site <slug> <leader tailnet address> <display name>',
      minimumArguments: 3,
      run: enterSite,
    },
  ],
  [
    'remove-site',
    { usage: 'remove-site <slug>', minimumArguments: 1, run: removeSite },
  ],
  [
    'grant-viewer',
    {
      usage: 'grant-viewer <slug> <email>',
      minimumArguments: 2,
      run: grantViewerAsOwner,
    },
  ],
]);

async function serveHub(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule,
    HUB_APP_OPTIONS,
  );
  const { port, trustedProxies } = app.get<HubConfig>(HUB_CONFIG);
  configureHubApp(app, trustedProxies);
  app.enableShutdownHooks();
  await app.listen(port);
  app.get(SiteHealthService).startReading();
  app.get(HubSystemService).startReading();
  Logger.log(
    `tempestas hub listening on http://localhost:${port}/${API_PREFIX}`,
  );
}

async function inviteByEmail(
  application: INestApplicationContext,
  [email]: string[],
): Promise<string> {
  const invited = await application.get(PeopleService).invite(email, null);
  return `Invited ${invited.email}`;
}

async function enterSite(
  application: INestApplicationContext,
  [slug, leaderAddress, ...displayNameWords]: string[],
): Promise<string> {
  const site = await application
    .get(SitesService)
    .enter({ slug, leaderAddress, displayName: displayNameWords.join(' ') });
  return `Entered ${site.slug} (${site.displayName}) at ${site.leaderAddress}`;
}

async function removeSite(
  application: INestApplicationContext,
  [slug]: string[],
): Promise<string> {
  const { site, formerViewerEmails } = await application
    .get(SitesService)
    .remove(slug);
  return [
    `Removed ${site.slug} (${site.displayName}) at ${site.leaderAddress}`,
    describeEndedAccess(formerViewerEmails),
  ].join('\n');
}

function describeEndedAccess(formerViewerEmails: string[]): string {
  return formerViewerEmails.length === 0
    ? 'Nobody had access to it'
    : `Access ended for ${formerViewerEmails.join(', ')}`;
}

async function grantViewerAsOwner(
  application: INestApplicationContext,
  [slug, email]: string[],
): Promise<string> {
  const owner = await application.get(PeopleService).findOwner();
  if (!owner) {
    throw new Error('The hub has no owner yet; set HUB_OWNER_EMAIL');
  }
  const grant = await application
    .get(GrantsService)
    .grant(slug, email, 'viewer', owner);
  return `Granted viewer on ${slug} to ${grant.personEmail}`;
}

async function runShellCommand(
  entry: ShellCommandEntry,
  commandArguments: string[],
): Promise<number> {
  if (commandArguments.length < entry.minimumArguments) {
    Logger.error(`Usage: main.js ${entry.usage}`);
    return EXIT_FAILURE;
  }
  const application = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error'],
  });
  try {
    // Not Logger: the context logs errors only, which would hide this.
    process.stdout.write(`${await entry.run(application, commandArguments)}\n`);
    return EXIT_SUCCESS;
  } finally {
    await application.close();
  }
}

function runCommandAndExit(command: Promise<number>): void {
  void command
    .then((exitCode) => process.exit(exitCode))
    .catch((error: unknown) => {
      Logger.error(String(error));
      process.exit(EXIT_FAILURE);
    });
}

function printServedContractRange(): void {
  process.stdout.write(`${JSON.stringify(HUB_SERVED_CONTRACT_RANGE)}\n`);
}

const [, , command, ...commandArguments] = process.argv;
const shellCommand = SHELL_COMMANDS.get(command ?? '');
if (command === CONTRACT_RANGE_COMMAND) {
  printServedContractRange();
} else if (command?.startsWith(MIGRATION_COMMAND_PREFIX)) {
  loadEnvironmentFile({ path: ENVIRONMENT_FILES, quiet: true });
  runCommandAndExit(
    runMigrationCommand(
      command.slice(MIGRATION_COMMAND_PREFIX.length),
      readProcessEnvironment,
    ),
  );
} else if (shellCommand) {
  runCommandAndExit(runShellCommand(shellCommand, commandArguments));
} else {
  serveHub().catch((error: unknown) => {
    Logger.error(`Hub failed to start: ${String(error)}`);
    process.exit(EXIT_FAILURE);
  });
}
