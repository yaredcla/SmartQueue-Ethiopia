import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  SetMetadata,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AuthRequest } from "./auth.guard";
import { assertAccess, canAccessBusiness, Capability } from "./roles";

export const REQUIRED_CAPABILITY = "smartqueue:required-capability";

export const RequireCapability = (capability: Capability) =>
  SetMetadata(REQUIRED_CAPABILITY, capability);

@Injectable()
export class CapabilityGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const capability = this.reflector.getAllAndOverride<Capability>(
      REQUIRED_CAPABILITY,
      [context.getHandler(), context.getClass()],
    );
    const request = context.switchToHttp().getRequest<AuthRequest>();
    const businessId = request.params.businessId;
    const branchId = request.params.branchId;
    const targetUserId = request.params.targetUserId;

    if (!capability || !request.staff || typeof businessId !== "string") {
      throw new ForbiddenException("Required authorization scope is missing");
    }
    try {
      if (typeof branchId !== "string") {
        if (!canAccessBusiness(request.staff, businessId, capability))
          throw new Error("Access denied");
      } else
        assertAccess(
          request.staff,
          businessId,
          branchId,
          capability,
          typeof targetUserId === "string" ? targetUserId : undefined,
        );
      return true;
    } catch {
      throw new ForbiddenException("Access denied");
    }
  }
}
