import {
  connect,
  createServer,
  type AddressInfo,
  type Server,
  type Socket,
} from 'node:net';
import {
  Controller,
  Get,
  Inject,
  type INestApplication,
  Module,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { inject } from 'vitest';
import { postgresConnectionOptions } from './postgres-connection';
import { STOP_DEADLINE_MS } from './stop-deadline';

const HTTP_SERVER_ERROR = 500;
const throwawayPostgres = inject('throwawayPostgres');

/** In front of the shared container, so this spec can take its own database away. */
class DatabaseDoor {
  private readonly sockets = new Set<Socket>();
  private readonly server: Server = createServer((client) => {
    const database = connect(throwawayPostgres.port, '127.0.0.1');
    this.track(client);
    this.track(database);
    client.pipe(database).pipe(client);
  });

  async open(): Promise<number> {
    await new Promise<void>((resolve) =>
      this.server.listen(0, '127.0.0.1', resolve),
    );
    return (this.server.address() as AddressInfo).port;
  }

  async shut(): Promise<void> {
    const closed = new Promise((resolve) => this.server.close(resolve));
    for (const socket of this.sockets) socket.destroy();
    await closed;
  }

  private track(socket: Socket): void {
    this.sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.on('close', () => this.sockets.delete(socket));
  }
}

@Controller()
class DatabaseQuestionController {
  constructor(@Inject(DataSource) private readonly database: DataSource) {}

  @Get()
  ask(): Promise<unknown> {
    return this.database.query('SELECT 1');
  }
}

function buildApplicationModule(databasePort: number): object {
  const settings: Record<string, string> = {
    DATABASE_PORT: String(databasePort),
    DATABASE_USER: throwawayPostgres.username,
    DATABASE_PASSWORD: throwawayPostgres.password,
    DATABASE_NAME: 'postgres',
  };

  @Module({
    imports: [
      TypeOrmModule.forRoot(
        postgresConnectionOptions((name) => settings[name]),
      ),
    ],
    controllers: [DatabaseQuestionController],
  })
  class ApplicationModule {}

  return ApplicationModule;
}

describe('stopping with the database away', () => {
  let door: DatabaseDoor;
  let application: INestApplication;

  beforeEach(async () => {
    door = new DatabaseDoor();
    application = await NestFactory.create(
      buildApplicationModule(await door.open()) as never,
      { logger: false },
    );
    await application.listen(0, '127.0.0.1');
  });

  it('closes the web server and the pool without waiting for the database', async () => {
    const url = await application.getUrl();
    expect((await fetch(url)).ok).toBe(true);
    await door.shut();
    expect((await fetch(url)).status).toBe(HTTP_SERVER_ERROR);

    const stopStartedAt = performance.now();
    await application.close();

    expect(performance.now() - stopStartedAt).toBeLessThan(STOP_DEADLINE_MS);
  });
});
