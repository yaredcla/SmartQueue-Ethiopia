import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { QueueService } from "./queue.service";

@Injectable()
export class QueueScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(QueueScheduler.name);
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private nextOpeningScan = 0;

  constructor(@Inject(QueueService) private readonly queue: QueueService) {}

  onModuleInit(): void {
    void this.runOnce();
    this.timer = setInterval(() => void this.runOnce(), 1_000);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async runOnce(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      if (Date.now() >= this.nextOpeningScan) {
        await this.queue.runScheduledLifecycle();
        this.nextOpeningScan = Date.now() + 30_000;
      } else {
        await this.queue.closeScheduledSessions();
      }
    } catch (error) {
      const errorCode =
        error && typeof error === "object" && "code" in error
          ? String(error.code)
          : error instanceof Error
            ? error.name
            : "unknown";
      this.logger.error(`Scheduled queue lifecycle run failed (${errorCode})`);
    } finally {
      this.running = false;
    }
  }
}
