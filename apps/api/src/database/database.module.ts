import {
  Global,
  Inject,
  Injectable,
  Module,
  OnModuleDestroy,
} from "@nestjs/common";
import { Pool } from "pg";

export const DATABASE = Symbol("DATABASE");

@Injectable()
class DatabaseLifecycle implements OnModuleDestroy {
  constructor(@Inject(DATABASE) private readonly db: Pool) {}

  async onModuleDestroy(): Promise<void> {
    await this.db.end();
  }
}

@Global()
@Module({
  providers: [
    DatabaseLifecycle,
    {
      provide: DATABASE,
      useFactory: () =>
        new Pool({
          connectionString: process.env.DATABASE_URL,
          max: 10,
          idleTimeoutMillis: 30_000,
          connectionTimeoutMillis: 5_000,
          ssl:
            process.env.DATABASE_SSL === "true"
              ? { rejectUnauthorized: true }
              : undefined,
        }),
    },
  ],
  exports: [DATABASE],
})
export class DatabaseModule {}
