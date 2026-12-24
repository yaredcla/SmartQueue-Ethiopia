import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { IdentityModule } from "../identity/identity.module";
import { QueueModule } from "../queue/queue.module";
import {
  FeedbackController,
  StaffFeedbackController,
} from "./feedback.controller";
import { FeedbackService } from "./feedback.service";

@Module({
  imports: [AuditModule, IdentityModule, QueueModule],
  controllers: [FeedbackController, StaffFeedbackController],
  providers: [FeedbackService],
})
export class FeedbackModule {}
