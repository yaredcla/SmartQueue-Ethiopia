import { Module } from "@nestjs/common";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { APP_GUARD } from "@nestjs/core";
import { AuditModule } from "./audit/audit.module";
import { DatabaseModule } from "./database/database.module";
import { IdentityModule } from "./identity/identity.module";
import { BusinessModule } from "./business/business.module";
import { QueueModule } from "./queue/queue.module";
import { PublicBranchModule } from "./public-branch/public-branch.module";
import { FeedbackModule } from "./feedback/feedback.module";

@Module({
  imports: [
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }]),
    DatabaseModule,
    AuditModule,
    IdentityModule,
    BusinessModule,
    QueueModule,
    PublicBranchModule,
    FeedbackModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
