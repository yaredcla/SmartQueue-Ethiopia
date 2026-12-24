export interface EstimateBarber {
  id: string;
  serviceIds: string[];
  availableSince: number;
}

export interface EstimateTicket {
  id: string;
  laneType: "SHARED" | "DEDICATED";
  laneBarberId: string | null;
  assignedBarberId: string | null;
  serviceId: string;
  status: "WAITING" | "CALLED" | "IN_SERVICE";
  order: number;
  minutes: number;
}

// Model the current queue using service durations. This is an approximation,
// since future arrivals, breaks and actual service times can change the result.
export function estimateSharedWait(
  targetId: string,
  barbers: EstimateBarber[],
  tickets: EstimateTicket[],
): number | null {
  const workers = barbers.map((barber) => ({ ...barber, freeAt: 0 }));
  for (const ticket of tickets) {
    if (ticket.status === "WAITING") continue;
    const worker = workers.find((item) => item.id === ticket.assignedBarberId);
    if (worker) worker.freeAt = Math.max(worker.freeAt, ticket.minutes);
  }
  const pending = tickets
    .filter((ticket) => ticket.status === "WAITING")
    .sort(
      (left, right) =>
        left.order - right.order || left.id.localeCompare(right.id),
    );
  while (pending.length) {
    const candidates = workers.flatMap((worker) => {
      const eligible = (ticket: EstimateTicket) =>
        worker.serviceIds.includes(ticket.serviceId);
      const ticket =
        pending.find(
          (item) =>
            item.laneType === "DEDICATED" &&
            item.laneBarberId === worker.id &&
            eligible(item),
        ) ??
        pending.find((item) => item.laneType === "SHARED" && eligible(item));
      return ticket ? [{ worker, ticket }] : [];
    });
    candidates.sort(
      (left, right) =>
        left.worker.freeAt - right.worker.freeAt ||
        left.worker.availableSince - right.worker.availableSince ||
        left.worker.id.localeCompare(right.worker.id),
    );
    const next = candidates[0];
    if (!next) return null;
    if (next.ticket.id === targetId) return next.worker.freeAt;
    next.worker.freeAt += next.ticket.minutes;
    pending.splice(pending.indexOf(next.ticket), 1);
  }
  return null;
}
