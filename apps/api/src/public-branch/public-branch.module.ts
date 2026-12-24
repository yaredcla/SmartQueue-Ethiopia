import { Module } from "@nestjs/common";
import { PublicBranchController } from "./public-branch.controller";
import { PublicBranchService } from "./public-branch.service";

@Module({
  controllers: [PublicBranchController],
  providers: [PublicBranchService],
})
export class PublicBranchModule {}
