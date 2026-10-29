export type WorkspaceFenceToken = Readonly<{
  epoch: number;
  subject: string | null;
}>;
export class WorkspaceFence {
  private epoch = 0;
  private subject: string | null;
  constructor(subject: string | null) {
    this.subject = subject;
  }
  setSubject(subject: string | null): void {
    if (this.subject !== subject) {
      this.subject = subject;
      this.epoch += 1;
    }
  }
  begin(subject: string | null = this.subject): WorkspaceFenceToken {
    this.setSubject(subject);
    this.epoch += 1;
    return { epoch: this.epoch, subject };
  }
  invalidate(): void {
    this.epoch += 1;
  }
  isCurrent(token: WorkspaceFenceToken): boolean {
    return token.epoch === this.epoch && token.subject === this.subject;
  }
  isSubject(subject: string | null): boolean {
    return this.subject === subject;
  }
}
