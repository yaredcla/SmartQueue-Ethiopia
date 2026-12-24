import {
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
} from "@nestjs/common";
import { PublicBranchService } from "./public-branch.service";

@Controller("public/branches")
export class PublicBranchController {
  constructor(
    @Inject(PublicBranchService) private readonly branches: PublicBranchService,
  ) {}

  @Get(":slug")
  profile(@Param("slug") slug: string) {
    return this.branches.profile(this.validateSlug(slug));
  }

  @Get(":slug/services")
  services(@Param("slug") slug: string) {
    return this.branches.services(this.validateSlug(slug));
  }

  @Get(":slug/queue")
  queue(@Param("slug") slug: string) {
    return this.branches.queue(this.validateSlug(slug));
  }

  @Get(":slug/services/:serviceId/barbers")
  barbers(
    @Param("slug") slug: string,
    @Param("serviceId", ParseUUIDPipe) serviceId: string,
  ) {
    return this.branches.barbers(this.validateSlug(slug), serviceId);
  }

  private validateSlug(slug: string): string {
    if (!/^[a-z0-9][a-z0-9-]{0,158}[a-z0-9]$/.test(slug))
      throw new NotFoundException("Branch not found");
    return slug;
  }
}
