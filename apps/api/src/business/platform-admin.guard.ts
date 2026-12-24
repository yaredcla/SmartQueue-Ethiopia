import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { Pool } from "pg";
import { DATABASE } from "../database/database.module";
import { AuthRequest } from "../identity/auth.guard";

@Injectable()
export class PlatformAdminGuard implements CanActivate {
  constructor(@Inject(DATABASE) private readonly db: Pool) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthRequest>();
    if (!req.staff) throw new UnauthorizedException();
    const result = await this.db.query(
      "SELECT 1 FROM platform_admin_users WHERE user_id=$1",
      [req.staff.userId],
    );
    if (!result.rowCount) throw new UnauthorizedException();
    return true;
  }
}
