import {
  Body,
  Controller,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import { Throttle } from "@nestjs/throttler";
import { AuthGuard, AuthRequest } from "../identity/auth.guard";
import {
  CapabilityGuard,
  RequireCapability,
} from "../identity/capability.guard";
import { QueueService } from "./queue.service";

class JoinQueueDto {
  @IsString() @MinLength(1) @MaxLength(160) customerName!: string;
  @IsString() @MinLength(8) @MaxLength(24) phone!: string;
  @IsUUID() serviceId!: string;
  @IsOptional() @IsUUID() preferredBarberId?: string;
  @IsString() @MinLength(32) @MaxLength(128) idempotencyKey!: string;
}

class ReasonDto {
  @IsString() @MinLength(1) @MaxLength(500) reason!: string;
}

class StartServiceDto {
  @IsUUID() barberId!: string;
}

class ReorderDto extends ReasonDto {
  @IsInt() @Min(1) @Max(1000) position!: number;
}

class GracePeriodDto {
  @IsInt() @Min(1) minutes!: number;
}

class QueueCapacityDto {
  @IsInt() @Min(1) @Max(2147483647) capacity!: number;
}

class AvailabilityDto {
  @IsBoolean() isAvailable!: boolean;
}

class TicketCapabilityDto {
  @IsString() @MinLength(40) @MaxLength(64) accessToken!: string;
}

@Controller("businesses/:businessId/branches/:branchId/queue")
@UseGuards(AuthGuard, CapabilityGuard)
export class StaffQueueController {
  constructor(private readonly queue: QueueService) {}

  @Patch("settings/capacity")
  @RequireCapability("settings:manage")
  updateCapacity(
    @Req() request: AuthRequest,
    @Param("businessId") businessId: string,
    @Param("branchId") branchId: string,
    @Body() body: QueueCapacityDto,
  ) {
    return this.queue.updateCapacity(
      request.staff!,
      businessId,
      branchId,
      body.capacity,
    );
  }

  @Post("sessions")
  @RequireCapability("queue:manage")
  openSession(
    @Req() request: AuthRequest,
    @Param("businessId") businessId: string,
    @Param("branchId") branchId: string,
  ) {
    return this.queue.openSession(request.staff!, businessId, branchId);
  }

  @Post("sessions/pause")
  @RequireCapability("queue:manage")
  pause(
    @Req() request: AuthRequest,
    @Param("businessId") businessId: string,
    @Param("branchId") branchId: string,
  ) {
    return this.queue.pauseSession(request.staff!, businessId, branchId);
  }

  @Post("sessions/resume")
  @RequireCapability("queue:manage")
  resume(
    @Req() request: AuthRequest,
    @Param("businessId") businessId: string,
    @Param("branchId") branchId: string,
  ) {
    return this.queue.resumeSession(request.staff!, businessId, branchId);
  }

  @Post("sessions/close")
  @RequireCapability("queue:manage")
  close(
    @Req() request: AuthRequest,
    @Param("businessId") businessId: string,
    @Param("branchId") branchId: string,
    @Body() body: ReasonDto,
  ) {
    return this.queue.closeSession(
      request.staff!,
      businessId,
      branchId,
      body.reason,
    );
  }

  @Post("tickets/:ticketId/call")
  @RequireCapability("queue:manage")
  call(
    @Req() request: AuthRequest,
    @Param("businessId") businessId: string,
    @Param("branchId") branchId: string,
    @Param("ticketId") ticketId: string,
  ) {
    return this.queue.callTicket(
      request.staff!,
      businessId,
      branchId,
      ticketId,
    );
  }

  @Post("tickets/:ticketId/start")
  @RequireCapability("service:start")
  start(
    @Req() request: AuthRequest,
    @Param("businessId") businessId: string,
    @Param("branchId") branchId: string,
    @Param("ticketId") ticketId: string,
    @Body() body: StartServiceDto,
  ) {
    return this.queue.startService(
      request.staff!,
      businessId,
      branchId,
      ticketId,
      body.barberId,
    );
  }

  @Post("tickets/:ticketId/complete")
  @RequireCapability("service:complete")
  complete(
    @Req() request: AuthRequest,
    @Param("businessId") businessId: string,
    @Param("branchId") branchId: string,
    @Param("ticketId") ticketId: string,
  ) {
    return this.queue.completeService(
      request.staff!,
      businessId,
      branchId,
      ticketId,
    );
  }

  @Post("tickets/:ticketId/cancel")
  @RequireCapability("queue:manage")
  cancel(
    @Req() request: AuthRequest,
    @Param("businessId") businessId: string,
    @Param("branchId") branchId: string,
    @Param("ticketId") ticketId: string,
    @Body() body: ReasonDto,
  ) {
    return this.queue.cancelTicket(
      request.staff!,
      businessId,
      branchId,
      ticketId,
      body.reason,
    );
  }

  @Post("tickets/:ticketId/reorder")
  @RequireCapability("queue:manage")
  reorder(
    @Req() request: AuthRequest,
    @Param("businessId") businessId: string,
    @Param("branchId") branchId: string,
    @Param("ticketId") ticketId: string,
    @Body() body: ReorderDto,
  ) {
    return this.queue.reorderTicket(
      request.staff!,
      businessId,
      branchId,
      ticketId,
      body.position,
      body.reason,
    );
  }

  @Patch("settings/missed-turn-grace")
  @RequireCapability("settings:manage")
  updateGrace(
    @Req() request: AuthRequest,
    @Param("businessId") businessId: string,
    @Param("branchId") branchId: string,
    @Body() body: GracePeriodDto,
  ) {
    return this.queue.updateGracePeriod(
      request.staff!,
      businessId,
      branchId,
      body.minutes,
    );
  }

  @Post("tickets/:ticketId/missed-turn/confirm")
  @RequireCapability("queue:manage")
  confirmMissed(
    @Req() request: AuthRequest,
    @Param("businessId") businessId: string,
    @Param("branchId") branchId: string,
    @Param("ticketId") ticketId: string,
  ) {
    return this.queue.confirmMissedTurn(
      request.staff!,
      businessId,
      branchId,
      ticketId,
    );
  }

  @Post("barbers/:barberId/break/start")
  @RequireCapability("breaks:manage")
  startBreak(
    @Req() request: AuthRequest,
    @Param("businessId") businessId: string,
    @Param("branchId") branchId: string,
    @Param("barberId") barberId: string,
  ) {
    return this.queue.startBarberBreak(
      request.staff!,
      businessId,
      branchId,
      barberId,
    );
  }

  @Post("barbers/:barberId/break/end")
  @RequireCapability("breaks:manage")
  endBreak(
    @Req() request: AuthRequest,
    @Param("businessId") businessId: string,
    @Param("branchId") branchId: string,
    @Param("barberId") barberId: string,
  ) {
    return this.queue.endBarberBreak(
      request.staff!,
      businessId,
      branchId,
      barberId,
    );
  }

  @Patch("barbers/:barberId/availability")
  @RequireCapability("breaks:manage")
  availability(
    @Req() request: AuthRequest,
    @Param("businessId") businessId: string,
    @Param("branchId") branchId: string,
    @Param("barberId") barberId: string,
    @Body() body: AvailabilityDto,
  ) {
    return this.queue.setBarberAvailable(
      request.staff!,
      businessId,
      branchId,
      barberId,
      body.isAvailable,
    );
  }
}

@Controller("public/branches/:branchId/queue/tickets")
export class PublicQueueController {
  constructor(@Inject(QueueService) private readonly queue: QueueService) {}

  @Post()
  @Throttle({ default: { limit: 8, ttl: 60_000 } })
  join(
    @Param("branchId", ParseUUIDPipe) branchId: string,
    @Body() body: JoinQueueDto,
  ) {
    return this.queue.joinQueue({ ...body, branchId });
  }

  @Post("lookup")
  @Throttle({ default: { limit: 12, ttl: 60_000 } })
  lookup(@Body() body: TicketCapabilityDto) {
    return this.queue.getCustomerTicket(body.accessToken);
  }

  @Post("cancel")
  @Throttle({ default: { limit: 8, ttl: 60_000 } })
  cancel(@Body() body: TicketCapabilityDto) {
    return this.queue.cancelCustomerTicket(body.accessToken);
  }
}
