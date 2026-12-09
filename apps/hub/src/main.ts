import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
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
import { runMigrationCommand } from './migrate';

const MIGRATION_COMMAND_PREFIX = 'migrate:';
const INVITE_COMMAND = 'invite';

async function serveHub(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule,
    HUB_APP_OPTIONS,
  );
  configureHubApp(app);
  app.enableShutdownHooks();
  const { port } = app.get<HubConfig>(HUB_CONFIG);
  await app.listen(port);
  Logger.log(
    `tempestas hub listening on http://localhost:${port}/${API_PREFIX}`,
  );
}

/** For the owner at a shell, e.g. the first invitations before anyone can sign in to send them. */
async function inviteFromCommandLine(
  email: string | undefined,
): Promise<number> {
  if (!email) {
    Logger.error('Usage: main.js invite <email>');
    return EXIT_FAILURE;
  }
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error'],
  });
  try {
    const invited = await app.get(PeopleService).invite(email, null);
    // Not Logger: the context logs errors only, which would hide this.
    process.stdout.write(`Invited ${invited.email}\n`);
    return EXIT_SUCCESS;
  } finally {
    await app.close();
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

const [, , command, argument] = process.argv;
if (command?.startsWith(MIGRATION_COMMAND_PREFIX)) {
  loadEnvironmentFile({ path: ENVIRONMENT_FILES, quiet: true });
  runCommandAndExit(
    runMigrationCommand(
      command.slice(MIGRATION_COMMAND_PREFIX.length),
      readProcessEnvironment,
    ),
  );
} else if (command === INVITE_COMMAND) {
  runCommandAndExit(inviteFromCommandLine(argument));
} else {
  serveHub().catch((error: unknown) => {
    Logger.error(`Hub failed to start: ${String(error)}`);
    process.exit(EXIT_FAILURE);
  });
}
