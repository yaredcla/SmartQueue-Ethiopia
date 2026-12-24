import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from "class-validator";
import { Throttle } from "@nestjs/throttler";
import { AuthGuard, AuthRequest } from "../identity/auth.guard";
import {
  CapabilityGuard,
  RequireCapability,
} from "../identity/capability.guard";
import { STAFF_ROLES, StaffRole } from "../identity/roles";
import { BusinessService } from "./business.service";
import { PlatformAdminGuard } from "./platform-admin.guard";

class RegisterDto {
  @IsEmail() @MaxLength(254) email!: string;
  @IsString() @MinLength(2) @MaxLength(120) displayName!: string;
  @IsString() @MinLength(12) @MaxLength(256) password!: string;
  @IsString() @MinLength(2) @MaxLength(160) businessName!: string;
}
class BranchDto {
  @IsString() @MinLength(2) @MaxLength(160) name!: string;
  @IsOptional() @IsString() @MaxLength(500) address?: string;
  @IsOptional() @IsString() @MaxLength(40) contactPhone?: string;
  @IsOptional() @IsString() @MaxLength(80) timezone?: string;
  @IsOptional() @IsString() @MaxLength(3) currency?: string;
  @IsOptional() @IsObject() openingHours?: Record<string, unknown>;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
class InviteDto {
  @IsEmail() @MaxLength(254) email!: string;
  @IsEnum(STAFF_ROLES.filter((role) => role !== "OWNER")) role!: Exclude<
    StaffRole,
    "OWNER"
  >;
}
class ActivateDto {
  @IsString() @MinLength(32) @MaxLength(128) token!: string;
  @IsString() @MinLength(2) @MaxLength(120) displayName!: string;
  @IsString() @MinLength(12) @MaxLength(256) password!: string;
}
class BusinessUpdateDto {
  @IsString() @MinLength(2) @MaxLength(160) name!: string;
}
class ResetRequestDto {
  @IsEmail() @MaxLength(254) email!: string;
}
class ResetDto {
  @IsString() @MinLength(32) @MaxLength(128) token!: string;
  @IsString() @MinLength(12) @MaxLength(256) password!: string;
}

@Controller("auth")
export class OwnerRegistrationController {
  constructor(
    @Inject(BusinessService) private readonly service: BusinessService,
  ) {}
  @Post("register") @Throttle({ default: { limit: 3, ttl: 60_000 } }) register(
    @Body() body: RegisterDto,
  ) {
    return this.service.registerOwner(body);
  }
  @Post("invitations/accept")
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  accept(@Body() body: ActivateDto) {
    return this.service.activateInvitation(body.token, body);
  }
  @Post("password-recovery")
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  async requestReset(@Body() body: ResetRequestDto) {
    await this.service.requestPasswordReset(body.email);
    return {
      message:
        "If the account is eligible, password reset instructions will be sent.",
    };
  }
  @Post("password-recovery/complete")
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  reset(@Body() body: ResetDto) {
    return this.service.resetPassword(body.token, body.password);
  }
}

@Controller("businesses/:businessId")
@UseGuards(AuthGuard, CapabilityGuard)
export class BusinessController {
  constructor(
    @Inject(BusinessService) private readonly service: BusinessService,
  ) {}
  @Get() @RequireCapability("business:read") business(
    @Param("businessId") id: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.getBusiness(req.staff!, id);
  }
  @Patch() @RequireCapability("business:manage") updateBusiness(
    @Param("businessId") id: string,
    @Body() body: BusinessUpdateDto,
    @Req() req: AuthRequest,
  ) {
    return this.service.updateBusiness(req.staff!, id, body.name);
  }
  @Get("branches") @RequireCapability("business:read") branches(
    @Param("businessId") id: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.listBranches(req.staff!, id);
  }
  @Post("branches") @RequireCapability("business:manage") createBranch(
    @Param("businessId") id: string,
    @Body() body: BranchDto,
    @Req() req: AuthRequest,
  ) {
    return this.service.createBranch(req.staff!, id, body);
  }
  @Patch("branches/:branchId") @RequireCapability("branch:manage") updateBranch(
    @Param("businessId") id: string,
    @Param("branchId") branchId: string,
    @Body() body: BranchDto,
    @Req() req: AuthRequest,
  ) {
    return this.service.updateBranch(req.staff!, id, branchId, body);
  }
  @Post("branches/:branchId/invitations")
  @RequireCapability("staff:manage")
  invite(
    @Param("businessId") id: string,
    @Param("branchId") branchId: string,
    @Body() body: InviteDto,
    @Req() req: AuthRequest,
  ) {
    return this.service.invite(req.staff!, id, branchId, body);
  }
}

@Controller("platform/businesses")
@UseGuards(AuthGuard, PlatformAdminGuard)
export class PlatformBusinessController {
  constructor(
    @Inject(BusinessService) private readonly service: BusinessService,
  ) {}

  @Get("pending")
  pending(@Req() req: AuthRequest) {
    return this.service.listPendingBusinesses(req.staff!.userId);
  }

  @Post(":businessId/approve") approve(
    @Param("businessId") id: string,
    @Req() req: AuthRequest,
  ) {
    return this.service.approveBusiness(req.staff!.userId, id);
  }
}
