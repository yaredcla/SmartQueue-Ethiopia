import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { AuthService, AuthenticatedStaff } from "./auth.service";

export const SESSION_COOKIE = "sq_staff_session";
export interface AuthRequest extends Request {
  staff?: AuthenticatedStaff;
  sessionId?: string;
  csrfTokenHash?: Buffer;
}

function cookieValue(
  header: string | undefined,
  name: string,
): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=") || undefined;
  }
  return undefined;
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthRequest>();
    const token = cookieValue(request.headers.cookie, SESSION_COOKIE);
    if (!token) throw new UnauthorizedException("Authentication required");
    const authenticated = await this.auth.authenticate(token);
    request.staff = authenticated.staff;
    request.sessionId = authenticated.sessionId;
    request.csrfTokenHash = authenticated.csrfTokenHash;
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method.toUpperCase())) {
      const csrf = request.headers["x-csrf-token"];
      if (
        !(await this.auth.verifyCsrf(
          authenticated.csrfTokenHash,
          typeof csrf === "string" ? csrf : undefined,
        ))
      ) {
        throw new ForbiddenException("CSRF validation failed");
      }
    }
    return true;
  }
}

export function setSessionCookie(
  response: Response,
  token: string,
  expiresAt: Date,
): void {
  const secure = process.env.NODE_ENV === "production" ? "Secure; " : "";
  response.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=${token}; Path=/api/v1; HttpOnly; ${secure}SameSite=Strict; Expires=${expiresAt.toUTCString()}`,
  );
}

export function clearSessionCookie(response: Response): void {
  const secure = process.env.NODE_ENV === "production" ? "Secure; " : "";
  response.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=; Path=/api/v1; HttpOnly; ${secure}SameSite=Strict; Max-Age=0`,
  );
}
