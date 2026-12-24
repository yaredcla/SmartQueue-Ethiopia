import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { IdentityModule } from "../identity/identity.module";
import { NotificationsModule } from "../notifications/notifications.module";
import {
  BusinessController,
  OwnerRegistrationController,
  PlatformBusinessController,
} from "./business.controller";
import { BusinessService } from "./business.service";
import { PlatformAdminGuard } from "./platform-admin.guard";

@Module({
  imports: [AuditModule, IdentityModule, NotificationsModule],
  controllers: [
    BusinessController,
    OwnerRegistrationController,
    PlatformBusinessController,
  ],
  providers: [BusinessService, PlatformAdminGuard],
})
export class BusinessModule {}
