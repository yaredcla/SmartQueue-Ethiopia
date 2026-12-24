import {
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  Inject,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import { AuthGuard, AuthRequest } from "../identity/auth.guard";
import {
  CapabilityGuard,
  RequireCapability,
} from "../identity/capability.guard";
import { FeedbackService } from "./feedback.service";

class SubmitFeedbackDto {
  @IsString() @MinLength(40) @MaxLength(64) accessToken!: string;
  @IsInt() @Min(1) @Max(5) rating!: number;
  @IsOptional() @IsString() @MaxLength(1000) comment?: string;
}

@Controller("public/ticket-feedback")
export class FeedbackController {
  constructor(
    @Inject(FeedbackService) private readonly feedback: FeedbackService,
  ) {}

  @Post()
  @Throttle({ default: { limit: 8, ttl: 60_000 } })
  submit(@Body() body: SubmitFeedbackDto) {
    return this.feedback.submit(body);
  }
}

@Controller("businesses/:businessId/branches/:branchId/feedback")
@UseGuards(AuthGuard, CapabilityGuard)
export class StaffFeedbackController {
  constructor(
    @Inject(FeedbackService) private readonly feedback: FeedbackService,
  ) {}

  @Get()
  @RequireCapability("reports:read")
  list(
    @Req() request: AuthRequest,
    @Param("businessId", ParseUUIDPipe) businessId: string,
    @Param("branchId", ParseUUIDPipe) branchId: string,
    @Query("offset", new DefaultValuePipe(0), ParseIntPipe) offset: number,
  ) {
    return this.feedback.list(request.staff!, businessId, branchId, offset);
  }
}
