export class AnonymousIceQuota {
  private readonly perIp = new Map<string, number[]>();
  private date = "";
  private issuedToday = 0;

  consume(ip: string, now: number, perIpLimit: number, dailyLimit: number): boolean {
    const today = new Date(now).toISOString().slice(0, 10);
    if (today !== this.date) { this.date = today; this.issuedToday = 0; }
    const recent = (this.perIp.get(ip) ?? []).filter((time) => now - time < 60 * 60_000);
    if (recent.length >= perIpLimit || this.issuedToday >= dailyLimit) { this.perIp.set(ip, recent); return false; }
    this.perIp.set(ip, [...recent, now]); this.issuedToday += 1; return true;
  }

  releaseDailyIssue(): void { this.issuedToday = Math.max(0, this.issuedToday - 1); }
}
