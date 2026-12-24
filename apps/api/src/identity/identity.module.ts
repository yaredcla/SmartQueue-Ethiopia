import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { AuthController } from "./auth.controller";
import { AuthGuard } from "./auth.guard";
import { AuthService } from "./auth.service";
import { CapabilityGuard } from "./capability.guard";

@Module({
  imports: [AuditModule],
  controllers: [AuthController],
  providers: [AuthService, AuthGuard, CapabilityGuard],
  exports: [AuthService, AuthGuard, CapabilityGuard],
})
export class IdentityModule {}
