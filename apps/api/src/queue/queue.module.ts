import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { IdentityModule } from "../identity/identity.module";
import {
  PublicQueueController,
  StaffQueueController,
} from "./queue.controller";
import { QueueService } from "./queue.service";
import { QueueScheduler } from "./queue-scheduler";
import { QueueGateway } from "./queue.gateway";
import { QueueOutboxPublisher } from "./queue-outbox-publisher";

@Module({
  imports: [AuditModule, IdentityModule],
  controllers: [StaffQueueController, PublicQueueController],
  providers: [QueueService, QueueScheduler, QueueGateway, QueueOutboxPublisher],
  exports: [QueueService],
})
export class QueueModule {}
