import {
  Body,
  Controller,
  Get,
  Inject,
  HttpCode,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import { IsEmail, IsString, MaxLength, MinLength } from "class-validator";
import { Throttle } from "@nestjs/throttler";
import type { Request, Response } from "express";
import { AuthService } from "./auth.service";
import {
  AuthGuard,
  AuthRequest,
  clearSessionCookie,
  setSessionCookie,
} from "./auth.guard";

class LoginDto {
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsString()
  @MinLength(12)
  @MaxLength(256)
  password!: string;
}

@Controller("auth")
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  @Post("login")
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async login(
    @Body() body: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const credentials = await this.auth.login(
      body.email,
      body.password,
      request.headers["user-agent"],
    );
    setSessionCookie(response, credentials.sessionToken, credentials.expiresAt);
    return {
      staff: credentials.staff,
      csrfToken: credentials.csrfToken,
      expiresAt: credentials.expiresAt.toISOString(),
    };
  }

  @Get("me")
  @UseGuards(AuthGuard)
  me(@Req() request: AuthRequest) {
    return { staff: request.staff };
  }

  @Post("logout")
  @HttpCode(204)
  @UseGuards(AuthGuard)
  async logout(
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    await this.auth.logout(request.sessionId!, request.staff!.userId);
    clearSessionCookie(response);
  }

  @Post("rotate-session")
  @HttpCode(200)
  @UseGuards(AuthGuard)
  async rotateSession(
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const credentials = await this.auth.rotateSession(
      request.sessionId!,
      request.staff!.userId,
      request.headers["user-agent"],
    );
    setSessionCookie(response, credentials.sessionToken, credentials.expiresAt);
    return {
      csrfToken: credentials.csrfToken,
      expiresAt: credentials.expiresAt.toISOString(),
    };
  }
}
